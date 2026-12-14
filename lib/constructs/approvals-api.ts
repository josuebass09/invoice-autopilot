import { RemovalPolicy, Stack, ArnFormat } from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigateway';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Construct } from 'constructs';
import { AppFunction, onEmulator } from './app-function';

export interface ApprovalsApiProps {
  table: dynamodb.ITable;
  /** Known up front (fixed name) so the API and the workflow don't depend on each other. */
  stateMachineName: string;
}

/**
 * REST API for approvers, behind a Cognito User Pools authorizer, with request validation at the edge.
 * (A REST API rather than an HTTP API: request models/validators, WAF and usage plans, and its Cognito
 * authorizer also runs on AWS Emulator, where HTTP API JWT authorizers don't serve requests yet.)
 */
export class ApprovalsApi extends Construct {
  readonly api: apigw.RestApi;
  readonly userPool: cognito.UserPool;
  readonly client: cognito.UserPoolClient;

  constructor(scope: Construct, id: string, props: ApprovalsApiProps) {
    super(scope, id);
    this.userPool = new cognito.UserPool(this, 'Approvers', {
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      passwordPolicy: { minLength: 12, requireDigits: true, requireLowercase: true, requireUppercase: true, requireSymbols: true },
      // AWS Emulator 1.0.1233+ can't create a user pool with TOTP-only MFA from CloudFormation (its handler sends
      // MfaConfiguration to CreateUserPool, which needs SMS for that). The E2E flow never signs in with MFA.
      mfa: onEmulator(this) ? cognito.Mfa.OFF : cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { sms: false, otp: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    this.client = this.userPool.addClient('ApprovalsClient', { authFlows: { userSrp: true, adminUserPassword: true }, preventUserExistenceErrors: true });

    const approve = new AppFunction(this, 'Approve', {
      handler: 'approve',
      description: 'Resumes a paused invoice workflow with the approver decision',
      environment: { TABLE_NAME: props.table.tableName },
    });
    props.table.grantReadWriteData(approve);
    approve.addToRolePolicy(new iam.PolicyStatement({
      actions: ['states:SendTaskSuccess', 'states:SendTaskFailure'],
      resources: [Stack.of(this).formatArn({ service: 'states', resource: 'stateMachine', resourceName: props.stateMachineName, arnFormat: ArnFormat.COLON_RESOURCE_NAME })],
    }));

    this.api = new apigw.RestApi(this, 'Api', {
      restApiName: 'invoice-approvals',
      deployOptions: { stageName: 'v1', tracingEnabled: true, throttlingRateLimit: 10, throttlingBurstLimit: 20, metricsEnabled: true },
    });
    const decisionModel = this.api.addModel('Decision', {
      // An explicit name keeps the method's reference stable across stack updates (aws/aws-emulator#847).
      modelName: 'DecisionBody',
      contentType: 'application/json',
      schema: {
        type: apigw.JsonSchemaType.OBJECT,
        required: ['decision'],
        additionalProperties: false,
        properties: { decision: { type: apigw.JsonSchemaType.STRING, enum: ['approve', 'reject'] }, comment: { type: apigw.JsonSchemaType.STRING, maxLength: 500 } },
      },
    });
    const authorizer = new apigw.CognitoUserPoolsAuthorizer(this, 'Authorizer', { cognitoUserPools: [this.userPool] });
    this.api.root.addResource('approvals').addResource('{invoiceId}').addMethod('POST', new apigw.LambdaIntegration(approve), {
      authorizer,
      authorizationType: apigw.AuthorizationType.COGNITO,
      requestValidator: new apigw.RequestValidator(this, 'BodyValidator', { restApi: this.api, validateRequestBody: true }),
      requestModels: { 'application/json': decisionModel },
    });
  }
}
