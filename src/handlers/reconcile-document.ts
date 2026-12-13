import { GetObjectCommand } from '@aws-sdk/client-s3';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { scannedInvoiceId } from '../agents/document-extractor';
import { InvalidInvoiceError, parseHaciendaInvoice } from '../domain/hacienda-xml';
import { ddb, env, s3 } from '../shared/aws';

/** Month-end close, one Distributed Map child per uploaded document: was it processed, and where did it end up? */
export const handler = async ({ Key }: { Key: string }) => {
  const body = await (await s3.send(new GetObjectCommand({ Bucket: env('INBOX_BUCKET'), Key }))).Body!.transformToByteArray();
  let invoiceId: string;
  try {
    invoiceId = Key.endsWith('.xml') ? parseHaciendaInvoice(new TextDecoder().decode(body), Key).invoiceId : scannedInvoiceId(body);
  } catch (error) {
    if (error instanceof InvalidInvoiceError) return { key: Key, status: 'INVALID' };
    throw error;
  }
  const row = (await ddb.send(new GetCommand({ TableName: env('TABLE_NAME'), Key: { pk: `INVOICE#${invoiceId}`, sk: 'META' } }))).Item;
  return { key: Key, invoiceId, status: row?.status ?? 'MISSING' };
};
