import { describe, expect, it } from 'vitest';
import { decide } from '../../src/domain/decision';
import type { Invoice } from '../../src/domain/invoice';

const invoice = (over: Partial<Invoice> = {}): Invoice => ({
  invoiceId: 'X', source: 'hacienda-xml', documentKey: 'k', supplier: { name: 'S', taxId: '' }, issuedAt: '2026-12-01T00:00:00Z',
  currency: 'CRC', total: 250_000, totalTax: 0, creditDays: 0, lines: [], verified: true, ...over,
});
const gl = { ok: true as const, account: '5101-inventory-materials', confidence: 0.9, rationale: 'r' };
const lowRisk = { ok: true as const, risk: 0.1, signals: [] };

describe('decide', () => {
  it('auto-approves a verified invoice under the threshold with low fraud risk', () => {
    expect(decide(invoice(), gl, lowRisk)).toEqual({ route: 'AUTO_APPROVE', reasons: [], glAccount: '5101-inventory-materials', glReviewRequired: false });
  });

  it('sends invoices above the per-currency threshold to a human', () => {
    expect(decide(invoice({ total: 1_500_000 }), gl, lowRisk).route).toBe('HUMAN_APPROVAL');
    expect(decide(invoice({ currency: 'USD', total: 1_500 }), gl, lowRisk).route).toBe('AUTO_APPROVE');
    expect(decide(invoice({ currency: 'USD', total: 2_500 }), gl, lowRisk).reasons[0]).toMatch(/2000 USD approval threshold/);
  });

  it('sends high fraud risk to a human and keeps the signals as reasons', () => {
    const d = decide(invoice(), gl, { ok: true, risk: 0.85, signals: ['bank account changed'] });
    expect(d.route).toBe('HUMAN_APPROVAL');
    expect(d.reasons).toEqual(['fraud risk 0.85 (bank account changed)']);
  });

  it('fails safe to a human when the fraud screen is unavailable', () => {
    expect(decide(invoice(), gl, { ok: false, error: 'model did not call the tool' }).route).toBe('HUMAN_APPROVAL');
  });

  it('always needs a human for unverified (scanned) invoices', () => {
    expect(decide(invoice({ verified: false, total: 10 }), gl, lowRisk).route).toBe('HUMAN_APPROVAL');
  });

  it('flags low-confidence or failed GL classification for accounting review without blocking payment', () => {
    expect(decide(invoice(), { ...gl, confidence: 0.3 }, lowRisk)).toMatchObject({ route: 'AUTO_APPROVE', glReviewRequired: true });
    expect(decide(invoice(), { ok: false, error: 'x' }, lowRisk)).toMatchObject({ route: 'AUTO_APPROVE', glAccount: null, glReviewRequired: true });
  });
});
