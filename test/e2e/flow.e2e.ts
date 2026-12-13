/**
 * End-to-end test of the deployed stack. Runs against AWS Emulator (npm run emulator:up && npm run deploy:local)
 * or a real AWS account: it only talks to the AWS APIs and reads cdk.out/outputs.json.
 */
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DescribeExecutionCommand, ListExecutionsCommand, SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { AthenaClient, GetQueryExecutionCommand, GetQueryResultsCommand, StartQueryExecutionCommand } from '@aws-sdk/client-athena';
import { AdminCreateUserCommand, AdminInitiateAuthCommand, AdminSetUserPasswordCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { scannedInvoiceId } from '../../src/agents/document-extractor';
import { clave, facturaXml, scannedInvoicePng } from '../fixtures/hacienda';

const outputs = JSON.parse(readFileSync('cdk.out/outputs.json', 'utf8')).InvoiceAutopilot as Record<string, string>;
const s3 = new S3Client({});
const sfn = new SFNClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const athena = new AthenaClient({});
const cognito = new CognitoIdentityProviderClient({});

// On AWS Emulator, execute-api is served under the emulator endpoint instead of the public hostname.
const apiUrl = (() => {
  const url = outputs.ApprovalsApiUrl.replace(/\/$/, '');
  const m = url.match(/^https:\/\/([a-z0-9]+)\.execute-api\.[^/]+\/(.+)$/);
  return process.env.AWS_ENDPOINT_URL && m ? `${process.env.AWS_ENDPOINT_URL}/_aws/execute-api/${m[1]}/${m[2]}` : url;
})();

let failures = 0;
const check = (label: string, ok: boolean, detail = '') => {
  if (!ok) failures++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
};
const until = async <T>(fn: () => Promise<T | undefined>, timeoutMs: number, everyMs = 1000): Promise<T | undefined> => {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(everyMs)) {
    const value = await fn();
    if (value !== undefined) return value;
  }
  return undefined;
};

const run = Date.now().toString(36);
const upload = (name: string, body: string | Uint8Array, contentType = 'application/xml') =>
  s3.send(new PutObjectCommand({ Bucket: outputs.InboxBucket, Key: `incoming/${run}/${name}`, Body: body, ContentType: contentType }));
const invoiceRow = async (id: string) => (await ddb.send(new GetCommand({ TableName: outputs.TableName, Key: { pk: `INVOICE#${id}`, sk: 'META' } }))).Item;
const statusBecomes = (id: string, status: string, timeoutMs = 60_000) => until(async () => ((await invoiceRow(id))?.status === status ? status : undefined), timeoutMs);
async function executionFor(name: string, statuses = ['SUCCEEDED', 'FAILED', 'TIMED_OUT', 'ABORTED']) {
  return until(async () => {
    for (const statusFilter of ['RUNNING', 'SUCCEEDED', 'FAILED'] as const) {
      for (const e of (await sfn.send(new ListExecutionsCommand({ stateMachineArn: outputs.ProcessInvoiceArn, statusFilter, maxResults: 100 }))).executions ?? []) {
        const d = await sfn.send(new DescribeExecutionCommand({ executionArn: e.executionArn }));
        if (d.input?.includes(`incoming/${run}/${name}`) && statuses.includes(d.status!)) return d;
      }
    }
    return undefined;
  }, 90_000);
}
const approvalPending = (id: string) =>
  until(async () => (await ddb.send(new GetCommand({ TableName: outputs.TableName, Key: { pk: `INVOICE#${id}`, sk: 'APPROVAL' } }))).Item, 60_000);

