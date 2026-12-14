import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { InvoiceAutopilotStack } from '../../lib/invoice-autopilot-stack';

let template: Template;

beforeAll(() => {
  // Same context as `cdk synth` (feature flags included), minus esbuild bundling: these tests
  // assert on the synthesized CloudFormation only.
  const { context } = JSON.parse(readFileSync(join(__dirname, '../../cdk.json'), 'utf8'));
  const app = new App({ context: { ...context, 'aws:cdk:bundling-stacks': [] } });
  const stack = new InvoiceAutopilotStack(app, 'Test', {
    env: { account: '111111111111', region: 'us-east-1' },
    modelId: 'us.anthropic.claude-opus-5-5', senderEmail: 'ap@example.com', approverEmail: 'boss@example.com',
  });
  template = Template.fromStack(stack);
});

/** State machine definition with every CloudFormation intrinsic replaced by the literal TOKEN. */
const definitionOf = (logicalIdPrefix: string): Record<string, any> => {
  const [, machine] = Object.entries(template.findResources('AWS::StepFunctions::StateMachine')).find(([id]) => id.startsWith(logicalIdPrefix))!;
  const literal = (node: any): any => {
    if (Array.isArray(node)) return node.map(literal);
    if (node && typeof node === 'object') {
      if ('Fn::Join' in node) return node['Fn::Join'][1].map((p: unknown) => (typeof p === 'string' ? p : 'TOKEN')).join(node['Fn::Join'][0]);
      if ('Ref' in node || 'Fn::GetAtt' in node) return 'TOKEN';
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, literal(v)]));
    }
    return node;
  };
  expect(machine.Properties).not.toHaveProperty('DefinitionString');
  return literal(machine.Properties.Definition);
};

describe('data at rest', () => {
  it('encrypts the inbox and the table with a rotating customer-managed key', () => {
    template.hasResourceProperties('AWS::KMS::Key', { EnableKeyRotation: true });
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: { ServerSideEncryptionConfiguration: [Match.objectLike({ ServerSideEncryptionByDefault: { SSEAlgorithm: 'aws:kms', KMSMasterKeyID: Match.anyValue() } })] },
      NotificationConfiguration: { EventBridgeConfiguration: { EventBridgeEnabled: true } },
      VersioningConfiguration: { Status: 'Enabled' },
    });
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      SSESpecification: Match.objectLike({ SSEEnabled: true, SSEType: 'KMS' }),
      StreamSpecification: { StreamViewType: 'NEW_AND_OLD_IMAGES' },
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
    });
  });

  it('denies non-TLS access to every bucket', () => {
    const policies = Object.values(template.findResources('AWS::S3::BucketPolicy'));
    expect(policies.length).toBeGreaterThanOrEqual(3);
    for (const policy of policies) {
      expect(JSON.stringify(policy)).toContain('"aws:SecureTransport":"false"');
    }
  });
});

describe('invoice workflow', () => {
  const workflow = () => definitionOf('WorkflowProcessInvoice');

  it('records invoices idempotently and ignores duplicates', () => {
    const states = workflow().States;
    expect(states.RecordInvoiceIdempotently.Parameters.ConditionExpression).toBe('attribute_not_exists(pk)');
    expect(states.RecordInvoiceIdempotently.Catch[0]).toMatchObject({ ErrorEquals: ['DynamoDB.ConditionalCheckFailedException'], Next: 'DuplicateIgnored' });
  });

  it('runs both agents in parallel and retries model throttling with jitter', () => {
    const parallel = workflow().States.RunAgents;
    expect(parallel.Type).toBe('Parallel');
    expect(parallel.Branches).toHaveLength(2);
    for (const branch of parallel.Branches) {
      const task = Object.values(branch.States)[0] as any;
      expect(task.Retry.some((r: any) => r.ErrorEquals.includes('ThrottlingException') && r.JitterStrategy === 'FULL')).toBe(true);
      expect(task.InputPath).toBe('$.invoice');
    }
  });

  it('waits for a human with a task token, a 3-day timeout and handled rejection/expiry', () => {
    const wait = workflow().States.WaitForHumanApproval;
    expect(wait.Resource).toContain('lambda:invoke.waitForTaskToken');
    expect(wait.TimeoutSeconds).toBe(3 * 24 * 3600);
    expect(wait.Catch.map((c: any) => c.ErrorEquals[0])).toEqual(['Rejected', 'States.Timeout']);
  });

  it('only changes status from the expected previous status', () => {
    const states = workflow().States;
    for (const name of ['MarkAutoApproved', 'MarkPendingApproval', 'MarkHumanApproved', 'MarkRejected', 'MarkExpired']) {
      expect(states[name].Parameters.ConditionExpression).toBe('#status = :from');
    }
  });

  it('quarantines invalid e-invoices instead of failing', () => {
    expect(workflow().States.ParseHaciendaXmlTask.Catch[0]).toMatchObject({ ErrorEquals: ['InvalidInvoiceError'], Next: 'QuarantineInvalidDocument' });
  });

  it('keeps invoice data out of the execution logs', () => {
    template.hasResourceProperties('AWS::StepFunctions::StateMachine', {
      StateMachineName: 'Test-process-invoice',
      LoggingConfiguration: Match.objectLike({ IncludeExecutionData: false, Level: 'ALL' }),
      TracingConfiguration: { Enabled: true },
    });
  });
});

