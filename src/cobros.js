// Cobros en la calle: promesa de pago (el cliente no se corta hasta esa fecha) y cuadre de caja
// (lo que cobró cada quien, lo que gastó de lo cobrado y lo que entrega).
const { db, config, registrar } = require('./db');
const fac = require('./facturacion');

db.exec(`
CREATE TABLE IF NOT EXISTS promesas (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id), hasta TEXT NOT NULL, monto REAL, nota TEXT,
  estado TEXT NOT NULL DEFAULT 'activa', -- activa | cumplida | vencida | anulada
  usuario_id INTEGER, creada TEXT NOT NULL DEFAULT (datetime('now','localtime')), cerrada TEXT);
CREATE INDEX IF NOT EXISTS promesas_cliente ON promesas(cliente_id, estado);
CREATE TABLE IF NOT EXISTS cuadres (id INTEGER PRIMARY KEY, usuario_id INTEGER NOT NULL, fecha TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  pagos INTEGER NOT NULL DEFAULT 0, efectivo REAL NOT NULL DEFAULT 0, transferencias REAL NOT NULL DEFAULT 0, otros REAL NOT NULL DEFAULT 0,
  gastos REAL NOT NULL DEFAULT 0, esperado REAL NOT NULL DEFAULT 0, contado REAL NOT NULL DEFAULT 0, diferencia REAL NOT NULL DEFAULT 0, nota TEXT,
  estado TEXT NOT NULL DEFAULT 'entregado', -- entregado | recibido
  recibido_por INTEGER, recibido_en TEXT, nota_recibe TEXT);
`);
// Al estrenar el cuadre, los pagos que ya había quedan como cuadrados (0): la caja de cada quien empieza vacía
if (!db.prepare('PRAGMA table_info(pagos)').all().some((c) => c.name === 'cuadre_id')) { db.exec('ALTER TABLE pagos ADD COLUMN cuadre_id INTEGER'); db.exec('UPDATE pagos SET cuadre_id = 0'); }
try { if (!db.prepare('PRAGMA table_info(inv_compras)').all().some((c) => c.name === 'cuadre_id')) db.exec('ALTER TABLE inv_compras ADD COLUMN cuadre_id INTEGER'); } catch { /* sin inventario */ }
try { if (!db.prepare('PRAGMA table_info(inv_compras)').all().some((c) => c.name === 'usuario_id')) db.exec('ALTER TABLE inv_compras ADD COLUMN usuario_id INTEGER'); } catch { /* sin inventario */ }

const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
const redondo = (n) => Math.round(Number(n || 0) * 100) / 100;
const sumarDias = (f, n) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const reglas = () => { const c = config(); return { diasMax: Number(c.promesa_dias_max) || 7, porMes: Number(c.promesa_por_mes) || 1 }; };

