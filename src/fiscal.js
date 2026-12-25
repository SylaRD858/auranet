// Parte fiscal de cada empresa (República Dominicana): NCF en las facturas, impuestos y formatos para la DGII
// (606 compras, 607 ventas, 608 anulados) y el resumen para el IT-1. Viene apagada: cada empresa la enciende con su RNC.
const { db, config } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS fiscal_secuencias (id INTEGER PRIMARY KEY, tipo TEXT NOT NULL, desde INTEGER NOT NULL, hasta INTEGER NOT NULL,
  siguiente INTEGER NOT NULL, vence TEXT, activa INTEGER NOT NULL DEFAULT 1, creada TEXT NOT NULL DEFAULT (datetime('now','localtime')), nota TEXT);
`);
const colsFac = () => db.prepare('PRAGMA table_info(facturas)').all().map((c) => c.name);
function asegurarColumnas() {
  const cf = colsFac();
  for (const [c, t] of [['ncf', 'TEXT'], ['ncf_tipo', 'TEXT'], ['ncf_vence', 'TEXT'], ['f_base', 'REAL'], ['f_itbis', 'REAL'], ['f_isc', 'REAL'], ['f_otros', 'REAL'], ['f_anulacion', 'TEXT']])
    if (!cf.includes(c)) db.exec(`ALTER TABLE facturas ADD COLUMN ${c} ${t}`);
  const cc = db.prepare('PRAGMA table_info(clientes)').all().map((c) => c.name);
  if (!cc.includes('ncf_tipo')) db.exec("ALTER TABLE clientes ADD COLUMN ncf_tipo TEXT NOT NULL DEFAULT 'auto'");
  const ci = db.prepare('PRAGMA table_info(inv_compras)').all().map((c) => c.name);
  for (const [c, t] of [['f_tipo', 'TEXT'], ['f_forma', 'TEXT'], ['f_servicios', 'REAL'], ['f_bienes', 'REAL'], ['f_itbis_ret', 'REAL'], ['f_isr_tipo', 'TEXT'],
    ['f_isr_ret', 'REAL'], ['f_fecha_pago', 'TEXT'], ['f_ncf_mod', 'TEXT'], ['f_excluir', 'INTEGER']])
    if (ci.length && !ci.includes(c)) db.exec(`ALTER TABLE inv_compras ADD COLUMN ${c} ${t}`);
}
try { asegurarColumnas(); } catch { /* las tablas aún no existen: se crean con la primera empresa */ }

const TIPOS_NCF = {
  B01: 'Factura de Crédito Fiscal', B02: 'Factura de Consumo', B14: 'Factura de Regímenes Especiales', B15: 'Comprobante Gubernamental',
  B04: 'Nota de Crédito', B03: 'Nota de Débito',
};
const TIPOS_CLIENTE = { auto: 'Automático (B01 si tiene RNC; si no, B02)', B01: 'Siempre Crédito Fiscal (B01)', B02: 'Siempre Consumo (B02)', B14: 'Regímenes Especiales (B14)', B15: 'Gubernamental (B15)' };
// Formato 606
const TIPOS_COMPRA = { '01': 'Gastos de personal', '02': 'Gastos por trabajos, suministros y servicios', '03': 'Arrendamientos', '04': 'Gastos de activos fijos',
  '05': 'Gastos de representación', '06': 'Otras deducciones admitidas', '07': 'Gastos financieros', '08': 'Gastos extraordinarios',
  '09': 'Compras y gastos que forman parte del costo de venta', '10': 'Adquisiciones de activos', '11': 'Gastos de seguros' };
const FORMAS_PAGO = { '01': 'Efectivo', '02': 'Cheque / transferencia / depósito', '03': 'Tarjeta de crédito o débito', '04': 'Compra a crédito', '05': 'Permuta', '06': 'Nota de crédito', '07': 'Mixto' };
const RET_ISR = { '': '—', '01': 'Alquileres', '02': 'Honorarios por servicios', '03': 'Otras rentas', '04': 'Otras rentas (presuntas)', '05': 'Intereses a personas jurídicas',
  '06': 'Intereses a personas físicas', '07': 'Proveedores del Estado', '08': 'Juegos telefónicos' };
// Formato 607
const TIPOS_INGRESO = { '01': 'Ingresos por operaciones (no financieros)', '02': 'Ingresos financieros', '03': 'Ingresos extraordinarios', '04': 'Ingresos por arrendamientos',
  '05': 'Ingresos por venta de activo depreciable', '06': 'Otros ingresos' };
// Formato 608
const TIPOS_ANULACION = { '01': 'Deterioro de factura preimpresa', '02': 'Errores de impresión (factura preimpresa)', '03': 'Impresión defectuosa', '04': 'Corrección de la información',
  '05': 'Cambio de productos', '06': 'Devolución de productos', '07': 'Omisión de productos', '08': 'Errores en secuencia de NCF', '09': 'Por cese de operaciones', '10': 'Pérdida o hurto de talonarios' };

const solo = (s) => String(s || '').replace(/\D/g, '');
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const pct = (v, d) => { if (v == null || String(v).trim() === '') return d; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) && n >= 0 && n <= 100 ? n : d; };

function ajustes() {
  const c = config();
  return {
    activo: c.fiscal_activo === '1',
    rnc: solo(c.fiscal_rnc || c.fac_rnc),
    itbis: pct(c.fiscal_itbis_pct, 18),
    isc: pct(c.fiscal_isc_pct, 0),
    otros: pct(c.fiscal_otros_pct, 0),
    conImpuestos: c.fiscal_precios_con_itbis !== '0',
    tipoIngreso: TIPOS_INGRESO[c.fiscal_tipo_ingreso] ? c.fiscal_tipo_ingreso : '01',
    aviso: Math.max(1, parseInt(c.fiscal_aviso_quedan, 10) || 50),
  };
}
const activo = () => ajustes().activo;

// Tipo de documento del comprador para los formatos: 1 = RNC (9 dígitos), 2 = cédula (11), 3 = pasaporte u otro
function tipoId(doc) {
  const d = solo(doc);
  return d.length === 9 ? '1' : d.length === 11 ? '2' : doc && String(doc).trim() ? '3' : '';
}
const ncfValido = (n) => /^[BE]\d{10}$/.test(n || '') || /^E\d{12}$/.test(n || '');
const formatoNcf = (tipo, n) => `${tipo}${String(n).padStart(8, '0')}`;

// Qué comprobante le toca a un cliente
function tipoParaCliente(c) {
  const t = c && c.ncf_tipo && c.ncf_tipo !== 'auto' ? c.ncf_tipo : null;
  if (t && TIPOS_NCF[t]) return t;
  return solo(c && c.cedula).length === 9 ? 'B01' : 'B02';
}

// ---------- Secuencias (rangos autorizados por la DGII) ----------
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
function secuencias() {
  return db.prepare('SELECT * FROM fiscal_secuencias ORDER BY tipo, activa DESC, desde').all().map((s) => ({
    ...s, nombre: TIPOS_NCF[s.tipo] || s.tipo, quedan: Math.max(0, s.hasta - s.siguiente + 1),
    vencida: !!(s.vence && s.vence < hoy()), proximo: s.siguiente <= s.hasta ? formatoNcf(s.tipo, s.siguiente) : null,
  }));
}
function agregarSecuencia({ tipo, desde, hasta, vence, nota }) {
  if (!TIPOS_NCF[tipo]) throw new Error('Tipo de comprobante no válido');
  const a = parseInt(solo(desde), 10), b = parseInt(solo(hasta), 10);
  if (!(a >= 1 && b >= a && b <= 99999999)) throw new Error('Revisa el rango: "desde" y "hasta" son los números autorizados (hasta 8 cifras)');
  if (vence && !/^\d{4}-\d{2}-\d{2}$/.test(vence)) throw new Error('Fecha de vencimiento no válida');
  const choca = db.prepare('SELECT 1 FROM fiscal_secuencias WHERE tipo = ? AND NOT (hasta < ? OR desde > ?)').get(tipo, a, b);
  if (choca) throw new Error('Ese rango se cruza con otro que ya está puesto');
  // No repetir NCF que ya salieron
  const usado = db.prepare("SELECT MAX(CAST(substr(ncf, 4) AS INTEGER)) m FROM facturas WHERE ncf_tipo = ?").get(tipo);
  const inicio = Math.max(a, usado && usado.m ? Math.min(b + 1, usado.m + 1) : a);
  db.prepare('INSERT INTO fiscal_secuencias (tipo, desde, hasta, siguiente, vence, nota) VALUES (?, ?, ?, ?, ?, ?)')
    .run(tipo, a, b, inicio, vence || null, String(nota || '').slice(0, 100) || null);
}
function apagarSecuencia(id) { db.prepare('UPDATE fiscal_secuencias SET activa = 0 WHERE id = ?').run(Number(id)); }

// Toma el próximo NCF de ese tipo (dentro de la transacción de quien llama). Devuelve null si no hay rango disponible.
function tomarNcf(tipo) {
  const s = db.prepare(`SELECT * FROM fiscal_secuencias WHERE tipo = ? AND activa = 1 AND siguiente <= hasta AND (vence IS NULL OR vence >= ?)
    ORDER BY desde LIMIT 1`).get(tipo, hoy());
  if (!s) return null;
  db.prepare('UPDATE fiscal_secuencias SET siguiente = siguiente + 1 WHERE id = ?').run(s.id);
  return { ncf: formatoNcf(tipo, s.siguiente), vence: s.vence };
}

// Impuestos de una factura: si tiene línea de ITBIS (otros servicios) se usa esa; si no, según los ajustes
function desglose(f) {
  const a = ajustes();
  const lin = db.prepare("SELECT COALESCE(SUM(monto), 0) t, COUNT(*) n FROM factura_lineas WHERE factura_id = ? AND tipo = 'itbis'").get(f.id);
  const total = r2(f.monto);
  if (lin.n) return { base: r2(total - lin.t), itbis: r2(lin.t), isc: 0, otros: 0 };
  const tasa = (a.itbis + a.isc + a.otros) / 100;
  const base = a.conImpuestos ? r2(total / (1 + tasa)) : total;
  const isc = r2(base * a.isc / 100), otros = r2(base * a.otros / 100);
  // Con precios que ya incluyen impuestos, el ITBIS se lleva los centavos de redondeo para que todo sume el total
  const itbis = a.conImpuestos ? r2(total - base - isc - otros) : r2(base * a.itbis / 100);
  return { base, itbis, isc, otros };
}

// Le pone NCF a una factura recién hecha (si la parte fiscal está encendida). Si se acabó el rango, queda sin NCF y avisa en Fiscal.
function asignar(facturaId) {
  if (!activo()) return null;
  asegurarColumnas();
  const f = db.prepare('SELECT f.*, c.cedula, c.ncf_tipo cli_tipo FROM facturas f JOIN clientes c ON c.id = f.cliente_id WHERE f.id = ?').get(Number(facturaId));
  if (!f || f.ncf || f.estado === 'anulada' || !(f.monto > 0)) return null;
  const tipo = tipoParaCliente({ cedula: f.cedula, ncf_tipo: f.cli_tipo });
  const n = tomarNcf(tipo);
  const d = desglose(f);
  db.prepare('UPDATE facturas SET ncf = ?, ncf_tipo = ?, ncf_vence = ?, f_base = ?, f_itbis = ?, f_isc = ?, f_otros = ? WHERE id = ?')
    .run(n ? n.ncf : null, tipo, n ? n.vence : null, d.base, d.itbis, d.isc, d.otros, f.id);
  return n ? n.ncf : null;
}
// Facturas de la empresa que quedaron sin NCF (rango agotado o vencido) desde que se encendió
function sinNcf(limite = 200) {
  asegurarColumnas();
  return db.prepare(`SELECT f.id, f.numero, f.emision, f.monto, f.ncf_tipo, c.nombre, c.codigo FROM facturas f JOIN clientes c ON c.id = f.cliente_id
    WHERE f.ncf IS NULL AND f.ncf_tipo IS NOT NULL AND f.estado != 'anulada' ORDER BY f.emision LIMIT ?`).all(limite);
}
function asignarFaltantes() {
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const f of sinNcf(5000)) {
      const x = tomarNcf(f.ncf_tipo);
      if (!x) continue;
      db.prepare('UPDATE facturas SET ncf = ?, ncf_vence = ? WHERE id = ?').run(x.ncf, x.vence, f.id);
      n++;
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return n;
}

// Avisos: rangos que se acaban o vencen pronto, tipos sin rango, facturas sin NCF
function avisos() {
  if (!activo()) return [];
  const out = [], a = ajustes(), s = secuencias().filter((x) => x.activa);
  if (!a.rnc) out.push({ grave: true, texto: 'Falta el RNC de la empresa.' });
  for (const t of ['B01', 'B02']) {
    const vivas = s.filter((x) => x.tipo === t && !x.vencida && x.quedan > 0);
    if (!vivas.length) out.push({ grave: true, texto: `No hay rango disponible de ${t} (${TIPOS_NCF[t]}). Las facturas que lo necesiten saldrán sin NCF.` });
    else {
      const quedan = vivas.reduce((m, x) => m + x.quedan, 0);
      if (quedan <= a.aviso) out.push({ texto: `Quedan ${quedan} NCF de ${t}. Pide un rango nuevo en la Oficina Virtual de la DGII.` });
      const pronto = vivas.filter((x) => x.vence && x.vence <= new Date(Date.now() + 30 * 86400000).toLocaleDateString('en-CA')).map((x) => x.vence).sort()[0];
      if (pronto) out.push({ texto: `El rango de ${t} vence el ${pronto.split('-').reverse().join('/')}.` });
    }
  }
  const sin = sinNcf(1000).length;
  if (sin) out.push({ grave: true, texto: `${sin} factura(s) sin NCF. Pon un rango nuevo y toca "Ponerles NCF".` });
  return out;
}

// ---------- Formatos de envío de datos ----------
const ymd = (f) => String(f || '').slice(0, 10).replace(/-/g, '');
const m2 = (n) => (n ? r2(n).toFixed(2) : '');
const rangoMes = (mes) => { const [y, m] = mes.split('-').map(Number); const fin = new Date(y, m, 1); return { desde: `${mes}-01`, hasta: `${fin.getFullYear()}-${String(fin.getMonth() + 1).padStart(2, '0')}-01` }; };

// 607: ventas con NCF del mes (no anuladas). Las formas de cobro salen de los pagos aplicados a cada factura.
function ventas(mes) {
  asegurarColumnas();
  const { desde, hasta } = rangoMes(mes);
  const filas = db.prepare(`SELECT f.*, c.nombre, c.codigo, c.cedula FROM facturas f JOIN clientes c ON c.id = f.cliente_id
    WHERE f.ncf IS NOT NULL AND f.estado != 'anulada' AND f.emision >= ? AND f.emision < ? ORDER BY f.ncf`).all(desde, hasta);
  let porFactura = new Map();
  try {
    db.prepare(`SELECT pa.factura_id, p.metodo, SUM(pa.monto) t FROM pago_factura pa JOIN pagos p ON p.id = pa.pago_id AND p.anulado = 0
      WHERE pa.factura_id IN (${filas.map((f) => f.id).join(',') || 0}) GROUP BY pa.factura_id, p.metodo`).all()
      .forEach((x) => { const m = porFactura.get(x.factura_id) || {}; m[x.metodo || 'efectivo'] = (m[x.metodo || 'efectivo'] || 0) + x.t; porFactura.set(x.factura_id, m); });
  } catch { porFactura = new Map(); }
  return filas.map((f) => {
    const d = f.f_base != null ? { base: f.f_base, itbis: f.f_itbis || 0, isc: f.f_isc || 0, otros: f.f_otros || 0 } : desglose(f);
    const total = r2(d.base + d.itbis + d.isc + d.otros);
    const pagos = porFactura.get(f.id) || {};
    const forma = { efectivo: 0, banco: 0, tarjeta: 0, credito: 0 };
    for (const [m, v] of Object.entries(pagos)) {
      const k = /tarjeta/i.test(m) ? 'tarjeta' : /transfer|deposit|cheque|banco/i.test(m) ? 'banco' : 'efectivo';
      forma[k] += v;
    }
    const cobrado = forma.efectivo + forma.banco + forma.tarjeta;
    forma.credito = Math.max(0, r2(total - cobrado));
    if (cobrado > total) { const k = Object.keys(forma).find((x) => forma[x] >= cobrado - total) || 'efectivo'; forma[k] = r2(forma[k] - (cobrado - total)); }
    // Solo un RNC (9) o cédula (11) válidos; un número incompleto no se manda
    const doc0 = solo(f.cedula), doc = doc0.length === 9 || doc0.length === 11 ? doc0 : '';
    return { ...f, ...d, total, doc, tipoId: doc ? tipoId(doc) : '', forma, avisos: [
      f.ncf_tipo === 'B01' && !doc ? 'B01 sin RNC/cédula del cliente' : null,
      !ncfValido(f.ncf) ? 'NCF con formato raro' : null].filter(Boolean) };
  });
}
function txt607(mes) {
  const a = ajustes(), v = ventas(mes), per = mes.replace('-', '');
  const L = [`607|${a.rnc}|${per}|${v.length}`];
  for (const f of v) {
    // Las facturas de consumo (B02) sin documento del comprador van igual, con el documento vacío
    L.push([f.doc, f.doc ? f.tipoId : '', f.ncf, '', a.tipoIngreso, ymd(f.emision), '', m2(f.base), m2(f.itbis), '', '', '', '', m2(f.isc), m2(f.otros), '',
      m2(f.forma.efectivo), m2(f.forma.banco), m2(f.forma.tarjeta), m2(f.forma.credito), '', '', ''].join('|'));
  }
  return L.join('\r\n');
}

// 608: comprobantes anulados del mes
function anulados(mes) {
  asegurarColumnas();
  const { desde, hasta } = rangoMes(mes);
  return db.prepare(`SELECT f.id, f.numero, f.ncf, f.emision, f.monto, f.f_anulacion, c.nombre, c.codigo FROM facturas f JOIN clientes c ON c.id = f.cliente_id
    WHERE f.ncf IS NOT NULL AND f.estado = 'anulada' AND f.emision >= ? AND f.emision < ? ORDER BY f.ncf`).all(desde, hasta)
    .map((f) => ({ ...f, tipo: TIPOS_ANULACION[f.f_anulacion] ? f.f_anulacion : '04' }));
}
function txt608(mes) {
  const a = ajustes(), v = anulados(mes);
  return [`608|${a.rnc}|${mes.replace('-', '')}|${v.length}`].concat(v.map((f) => [f.ncf, ymd(f.emision), f.tipo].join('|'))).join('\r\n');
}

// 606: compras y gastos del mes con NCF del proveedor
function tipoCompraDefecto(x) {
  return { materiales: '09', herramientas: '04', combustible: '02', transporte: '02', comida: '05', pago: '02', fijo: '02' }[x.categoria] || (x.tipo === 'compra' ? '09' : '02');
}
function compras(mes) {
  asegurarColumnas();
  const { desde, hasta } = rangoMes(mes);
  return db.prepare(`SELECT c.*, p.nombre proveedor, p.rnc prov_rnc FROM inv_compras c LEFT JOIN inv_proveedores p ON p.id = c.proveedor_id
    WHERE c.fecha >= ? AND c.fecha < ? AND COALESCE(c.ncf, '') != '' ORDER BY c.fecha, c.id`).all(desde, hasta).map((x) => {
    const total = r2(x.total), itbis = r2(x.itbis || 0), sub = x.subtotal != null ? r2(x.subtotal) : r2(total - itbis);
    const tipo = TIPOS_COMPRA[x.f_tipo] ? x.f_tipo : tipoCompraDefecto(x);
    const servicios = x.f_servicios != null ? r2(x.f_servicios) : (['02', '03', '05', '07', '11'].includes(tipo) ? sub : 0);
    const bienes = x.f_bienes != null ? r2(x.f_bienes) : r2(sub - servicios);
    const doc = solo(x.rnc || x.prov_rnc), ncf = String(x.ncf || '').trim().toUpperCase();
    return { ...x, doc, tipoId: doc.length === 9 ? '1' : doc.length === 11 ? '2' : '', ncf, tipoCompra: tipo, servicios, bienes, montoTotal: r2(servicios + bienes), itbis,
      forma: FORMAS_PAGO[x.f_forma] ? x.f_forma : '01', excluir: !!x.f_excluir,
      avisos: [!doc ? 'Falta el RNC o cédula del proveedor' : doc.length !== 9 && doc.length !== 11 ? 'RNC/cédula con largo raro' : null,
        !ncfValido(ncf) ? 'NCF con formato raro' : null].filter(Boolean) };
  });
}
function txt606(mes) {
  const a = ajustes(), v = compras(mes).filter((x) => !x.excluir && !x.avisos.length);
  const L = [`606|${a.rnc}|${mes.replace('-', '')}|${v.length}`];
  for (const x of v) {
    const conPago = x.f_itbis_ret || x.f_isr_ret;
    L.push([x.doc, x.tipoId, x.tipoCompra, x.ncf, x.f_ncf_mod || '', ymd(x.fecha), conPago ? ymd(x.f_fecha_pago || x.fecha) : '',
      m2(x.servicios), m2(x.bienes), m2(x.montoTotal), m2(x.itbis), m2(x.f_itbis_ret), '', '', m2(x.itbis), '',
      x.f_isr_ret ? (x.f_isr_tipo || '') : '', m2(x.f_isr_ret), '', '', '', '', x.forma].join('|'));
  }
  return L.join('\r\n');
}
function guardarCompra(id, d) {
  asegurarColumnas();
  const n = (v) => { const k = Number(String(v ?? '').replace(/,/g, '')); return v === '' || v == null || !Number.isFinite(k) ? null : r2(k); };
  db.prepare(`UPDATE inv_compras SET rnc = ?, ncf = ?, f_tipo = ?, f_forma = ?, f_servicios = ?, f_bienes = ?, itbis = ?, f_itbis_ret = ?, f_isr_tipo = ?, f_isr_ret = ?,
    f_fecha_pago = ?, f_excluir = ? WHERE id = ?`).run(solo(d.rnc) || null, String(d.ncf || '').trim().toUpperCase() || null,
    TIPOS_COMPRA[d.f_tipo] ? d.f_tipo : null, FORMAS_PAGO[d.f_forma] ? d.f_forma : null, n(d.f_servicios), n(d.f_bienes), n(d.itbis),
    n(d.f_itbis_ret), RET_ISR[d.f_isr_tipo] && d.f_isr_tipo ? d.f_isr_tipo : null, n(d.f_isr_ret),
    /^\d{4}-\d{2}-\d{2}$/.test(d.f_fecha_pago || '') ? d.f_fecha_pago : null, d.f_excluir ? 1 : 0, Number(id));
}

// Resumen del mes para llenar el IT-1 (ITBIS) y el IR-17 (retenciones a terceros)
function resumen(mes) {
  const v = ventas(mes), c = compras(mes).filter((x) => !x.excluir), an = anulados(mes);
  const suma = (l, k) => r2(l.reduce((s, x) => s + (Number(x[k]) || 0), 0));
  const itbisCobrado = suma(v, 'itbis'), itbisPagado = suma(c, 'itbis'), itbisRetenido = suma(c, 'f_itbis_ret');
  const consumo = v.filter((x) => x.ncf_tipo === 'B02');
  return {
    ventas: { n: v.length, base: suma(v, 'base'), itbis: itbisCobrado, isc: suma(v, 'isc'), otros: suma(v, 'otros'), total: suma(v, 'total'),
      consumo: { n: consumo.length, total: suma(consumo, 'total') } },
    compras: { n: c.length, servicios: suma(c, 'servicios'), bienes: suma(c, 'bienes'), itbis: itbisPagado, conAviso: c.filter((x) => x.avisos.length).length },
    anulados: an.length,
    it1: { itbisCobrado, itbisPagado, aPagar: r2(Math.max(0, itbisCobrado - itbisPagado)), aFavor: r2(Math.max(0, itbisPagado - itbisCobrado)) },
    ir17: { itbisRetenido, isrRetenido: suma(c, 'f_isr_ret'),
      porTipo: Object.entries(c.reduce((m, x) => { if (x.f_isr_ret) m[x.f_isr_tipo || '03'] = r2((m[x.f_isr_tipo || '03'] || 0) + x.f_isr_ret); return m; }, {}))
        .map(([t, monto]) => ({ tipo: t, nombre: RET_ISR[t] || t, monto })) },
  };
}

module.exports = {
  TIPOS_NCF, TIPOS_CLIENTE, TIPOS_COMPRA, FORMAS_PAGO, RET_ISR, TIPOS_INGRESO, TIPOS_ANULACION,
  ajustes, activo, tipoId, ncfValido, tipoParaCliente, secuencias, agregarSecuencia, apagarSecuencia, tomarNcf, desglose, asignar, sinNcf, asignarFaltantes, avisos,
  ventas, txt607, anulados, txt608, compras, txt606, guardarCompra, resumen, asegurarColumnas,
};
