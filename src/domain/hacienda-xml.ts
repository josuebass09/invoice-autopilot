import { XMLParser } from 'fast-xml-parser';
import type { Currency, Invoice } from './invoice';

export class InvalidInvoiceError extends Error {
  readonly name = 'InvalidInvoiceError';
}

const parser = new XMLParser({ ignoreAttributes: true, removeNSPrefix: true, parseTagValue: false, isArray: (name) => name === 'LineaDetalle' });

/** Loose view of the parsed XML tree: every element is optional. */
interface XmlNode { [element: string]: XmlNode | undefined }

const ROOTS = ['FacturaElectronica', 'TiqueteElectronico', 'NotaDebitoElectronica'] as const;
const SUPPORTED_CURRENCIES: Currency[] = ['CRC', 'USD'];

const toNumber = (value: unknown, field: string): number => {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) throw new InvalidInvoiceError(`${field} is not a number`);
  return n;
};

/**
 * Parses a Costa Rican electronic invoice (Ministerio de Hacienda, schema v4.4).
 * Only the fields the payables workflow needs are extracted; the signature is verified upstream by Hacienda.
 */
export function parseHaciendaInvoice(xml: string, documentKey: string): Invoice {
  const doc = parser.parse(xml) as XmlNode;
  const root = ROOTS.map((r) => doc[r]).find(Boolean);
  if (!root) throw new InvalidInvoiceError(`unsupported document type (expected one of ${ROOTS.join(', ')})`);

  const clave = String(root.Clave ?? '');
  if (!/^506\d{47}$/.test(clave)) throw new InvalidInvoiceError('Clave must be 50 digits starting with country code 506');

  const summary = root.ResumenFactura ?? {};
  const currency = String(summary.CodigoTipoMoneda?.CodigoMoneda ?? 'CRC') as Currency;
  if (!SUPPORTED_CURRENCIES.includes(currency)) throw new InvalidInvoiceError(`unsupported currency ${currency}`);

  const total = toNumber(summary.TotalComprobante, 'TotalComprobante');
  if (total <= 0) throw new InvalidInvoiceError('TotalComprobante must be greater than zero');

  const lineNodes = (root.DetalleServicio?.LineaDetalle ?? []) as unknown as XmlNode[];
  const lines = lineNodes.map((line) => ({
    description: String(line.Detalle ?? ''),
    amount: toNumber(line.MontoTotalLinea, 'MontoTotalLinea'),
  }));

  return {
    invoiceId: clave,
    source: 'hacienda-xml',
    documentKey,
    supplier: { name: String(root.Emisor?.Nombre ?? '').trim(), taxId: root.Emisor?.Identificacion?.Numero ? String(root.Emisor.Identificacion.Numero) : undefined },
    issuedAt: new Date(String(root.FechaEmision)).toISOString(),
    currency,
    total,
    totalTax: toNumber(summary.TotalImpuesto, 'TotalImpuesto'),
    // CondicionVenta 02 = credit sale; PlazoCredito is the number of days granted.
    creditDays: String(root.CondicionVenta ?? '01') === '02' ? toNumber(root.PlazoCredito, 'PlazoCredito') : 0,
    lines,
    verified: true,
  };
}