// ---------- promesas ----------
// Las que ya pasaron de fecha sin pagar quedan vencidas (y el cliente vuelve a la regla normal de corte)
function vencerPromesas() {
  return db.prepare("UPDATE promesas SET estado = 'vencida', cerrada = datetime('now','localtime') WHERE estado = 'activa' AND hasta < ?").run(hoy()).changes;
}
const promesaActiva = (clienteId) => db.prepare("SELECT * FROM promesas WHERE cliente_id = ? AND estado = 'activa' AND hasta >= ? ORDER BY id DESC LIMIT 1").get(clienteId, hoy()) || null;
const conPromesa = () => new Set(db.prepare("SELECT cliente_id FROM promesas WHERE estado = 'activa' AND hasta >= ?").all(hoy()).map((x) => x.cliente_id));
function crearPromesa(clienteId, { hasta, monto, nota }, usuarioId) {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(Number(clienteId));
  if (!c) throw new Error('Cliente no encontrado');
  const r = reglas(), f = String(hasta || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || f < hoy()) throw new Error('Pon la fecha en que promete pagar (de hoy en adelante)');
  if (f > sumarDias(hoy(), r.diasMax)) throw new Error(`La promesa puede ser de hasta ${r.diasMax} días`);
  if (promesaActiva(c.id)) throw new Error('Ya tiene una promesa activa');
  const recientes = db.prepare("SELECT COUNT(*) n FROM promesas WHERE cliente_id = ? AND estado != 'anulada' AND creada >= datetime('now','localtime','-30 days')").get(c.id).n;
  if (recientes >= r.porMes) throw new Error(`Ya tuvo ${recientes} promesa${recientes > 1 ? 's' : ''} en los últimos 30 días (máximo ${r.porMes})`);
  const d = fac.deuda(c.id);
  if (!d.n) throw new Error('No debe nada: no hace falta promesa');
  const m = Number(String(monto || '').replace(/,/g, '')) || redondo(d.t);
  const id = Number(db.prepare('INSERT INTO promesas (cliente_id, hasta, monto, nota, usuario_id) VALUES (?, ?, ?, ?, ?)').run(c.id, f, m, String(nota || '').trim().slice(0, 200) || null, usuarioId || null).lastInsertRowid);
  registrar('Promesa de pago', { cliente_id: c.id, usuario_id: usuarioId, detalle: `RD$ ${m.toLocaleString('en-US')} para el ${f.split('-').reverse().join('/')}` });
  return { id, cliente: c, monto: m, hasta: f };
}
function anularPromesa(id, usuarioId) {
  const p = db.prepare("SELECT * FROM promesas WHERE id = ? AND estado = 'activa'").get(Number(id));
  if (!p) throw new Error('Promesa no encontrada');
  db.prepare("UPDATE promesas SET estado = 'anulada', cerrada = datetime('now','localtime') WHERE id = ?").run(p.id);
  registrar('Promesa anulada', { cliente_id: p.cliente_id, usuario_id: usuarioId });
  return p;
}
// Tras un pago: si ya no debe o pagó lo prometido, la promesa queda cumplida
function revisarTrasPago(clienteId) {
  const p = promesaActiva(clienteId) || db.prepare("SELECT * FROM promesas WHERE cliente_id = ? AND estado = 'activa' ORDER BY id DESC LIMIT 1").get(clienteId);
  if (!p) return null;
  const pagado = db.prepare('SELECT COALESCE(SUM(monto), 0) t FROM pagos WHERE cliente_id = ? AND anulado = 0 AND fecha >= ?').get(clienteId, p.creada).t;
  if (!fac.deuda(clienteId).n || pagado >= (p.monto || 0) - 0.005) {
    db.prepare("UPDATE promesas SET estado = 'cumplida', cerrada = datetime('now','localtime') WHERE id = ?").run(p.id);
    return 'cumplida';
  }
  return null;
}

