export type Currency = 'CRC' | 'USD';

/** Normalized supplier invoice, whatever its source (Hacienda XML or a scanned document). */
export interface Invoice {
  /** Hacienda "clave" (50 digits) for e-invoices, or a content-derived ID for scanned documents. */
  invoiceId: string;
  source: 'hacienda-xml' | 'scanned-document';
  documentKey: string;
  /** taxId is '' when the document doesn't show one. */
  supplier: { name: string; taxId: string };
  issuedAt: string;
  currency: Currency;
  total: number;
  totalTax: number;
  /** Days of credit granted by the supplier (0 = cash sale, due on issue). */
  creditDays: number;
  lines: { description: string; amount: number }[];
  /** False when fields come from OCR + an agent and could not be verified against a signed document. */
  verified: boolean;
}

export type InvoiceStatus = 'RECEIVED' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
