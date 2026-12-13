import { randomInt } from 'node:crypto';

export interface FixtureInvoice {
  supplier?: string;
  supplierTaxId?: string;
  total: number;
  tax?: number;
  currency?: 'CRC' | 'USD';
  creditDays?: number;
  issuedAt?: string;
  lines?: { description: string; amount: number }[];
  clave?: string;
}

/** 50-digit Hacienda clave: country + date + issuer id + consecutive number + situation + security code. */
export function clave(issuerId = '003101234567', date = new Date()): string {
  const ddmmyy = `${String(date.getUTCDate()).padStart(2, '0')}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCFullYear()).slice(2)}`;
  const consecutive = `00100001010${String(randomInt(0, 1e9)).padStart(9, '0')}`;
  const security = String(randomInt(0, 1e8)).padStart(8, '0');
  return `506${ddmmyy}${issuerId}${consecutive}1${security}`;
}

/** Minimal FacturaElectronica v4.4 with the fields the workflow reads. */
export function facturaXml(f: FixtureInvoice): string {
  const lines = f.lines ?? [{ description: 'Materiales de construcción', amount: f.total - (f.tax ?? 0) }];
  return `<?xml version="1.0" encoding="utf-8"?>
<FacturaElectronica xmlns="https://cdn.comprobanteselectronicos.go.cr/xml-schemas/v4.4/facturaElectronica">
  <Clave>${f.clave ?? clave()}</Clave>
  <NumeroConsecutivo>00100001010000000001</NumeroConsecutivo>
  <FechaEmision>${f.issuedAt ?? new Date().toISOString()}</FechaEmision>
  <Emisor>
    <Nombre>${f.supplier ?? 'Ferretería El Clavo S.A.'}</Nombre>
    <Identificacion><Tipo>02</Tipo><Numero>${f.supplierTaxId ?? '3101234567'}</Numero></Identificacion>
  </Emisor>
  <CondicionVenta>${f.creditDays ? '02' : '01'}</CondicionVenta>
  ${f.creditDays ? `<PlazoCredito>${f.creditDays}</PlazoCredito>` : ''}
  <DetalleServicio>
    ${lines.map((l, i) => `<LineaDetalle><NumeroLinea>${i + 1}</NumeroLinea><Detalle>${l.description}</Detalle><MontoTotalLinea>${l.amount}</MontoTotalLinea></LineaDetalle>`).join('\n    ')}
  </DetalleServicio>
  <ResumenFactura>
    <CodigoTipoMoneda><CodigoMoneda>${f.currency ?? 'CRC'}</CodigoMoneda><TipoCambio>1</TipoCambio></CodigoTipoMoneda>
    <TotalImpuesto>${f.tax ?? 0}</TotalImpuesto>
    <TotalComprobante>${f.total}</TotalComprobante>
  </ResumenFactura>
</FacturaElectronica>`;
}