// ---------- lista de cobro ----------
// Clientes que deben (facturas pendientes), con su deuda, la factura más vieja y si tienen promesa
function porCobrar({ q, zonaId, routerId, soloVencidas, zonasSql = '' } = {}) {
  const w = ["c.estado != 'retirado'", "f.estado = 'pendiente'"], p = [];
  if (zonaId) { w.push('c.zona_id = ?'); p.push(zonaId); }
  if (routerId) { w.push('c.router_id = ?'); p.push(routerId); }
  if (soloVencidas) { w.push('f.vence <= ?'); p.push(hoy()); }
  if (q) { w.push('(c.nombre LIKE ? OR c.codigo LIKE ? OR c.direccion LIKE ? OR c.sector LIKE ? OR c.telefono LIKE ?)'); const l = `%${q}%`; p.push(l, l, l, l, l); }
  const filas = db.prepare(`SELECT c.id, c.codigo, c.nombre, c.telefono, c.telefono2, c.direccion, c.sector, c.estado, c.lat, c.lng, c.zona_id, z.nombre zona,
      SUM(f.monto - f.pagado) deuda, COUNT(f.id) facturas, MIN(f.vence) vence, SUM(CASE WHEN f.vence <= ? THEN 1 ELSE 0 END) vencidas
    FROM clientes c JOIN facturas f ON f.cliente_id = c.id LEFT JOIN zonas z ON z.id = c.zona_id
    WHERE ${w.join(' AND ')} ${zonasSql} GROUP BY c.id ORDER BY vencidas DESC, vence, c.nombre LIMIT 500`).all(hoy(), ...p);
  const prom = new Map(db.prepare("SELECT * FROM promesas WHERE estado = 'activa' AND hasta >= ?").all(hoy()).map((x) => [x.cliente_id, x]));
  return filas.map((x) => ({ ...x, deuda: redondo(x.deuda), promesa: prom.get(x.id) || null }));
}
// En la oficina se busca cualquier cliente (deba o no), para cobrar, reportar una avería o ver su servicio
function buscarClientes({ q, zonaId, zonasSql = '' } = {}) {
  if (!q) return [];
  const l = `%${q}%`;
  const filas = db.prepare(`SELECT c.id, c.codigo, c.nombre, c.telefono, c.direccion, c.sector, c.estado, c.lat, c.lng, c.zona_id, c.saldo_favor, z.nombre zona,
      COALESCE(SUM(CASE WHEN f.estado = 'pendiente' THEN f.monto - f.pagado END), 0) deuda, COUNT(CASE WHEN f.estado = 'pendiente' THEN 1 END) facturas,
      MIN(CASE WHEN f.estado = 'pendiente' THEN f.vence END) vence, SUM(CASE WHEN f.estado = 'pendiente' AND f.vence <= ? THEN 1 ELSE 0 END) vencidas
    FROM clientes c LEFT JOIN facturas f ON f.cliente_id = c.id LEFT JOIN zonas z ON z.id = c.zona_id
    WHERE c.estado != 'retirado' AND (c.nombre LIKE ? OR c.codigo LIKE ? OR c.direccion LIKE ? OR c.sector LIKE ? OR c.telefono LIKE ? OR c.cedula LIKE ? OR c.pppoe_usuario LIKE ? OR c.ip LIKE ?)
      ${zonaId ? 'AND c.zona_id = ' + Number(zonaId) : ''} ${zonasSql}
    GROUP BY c.id ORDER BY deuda DESC, c.nombre LIMIT 100`).all(hoy(), l, l, l, l, l, l, l, l);
  const prom = new Map(db.prepare("SELECT * FROM promesas WHERE estado = 'activa' AND hasta >= ?").all(hoy()).map((x) => [x.cliente_id, x]));
  return filas.map((x) => ({ ...x, deuda: redondo(x.deuda), promesa: prom.get(x.id) || null }));
}
const promesasActivas = (zonasSql = '') => db.prepare(`SELECT pr.*, c.nombre, c.codigo, c.telefono, c.estado cliente_estado, u.nombre quien FROM promesas pr JOIN clientes c ON c.id = pr.cliente_id
  LEFT JOIN usuarios u ON u.id = pr.usuario_id WHERE pr.estado = 'activa' ${zonasSql} ORDER BY pr.hasta, c.nombre`).all();

