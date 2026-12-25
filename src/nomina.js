// Sueldos y comisiones del equipo (pago mensual): sueldo fijo + comisiones por lo cobrado, instalaciones,
// ventas y averías resueltas, menos las cuotas de adelantos y préstamos.
const { db, registrar } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS nomina_esquemas (usuario_id INTEGER PRIMARY KEY, sueldo REAL NOT NULL DEFAULT 0, com_cobro_pct REAL NOT NULL DEFAULT 0,
  com_instalacion REAL NOT NULL DEFAULT 0, com_venta REAL NOT NULL DEFAULT 0, com_ticket REAL NOT NULL DEFAULT 0, activo INTEGER NOT NULL DEFAULT 1, nota TEXT);
CREATE TABLE IF NOT EXISTS nomina_adelantos (id INTEGER PRIMARY KEY, usuario_id INTEGER NOT NULL, fecha TEXT NOT NULL DEFAULT (date('now','localtime')),
  tipo TEXT NOT NULL DEFAULT 'adelanto', monto REAL NOT NULL, cuotas INTEGER NOT NULL DEFAULT 1, nota TEXT, quien TEXT, anulado INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS nomina_pagos (id INTEGER PRIMARY KEY, usuario_id INTEGER NOT NULL, mes TEXT NOT NULL, sueldo REAL NOT NULL DEFAULT 0, comisiones REAL NOT NULL DEFAULT 0,
  descuentos REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, detalle TEXT, metodo TEXT, fecha TEXT NOT NULL DEFAULT (datetime('now','localtime')), quien TEXT, anulado INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS nomina_pagos_mes ON nomina_pagos(usuario_id, mes) WHERE anulado = 0;
CREATE TABLE IF NOT EXISTS nomina_descuentos (id INTEGER PRIMARY KEY, pago_id INTEGER NOT NULL, adelanto_id INTEGER NOT NULL, monto REAL NOT NULL);
`);
// Si se le aplican los descuentos de ley (TSS e ISR) a este empleado cuando la empresa los usa
if (!db.prepare('PRAGMA table_info(nomina_esquemas)').all().some((x) => x.name === 'legal')) db.exec('ALTER TABLE nomina_esquemas ADD COLUMN legal INTEGER NOT NULL DEFAULT 1');
// Quién vendió y quién instaló cada cliente (para sus comisiones)
for (const c of ['vendedor_id', 'instalador_id']) if (!db.prepare('PRAGMA table_info(clientes)').all().some((x) => x.name === c)) db.exec(`ALTER TABLE clientes ADD COLUMN ${c} INTEGER`);

const redondo = (n) => Math.round(Number(n || 0) * 100) / 100;
const mesActual = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' }).slice(0, 7);
const rango = (mes) => { const [a, m] = mes.split('-').map(Number); const fin = new Date(a, m, 1); return { desde: `${mes}-01`, hasta: `${fin.getFullYear()}-${String(fin.getMonth() + 1).padStart(2, '0')}-01` }; };
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const nombreMes = (mes) => `${MESES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`;

const esquema = (usuarioId) => db.prepare('SELECT * FROM nomina_esquemas WHERE usuario_id = ?').get(Number(usuarioId)) || null;
function guardarEsquema(usuarioId, v) {
  const n = (x, max = 1e7) => { const k = Number(String(x ?? '').replace(/,/g, '')); return Number.isFinite(k) && k >= 0 ? Math.min(k, max) : 0; };
  db.prepare(`INSERT INTO nomina_esquemas (usuario_id, sueldo, com_cobro_pct, com_instalacion, com_venta, com_ticket, activo, nota) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(usuario_id) DO UPDATE SET sueldo = excluded.sueldo, com_cobro_pct = excluded.com_cobro_pct, com_instalacion = excluded.com_instalacion,
    com_venta = excluded.com_venta, com_ticket = excluded.com_ticket, activo = excluded.activo, nota = excluded.nota`)
    .run(Number(usuarioId), n(v.sueldo), n(v.com_cobro_pct, 100), n(v.com_instalacion), n(v.com_venta), n(v.com_ticket), v.activo === '0' ? 0 : 1, String(v.nota || '').trim().slice(0, 200) || null);
  if ('legal' in v || 'legal_marca' in v) db.prepare('UPDATE nomina_esquemas SET legal = ? WHERE usuario_id = ?').run(v.legal ? 1 : 0, Number(usuarioId));
}

// Lo que tiene pendiente de cada adelanto o préstamo
function adelantos(usuarioId, { pendientes = false } = {}) {
  const l = db.prepare(`SELECT a.*, u.nombre, COALESCE((SELECT SUM(d.monto) FROM nomina_descuentos d JOIN nomina_pagos p ON p.id = d.pago_id AND p.anulado = 0 WHERE d.adelanto_id = a.id), 0) pagado
    FROM nomina_adelantos a LEFT JOIN usuarios u ON u.id = a.usuario_id WHERE a.anulado = 0 ${usuarioId ? 'AND a.usuario_id = ?' : ''} ORDER BY a.fecha DESC, a.id DESC`).all(...(usuarioId ? [usuarioId] : []))
    .map((a) => ({ ...a, saldo: redondo(a.monto - a.pagado), cuota: redondo(a.monto / Math.max(1, a.cuotas)) }));
  return pendientes ? l.filter((a) => a.saldo > 0.005) : l;
}
function nuevoAdelanto(v, quien) {
  const u = db.prepare('SELECT id, nombre FROM usuarios WHERE id = ?').get(Number(v.usuario_id));
  if (!u) throw new Error('Elige a quién');
  const monto = redondo(String(v.monto || '').replace(/,/g, ''));
  if (!(monto > 0)) throw new Error('Pon el monto');
  const cuotas = Math.max(1, Math.min(24, Math.round(Number(v.cuotas) || 1)));
  db.prepare('INSERT INTO nomina_adelantos (usuario_id, fecha, tipo, monto, cuotas, nota, quien) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(u.id, /^\d{4}-\d{2}-\d{2}$/.test(v.fecha || '') ? v.fecha : new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' }), v.tipo === 'prestamo' ? 'prestamo' : 'adelanto', monto, cuotas, String(v.nota || '').trim().slice(0, 200) || null, quien);
  registrar(v.tipo === 'prestamo' ? 'Préstamo al equipo' : 'Adelanto al equipo', { detalle: `${u.nombre}: RD$ ${monto}${cuotas > 1 ? ` en ${cuotas} cuotas` : ''}` });
  return { nombre: u.nombre, monto, cuotas };
}

// El cálculo del mes de una persona (sin guardar nada)
function calcular(usuarioId, mes = mesActual()) {
  const e = esquema(usuarioId) || { sueldo: 0, com_cobro_pct: 0, com_instalacion: 0, com_venta: 0, com_ticket: 0, activo: 0 };
  const { desde, hasta } = rango(mes);
  const cobrado = redondo(db.prepare('SELECT COALESCE(SUM(monto), 0) t FROM pagos WHERE usuario_id = ? AND anulado = 0 AND fecha >= ? AND fecha < ?').get(usuarioId, desde, hasta).t);
  const instalaciones = db.prepare("SELECT id, codigo, nombre FROM clientes WHERE instalador_id = ? AND creado >= ? AND creado < ? AND estado != 'retirado'").all(usuarioId, desde, hasta);
  const ventas = db.prepare("SELECT id, codigo, nombre FROM clientes WHERE vendedor_id = ? AND creado >= ? AND creado < ? AND estado != 'retirado'").all(usuarioId, desde, hasta);
  const ini = Math.floor(new Date(`${desde}T00:00:00-04:00`).getTime() / 1000), fin = Math.floor(new Date(`${hasta}T00:00:00-04:00`).getTime() / 1000);
  const tickets = db.prepare("SELECT id, numero, categoria FROM tickets WHERE asignado_id = ? AND estado = 'resuelto' AND resuelto >= ? AND resuelto < ? AND categoria != 'instalacion'").all(usuarioId, ini, fin);
  const L = [];
  if (e.sueldo) L.push({ tipo: 'sueldo', texto: 'Sueldo', monto: redondo(e.sueldo) });
  if (e.com_cobro_pct && cobrado) L.push({ tipo: 'cobros', texto: `${e.com_cobro_pct}% de RD$ ${cobrado.toLocaleString('en-US')} cobrados`, monto: redondo(cobrado * e.com_cobro_pct / 100) });
  if (e.com_instalacion && instalaciones.length) L.push({ tipo: 'instalaciones', texto: `${instalaciones.length} instalación${instalaciones.length > 1 ? 'es' : ''} × RD$ ${e.com_instalacion}`, monto: redondo(instalaciones.length * e.com_instalacion), items: instalaciones.map((x) => `${x.codigo} ${x.nombre}`) });
  if (e.com_venta && ventas.length) L.push({ tipo: 'ventas', texto: `${ventas.length} venta${ventas.length > 1 ? 's' : ''} × RD$ ${e.com_venta}`, monto: redondo(ventas.length * e.com_venta), items: ventas.map((x) => `${x.codigo} ${x.nombre}`) });
  if (e.com_ticket && tickets.length) L.push({ tipo: 'tickets', texto: `${tickets.length} avería${tickets.length > 1 ? 's' : ''} resuelta${tickets.length > 1 ? 's' : ''} × RD$ ${e.com_ticket}`, monto: redondo(tickets.length * e.com_ticket), items: tickets.map((x) => x.numero) });
  const bruto = redondo(L.reduce((s, x) => s + x.monto, 0));
  // Cuotas de adelantos y préstamos (sin pasar de lo que gana ese mes)
  const D = [];
  let queda = bruto, legal = null;
  // Descuentos de ley primero (TSS e ISR), si la empresa los usa y el empleado no está excluido
  const nl = require('./nomina_legal');
  if (nl.ajustes().activo && e.legal !== 0 && bruto > 0) {
    legal = nl.calcular(bruto, mes);
    for (const l of legal.lineas) { D.push({ legal: l.tipo, texto: l.texto, monto: l.monto }); queda = redondo(queda - l.monto); }
  }
  for (const a of adelantos(usuarioId, { pendientes: true }).reverse()) {
    const c = redondo(Math.min(a.saldo, a.cuota, queda));
    if (c <= 0) continue;
    D.push({ adelanto_id: a.id, texto: `${a.tipo === 'prestamo' ? 'Préstamo' : 'Adelanto'} del ${a.fecha.split('-').reverse().join('/')}${a.cuotas > 1 ? ` (cuota de ${a.cuotas})` : ''}`, monto: c, saldoDespues: redondo(a.saldo - c) });
    queda = redondo(queda - c);
  }
  const descuentos = redondo(D.reduce((s, x) => s + x.monto, 0));
  return { esquema: e, mes, lineas: L, descuentos: D, legal, sueldo: redondo(e.sueldo || 0), comisiones: redondo(bruto - (e.sueldo || 0)), bruto, totalDescuentos: descuentos, total: redondo(bruto - descuentos),
    cuenta: { cobrado, instalaciones: instalaciones.length, ventas: ventas.length, tickets: tickets.length } };
}
const pagoDe = (usuarioId, mes) => db.prepare('SELECT * FROM nomina_pagos WHERE usuario_id = ? AND mes = ? AND anulado = 0').get(usuarioId, mes) || null;
// Todo el equipo con esquema en ese mes
function delMes(mes = mesActual()) {
  return db.prepare('SELECT u.id, u.nombre, u.usuario, r.nombre rol FROM usuarios u LEFT JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1 AND u.espejo_de IS NULL ORDER BY u.nombre').all()
    .map((u) => { const e = esquema(u.id); const p = pagoDe(u.id, mes); return { ...u, esquema: e, pago: p, calc: e && e.activo && !p ? calcular(u.id, mes) : null, detalle: p ? JSON.parse(p.detalle || '{}') : null }; });
}
// Pagar el mes: queda guardado con su detalle, se descuentan las cuotas y sale como gasto
function pagar(usuarioId, mes, { metodo } = {}, quien) {
  if (pagoDe(usuarioId, mes)) throw new Error(`Ya se le pagó ${nombreMes(mes)}`);
  const u = db.prepare('SELECT id, nombre FROM usuarios WHERE id = ?').get(Number(usuarioId));
  if (!u) throw new Error('No encontrado');
  const c = calcular(u.id, mes);
  if (!(c.bruto > 0)) throw new Error(`${u.nombre} no tiene nada que cobrar en ${nombreMes(mes)}`);
  db.exec('BEGIN');
  try {
    const id = Number(db.prepare('INSERT INTO nomina_pagos (usuario_id, mes, sueldo, comisiones, descuentos, total, detalle, metodo, quien) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.id, mes, c.sueldo, c.comisiones, c.totalDescuentos, c.total, JSON.stringify({ lineas: c.lineas, descuentos: c.descuentos, cuenta: c.cuenta, legal: c.legal }), String(metodo || 'efectivo').slice(0, 30), quien).lastInsertRowid);
    for (const d of c.descuentos.filter((x) => x.adelanto_id)) db.prepare('INSERT INTO nomina_descuentos (pago_id, adelanto_id, monto) VALUES (?, ?, ?)').run(id, d.adelanto_id, d.monto);
    // Como gasto del mes (para ver las finanzas completas)
    try { db.prepare("INSERT INTO inv_compras (tipo, fecha, total, lugar, categoria, nota, quien) VALUES ('gasto', date('now','localtime'), ?, ?, 'pago', ?, ?)").run(c.total, `Sueldo y comisiones de ${u.nombre}`, nombreMes(mes), quien); } catch { /* sin inventario */ }
    db.exec('COMMIT');
    registrar('Pago al equipo', { detalle: `${u.nombre} · ${nombreMes(mes)} · RD$ ${c.total}` });
    return { id, nombre: u.nombre, ...c };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
function anularPago(id) {
  const p = db.prepare('SELECT p.*, u.nombre FROM nomina_pagos p LEFT JOIN usuarios u ON u.id = p.usuario_id WHERE p.id = ? AND p.anulado = 0').get(Number(id));
  if (!p) throw new Error('Pago no encontrado');
  db.prepare('UPDATE nomina_pagos SET anulado = 1 WHERE id = ?').run(p.id);
  try { db.prepare("DELETE FROM inv_compras WHERE tipo = 'gasto' AND categoria = 'pago' AND lugar = ? AND nota = ? AND ABS(total - ?) < 0.01").run(`Sueldo y comisiones de ${p.nombre}`, nombreMes(p.mes), p.total); } catch { /* nada */ }
  registrar('Pago al equipo anulado', { detalle: `${p.nombre} · ${nombreMes(p.mes)}` });
  return p;
}
const pago = (id) => db.prepare('SELECT p.*, u.nombre, r.nombre rol FROM nomina_pagos p LEFT JOIN usuarios u ON u.id = p.usuario_id LEFT JOIN roles r ON r.id = u.rol_id WHERE p.id = ?').get(Number(id)) || null;
const historial = (usuarioId) => db.prepare('SELECT * FROM nomina_pagos WHERE usuario_id = ? AND anulado = 0 ORDER BY mes DESC LIMIT 24').all(usuarioId);

module.exports = { mesActual, nombreMes, esquema, guardarEsquema, adelantos, nuevoAdelanto, calcular, delMes, pagar, anularPago, pago, pagoDe, historial };