describe('least privilege', () => {
  it('lets agents invoke only the configured model or inference profile', () => {
    const statements = Object.values(template.findResources('AWS::IAM::Policy')).flatMap((p: any) => p.Properties.PolicyDocument.Statement);
    const bedrock = statements.filter((s: any) => s.Action === 'bedrock:InvokeModel');
    expect(bedrock.length).toBe(3);
    for (const s of bedrock) {
      expect(JSON.stringify(s.Resource)).toContain('foundation-model/anthropic.claude-opus-5-5');
      expect(JSON.stringify(s.Resource)).toContain('inference-profile/us.anthropic.claude-opus-5-5');
      expect(JSON.stringify(s.Resource)).not.toContain('"*"');
    }
  });

  it('lets the approval Lambda send email only as the configured sender', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Action: 'ses:SendEmail', Condition: { StringEquals: { 'ses:FromAddress': 'ap@example.com' } } })]) },
    });
  });

  it('protects the approvals API with Cognito and validates the request body', () => {
    template.hasResourceProperties('AWS::ApiGateway::Method', {
      HttpMethod: 'POST', AuthorizationType: 'COGNITO_USER_POOLS', RequestValidatorId: Match.anyValue(),
      RequestModels: { 'application/json': { Ref: Match.stringLikeRegexp('Decision') } },
    });
    template.hasResourceProperties('AWS::ApiGateway::Model', { Name: 'DecisionBody', ContentType: 'application/json' });
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true }, Policies: { PasswordPolicy: Match.objectLike({ MinimumLength: 12 }) },
      MfaConfiguration: 'OPTIONAL', EnabledMfas: ['SOFTWARE_TOKEN_MFA'],
    });
  });
});

describe('event-driven backbone', () => {
  it('publishes InvoiceApproved from the DynamoDB stream through a filtered, enriched pipe', () => {
    template.hasResourceProperties('AWS::Pipes::Pipe', {
      SourceParameters: Match.objectLike({ FilterCriteria: { Filters: [{ Pattern: Match.stringLikeRegexp('APPROVED') }] } }),
      Enrichment: Match.anyValue(),
      TargetParameters: { EventBridgeEventBusParameters: { DetailType: 'InvoiceApproved', Source: 'invoice-autopilot' } },
    });
    template.hasResourceProperties('AWS::Events::Archive', { RetentionDays: 365 });
  });

  it('pays through a deduplicated FIFO queue with a dead-letter queue and partial batch failures', () => {
    template.hasResourceProperties('AWS::SQS::Queue', { FifoQueue: true, ContentBasedDeduplication: true, RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }) });
    template.hasResourceProperties('AWS::Lambda::EventSourceMapping', { FunctionResponseTypes: ['ReportBatchItemFailures'] });
  });

  it('runs every Lambda on Node.js 22 / arm64 with X-Ray', () => {
    const fns = Object.values(template.findResources('AWS::Lambda::Function'));
    expect(fns.length).toBe(11);
    for (const fn of fns) expect(fn.Properties).toMatchObject({ Runtime: 'nodejs22.x', Architectures: ['arm64'], TracingConfig: { Mode: 'Active' } });
  });

  it('schedules the month-end close and fans out with a Distributed Map', () => {
    template.hasResourceProperties('AWS::Scheduler::Schedule', { ScheduleExpression: 'cron(0 6 1 * ? *)', ScheduleExpressionTimezone: 'America/Costa_Rica' });
    const map = definitionOf('MonthEnd').States.ReconcileEveryDocument;
    expect(map.ItemProcessor.ProcessorConfig.Mode).toBe('DISTRIBUTED');
    expect(map.ResultWriter).toMatchObject({ Resource: 'arn:TOKEN:states:::s3:putObject', Parameters: { Bucket: 'TOKEN', Prefix: 'reconciliation' } });
  });

  it('alarms on failed workflows and on every dead-letter queue', () => {
    template.resourceCountIs('AWS::CloudWatch::Alarm', 4);
  });
});
