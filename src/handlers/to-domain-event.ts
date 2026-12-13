import type { DynamoDBRecord } from 'aws-lambda';
import { unmarshall } from '@aws-sdk/util-dynamodb';

export interface InvoiceApproved {
  invoiceId: string;
  supplierName: string;
  supplierTaxId: string;
  total: number;
  currency: string;
  issuedAt: string;
  creditDays: number;
  glAccount: string;
  approvedBy: string;
}

/** EventBridge Pipes enrichment (transactional outbox): approved invoice row -> InvoiceApproved domain event. */
export const handler = async (records: DynamoDBRecord[]): Promise<InvoiceApproved[]> =>
  records.map((record) => {
    const row = unmarshall(record.dynamodb!.NewImage as Parameters<typeof unmarshall>[0]);
    return {
      invoiceId: row.invoiceId,
      supplierName: row.supplierName,
      supplierTaxId: row.supplierTaxId ?? '',
      total: Number(row.total),
      currency: row.currency,
      issuedAt: row.issuedAt,
      creditDays: Number(row.creditDays ?? 0),
      glAccount: row.glAccount ?? '',
      approvedBy: row.approvedBy ?? '',
    };
  });
