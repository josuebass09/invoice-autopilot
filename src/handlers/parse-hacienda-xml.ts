import { GetObjectCommand } from '@aws-sdk/client-s3';
import { parseHaciendaInvoice } from '../domain/hacienda-xml';
import { s3 } from '../shared/aws';

/** Step Functions task: S3 object (Hacienda XML) -> normalized invoice. Throws InvalidInvoiceError for the workflow to quarantine. */
export const handler = async ({ bucket, key }: { bucket: string; key: string }) => {
  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return parseHaciendaInvoice(await object.Body!.transformToString('utf-8'), key);
};
