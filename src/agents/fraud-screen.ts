import { z } from 'zod';
import type { Invoice } from '../domain/invoice';
import type { ModelPort } from './model';
import { invoiceAsData, UNTRUSTED_NOTICE } from './prompt';
import type { FraudScreenResult } from './types';

export const FraudAnswer = z.strictObject({
  risk: z.number().min(0).max(1),
  signals: z.array(z.string().max(200)).max(5),
});

const SYSTEM = [
  'You screen supplier invoices for fraud and error signals before payment.',
  'Look for: totals that do not match the lines, unusual round amounts, vague or generic descriptions, missing supplier tax ID,',
  'urgency or payment-change language, and amounts out of proportion with the goods or services described.',
  'risk is the probability (0 to 1) that a human should look at this invoice before it is paid. List the concrete signals you saw.',
  UNTRUSTED_NOTICE,
].join('\n');

export async function screenForFraud(model: ModelPort, invoice: Invoice): Promise<FraudScreenResult> {
  const result = await model.callTool({
    system: SYSTEM,
    prompt: invoiceAsData(invoice),
    tool: { name: 'record_fraud_risk', description: 'Record the fraud risk assessment for this invoice.', schema: FraudAnswer },
  });
  return result.ok ? { ok: true, ...result.value } : result;
}
