// Mensualidad de las empresas por usar AuraNet (lo que cada empresa le paga a la principal).
// Todo vive en la base principal. Precio por cliente activo; aviso cuando hay deuda y bloqueo
// del acceso de su equipo pasados los días de gracia. Sus clientes y routers no se tocan.
const { dbPrincipal, conEmpresa, db, empresas } = require('./db');

const cols = new Set(dbPrincipal.prepare('PRAGMA table_info(empresas)').all().map((c) => c.name));
for (const [c, def] of [
  ['cobro_activo', 'INTEGER NOT NULL DEFAULT 0'],
  ['cobro_precio', 'REAL NOT NULL DEFAULT 0'], // por cliente activo
  ['cobro_minimo', 'REAL NOT NULL DEFAULT 0'], // lo menos que paga al mes (0 = sin mínimo)
  ['cobro_dia', 'INTEGER NOT NULL DEFAULT 1'], // día del mes en que se le factura
  ['cobro_plazo', 'INTEGER NOT NULL DEFAULT 5'], // días para pagar después de facturada
  ['cobro_gracia', 'INTEGER NOT NULL DEFAULT 5'], // días después del vencimiento antes de bloquear
  ['cobro_desde', 'TEXT'], // primer mes que se cobra (AAAA-MM)
  ['cobro_prorroga', 'TEXT'],
  ['cobro_gratis_hasta', 'TEXT'], // de prueba: gratis hasta esta fecha (AAAA-MM-DD), luego se cobra // no se bloquea hasta esta fecha (AAAA-MM-DD)
]) if (!cols.has(c)) dbPrincipal.exec(`ALTER TABLE empresas ADD COLUMN ${c} ${def}`);

dbPrincipal.exec(`
CREATE TABLE IF NOT EXISTS empresa_facturas (
  id INTEGER PRIMARY KEY, empresa_id INTEGER NOT NULL, periodo TEXT NOT NULL, emitida TEXT NOT NULL, vence TEXT NOT NULL,
  clientes INTEGER NOT NULL DEFAULT 0, precio REAL NOT NULL DEFAULT 0, monto REAL NOT NULL, anulada INTEGER NOT NULL DEFAULT 0, nota TEXT,
  creada TEXT NOT NULL DEFAULT (datetime('now','localtime')));
CREATE UNIQUE INDEX IF NOT EXISTS empresa_facturas_periodo ON empresa_facturas(empresa_id, periodo) WHERE anulada = 0;
CREATE TABLE IF NOT EXISTS empresa_pagos (
  id INTEGER PRIMARY KEY, empresa_id INTEGER NOT NULL, fecha TEXT NOT NULL, monto REAL NOT NULL, metodo TEXT, referencia TEXT, nota TEXT,
  usuario_id INTEGER, anulado INTEGER NOT NULL DEFAULT 0, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')));
`);

