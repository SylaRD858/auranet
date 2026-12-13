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
  ['plan_id', 'INTEGER'], // plan del sistema asignado (aunque sea gratis, se ve cuál tiene)
  ['desc_tipo', 'TEXT'], // descuento u oferta: porciento | monto
  ['desc_valor', 'REAL'],
  ['desc_hasta', 'TEXT'], // hasta esta fecha (AAAA-MM-DD); vacío = siempre
  ['desc_nota', 'TEXT'], // ej.: Oferta de lanzamiento
  ['cobro_tipo', "TEXT NOT NULL DEFAULT 'cliente'"], // cliente: por cliente activo · fijo: monto cerrado al mes
  ['cobro_limite', 'INTEGER'], // clientes activos que cubre el plan (vacío = sin límite)
  ['limite_avisado', 'TEXT'], // último mes en que se avisó que pasó del límite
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

// Planes del sistema que se les venden a las empresas
dbPrincipal.exec(`CREATE TABLE IF NOT EXISTS saas_planes (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, precio REAL NOT NULL DEFAULT 0, minimo REAL NOT NULL DEFAULT 0,
  descripcion TEXT, activo INTEGER NOT NULL DEFAULT 1, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);
const colsP = new Set(dbPrincipal.prepare('PRAGMA table_info(saas_planes)').all().map((c) => c.name));
if (!colsP.has('tipo')) dbPrincipal.exec("ALTER TABLE saas_planes ADD COLUMN tipo TEXT NOT NULL DEFAULT 'cliente'");
if (!colsP.has('limite')) dbPrincipal.exec('ALTER TABLE saas_planes ADD COLUMN limite INTEGER');
const colsF = new Set(dbPrincipal.prepare('PRAGMA table_info(empresa_facturas)').all().map((c) => c.name));
for (const [c, def] of [['plan_nombre', 'TEXT'], ['base', 'REAL'], ['descuento', 'REAL'], ['descuento_nota', 'TEXT'], ['tipo', 'TEXT'], ['limite', 'INTEGER'], ['registrados', 'INTEGER'], ['meses', 'INTEGER NOT NULL DEFAULT 1'], ['hasta', 'TEXT']]) if (!colsF.has(c)) dbPrincipal.exec(`ALTER TABLE empresa_facturas ADD COLUMN ${c} ${def}`);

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
// Registrados: todos menos los retirados (activos + suspendidos)
function registrados(empresaId) {
  let n = 0;
  conEmpresa(empresaId, () => { n = db.prepare("SELECT COUNT(*) n FROM clientes WHERE estado != 'retirado'").get().n; });
  return n;
}
const sumarMeses = (p, k) => { const d = new Date(Number(p.slice(0, 4)), Number(p.slice(5, 7)) - 1 + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const DESC_ANUAL = () => { const v = Number((dbPrincipal.prepare("SELECT valor FROM config WHERE clave = 'saas_desc_anual'").get() || {}).valor); return Number.isFinite(v) && v >= 0 ? v : 15; };
// Fijo: el monto cerrado del plan, tenga los clientes que tenga (hasta su límite). Por cliente: clientes × precio, con su mínimo.
const montoBase = (e, clientes) => redondo(e.cobro_tipo === 'fijo' ? Number(e.cobro_precio || 0) : Math.max(clientes * Number(e.cobro_precio || 0), Number(e.cobro_minimo || 0)));
const excede = (e, n) => !!(e.cobro_limite && n > e.cobro_limite);
// Descuento u oferta vigente en esa fecha
const descActivo = (e, f = hoy()) => !!(e.desc_tipo && Number(e.desc_valor) > 0 && (!e.desc_hasta || f <= e.desc_hasta));
function descuentoDe(e, base, f = hoy()) {
  if (!descActivo(e, f)) return 0;
  return redondo(Math.min(base, e.desc_tipo === 'porciento' ? base * Math.min(100, Number(e.desc_valor)) / 100 : Number(e.desc_valor)));
}
const montoPara = (e, clientes) => { const b = montoBase(e, clientes); return redondo(b - descuentoDe(e, b)); };
const textoDescuento = (e) => (e.desc_tipo === 'porciento' ? `${Number(e.desc_valor)}% de descuento` : `RD$ ${Number(e.desc_valor).toLocaleString('en-US')} de descuento`) + (e.desc_nota ? ` (${e.desc_nota})` : '');

const plan = (id) => (id ? dbPrincipal.prepare('SELECT * FROM saas_planes WHERE id = ?').get(Number(id)) || null : null);
// Los planes van en orden de tamaño: del que cubre menos clientes al que cubre más (sin límite al final)
const planes = () => dbPrincipal.prepare(`SELECT p.*, (SELECT COUNT(*) FROM empresas e WHERE e.plan_id = p.id) empresas FROM saas_planes p
  ORDER BY p.activo DESC, CASE WHEN p.limite IS NULL THEN 1 ELSE 0 END, p.limite, p.precio, p.nombre`).all();
// El plan que le toca a quien tiene n clientes activos: el más pequeño (de los que se ofrecen) que los cubre
function planPara(n, actual) {
  const lista = planes().filter((p) => p.activo && (!p.limite || p.limite >= n));
  const mayor = actual && actual.limite ? lista.filter((p) => !p.limite || p.limite > actual.limite) : lista;
  return mayor[0] || null;
}
function guardarPlan(id, v) {
  const nombre = String(v.nombre || '').trim().slice(0, 60);
  if (!nombre) throw new Error('Ponle nombre al plan');
  const num = (x) => { const n = Number(String(x ?? '').replace(/,/g, '')); return Number.isFinite(n) && n >= 0 ? n : 0; };
  const tipo = v.tipo === 'fijo' ? 'fijo' : 'cliente', limite = Math.round(num(v.limite)) || null;
  const d = [nombre, num(v.precio), tipo === 'fijo' ? 0 : num(v.minimo), String(v.descripcion || '').trim().slice(0, 1000) || null, v.activo === '0' ? 0 : 1, tipo, limite];
  if (tipo === 'cliente' && d[1] <= 0 && d[2] <= 0) throw new Error('Pon el precio por cliente activo o un mínimo al mes');
  if (tipo === 'fijo' && d[1] <= 0 && !limite) throw new Error('Un plan gratis necesita el límite de clientes activos (ej.: 50)');
  if (id) {
    dbPrincipal.prepare('UPDATE saas_planes SET nombre = ?, precio = ?, minimo = ?, descripcion = ?, activo = ?, tipo = ?, limite = ? WHERE id = ?').run(...d, Number(id));
    // Las empresas con este plan pasan al precio nuevo desde su próxima factura
    dbPrincipal.prepare('UPDATE empresas SET cobro_precio = ?, cobro_minimo = ?, cobro_tipo = ?, cobro_limite = ? WHERE plan_id = ?').run(d[1], d[2], tipo, limite, Number(id));
    return Number(id);
  }
  return Number(dbPrincipal.prepare('INSERT INTO saas_planes (nombre, precio, minimo, descripcion, activo, tipo, limite) VALUES (?, ?, ?, ?, ?, ?, ?)').run(...d).lastInsertRowid);
}
function borrarPlan(id) {
  const p = plan(id); if (!p) throw new Error('Plan no encontrado');
  const n = dbPrincipal.prepare('SELECT COUNT(*) n FROM empresas WHERE plan_id = ?').get(p.id).n;
  if (n) throw new Error(`No se puede borrar: lo tienen ${n} empresa(s). Cámbiales el plan o desactívalo.`);
  dbPrincipal.prepare('DELETE FROM saas_planes WHERE id = ?').run(p.id);
}

function guardarAjustes(id, v) {
  const e = empresa(id);
  if (!e) throw new Error('Esa empresa no existe');
  const num = (x, def, min, max) => { const n = Number(String(x ?? '').replace(',', '.')); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
  // modo: gratis (nunca se cobra), prueba (gratis hasta una fecha y luego se cobra), cobro
  let modo = ['gratis', 'prueba', 'cobro'].includes(v.modo) ? v.modo : (v.cobro_activo ? 'cobro' : 'gratis');
  const plGratis = plan(v.plan_id);
  if (plGratis && plGratis.tipo === 'fijo' && !(plGratis.precio > 0)) modo = 'gratis'; // plan gratis: nunca se factura
  const activo = modo === 'gratis' ? 0 : 1;
  const gratisHasta = modo === 'prueba' ? (/^\d{4}-\d{2}-\d{2}$/.test(v.cobro_gratis_hasta || '') ? v.cobro_gratis_hasta : null) : null;
  if (modo === 'prueba' && !gratisHasta) throw new Error('Pon hasta qué fecha es gratis');
  const pl = plan(v.plan_id);
  if (v.plan_id && v.plan_id !== 'medida' && !pl) throw new Error('Ese plan no existe');
  if (!pl && v.plan_id !== 'medida' && modo !== 'gratis') throw new Error('Elige el plan (o "Precio a la medida")');
  const precio = pl ? pl.precio : num(v.cobro_precio, 0, 0, 1e6);
  const minimo = pl ? pl.minimo : num(v.cobro_minimo, 0, 0, 1e7);
  if (activo && precio <= 0 && minimo <= 0) throw new Error('Pon el precio por cliente activo');
  const dt = ['porciento', 'monto'].includes(v.desc_tipo) ? v.desc_tipo : null, dv = dt ? num(v.desc_valor, 0, 0, dt === 'porciento' ? 100 : 1e7) : null;
  if (dt && !(dv > 0)) throw new Error('Pon el valor del descuento');
  const desde = /^\d{4}-\d{2}$/.test(v.cobro_desde || '') ? v.cobro_desde : (e.cobro_desde || mesDe(hoy()));
  dbPrincipal.prepare(`UPDATE empresas SET cobro_activo = ?, cobro_precio = ?, cobro_minimo = ?, cobro_dia = ?, cobro_plazo = ?, cobro_gracia = ?, cobro_desde = ?, cobro_gratis_hasta = ?,
    plan_id = ?, desc_tipo = ?, desc_valor = ?, desc_hasta = ?, desc_nota = ?, cobro_tipo = ?, cobro_limite = ? WHERE id = ?`)
    .run(activo, precio, minimo, Math.round(num(v.cobro_dia, 1, 1, 28)), Math.round(num(v.cobro_plazo, 5, 0, 60)), Math.round(num(v.cobro_gracia, 5, 0, 60)), desde, gratisHasta,
      pl ? pl.id : null, dt, dv, dt && /^\d{4}-\d{2}-\d{2}$/.test(v.desc_hasta || '') ? v.desc_hasta : null, dt ? String(v.desc_nota || '').trim().slice(0, 80) || null : null, pl ? pl.tipo || 'cliente' : 'cliente', pl ? pl.limite || null : null, e.id);
}

// Factura del mes (si ya tiene una de ese mes, no hace nada). periodo = AAAA-MM
function facturar(empresaId, periodo = mesDe(hoy()), { forzar = false } = {}) {
  const e = empresa(empresaId);
  if (!e) throw new Error('Esa empresa no existe');
  if (!forzar && (!e.cobro_activo || (e.cobro_desde && periodo < e.cobro_desde) || (e.cobro_gratis_hasta && hoy() <= e.cobro_gratis_hasta))) return null;
  const anual = dbPrincipal.prepare("SELECT * FROM empresa_facturas WHERE empresa_id = ? AND anulada = 0 AND meses > 1 AND periodo <= ? AND hasta >= ?").get(e.id, periodo, periodo);
  if (anual) { if (forzar) throw new Error(`${nombreMes(periodo)} ya está cubierto por el pago anual (hasta ${nombreMes(anual.hasta)}).`); return null; }
  if (dbPrincipal.prepare('SELECT 1 FROM empresa_facturas WHERE empresa_id = ? AND periodo = ? AND anulada = 0').get(e.id, periodo)) {
    if (forzar) throw new Error(`Ya tiene la factura de ${nombreMes(periodo)}. Si está mal, anúlala primero.`);
    return null;
  }
  const n = activos(e.id);
  const emitida = hoy();
  const base = montoBase(e, n), desc = descuentoDe(e, base, emitida), pl = plan(e.plan_id);
  const r = dbPrincipal.prepare('INSERT INTO empresa_facturas (empresa_id, periodo, emitida, vence, clientes, precio, monto, plan_nombre, base, descuento, descuento_nota, tipo, limite, registrados, hasta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(e.id, periodo, emitida, sumarDias(emitida, e.cobro_plazo), n, Number(e.cobro_precio || 0), redondo(base - desc), pl ? pl.nombre : null, base, desc || null, desc ? textoDescuento(e) : null, e.cobro_tipo || 'cliente', e.cobro_limite || null, registrados(e.id), periodo);
  return Number(r.lastInsertRowid);
}

// Revisa todas las empresas: si ya llegó su día de cobro este mes y no tiene factura, se le hace.
function revisar(ahora = new Date()) {
  const f = hoy(ahora), dia = ahora.getDate();
  // Empresas que pasaron del límite de clientes activos de su plan: suben solas al plan que sigue
  for (const e of empresas()) { try { subirPlan(e.id); } catch (er) { console.error('Subir plan', e.nombre, er.message); } }
  for (const e of empresas()) {
    if (!e.cobro_activo || dia < (e.cobro_dia || 1)) continue;
    try { facturar(e.id, mesDe(f)); } catch (er) { console.error('Mensualidad', e.nombre, er.message); }
  }
}

const adminsPrincipal = () => dbPrincipal.prepare('SELECT u.id FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1 AND r.sistema = 1 AND u.espejo_de IS NULL').all().map((u) => u.id);
function avisar(empresaId, titulo, texto, url) {
  const tk = require('./tickets');
  try { conEmpresa(null, () => tk.avisar(adminsPrincipal(), { titulo, texto, url: url.principal })); } catch { /* sin aviso */ }
  // y al administrador de la empresa
  try { conEmpresa(empresaId, () => { const ids = db.prepare('SELECT u.id FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1 AND r.sistema = 1 AND u.espejo_de IS NULL').all().map((u) => u.id); tk.avisar(ids, { titulo, texto, url: url.empresa }); }); } catch { /* sin aviso */ }
}
// Si tiene más clientes activos que los que cubre su plan, pasa al plan que sigue (solo sube, nunca baja solo).
// Si estaba en un plan gratis, empieza a pagar con el plan nuevo desde su próxima factura.
function subirPlan(empresaId) {
  const e = empresa(empresaId);
  if (!e || !e.plan_id || !e.cobro_limite) return null;
  const n = activos(e.id);
  if (n <= e.cobro_limite) return null;
  const viejo = plan(e.plan_id), nuevo = planPara(n, viejo);
  if (!nuevo || nuevo.id === e.plan_id) {
    // No hay un plan más grande: se avisa una vez al mes para que lo arregles a mano
    if (e.limite_avisado !== mesDe(hoy())) {
      avisar(e.id, `📈 ${e.nombre} pasó del límite de su plan`, `Tiene ${n} clientes activos y su plan${viejo ? ' ' + viejo.nombre : ''} cubre hasta ${e.cobro_limite}. No hay un plan más grande: créalo o cámbiale el precio.`, { principal: `/empresas/${e.id}/mensualidad`, empresa: '/mi-suscripcion' });
      dbPrincipal.prepare('UPDATE empresas SET limite_avisado = ? WHERE id = ?').run(mesDe(hoy()), e.id);
    }
    return null;
  }
  const deGratis = !e.cobro_activo && viejo && !(viejo.precio > 0);
  const cobra = deGratis ? nuevo.precio > 0 || nuevo.tipo === 'cliente' : !!e.cobro_activo;
  dbPrincipal.prepare('UPDATE empresas SET plan_id = ?, cobro_precio = ?, cobro_minimo = ?, cobro_tipo = ?, cobro_limite = ?, cobro_activo = ?, cobro_desde = COALESCE(?, cobro_desde), limite_avisado = NULL WHERE id = ?')
    .run(nuevo.id, nuevo.precio, nuevo.minimo || 0, nuevo.tipo || 'cliente', nuevo.limite || null, cobra ? 1 : 0, deGratis && cobra ? (new Date().getDate() < (e.cobro_dia || 1) ? mesDe(hoy()) : sumarMeses(mesDe(hoy()), 1)) : null, e.id);
  const precio = nuevo.tipo === 'fijo' ? `RD$ ${Number(nuevo.precio).toLocaleString('en-US')} al mes` : `RD$ ${Number(nuevo.precio).toLocaleString('en-US')} por cliente activo`;
  avisar(e.id, `⬆️ ${e.nombre} pasó al plan ${nuevo.nombre}`, `Tiene ${n} clientes activos y el plan ${viejo ? viejo.nombre : ''} cubre hasta ${e.cobro_limite}. Plan nuevo: ${nuevo.nombre} (${precio}${nuevo.limite ? ', hasta ' + nuevo.limite + ' activos' : ''}).${deGratis && cobra ? ' Desde su próxima factura empieza a pagar.' : ''}`,
    { principal: `/empresas/${e.id}/mensualidad`, empresa: '/mi-suscripcion' });
  try { conEmpresa(null, () => require('./db').registrar('Plan subido solo', { detalle: `${e.nombre}: ${viejo ? viejo.nombre : '?'} → ${nuevo.nombre} (${n} activos)` })); } catch { /* sin historial */ }
  return nuevo;
}
// Pago anual: 12 meses de su plan con el descuento anual. Empieza el mes que viene si este ya está facturado.
function cotizarAnual(empresaId) {
  const e = empresa(empresaId);
  if (!e) return null;
  const n = activos(e.id), mensual = montoBase(e, n), pct = DESC_ANUAL();
  let desde = mesDe(hoy());
  while (dbPrincipal.prepare('SELECT 1 FROM empresa_facturas WHERE empresa_id = ? AND anulada = 0 AND periodo <= ? AND COALESCE(hasta, periodo) >= ?').get(e.id, desde, desde)) desde = sumarMeses(desde, 1);
  const total = redondo(mensual * 12), desc = redondo(total * pct / 100);
  return { mensual, total, pct, descuento: desc, monto: redondo(total - desc), desde, hasta: sumarMeses(desde, 11), activos: n };
}
function facturarAnual(empresaId) {
  const e = empresa(empresaId), q = cotizarAnual(empresaId);
  if (!e || !q) throw new Error('Esa empresa no existe');
  if (!(q.mensual > 0)) throw new Error('Su plan es gratis: no hay nada que pagar por año');
  if (dbPrincipal.prepare("SELECT 1 FROM empresa_facturas WHERE empresa_id = ? AND anulada = 0 AND meses > 1 AND hasta >= ?").get(e.id, mesDe(hoy()))) throw new Error('Ya tiene un pago anual vigente');
  const emitida = hoy(), pl = plan(e.plan_id);
  const r = dbPrincipal.prepare(`INSERT INTO empresa_facturas (empresa_id, periodo, emitida, vence, clientes, precio, monto, plan_nombre, base, descuento, descuento_nota, tipo, limite, registrados, meses, hasta)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 12, ?)`).run(e.id, q.desde, emitida, sumarDias(emitida, e.cobro_plazo), q.activos, q.mensual, q.monto, pl ? pl.nombre : null, q.total, q.descuento, `Pago anual: ${q.pct}% de descuento`, e.cobro_tipo || 'cliente', e.cobro_limite || null, registrados(e.id), q.hasta);
  return { id: Number(r.lastInsertRowid), ...q };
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
    x.nombre = x.meses > 1 ? `Año ${nombreMes(x.periodo)} – ${nombreMes(x.hasta)}` : nombreMes(x.periodo);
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
    registradosAhora: registrados(e.id), siguiente: e.plan_id && e.cobro_limite ? planes().find((p) => p.activo && p.id !== e.plan_id && (!p.limite || p.limite > e.cobro_limite)) || null : null,
    anual: (() => { const a = facturas.find((x) => !x.anulada && x.meses > 1 && x.hasta >= mesDe(f)); return a ? { hasta: a.hasta, desde: a.periodo, id: a.id } : null; })(),
    activosAhora: n, montoEstimado: montoPara(e, n), montoSinDescuento: montoBase(e, n), limite: e.cobro_limite || null, excede: excede(e, n), tipo: e.cobro_tipo || 'cliente',
    plan: plan(e.plan_id), descuento: descActivo(e, f) ? { texto: textoDescuento(e), hasta: e.desc_hasta, tipo: e.desc_tipo, valor: e.desc_valor, nota: e.desc_nota } : null,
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

// Con qué plan empiezan las empresas nuevas (lo eliges en Empresas). Si no has elegido: el de 30 clientes, o el más pequeño.
const cfgP = (k) => (dbPrincipal.prepare('SELECT valor FROM config WHERE clave = ?').get(k) || {}).valor;
function ajustesNuevas() {
  const lista = planes().filter((p) => p.activo);
  const elegido = plan(cfgP('saas_plan_nuevas'));
  const pl = (elegido && elegido.activo ? elegido : null) || lista.find((p) => p.limite === 30) || lista[0] || null;
  const d = Number(cfgP('saas_dias_prueba'));
  return { plan: pl, elegido: !!elegido, dias: Number.isFinite(d) && d >= 0 && cfgP('saas_dias_prueba') != null ? d : 15 };
}
function guardarNuevas(planId, dias) {
  const set = dbPrincipal.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)');
  set.run('saas_plan_nuevas', plan(planId) ? String(Number(planId)) : '');
  set.run('saas_dias_prueba', String(Math.max(0, Math.min(90, Math.round(Number(dias) || 0)))));
}
module.exports = { ajustesNuevas, guardarNuevas, subirPlan, cotizarAnual, facturarAnual, DESC_ANUAL, planes, plan, guardarPlan, borrarPlan, instrucciones, guardarInstrucciones, guardarAjustes, facturar, revisar, cuenta, registrarPago, anularPago, anularFactura, prorroga, hoy, nombreMes, mesDe };
