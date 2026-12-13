const DAY_MS = 24 * 60 * 60 * 1000;
/** EventBridge Scheduler one-time schedules must be in the future; keep a small safety margin. */
const MIN_LEAD_MS = 60 * 1000;

/** Due date = issue date + supplier credit days. Already-due invoices are scheduled as soon as possible. */
export function paymentScheduleTime(issuedAt: string, creditDays: number, now: Date = new Date()): Date {
  const due = new Date(new Date(issuedAt).getTime() + creditDays * DAY_MS);
  const earliest = new Date(now.getTime() + MIN_LEAD_MS);
  return due > earliest ? due : earliest;
}

/** Scheduler `at()` expressions take a UTC timestamp without zone or milliseconds. */
export const atExpression = (when: Date): string => `at(${when.toISOString().slice(0, 19)})`;

/** SQS FIFO MessageGroupId: alphanumerics and punctuation only, max 128 chars. One group per supplier keeps payments ordered. */
export const supplierGroupId = (supplierTaxId: string | undefined, supplierName: string): string =>
  (supplierTaxId || supplierName || 'unknown-supplier').replace(/[^A-Za-z0-9\-_.]/g, '-').slice(0, 128);

/** Schedule names allow [0-9a-zA-Z-_.] up to 64 chars. */
export const scheduleName = (invoiceId: string): string => `pay-${invoiceId}`.replace(/[^0-9A-Za-z\-_.]/g, '-').slice(0, 64);
