import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { Invoice } from '../domain/invoice';
import { ddb, env, ses } from '../shared/aws';

const APPROVAL_TTL_SECONDS = 3 * 24 * 60 * 60;

/** Step Functions waitForTaskToken task: park the token next to the invoice and email the approver. */
export const handler = async ({ taskToken, invoice, decision }: { taskToken: string; invoice: Invoice; decision: { reasons: string[] } }) => {
  const now = Math.floor(Date.now() / 1000);
  await ddb.send(new PutCommand({
    TableName: env('TABLE_NAME'),
    Item: { pk: `INVOICE#${invoice.invoiceId}`, sk: 'APPROVAL', taskToken, requestedAt: new Date().toISOString(), expiresAt: now + APPROVAL_TTL_SECONDS },
  }));
  const body = [
    `${invoice.supplier.name} — ${invoice.total.toLocaleString('es-CR')} ${invoice.currency}`,
    `Invoice: ${invoice.invoiceId}`,
    `Why it needs you: ${decision.reasons.join('; ')}`,
    `Approve or reject: POST ${env('APPROVALS_API_URL')}approvals/${invoice.invoiceId}`,
  ].join('\n');
  const sent = await ses.send(new SendEmailCommand({
    FromEmailAddress: env('SENDER_EMAIL'),
    Destination: { ToAddresses: [env('APPROVER_EMAIL')] },
    Content: { Simple: { Subject: { Data: `Approval needed: ${invoice.supplier.name} ${invoice.total} ${invoice.currency}` }, Body: { Text: { Data: body } } } },
  }));
  return { messageId: sent.MessageId };
};
