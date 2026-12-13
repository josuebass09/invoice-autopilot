import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as ses from 'aws-cdk-lib/aws-ses';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import type { ApprovalPolicy } from '../../src/domain/decision';
import { AppFunction } from './app-function';
import { ObjectDefinitionBody } from './object-definition-body';
import type { DataStores } from './data-stores';

export interface InvoiceWorkflowProps {
  data: DataStores;
  stateMachineName: string;
  modelId: string;
  senderEmail: string;
  approverEmail: string;
  approvalsApiUrl: string;
  approvalPolicy?: Partial<ApprovalPolicy>;
}

const MODEL_ERRORS = ['ThrottlingException', 'ServiceUnavailableException', 'ModelNotReadyException', 'InternalServerException'];
const { JsonPath } = sfn;
const str = (path: string) => tasks.DynamoAttributeValue.fromString(JsonPath.stringAt(path));
const num = (path: string) => tasks.DynamoAttributeValue.numberFromString(JsonPath.jsonToString(JsonPath.numberAt(path)));
const literal = (value: string) => tasks.DynamoAttributeValue.fromString(value);

/** IAM resources for a Bedrock model ID or a cross-Region inference profile ID (us./eu./apac./global.). */
function bedrockModelArns(stack: Stack, modelId: string): string[] {
  const profile = /^(us|eu|apac|global)\./.test(modelId);
  const base = profile ? modelId.slice(modelId.indexOf('.') + 1) : modelId;
  return [
    `arn:${stack.partition}:bedrock:*::foundation-model/${base}`,
    ...(profile ? [stack.formatArn({ service: 'bedrock', resource: 'inference-profile', resourceName: modelId })] : []),
  ];
}

/**
 * The orchestrator: S3 upload -> EventBridge -> Step Functions, which parses or extracts the invoice,
 * records it idempotently, runs the agents in parallel, applies the deterministic policy and,
 * when needed, waits (up to 3 days) for a human through a task token.
 */
export class InvoiceWorkflow extends Construct {
  readonly stateMachine: sfn.StateMachine;
  readonly deadLetters: sqs.Queue;

