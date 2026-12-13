import { Duration } from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import { AppFunction } from './app-function';
import type { DataStores } from './data-stores';
import { EVENT_SOURCE } from './outbox';

/**
 * InvoiceApproved -> one EventBridge Scheduler one-time schedule per invoice, firing on its due date
 * into an SQS FIFO queue (ordered per supplier, deduplicated) consumed by the payment Lambda.
 */
export class Payments extends Construct {
  readonly queue: sqs.Queue;
  readonly deadLetters: sqs.Queue;
  readonly eventDeadLetters: sqs.Queue;

  constructor(scope: Construct, id: string, props: { data: DataStores; bus: events.IEventBus }) {
    super(scope, id);
    const { key, table } = props.data;
    // Explicit names: FIFO queues must end in .fifo, and generated names lose the suffix on some stack updates.
    this.deadLetters = new sqs.Queue(this, 'PaymentDeadLetters', { queueName: 'invoice-autopilot-payments-dlq.fifo', fifo: true, encryptionMasterKey: key, retentionPeriod: Duration.days(14) });
    this.queue = new sqs.Queue(this, 'PaymentInstructions', {
      queueName: 'invoice-autopilot-payments.fifo',
      fifo: true,
      contentBasedDeduplication: true,
      encryptionMasterKey: key,
      visibilityTimeout: Duration.minutes(3),
      deadLetterQueue: { queue: this.deadLetters, maxReceiveCount: 5 },
    });

    const schedulerRole = new iam.Role(this, 'SchedulerRole', { assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com') });
    this.queue.grantSendMessages(schedulerRole);

    const schedulePayment = new AppFunction(this, 'SchedulePayment', {
      handler: 'schedule-payment', description: 'Creates the one-time payment schedule for an approved invoice',
      environment: { PAYMENTS_QUEUE_ARN: this.queue.queueArn, SCHEDULER_ROLE_ARN: schedulerRole.roleArn },
    });
    schedulePayment.addToRolePolicy(new iam.PolicyStatement({ actions: ['scheduler:CreateSchedule'], resources: ['*'] }));
    schedulerRole.grantPassRole(schedulePayment.grantPrincipal);

    this.eventDeadLetters = new sqs.Queue(this, 'EventDeadLetters', { encryptionMasterKey: key, retentionPeriod: Duration.days(14) });
    new events.Rule(this, 'OnInvoiceApproved', {
      eventBus: props.bus,
      eventPattern: { source: [EVENT_SOURCE], detailType: ['InvoiceApproved'] },
      targets: [new targets.LambdaFunction(schedulePayment, { deadLetterQueue: this.eventDeadLetters, retryAttempts: 8 })],
    });

    const pay = new AppFunction(this, 'PayInvoice', { handler: 'pay-invoice', description: 'Pays due invoices from the FIFO queue', environment: { TABLE_NAME: table.tableName } });
    table.grantWriteData(pay);
    pay.addEventSource(new SqsEventSource(this.queue, { batchSize: 10, reportBatchItemFailures: true }));
  }
}