const pad = (n) => String(n).padStart(2, '0');
const hoy = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const mesDe = (f) => f.slice(0, 7);
const sumarDias = (f, n) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() + Number(n || 0)); return hoy(d); };
const redondo = (n) => Math.round(Number(n || 0) * 100) / 100;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const nombreMes = (p) => `${MESES[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;

const empresa = (id) => dbPrincipal.prepare('SELECT * FROM empresas WHERE id = ?').get(Number(id));

// Clientes activos de la empresa ahora mismo
function activos(empresaId) {
  let n = 0;
  conEmpresa(empresaId, () => { n = db.prepare("SELECT COUNT(*) n FROM clientes WHERE estado = 'activo'").get().n; });
  return n;
}
const montoPara = (e, clientes) => redondo(Math.max(clientes * Number(e.cobro_precio || 0), Number(e.cobro_minimo || 0)));

function guardarAjustes(id, v) {
  const e = empresa(id);
  if (!e) throw new Error('Esa empresa no existe');
  const num = (x, def, min, max) => { const n = Number(String(x ?? '').replace(',', '.')); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
  // modo: gratis (nunca se cobra), prueba (gratis hasta una fecha y luego se cobra), cobro
  const modo = ['gratis', 'prueba', 'cobro'].includes(v.modo) ? v.modo : (v.cobro_activo ? 'cobro' : 'gratis');
  const activo = modo === 'gratis' ? 0 : 1;
  const gratisHasta = modo === 'prueba' ? (/^\d{4}-\d{2}-\d{2}$/.test(v.cobro_gratis_hasta || '') ? v.cobro_gratis_hasta : null) : null;
  if (modo === 'prueba' && !gratisHasta) throw new Error('Pon hasta qué fecha es gratis');
  const precio = num(v.cobro_precio, 0, 0, 1e6);
  if (activo && precio <= 0 && num(v.cobro_minimo, 0, 0, 1e7) <= 0) throw new Error('Pon el precio por cliente activo');
  const desde = /^\d{4}-\d{2}$/.test(v.cobro_desde || '') ? v.cobro_desde : (e.cobro_desde || mesDe(hoy()));
  dbPrincipal.prepare(`UPDATE empresas SET cobro_activo = ?, cobro_precio = ?, cobro_minimo = ?, cobro_dia = ?, cobro_plazo = ?, cobro_gracia = ?, cobro_desde = ?, cobro_gratis_hasta = ? WHERE id = ?`)
    .run(activo, precio, num(v.cobro_minimo, 0, 0, 1e7), Math.round(num(v.cobro_dia, 1, 1, 28)), Math.round(num(v.cobro_plazo, 5, 0, 60)), Math.round(num(v.cobro_gracia, 5, 0, 60)), desde, gratisHasta, e.id);
}

// Factura del mes (si ya tiene una de ese mes, no hace nada). periodo = AAAA-MM
function facturar(empresaId, periodo = mesDe(hoy()), { forzar = false } = {}) {
  const e = empresa(empresaId);
  if (!e) throw new Error('Esa empresa no existe');
  if (!forzar && (!e.cobro_activo || (e.cobro_desde && periodo < e.cobro_desde) || (e.cobro_gratis_hasta && hoy() <= e.cobro_gratis_hasta))) return null;
  if (dbPrincipal.prepare('SELECT 1 FROM empresa_facturas WHERE empresa_id = ? AND periodo = ? AND anulada = 0').get(e.id, periodo)) {
    if (forzar) throw new Error(`Ya tiene la factura de ${nombreMes(periodo)}. Si está mal, anúlala primero.`);
    return null;
  }
  const n = activos(e.id);
  const emitida = hoy();
  const r = dbPrincipal.prepare('INSERT INTO empresa_facturas (empresa_id, periodo, emitida, vence, clientes, precio, monto) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(e.id, periodo, emitida, sumarDias(emitida, e.cobro_plazo), n, Number(e.cobro_precio || 0), montoPara(e, n));
  return Number(r.lastInsertRowid);
}

// Revisa todas las empresas: si ya llegó su día de cobro este mes y no tiene factura, se le hace.
function revisar(ahora = new Date()) {
  const f = hoy(ahora), dia = ahora.getDate();
  for (const e of empresas()) {
    if (!e.cobro_activo || dia < (e.cobro_dia || 1)) continue;
    try { facturar(e.id, mesDe(f)); } catch (er) { console.error('Mensualidad', e.nombre, er.message); }
  }
}

// Estado de cuenta: los pagos se aplican a las facturas más viejas primero.
function cuenta(empresaId, f = hoy()) {
  const e = empresa(empresaId);
  if (!e) return null;
  const facturas = dbPrincipal.prepare('SELECT * FROM empresa_facturas WHERE empresa_id = ? ORDER BY periodo, id').all(e.id);
  const pagos = dbPrincipal.prepare('SELECT * FROM empresa_pagos WHERE empresa_id = ? ORDER BY fecha DESC, id DESC').all(e.id);
  let bolsa = redondo(pagos.filter((p) => !p.anulado).reduce((s, p) => s + p.monto, 0));
  for (const x of facturas) {
    if (x.anulada) { x.pagado = 0; x.estado = 'anulada'; continue; }
    x.pagado = redondo(Math.min(bolsa, x.monto)); bolsa = redondo(bolsa - x.pagado);
    x.resta = redondo(x.monto - x.pagado);
    x.estado = x.resta <= 0 ? 'pagada' : (x.vence < f ? 'vencida' : 'pendiente');
    x.nombre = nombreMes(x.periodo);
  }
  const abiertas = facturas.filter((x) => x.estado === 'pendiente' || x.estado === 'vencida');
  const debe = redondo(abiertas.reduce((s, x) => s + x.resta, 0));
  const vieja = abiertas[0] || null;
  const corte = vieja ? sumarDias(vieja.vence, e.cobro_gracia) : null; // desde este día queda bloqueada
  const prorroga = e.cobro_prorroga && e.cobro_prorroga >= f ? e.cobro_prorroga : null;
  const gratis = !e.cobro_activo || !!(e.cobro_gratis_hasta && f <= e.cobro_gratis_hasta);
  const suspendida = !!(vieja && f >= corte && !prorroga && !gratis);
  const tras = e.cobro_prorroga ? sumarDias(e.cobro_prorroga, 1) : null;
  const bloqueaEl = corte && tras && tras > corte ? tras : corte; // el día que de verdad se bloquea
  const n = activos(e.id);
  return {
    empresa: e, facturas: facturas.slice().reverse(), pagos, debe, saldoAFavor: bolsa, vieja, corte, bloqueaEl, prorroga, suspendida,
    gratis, modo: !e.cobro_activo ? 'gratis' : e.cobro_gratis_hasta ? 'prueba' : 'cobro',
    estado: gratis ? 'gratis' : suspendida ? 'suspendida' : vieja ? (vieja.estado === 'vencida' ? 'vencida' : 'pendiente') : 'al_dia',
    activosAhora: n, montoEstimado: montoPara(e, n),
  };
}

function registrarPago(empresaId, v, usuarioId) {
  const e = empresa(empresaId);
  if (!e) throw new Error('Esa empresa no existe');
  const monto = redondo(String(v.monto || '').replace(/,/g, ''));
  if (!(monto > 0)) throw new Error('Pon el monto que te pagaron');
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(v.fecha || '') ? v.fecha : hoy();
  dbPrincipal.prepare('INSERT INTO empresa_pagos (empresa_id, fecha, monto, metodo, referencia, nota, usuario_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(e.id, fecha, monto, String(v.metodo || '').slice(0, 40) || null, String(v.referencia || '').slice(0, 80) || null, String(v.nota || '').slice(0, 200) || null, usuarioId || null);
  return monto;
}
const anularPago = (empresaId, id) => dbPrincipal.prepare('UPDATE empresa_pagos SET anulado = 1 WHERE id = ? AND empresa_id = ?').run(Number(id), Number(empresaId)).changes;
const anularFactura = (empresaId, id) => dbPrincipal.prepare('UPDATE empresa_facturas SET anulada = 1 WHERE id = ? AND empresa_id = ?').run(Number(id), Number(empresaId)).changes;
function prorroga(empresaId, fecha) {
  const f = /^\d{4}-\d{2}-\d{2}$/.test(fecha || '') ? fecha : null;
  dbPrincipal.prepare('UPDATE empresas SET cobro_prorroga = ? WHERE id = ?').run(f, Number(empresaId));
  return f;
}

const instrucciones = () => (dbPrincipal.prepare("SELECT valor FROM config WHERE clave = 'saas_instrucciones'").get() || {}).valor || '';
const guardarInstrucciones = (t) => dbPrincipal.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('saas_instrucciones', ?)").run(String(t || '').slice(0, 1000));

module.exports = { instrucciones, guardarInstrucciones, guardarAjustes, facturar, revisar, cuenta, registrarPago, anularPago, anularFactura, prorroga, hoy, nombreMes, mesDe };
