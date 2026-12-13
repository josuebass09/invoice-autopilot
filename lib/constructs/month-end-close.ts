import { Duration } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import { Construct } from 'constructs';
import { AppFunction } from './app-function';
import { ObjectDefinitionBody } from './object-definition-body';
import type { DataStores } from './data-stores';

/**
 * Month-end close: a Distributed Map fans out over every document in the inbox (thousands in parallel)
 * and checks where each one ended up. Runs on the 1st of each month via EventBridge Scheduler.
 */
export class MonthEndClose extends Construct {
  readonly stateMachine: sfn.StateMachine;

  constructor(scope: Construct, id: string, props: { data: DataStores; resultsBucket: s3.IBucket }) {
    super(scope, id);
    const { inbox, table } = props.data;
    const reconcile = new AppFunction(this, 'ReconcileDocument', {
      handler: 'reconcile-document', description: 'Finds the invoice and status for one uploaded document',
      environment: { INBOX_BUCKET: inbox.bucketName, TABLE_NAME: table.tableName },
    });
    inbox.grantRead(reconcile);
    table.grantReadData(reconcile);

    const map = new sfn.DistributedMap(this, 'ReconcileEveryDocument', {
      itemReader: new sfn.S3ObjectsItemReader({ bucket: inbox, prefix: 'incoming/' }),
      itemSelector: { 'Key.$': '$$.Map.Item.Value.Key' },
      maxConcurrency: 100,
      toleratedFailurePercentage: 5,
      resultWriterV2: new sfn.ResultWriterV2({ bucket: props.resultsBucket, prefix: 'reconciliation' }),
    });
    map.itemProcessor(new tasks.LambdaInvoke(this, 'Reconcile', { lambdaFunction: reconcile, payloadResponseOnly: true, retryOnServiceExceptions: true }));

    this.stateMachine = new sfn.StateMachine(this, 'MonthEndClose', { definitionBody: ObjectDefinitionBody.of(map), tracingEnabled: true, timeout: Duration.hours(2) });
    inbox.grantRead(this.stateMachine);
    props.resultsBucket.grantReadWrite(this.stateMachine);

    const role = new iam.Role(this, 'ScheduleRole', { assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com') });
    this.stateMachine.grantStartExecution(role);
    new scheduler.CfnSchedule(this, 'Monthly', {
      description: 'Month-end close on the 1st at 06:00 Costa Rica time',
      scheduleExpression: 'cron(0 6 1 * ? *)',
      scheduleExpressionTimezone: 'America/Costa_Rica',
      flexibleTimeWindow: { mode: 'OFF' },
      target: { arn: this.stateMachine.stateMachineArn, roleArn: role.roleArn, input: '{}' },
    });
  }
}