  constructor(scope: Construct, id: string, props: InvoiceWorkflowProps) {
    super(scope, id);
    const stack = Stack.of(this);
    const { inbox, table, key } = props.data;
    const invoke = new iam.PolicyStatement({ actions: ['bedrock:InvokeModel'], resources: bedrockModelArns(stack, props.modelId) });

    // ---------- Tasks ----------
    const parseFn = new AppFunction(this, 'ParseHaciendaXml', { handler: 'parse-hacienda-xml', description: 'Parses a Hacienda v4.4 e-invoice' });
    inbox.grantRead(parseFn);

    const extractFn = new AppFunction(this, 'ExtractScannedInvoice', {
      handler: 'extract-scanned-invoice', description: 'Textract AnalyzeExpense + extraction agent', timeout: Duration.minutes(2), environment: { MODEL_ID: props.modelId },
    });
    inbox.grantRead(extractFn);
    extractFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['textract:AnalyzeExpense'], resources: ['*'] }));
    extractFn.addToRolePolicy(invoke);

    const agent = (name: string, handler: string, description: string) => {
      const fn = new AppFunction(this, name, { handler, description, timeout: Duration.minutes(2), environment: { MODEL_ID: props.modelId } });
      fn.addToRolePolicy(invoke);
      return fn;
    };
    const glFn = agent('ClassifyGlAccount', 'classify-gl', 'GL account classification agent');
    const fraudFn = agent('ScreenFraud', 'screen-fraud', 'Fraud screening agent');

    const decideFn = new AppFunction(this, 'Decide', {
      handler: 'decide', description: 'Deterministic approval policy over the agent proposals',
      environment: props.approvalPolicy ? { APPROVAL_POLICY: JSON.stringify(props.approvalPolicy) } : {},
    });

    new ses.EmailIdentity(this, 'Sender', { identity: ses.Identity.email(props.senderEmail) });
    // SES sandbox: recipients must be verified too until the account has production access.
    new ses.EmailIdentity(this, 'Approver', { identity: ses.Identity.email(props.approverEmail) });
    const requestApprovalFn = new AppFunction(this, 'RequestApproval', {
      handler: 'request-approval', description: 'Parks the task token and emails the approver',
      environment: { TABLE_NAME: table.tableName, SENDER_EMAIL: props.senderEmail, APPROVER_EMAIL: props.approverEmail, APPROVALS_API_URL: props.approvalsApiUrl },
    });
    table.grantWriteData(requestApprovalFn);
    requestApprovalFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['ses:SendEmail'], resources: ['*'], conditions: { StringEquals: { 'ses:FromAddress': props.senderEmail } },
    }));

    const lambdaTask = (id: string, fn: AppFunction, resultPath: string, payload?: sfn.TaskInput) =>
      new tasks.LambdaInvoke(this, id, { lambdaFunction: fn, payloadResponseOnly: true, resultPath, payload, retryOnServiceExceptions: true });

    // ---------- States ----------
    const readEvent = new sfn.Pass(this, 'ReadS3Event', { parameters: { 'bucket.$': '$.detail.bucket.name', 'key.$': '$.detail.object.key' } });

    const quarantine = new tasks.CallAwsService(this, 'QuarantineInvalidDocument', {
      service: 's3', action: 'copyObject', iamResources: [inbox.arnForObjects('*')],
      parameters: { Bucket: inbox.bucketName, CopySource: JsonPath.format('{}/{}', JsonPath.stringAt('$.bucket'), JsonPath.stringAt('$.key')), Key: JsonPath.format('quarantine/{}', JsonPath.stringAt('$.key')) },
      resultPath: JsonPath.DISCARD,
    }).next(new sfn.Succeed(this, 'Quarantined'));

    const parse = lambdaTask('ParseHaciendaXmlTask', parseFn, '$.invoice');
    parse.addCatch(quarantine, { errors: ['InvalidInvoiceError'], resultPath: '$.error' });
    const extract = lambdaTask('ExtractScannedInvoiceTask', extractFn, '$.invoice');
    extract.addRetry({ errors: MODEL_ERRORS, interval: Duration.seconds(2), maxAttempts: 4, backoffRate: 2, jitterStrategy: sfn.JitterType.FULL });
    // Files Textract can't read (not an invoice image/PDF, corrupt, too large) are quarantined like invalid e-invoices.
    extract.addCatch(quarantine, { errors: ['UnsupportedDocumentException', 'BadDocumentException', 'DocumentTooLargeException', 'InvalidS3ObjectException'], resultPath: '$.error' });

    const invoiceKey = { pk: tasks.DynamoAttributeValue.fromString(JsonPath.format('INVOICE#{}', JsonPath.stringAt('$.invoice.invoiceId'))), sk: literal('META') };
    const record = new tasks.DynamoPutItem(this, 'RecordInvoiceIdempotently', {
      table,
      item: {
        ...invoiceKey,
        invoiceId: str('$.invoice.invoiceId'),
        source: str('$.invoice.source'),
        documentKey: str('$.invoice.documentKey'),
        supplierName: str('$.invoice.supplier.name'),
        supplierTaxId: str('$.invoice.supplier.taxId'),
        issuedAt: str('$.invoice.issuedAt'),
        currency: str('$.invoice.currency'),
        total: num('$.invoice.total'),
        totalTax: num('$.invoice.totalTax'),
        creditDays: num('$.invoice.creditDays'),
        verified: tasks.DynamoAttributeValue.booleanFromJsonPath(JsonPath.stringAt('$.invoice.verified')),
        status: literal('RECEIVED'),
        receivedAt: str('$$.State.EnteredTime'),
      },
      conditionExpression: 'attribute_not_exists(pk)',
      resultPath: JsonPath.DISCARD,
    });
    record.addCatch(new sfn.Succeed(this, 'DuplicateIgnored'), { errors: ['DynamoDB.ConditionalCheckFailedException'], resultPath: '$.duplicate' });

    const agentTask = (id: string, fn: AppFunction) => {
      // Each agent only sees the invoice.
      const task = new tasks.LambdaInvoke(this, id, { lambdaFunction: fn, payloadResponseOnly: true, inputPath: '$.invoice', retryOnServiceExceptions: true });
      task.addRetry({ errors: MODEL_ERRORS, interval: Duration.seconds(2), maxAttempts: 4, backoffRate: 2, jitterStrategy: sfn.JitterType.FULL });
      return task;
    };
    const runAgents = new sfn.Parallel(this, 'RunAgents', { resultPath: '$.agents', resultSelector: { 'gl.$': '$[0]', 'fraud.$': '$[1]' } })
      .branch(agentTask('ClassifyGlAccountTask', glFn))
      .branch(agentTask('ScreenFraudTask', fraudFn));

    const decide = lambdaTask('ApplyApprovalPolicy', decideFn, '$.decision', sfn.TaskInput.fromObject({ 'invoice.$': '$.invoice', 'agents.$': '$.agents' }));

    const setStatus = (id: string, from: string, to: string, extra: Record<string, tasks.DynamoAttributeValue>) => {
      const names = Object.keys(extra);
      return new tasks.DynamoUpdateItem(this, id, {
        table,
        key: invoiceKey,
        conditionExpression: '#status = :from',
        updateExpression: `SET #status = :to, ${names.map((n) => `${n} = :${n}`).join(', ')}`,
        expressionAttributeNames: { '#status': 'status' },
        expressionAttributeValues: { ':from': literal(from), ':to': literal(to), ...Object.fromEntries(names.map((n) => [`:${n}`, extra[n]])) },
        resultPath: JsonPath.DISCARD,
      });
    };
    const decisionFields = {
      decisionRoute: str('$.decision.route'),
      decisionReasons: str('$.decision.reasonsText'),
      glAccount: str('$.decision.glAccount'),
      glReviewRequired: tasks.DynamoAttributeValue.booleanFromJsonPath(JsonPath.stringAt('$.decision.glReviewRequired')),
      fraudRisk: num('$.decision.fraudRisk'),
    };

    const autoApprove = setStatus('MarkAutoApproved', 'RECEIVED', 'APPROVED', { ...decisionFields, approvedBy: literal('policy:auto-approve'), decidedAt: str('$$.State.EnteredTime') })
      .next(new sfn.Succeed(this, 'AutoApproved'));
    const humanApproved = setStatus('MarkHumanApproved', 'PENDING_APPROVAL', 'APPROVED', { approvedBy: str('$.approval.approvedBy'), decidedAt: str('$$.State.EnteredTime') })
      .next(new sfn.Succeed(this, 'Approved'));
    const rejected = setStatus('MarkRejected', 'PENDING_APPROVAL', 'REJECTED', { rejectionReason: str('$.rejection.Cause'), decidedAt: str('$$.State.EnteredTime') })
      .next(new sfn.Succeed(this, 'Rejected'));
    const expired = setStatus('MarkExpired', 'PENDING_APPROVAL', 'REJECTED', { rejectionReason: literal('approval request expired after 3 days'), decidedAt: str('$$.State.EnteredTime') })
      .next(new sfn.Succeed(this, 'Expired'));

    const waitForHuman = new tasks.LambdaInvoke(this, 'WaitForHumanApproval', {
      lambdaFunction: requestApprovalFn,
      integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
      payload: sfn.TaskInput.fromObject({ taskToken: JsonPath.taskToken, 'invoice.$': '$.invoice', 'decision.$': '$.decision' }),
      taskTimeout: sfn.Timeout.duration(Duration.days(3)),
      resultPath: '$.approval',
    });
    waitForHuman.addCatch(rejected, { errors: ['Rejected'], resultPath: '$.rejection' });
    waitForHuman.addCatch(expired, { errors: ['States.Timeout'], resultPath: '$.rejection' });
    waitForHuman.next(humanApproved);
    const askHuman = setStatus('MarkPendingApproval', 'RECEIVED', 'PENDING_APPROVAL', decisionFields).next(waitForHuman);

    const definition = readEvent
      .next(new sfn.Choice(this, 'IsHaciendaXml').when(sfn.Condition.stringMatches('$.key', '*.xml'), parse).otherwise(extract).afterwards())
      .next(record)
      .next(runAgents)
      .next(decide)
      .next(new sfn.Choice(this, 'Route').when(sfn.Condition.stringEquals('$.decision.route', 'AUTO_APPROVE'), autoApprove).otherwise(askHuman));

    this.stateMachine = new sfn.StateMachine(this, 'ProcessInvoice', {
      stateMachineName: props.stateMachineName,
      definitionBody: ObjectDefinitionBody.of(definition),
      tracingEnabled: true,
      // Invoice data stays out of the logs; execution history keeps it for the retention period.
      logs: { destination: new logs.LogGroup(this, 'ProcessInvoiceLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }), level: sfn.LogLevel.ALL, includeExecutionData: false },
    });
    inbox.grantReadWrite(this.stateMachine);
    key.grantEncryptDecrypt(this.stateMachine);

    this.deadLetters = new sqs.Queue(this, 'TriggerDeadLetters', { encryptionMasterKey: key, retentionPeriod: Duration.days(14) });
    new events.Rule(this, 'OnInvoiceUploaded', {
      description: 'New document in incoming/ starts the invoice workflow',
      eventPattern: { source: ['aws.s3'], detailType: ['Object Created'], detail: { bucket: { name: [inbox.bucketName] }, object: { key: [{ prefix: 'incoming/' }] } } },
      targets: [new targets.SfnStateMachine(this.stateMachine, { deadLetterQueue: this.deadLetters, retryAttempts: 8 })],
    });
  }
}
