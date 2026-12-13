import { z } from 'zod';
import type { Invoice } from '../domain/invoice';
import { CHART_OF_ACCOUNTS, GL_ACCOUNTS } from './chart-of-accounts';
import type { ModelPort } from './model';
import { invoiceAsData, UNTRUSTED_NOTICE } from './prompt';
import type { GlClassification } from './types';

export const GlAnswer = z.strictObject({
  account: z.enum(GL_ACCOUNTS),
  confidence: z.number().min(0).max(1),
  rationale: z.string().max(500),
});

const SYSTEM = [
  'You are an accounts-payable assistant for a Costa Rican company. Map each supplier invoice to one expense account.',
  `Accounts:\n${Object.entries(CHART_OF_ACCOUNTS).map(([code, what]) => `- ${code}: ${what}`).join('\n')}`,
  'Use confidence below 0.6 when the lines are ambiguous or span several accounts.',
  UNTRUSTED_NOTICE,
].join('\n\n');

export async function classifyGlAccount(model: ModelPort, invoice: Invoice): Promise<GlClassification> {
  const result = await model.callTool({
    system: SYSTEM,
    prompt: invoiceAsData(invoice),
    tool: { name: 'record_gl_account', description: 'Record the expense account for this invoice.', schema: GlAnswer },
  });
  return result.ok ? { ok: true, ...result.value } : result;
}
