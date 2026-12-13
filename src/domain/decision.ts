import type { Invoice } from './invoice';
import type { FraudScreenResult, GlClassification } from '../agents/types';

export interface ApprovalPolicy {
  /** Invoices above these totals always need a human approver. */
  thresholds: Record<Invoice['currency'], number>;
  /** Fraud risk at or above this score needs a human approver. */
  maxAutoApproveRisk: number;
  /** GL classifications below this confidence are flagged for accounting review (they don't block payment). */
  minGlConfidence: number;
}

export const DEFAULT_POLICY: ApprovalPolicy = {
  thresholds: { CRC: 1_000_000, USD: 2_000 },
  maxAutoApproveRisk: 0.7,
  minGlConfidence: 0.6,
};

export interface Decision {
  route: 'AUTO_APPROVE' | 'HUMAN_APPROVAL';
  reasons: string[];
  glAccount: string | null;
  glReviewRequired: boolean;
}

/**
 * The agents propose; this function decides. Every path that lacks a trustworthy signal
 * fails safe to a human approver instead of auto-approving.
 */
export function decide(invoice: Invoice, gl: GlClassification, fraud: FraudScreenResult, policy: ApprovalPolicy = DEFAULT_POLICY): Decision {
  const reasons: string[] = [];

  if (!invoice.verified) reasons.push('invoice fields come from OCR and are not verified against a signed e-invoice');
  if (invoice.total > policy.thresholds[invoice.currency]) {
    reasons.push(`total ${invoice.total} ${invoice.currency} exceeds the ${policy.thresholds[invoice.currency]} ${invoice.currency} approval threshold`);
  }
  if (!fraud.ok) reasons.push(`fraud screen unavailable (${fraud.error})`);
  else if (fraud.risk >= policy.maxAutoApproveRisk) reasons.push(`fraud risk ${fraud.risk} (${fraud.signals.join('; ') || 'no signals given'})`);

  const glReviewRequired = !gl.ok || gl.confidence < policy.minGlConfidence;

  return {
    route: reasons.length ? 'HUMAN_APPROVAL' : 'AUTO_APPROVE',
    reasons,
    glAccount: gl.ok ? gl.account : null,
    glReviewRequired,
  };
}
