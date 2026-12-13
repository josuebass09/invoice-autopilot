import type { FraudScreenResult, GlClassification } from '../agents/types';
import { DEFAULT_POLICY, decide, type ApprovalPolicy } from '../domain/decision';
import type { Invoice } from '../domain/invoice';

const policy: ApprovalPolicy = process.env.APPROVAL_POLICY ? { ...DEFAULT_POLICY, ...JSON.parse(process.env.APPROVAL_POLICY) } : DEFAULT_POLICY;

/** Step Functions task: deterministic decision over the agents' proposals, shaped for direct DynamoDB updates. */
// async: Lambda ignores the return value of a non-async handler that does not use the callback.
export const handler = async ({ invoice, agents }: { invoice: Invoice; agents: { gl: GlClassification; fraud: FraudScreenResult } }) => {
  const decision = decide(invoice, agents.gl, agents.fraud, policy);
  return {
    ...decision,
    glAccount: decision.glAccount ?? '',
    reasonsText: decision.reasons.join('; ') || 'within policy',
    fraudRisk: agents.fraud.ok ? agents.fraud.risk : -1,
  };
};
