// Registro de conexiones (Ley 53-07): quién tuvo cada IP y cuándo.
// Solo datos de la conexión (cliente, usuario, IP, MAC, router, hora de entrada y salida). Nunca lo que se navega.
const { db, config } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS registro_conexiones (
  id INTEGER PRIMARY KEY,
  cliente_id INTEGER, conexion_id INTEGER, codigo TEXT, nombre TEXT,
  tipo TEXT NOT NULL, usuario TEXT, ip TEXT, ipv6 TEXT, mac TEXT,
  router_id INTEGER, router TEXT,
  inicio INTEGER NOT NULL, fin INTEGER, visto INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS registro_ip ON registro_conexiones (ip, inicio);
CREATE INDEX IF NOT EXISTS registro_cliente ON registro_conexiones (cliente_id, inicio);
CREATE INDEX IF NOT EXISTS registro_abiertas ON registro_conexiones (router_id, fin);
`);

const DIAS_DEFECTO = 365;
function dias() {
  const d = parseInt(config().registro_dias, 10);
  return d >= 90 && d <= 730 ? d : DIAS_DEFECTO;
}

// Una cola simple (IP fija) se da por desconectada si el router no la ve en 20 minutos (de noche puede no usarla)
const ESPERA_IP = 20 * 60;

/**
 * Se llama en cada lectura del router (dentro de su transacción).
 * vistos: [{ tipo: 'pppoe'|'ip', usuario, ip, mac, inicio, cliente: { id, conexion_id, codigo, nombre } | null }]
 */
function anotar(router, vistos, t) {
  const abiertas = db.prepare('SELECT * FROM registro_conexiones WHERE router_id = ? AND fin IS NULL').all(router.id);
  const llave = (x) => x.tipo === 'pppoe' ? `p:${x.usuario}` : `i:${x.ip}`;
  const porLlave = new Map();
  for (const a of abiertas) {
    const k = llave(a);
    if (porLlave.has(k)) db.prepare('UPDATE registro_conexiones SET fin = visto WHERE id = ?').run(a.id); // repetida
    else porLlave.set(k, a);
  }
  const nueva = db.prepare(`INSERT INTO registro_conexiones (cliente_id, conexion_id, codigo, nombre, tipo, usuario, ip, mac, router_id, router, inicio, visto)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const cerrar = db.prepare('UPDATE registro_conexiones SET fin = ? WHERE id = ?');
  const ver = db.prepare('UPDATE registro_conexiones SET visto = ?, mac = coalesce(mac, ?) WHERE id = ?');
  const tocadas = new Set();
  for (const x of vistos) {
    const k = llave(x);
    if (tocadas.has(k)) continue;
    tocadas.add(k);
    const a = porLlave.get(k);
    const otra = a && (a.ip !== (x.ip || null) || (x.tipo === 'pppoe' && Math.abs(a.inicio - x.inicio) > 120)
      || (x.mac && a.mac && a.mac !== x.mac) || (x.cliente ? x.cliente.id : null) !== a.cliente_id);
    if (a && !otra) { ver.run(t, x.mac || null, a.id); continue; }
    if (a) cerrar.run(x.tipo === 'pppoe' ? Math.max(a.visto, Math.min(t, x.inicio)) : a.visto, a.id);
    const c = x.cliente || {};
    nueva.run(c.id || null, c.conexion_id || null, c.codigo || null, c.nombre || null, x.tipo, x.usuario || null, x.ip || null, x.mac || null,
      router.id, router.nombre || null, x.tipo === 'pppoe' ? x.inicio : t, t);
  }
  for (const [k, a] of porLlave) {
    if (tocadas.has(k)) continue;
    if (a.tipo === 'pppoe') cerrar.run(t, a.id);
    else if (t - a.visto > ESPERA_IP) cerrar.run(a.visto, a.id);
  }
}

// Mantenimiento: borra lo más viejo que los días puestos y cierra sesiones de routers que ya no se leen (más de 1 día)
function limpiar(t = Math.floor(Date.now() / 1000)) {
  db.prepare('UPDATE registro_conexiones SET fin = visto WHERE fin IS NULL AND visto < ?').run(t - 86400);
  db.prepare('DELETE FROM registro_conexiones WHERE fin IS NOT NULL AND fin < ?').run(t - dias() * 86400);
}

// Búsqueda: por IP y momento ("¿quién tenía esta IP a esta hora?"), por cliente o por rango de fechas
function buscar({ ip, momento, desde, hasta, clienteId, texto, limite = 500 } = {}) {
  const w = [], p = [];
  if (ip) { w.push('(r.ip = ? OR r.ipv6 = ?)'); p.push(ip, ip); }
  if (momento) { w.push('r.inicio <= ? AND coalesce(r.fin, r.visto) >= ?'); p.push(momento + 300, momento - 300); }
  if (desde) { w.push('coalesce(r.fin, r.visto) >= ?'); p.push(desde); }
  if (hasta) { w.push('r.inicio <= ?'); p.push(hasta); }
  if (clienteId) { w.push('r.cliente_id = ?'); p.push(clienteId); }
  if (texto) { w.push('(r.nombre LIKE ? OR r.codigo LIKE ? OR r.usuario LIKE ? OR r.mac LIKE ?)'); const q = `%${texto}%`; p.push(q, q, q, q); }
  return db.prepare(`SELECT r.* FROM registro_conexiones r ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
    ORDER BY r.inicio DESC LIMIT ?`).all(...p, Math.min(Number(limite) || 500, 5000));
}

function resumen() {
  const r = db.prepare('SELECT COUNT(*) n, MIN(inicio) desde, SUM(fin IS NULL) abiertas FROM registro_conexiones').get();
  return { ...r, dias: dias() };
}

module.exports = { anotar, limpiar, buscar, resumen, dias, DIAS_DEFECTO };