async function approverToken(): Promise<string> {
  const email = `approver-${run}@example.com`;
  const password = 'Correct-Horse-9-Battery';
  await cognito.send(new AdminCreateUserCommand({ UserPoolId: outputs.UserPoolId, Username: email, MessageAction: 'SUPPRESS', UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }] }));
  await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: outputs.UserPoolId, Username: email, Password: password, Permanent: true }));
  const auth = await cognito.send(new AdminInitiateAuthCommand({ UserPoolId: outputs.UserPoolId, ClientId: outputs.UserPoolClientId, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH', AuthParameters: { USERNAME: email, PASSWORD: password } }));
  return auth.AuthenticationResult!.IdToken!;
}
const decideViaApi = (id: string, body: unknown, token?: string) =>
  fetch(`${apiUrl}/approvals/${id}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: token } : {}) }, body: JSON.stringify(body) });

async function main() {
  const token = await approverToken();

  console.log('1. Verified e-invoice under the threshold: auto-approved, then scheduled and paid');
  const small = clave();
  await upload('small.xml', facturaXml({ clave: small, total: 250_000, tax: 28_761 }));
  const e1 = await executionFor('small.xml');
  check('S3 upload started the workflow and it succeeded', e1?.status === 'SUCCEEDED', e1?.status);
  const r1 = await invoiceRow(small);
  check('policy auto-approved it', r1?.status === 'APPROVED' && r1?.approvedBy === 'policy:auto-approve', `${r1?.status} by ${r1?.approvedBy}`);
  check('both agents ran on Bedrock and the GL proposal was recorded', Boolean(r1?.glAccount) && r1?.fraudRisk >= 0, `gl=${r1?.glAccount} review=${r1?.glReviewRequired} risk=${r1?.fraudRisk}`);

  console.log('2. Same e-invoice uploaded again: ignored');
  await upload('small-again.xml', facturaXml({ clave: small, total: 250_000, tax: 28_761 }));
  const e2 = await executionFor('small-again.xml');
  check('duplicate detected by the conditional write', e2?.status === 'SUCCEEDED' && JSON.parse(e2.output ?? '{}').duplicate?.Error === 'DynamoDB.ConditionalCheckFailedException');

  console.log('3. Invoice above the threshold: human approval through the Cognito-protected API');
  const big = clave();
  await upload('big.xml', facturaXml({ clave: big, total: 2_500_000, tax: 287_610, creditDays: 0 }));
  check('workflow paused and asked a human (task token stored, email sent)', Boolean(await approvalPending(big)) && (await invoiceRow(big))?.status === 'PENDING_APPROVAL');
  check('reason recorded', String((await invoiceRow(big))?.decisionReasons).includes('approval threshold'), (await invoiceRow(big))?.decisionReasons);
  check('API rejects calls without a token', (await decideViaApi(big, { decision: 'approve' })).status === 401);
  check('API validates the body before invoking anything', (await decideViaApi(big, { decision: 'maybe' }, token)).status === 400);
  const approved = await decideViaApi(big, { decision: 'approve', comment: 'ok per PO 4471' }, token);
  check('approver approved it', approved.status === 200, `HTTP ${approved.status}`);
  const rBig = await until(async () => { const r = await invoiceRow(big); return r?.status === 'APPROVED' ? r : undefined; }, 60_000);
  check('workflow resumed and recorded the approver', String(rBig?.approvedBy).startsWith('approver-'), rBig?.approvedBy);

  console.log('4. Scanned invoice: Textract + extraction agent, always reviewed by a human; rejected');
  const scan = scannedInvoicePng(run);
  await upload('scan.png', scan, 'image/png');
  // Scanned invoices get a content-derived ID, so the test can compute it the same way the workflow does.
  const scanInvoice = scannedInvoiceId(scan);
  await approvalPending(scanInvoice);
  const rScan = await invoiceRow(scanInvoice);
  check('unverified scan routed to a human', rScan?.status === 'PENDING_APPROVAL' && String(rScan?.decisionReasons).includes('OCR'), rScan?.decisionReasons);
  const rejected = await decideViaApi(scanInvoice, { decision: 'reject', comment: 'not our supplier' }, token);
  check('approver rejected it', rejected.status === 200 && Boolean(await statusBecomes(scanInvoice, 'REJECTED')), `HTTP ${rejected.status}`);

  console.log('5. Invalid e-invoice: quarantined, not processed');
  await upload('broken.xml', facturaXml({ clave: '123', total: 10 }));
  const e5 = await executionFor('broken.xml');
  const quarantined = await until(async () => (await s3.send(new ListObjectsV2Command({ Bucket: outputs.InboxBucket, Prefix: `quarantine/incoming/${run}/broken.xml` }))).KeyCount || undefined, 30_000);
  check('copied to quarantine/ and the workflow ended cleanly', e5?.status === 'SUCCEEDED' && Boolean(quarantined));

  console.log('6. Outbox → EventBridge → Scheduler → SQS FIFO → payment Lambda');
  const paid = await Promise.all([small, big].map((id) => statusBecomes(id, 'PAID', 240_000)));
  check('both approved invoices were paid on their due date', paid.every(Boolean));
  check('payment reference recorded', String((await invoiceRow(small))?.paymentReference).startsWith('PAY-'));

  console.log('7. Analytics: EventBridge → Firehose → S3 → Glue → Athena');
  const ids = [small, big].map((id) => `'${id}'`).join(',');
  const rows = await until(async () => {
    const q = await athena.send(new StartQueryExecutionCommand({ WorkGroup: outputs.AthenaWorkgroup, QueryString: `SELECT count(*), sum(detail.total) FROM invoice_autopilot.approved_invoices WHERE detail.invoiceId IN (${ids})` }));
    const state = await until(async () => {
      const s = (await athena.send(new GetQueryExecutionCommand({ QueryExecutionId: q.QueryExecutionId }))).QueryExecution?.Status?.State;
      return s && !['QUEUED', 'RUNNING'].includes(s) ? s : undefined;
    }, 30_000);
    if (state !== 'SUCCEEDED') return undefined;
    const data = (await athena.send(new GetQueryResultsCommand({ QueryExecutionId: q.QueryExecutionId }))).ResultSet?.Rows?.[1]?.Data?.map((d) => d.VarCharValue);
    return data?.[0] === '2' ? data : undefined;
  }, 90_000, 5000);
  check('Athena sees both approved invoices', rows?.[0] === '2' && Number(rows?.[1]) === 2_750_000, JSON.stringify(rows));

  console.log('8. Month-end close: Distributed Map over every document, results written to S3');
  const close = await sfn.send(new StartExecutionCommand({ stateMachineArn: outputs.MonthEndCloseArn, input: '{}' }));
  const done = await until(async () => {
    const d = await sfn.send(new DescribeExecutionCommand({ executionArn: close.executionArn }));
    return d.status !== 'RUNNING' ? d : undefined;
  }, 120_000, 2000);
  const objects = (await s3.send(new ListObjectsV2Command({ Bucket: outputs.LakeBucket, Prefix: 'reconciliation/' }))).Contents ?? [];
  const resultFiles = objects.filter((o) => /SUCCEEDED_\d+\.json$/.test(o.Key!));
  const results: { key: string; status: string }[] = [];
  for (const f of resultFiles) {
    const body = JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket: outputs.LakeBucket, Key: f.Key }))).Body!.transformToString());
    for (const item of body) results.push(JSON.parse(item.Output));
  }
  // AWS Emulator doesn't write ResultWriter files yet; it returns the results as the execution output instead.
  if (!resultFiles.length && done?.output?.startsWith('[')) results.push(...JSON.parse(done.output));
  const mine = Object.fromEntries(results.filter((r) => r.key.includes(`/${run}/`)).map((r) => [r.key.split('/').pop(), r.status]));
  check('every document reconciled to its final status', done?.status === 'SUCCEEDED' && mine['small.xml'] === 'PAID' && mine['big.xml'] === 'PAID' && mine['scan.png'] === 'REJECTED' && mine['broken.xml'] === 'INVALID', `${done?.status} ${JSON.stringify(mine)}`);

  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
