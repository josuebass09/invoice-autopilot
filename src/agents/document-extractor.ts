import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Invoice } from '../domain/invoice';
import type { ModelPort } from './model';
import { UNTRUSTED_NOTICE } from './prompt';

export const ExtractedInvoice = z.strictObject({
  supplierName: z.string().max(200),
  supplierTaxId: z.string().max(20),
  issueDate: z.string().max(10),
  currency: z.enum(['CRC', 'USD']),
  total: z.number().min(0),
  totalTax: z.number().min(0),
});

const SYSTEM = [
  'You turn OCR output from a scanned supplier invoice into structured fields.',
  'Use an empty string for supplierTaxId when it is not printed, and an ISO date (YYYY-MM-DD) for issueDate.',
  UNTRUSTED_NOTICE,
].join('\n');

/** Content-derived ID: the same scan uploaded twice maps to the same invoice (idempotency). */
export const scannedInvoiceId = (document: Uint8Array): string => `DOC-${createHash('sha256').update(document).digest('hex').slice(0, 32)}`;

/**
 * Scanned documents can't be verified against a signed e-invoice, so the result is always `verified: false`,
 * which routes the invoice to a human approver whatever the agent extracted.
 */
export async function extractInvoice(model: ModelPort, ocrText: string, document: Uint8Array, documentKey: string): Promise<Invoice & { extractionError?: string }> {
  const result = await model.callTool({
    system: SYSTEM,
    prompt: `<document>\n${ocrText.slice(0, 20_000)}\n</document>`,
    tool: { name: 'record_invoice_fields', description: 'Record the fields read from the scanned invoice.', schema: ExtractedInvoice },
  });
  const fields = result.ok ? result.value : undefined;
  const issued = fields && !Number.isNaN(Date.parse(fields.issueDate)) ? new Date(fields.issueDate).toISOString() : new Date().toISOString();
  return {
    invoiceId: scannedInvoiceId(document),
    source: 'scanned-document',
    documentKey,
    supplier: { name: fields?.supplierName || 'unknown supplier', taxId: fields?.supplierTaxId || undefined },
    issuedAt: issued,
    currency: fields?.currency ?? 'CRC',
    total: fields?.total ?? 0,
    totalTax: fields?.totalTax ?? 0,
    creditDays: 0,
    lines: [],
    verified: false,
    ...(result.ok ? {} : { extractionError: result.error }),
  };
}