// ---------- caja ----------
// En cada base (la principal y cada empresa), la primera vez: lo cobrado antes de estrenar el cuadre no cuenta
function estrenar() {
  if (db.prepare("SELECT 1 FROM config WHERE clave = 'cuadre_inicio'").get()) return;
  db.prepare('UPDATE pagos SET cuadre_id = 0 WHERE cuadre_id IS NULL').run();
  db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('cuadre_inicio', datetime('now','localtime'))").run();
}
// Lo que cobró este usuario y todavía no ha cuadrado, y lo que gastó de la caja (gastos sin factura que registró)
function cajaDe(usuarioId) {
  estrenar();
  const pagos = db.prepare(`SELECT pg.*, c.nombre, c.codigo FROM pagos pg JOIN clientes c ON c.id = pg.cliente_id
    WHERE pg.usuario_id = ? AND pg.anulado = 0 AND pg.cuadre_id IS NULL ORDER BY pg.fecha`).all(usuarioId);
  let gastos = [];
  try { gastos = db.prepare("SELECT * FROM inv_compras WHERE tipo = 'gasto' AND usuario_id = ? AND cuadre_id IS NULL ORDER BY fecha, id").all(usuarioId); } catch { /* sin inventario */ }
  const suma = (l, f) => redondo(l.filter(f).reduce((s, x) => s + Number(x.monto ?? x.total ?? 0), 0));
  const efectivo = suma(pagos, (x) => x.metodo === 'efectivo'), transferencias = suma(pagos, (x) => /transfer|dep[oó]sito/i.test(x.metodo));
  const otros = redondo(suma(pagos, () => true) - efectivo - transferencias), gastado = redondo(gastos.reduce((s, x) => s + Number(x.total || 0), 0));
  return { pagos, gastos, efectivo, transferencias, otros, gastado, aEntregar: redondo(efectivo - gastado), desde: pagos[0] ? pagos[0].fecha : null };
}
function cerrarCaja(usuarioId, { contado, nota }) {
  const c = cajaDe(usuarioId);
  if (!c.pagos.length && !c.gastos.length) throw new Error('No tienes cobros pendientes de cuadrar');
  const cont = redondo(String(contado ?? '').replace(/,/g, ''));
  if (String(contado ?? '').trim() === '' || !Number.isFinite(cont) || cont < 0) throw new Error('Pon cuánto efectivo entregas');
  db.exec('BEGIN');
  try {
    const id = Number(db.prepare(`INSERT INTO cuadres (usuario_id, pagos, efectivo, transferencias, otros, gastos, esperado, contado, diferencia, nota) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(usuarioId, c.pagos.length, c.efectivo, c.transferencias, c.otros, c.gastado, c.aEntregar, cont, redondo(cont - c.aEntregar), String(nota || '').trim().slice(0, 200) || null).lastInsertRowid);
    const up = db.prepare('UPDATE pagos SET cuadre_id = ? WHERE id = ?');
    for (const p of c.pagos) up.run(id, p.id);
    for (const g of c.gastos) db.prepare('UPDATE inv_compras SET cuadre_id = ? WHERE id = ?').run(id, g.id);
    db.exec('COMMIT');
    registrar('Cuadre de caja entregado', { usuario_id: usuarioId, detalle: `Esperado RD$ ${c.aEntregar} · entregó RD$ ${cont}${cont !== c.aEntregar ? ' · diferencia RD$ ' + redondo(cont - c.aEntregar) : ''}` });
    return { id, ...c, contado: cont, diferencia: redondo(cont - c.aEntregar) };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
function recibirCuadre(id, usuarioId, nota) {
  const q = db.prepare("SELECT * FROM cuadres WHERE id = ? AND estado = 'entregado'").get(Number(id));
  if (!q) throw new Error('Cuadre no encontrado o ya recibido');
  db.prepare("UPDATE cuadres SET estado = 'recibido', recibido_por = ?, recibido_en = datetime('now','localtime'), nota_recibe = ? WHERE id = ?").run(usuarioId, String(nota || '').trim().slice(0, 200) || null, q.id);
  registrar('Cuadre de caja recibido', { usuario_id: usuarioId, detalle: `Cuadre #${q.id} · RD$ ${q.contado}` });
  return q;
}
const cuadres = ({ usuarioId, limite = 60 } = {}) => db.prepare(`SELECT q.*, u.nombre quien, r.nombre recibio FROM cuadres q LEFT JOIN usuarios u ON u.id = q.usuario_id LEFT JOIN usuarios r ON r.id = q.recibido_por
  ${usuarioId ? 'WHERE q.usuario_id = ?' : ''} ORDER BY q.estado = 'entregado' DESC, q.fecha DESC LIMIT ${Number(limite) || 60}`).all(...(usuarioId ? [usuarioId] : []));
// Cajas abiertas de todo el equipo (lo cobrado que nadie ha cuadrado todavía)
function cajasAbiertas() {
  estrenar();
  return db.prepare(`SELECT u.id, u.nombre, COUNT(pg.id) n, SUM(CASE WHEN pg.metodo = 'efectivo' THEN pg.monto ELSE 0 END) efectivo, SUM(pg.monto) total, MIN(pg.fecha) desde
    FROM pagos pg JOIN usuarios u ON u.id = pg.usuario_id WHERE pg.anulado = 0 AND pg.cuadre_id IS NULL GROUP BY u.id ORDER BY desde`).all()
    .map((x) => ({ ...x, efectivo: redondo(x.efectivo), total: redondo(x.total) }));
}

module.exports = { reglas, vencerPromesas, promesaActiva, conPromesa, crearPromesa, anularPromesa, revisarTrasPago, porCobrar, buscarClientes, promesasActivas, cajaDe, cerrarCaja, recibirCuadre, cuadres, cajasAbiertas, hoy };
