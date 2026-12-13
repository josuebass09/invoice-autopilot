import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { Analytics } from './constructs/analytics';
import { ApprovalsApi } from './constructs/approvals-api';
import { DataStores } from './constructs/data-stores';
import { InvoiceWorkflow } from './constructs/invoice-workflow';
import { MonthEndClose } from './constructs/month-end-close';
import { Observability } from './constructs/observability';
import { Outbox } from './constructs/outbox';
import { Payments } from './constructs/payments';

export interface InvoiceAutopilotProps extends StackProps {
  modelId: string;
  senderEmail: string;
  approverEmail: string;
  alarmEmail?: string;
}

export class InvoiceAutopilotStack extends Stack {
  constructor(scope: Construct, id: string, props: InvoiceAutopilotProps) {
    super(scope, id, props);
    const stateMachineName = `${this.stackName}-process-invoice`;

    const data = new DataStores(this, 'Data');
    const approvals = new ApprovalsApi(this, 'Approvals', { table: data.table, stateMachineName });
    const workflow = new InvoiceWorkflow(this, 'Workflow', {
      data, stateMachineName, modelId: props.modelId, senderEmail: props.senderEmail, approverEmail: props.approverEmail, approvalsApiUrl: approvals.api.url,
    });
    const outbox = new Outbox(this, 'Outbox', { data });
    const payments = new Payments(this, 'Payments', { data, bus: outbox.bus });
    const analytics = new Analytics(this, 'Analytics', { bus: outbox.bus });
    const monthEnd = new MonthEndClose(this, 'MonthEnd', { data, resultsBucket: analytics.lake });
    new Observability(this, 'Observability', {
      workflow: workflow.stateMachine,
      paymentQueue: payments.queue,
      deadLetterQueues: [workflow.deadLetters, payments.deadLetters, payments.eventDeadLetters],
      alarmEmail: props.alarmEmail,
    });

    const out = (name: string, value: string) => new CfnOutput(this, name, { value });
    out('InboxBucket', data.inbox.bucketName);
    out('TableName', data.table.tableName);
    out('ProcessInvoiceArn', workflow.stateMachine.stateMachineArn);
    out('MonthEndCloseArn', monthEnd.stateMachine.stateMachineArn);
    out('ApprovalsApiUrl', approvals.api.url);
    out('UserPoolId', approvals.userPool.userPoolId);
    out('UserPoolClientId', approvals.client.userPoolClientId);
    out('LakeBucket', analytics.lake.bucketName);
    out('AthenaWorkgroup', analytics.workgroup.name);
  }
}
