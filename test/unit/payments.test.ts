import { describe, expect, it } from 'vitest';
import { atExpression, paymentScheduleTime, scheduleName, supplierGroupId } from '../../src/domain/payments';

describe('payments', () => {
  const now = new Date('2026-12-13T12:00:00Z');

  it('schedules credit invoices on issue date + credit days', () => {
    expect(paymentScheduleTime('2026-12-10T00:00:00Z', 30, now).toISOString()).toBe('2027-01-09T00:00:00.000Z');
  });

  it('schedules already-due invoices one minute from now', () => {
    expect(paymentScheduleTime('2026-12-01T00:00:00Z', 0, now).toISOString()).toBe('2026-12-13T12:01:00.000Z');
  });

  it('formats Scheduler at() expressions without zone or milliseconds', () => {
    expect(atExpression(new Date('2027-01-09T00:00:00.000Z'))).toBe('at(2027-01-09T00:00:00)');
  });

  it('builds FIFO group IDs and schedule names that SQS and Scheduler accept', () => {
    expect(supplierGroupId(undefined, 'Ferretería El Clavo S.A.')).toBe('Ferreter-a-El-Clavo-S.A.');
    expect(supplierGroupId('3101234567', 'ignored')).toBe('3101234567');
    expect(scheduleName('5'.repeat(80))).toHaveLength(64);
  });
});
