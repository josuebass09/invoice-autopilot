import { createHash } from 'node:crypto';
import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, env } from '../shared/aws';
import type { InvoiceApproved } from './to-domain-event';

/**
 * Payment rail stand-in. A real implementation would call the bank's API with an idempotency key;
 * the reference is derived from the invoice ID so retries produce the same instruction.
 */
const sendPayment = async (invoice: InvoiceApproved): Promise<string> => `PAY-${createHash('sha256').update(invoice.invoiceId).digest('hex').slice(0, 16).toUpperCase()}`;

/** SQS FIFO consumer: pays each due invoice once (APPROVED -> PAID) and reports partial batch failures. */
export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchResponse['batchItemFailures'] = [];
  for (const record of event.Records) {
    const invoice = JSON.parse(record.body) as InvoiceApproved;
    try {
      const paymentReference = await sendPayment(invoice);
      await ddb.send(new UpdateCommand({
        TableName: env('TABLE_NAME'),
        Key: { pk: `INVOICE#${invoice.invoiceId}`, sk: 'META' },
        ConditionExpression: '#status = :approved',
        UpdateExpression: 'SET #status = :paid, paidAt = :now, paymentReference = :ref',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':approved': 'APPROVED', ':paid': 'PAID', ':now': new Date().toISOString(), ':ref': paymentReference },
      }));
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) continue; // already paid: duplicate delivery
      console.error(JSON.stringify({ message: 'payment failed', invoiceId: invoice.invoiceId, error: String(error) }));
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};
