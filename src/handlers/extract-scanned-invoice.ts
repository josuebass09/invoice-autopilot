import { GetObjectCommand } from '@aws-sdk/client-s3';
import { AnalyzeExpenseCommand, type ExpenseDocument } from '@aws-sdk/client-textract';
import { extractInvoice } from '../agents/document-extractor';
import { bedrockModel, s3, textract } from '../shared/aws';

/** Flattens Textract's expense fields into "TYPE: value" lines for the extraction agent. */
const ocrText = (docs: ExpenseDocument[] = []): string =>
  docs.flatMap((d) => [
    ...(d.SummaryFields ?? []).map((f) => `${f.Type?.Text ?? f.LabelDetection?.Text ?? 'FIELD'}: ${f.ValueDetection?.Text ?? ''}`),
    ...(d.LineItemGroups ?? []).flatMap((g) => (g.LineItems ?? []).map((li) => `LINE: ${(li.LineItemExpenseFields ?? []).map((f) => f.ValueDetection?.Text).join(' | ')}`)),
  ]).join('\n');

/** Step Functions task: scanned PDF/image -> Textract AnalyzeExpense -> extraction agent -> unverified invoice. */
export const handler = async ({ bucket, key }: { bucket: string; key: string }) => {
  const [object, expense] = await Promise.all([
    s3.send(new GetObjectCommand({ Bucket: bucket, Key: key })),
    textract.send(new AnalyzeExpenseCommand({ Document: { S3Object: { Bucket: bucket, Name: key } } })),
  ]);
  return extractInvoice(bedrockModel(), ocrText(expense.ExpenseDocuments), await object.Body!.transformToByteArray(), key);
};
