import { Duration } from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as pipes from 'aws-cdk-lib/aws-pipes';
import { Construct } from 'constructs';
import { AppFunction } from './app-function';
import type { DataStores } from './data-stores';

export const EVENT_SOURCE = 'invoice-autopilot';

/**
 * Transactional outbox: the status change in DynamoDB *is* the event. A DynamoDB stream feeds an
 * EventBridge Pipe that filters approved invoices, enriches them into a domain event and publishes
 * InvoiceApproved on a custom bus, so no handler ever has to write to the table and publish atomically.
 */
export class Outbox extends Construct {
  readonly bus: events.EventBus;

  constructor(scope: Construct, id: string, props: { data: DataStores }) {
    super(scope, id);
    const { table } = props.data;
    this.bus = new events.EventBus(this, 'InvoiceEvents', { eventBusName: 'invoice-autopilot' });
    this.bus.archive('Archive', { description: 'Replayable history of invoice domain events', retention: Duration.days(365), eventPattern: { source: [EVENT_SOURCE] } });

    const enrich = new AppFunction(this, 'ToDomainEvent', { handler: 'to-domain-event', description: 'Approved invoice row -> InvoiceApproved event' });
    const role = new iam.Role(this, 'PipeRole', { assumedBy: new iam.ServicePrincipal('pipes.amazonaws.com') });
    table.grantStreamRead(role);
    enrich.grantInvoke(role);
    this.bus.grantPutEventsTo(role);

    new pipes.CfnPipe(this, 'InvoiceApprovedPipe', {
      description: 'DynamoDB stream -> InvoiceApproved on the invoice bus',
      roleArn: role.roleArn,
      source: table.tableStreamArn!,
      sourceParameters: {
        dynamoDbStreamParameters: { startingPosition: 'LATEST', batchSize: 10, maximumRetryAttempts: 10 },
        filterCriteria: { filters: [{ pattern: JSON.stringify({ eventName: ['MODIFY'], dynamodb: { NewImage: { sk: { S: ['META'] }, status: { S: ['APPROVED'] } }, OldImage: { status: { S: [{ 'anything-but': 'APPROVED' }] } } } }) }] },
      },
      enrichment: enrich.functionArn,
      target: this.bus.eventBusArn,
      targetParameters: { eventBridgeEventBusParameters: { source: EVENT_SOURCE, detailType: 'InvoiceApproved' } },
    });
  }
}
