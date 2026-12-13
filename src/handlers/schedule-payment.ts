import type { EventBridgeEvent } from 'aws-lambda';
import { ConflictException, CreateScheduleCommand } from '@aws-sdk/client-scheduler';
import { atExpression, paymentScheduleTime, scheduleName, supplierGroupId } from '../domain/payments';
import { env, scheduler } from '../shared/aws';
import type { InvoiceApproved } from './to-domain-event';

/** One one-time schedule per approved invoice: on its due date a payment instruction lands on the FIFO queue. */
export const handler = async (event: EventBridgeEvent<'InvoiceApproved', InvoiceApproved>) => {
  const invoice = event.detail;
  const when = paymentScheduleTime(invoice.issuedAt, invoice.creditDays);
  try {
    await scheduler.send(new CreateScheduleCommand({
      Name: scheduleName(invoice.invoiceId),
      ScheduleExpression: atExpression(when),
      FlexibleTimeWindow: { Mode: 'OFF' },
      ActionAfterCompletion: 'DELETE',
      Target: {
        Arn: env('PAYMENTS_QUEUE_ARN'),
        RoleArn: env('SCHEDULER_ROLE_ARN'),
        Input: JSON.stringify({ type: 'PayInvoice', ...invoice }),
        SqsParameters: { MessageGroupId: supplierGroupId(invoice.supplierTaxId, invoice.supplierName) },
        RetryPolicy: { MaximumRetryAttempts: 10, MaximumEventAgeInSeconds: 86_400 },
      },
    }));
  } catch (error) {
    // EventBridge delivers at least once: an existing schedule for this invoice means the work is done.
    if (!(error instanceof ConflictException)) throw error;
  }
  return { invoiceId: invoice.invoiceId, scheduledFor: when.toISOString() };
};
