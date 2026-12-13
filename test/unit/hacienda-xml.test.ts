import { describe, expect, it } from 'vitest';
import { InvalidInvoiceError, parseHaciendaInvoice } from '../../src/domain/hacienda-xml';
import { clave, facturaXml } from '../fixtures/hacienda';

describe('parseHaciendaInvoice', () => {
  it('extracts the fields the workflow needs from a v4.4 FacturaElectronica', () => {
    const id = clave();
    const invoice = parseHaciendaInvoice(
      facturaXml({ clave: id, total: 113_000, tax: 13_000, creditDays: 30, issuedAt: '2026-12-01T10:00:00-06:00', lines: [{ description: 'Cemento 50kg', amount: 100_000 }] }),
      'incoming/a.xml',
    );
    expect(invoice).toMatchObject({
      invoiceId: id,
      source: 'hacienda-xml',
      supplier: { name: 'Ferretería El Clavo S.A.', taxId: '3101234567' },
      issuedAt: '2026-12-01T16:00:00.000Z',
      currency: 'CRC',
      total: 113_000,
      totalTax: 13_000,
      creditDays: 30,
      lines: [{ description: 'Cemento 50kg', amount: 100_000 }],
      verified: true,
    });
  });

  it('treats cash sales (CondicionVenta 01) as due on issue', () => {
    expect(parseHaciendaInvoice(facturaXml({ total: 5_000 }), 'k').creditDays).toBe(0);
  });

  it.each([
    ['a clave that is not 50 digits', facturaXml({ total: 10, clave: '123' }), /Clave/],
    ['a zero total', facturaXml({ total: 0 }), /greater than zero/],
    ['an unsupported currency', facturaXml({ total: 10, currency: 'EUR' as 'USD' }), /currency/],
    ['another document type', '<Recibo><Clave>1</Clave></Recibo>', /unsupported document/],
  ])('rejects %s', (_label, xml, message) => {
    expect(() => parseHaciendaInvoice(xml, 'k')).toThrow(InvalidInvoiceError);
    expect(() => parseHaciendaInvoice(xml, 'k')).toThrow(message);
  });
});
