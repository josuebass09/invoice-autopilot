import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { DeleteCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { SendTaskFailureCommand, SendTaskSuccessCommand, TaskDoesNotExist, TaskTimedOut } from '@aws-sdk/client-sfn';
import { z } from 'zod';
import { ddb, env, sfn } from '../shared/aws';

const Body = z.strictObject({ decision: z.enum(['approve', 'reject']), comment: z.string().max(500).optional() });
const json = (statusCode: number, body: unknown): APIGatewayProxyResult => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** POST /approvals/{invoiceId} behind the Cognito authorizer: resumes the paused workflow. */
export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const invoiceId = event.pathParameters?.invoiceId;
  const parsed = Body.safeParse(JSON.parse(event.body || '{}'));
  if (!invoiceId || !parsed.success) return json(400, { message: 'expected {"decision":"approve"|"reject","comment"?}' });

  const approver = String(event.requestContext.authorizer?.claims?.email ?? 'unknown');
  const key = { pk: `INVOICE#${invoiceId}`, sk: 'APPROVAL' };
  const pending = (await ddb.send(new GetCommand({ TableName: env('TABLE_NAME'), Key: key }))).Item;
  if (!pending) return json(404, { message: 'no pending approval for this invoice' });

  try {
    if (parsed.data.decision === 'approve') {
      await sfn.send(new SendTaskSuccessCommand({ taskToken: pending.taskToken, output: JSON.stringify({ approvedBy: approver, comment: parsed.data.comment ?? '' }) }));
    } else {
      await sfn.send(new SendTaskFailureCommand({ taskToken: pending.taskToken, error: 'Rejected', cause: `${approver}: ${parsed.data.comment ?? 'no comment'}` }));
    }
  } catch (error) {
    if (!(error instanceof TaskTimedOut || error instanceof TaskDoesNotExist)) throw error; // transient: keep the token, let the caller retry
    await ddb.send(new DeleteCommand({ TableName: env('TABLE_NAME'), Key: key }));
    return json(410, { message: 'this approval request expired' });
  }
  // Task tokens are single-use.
  await ddb.send(new DeleteCommand({ TableName: env('TABLE_NAME'), Key: key }));
  return json(200, { invoiceId, decision: parsed.data.decision, approver });
};
