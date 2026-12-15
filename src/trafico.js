// Recolector de tráfico: cada minuto lee los contadores de cada MikroTik y los guarda
// por minuto (3 días), por hora (400 días) y por día (siempre).
//
// Series:
//   c:<clienteId>          interfaz PPPoE del cliente
//   red:<routerId>         suma de todos los clientes de ese router
//   i:<routerId>:<nombre>  interfaz física del router (ether1, sfp1, vlan...)
// rx / tx son desde el punto de vista del router. Para un cliente: tx = su bajada, rx = su subida.
const { db, paraCadaEmpresa, llaveBase } = require('./db');
const mk = require('./mikrotik');

db.exec(`
CREATE TABLE IF NOT EXISTS trafico (
  serie TEXT NOT NULL, nivel TEXT NOT NULL, ts INTEGER NOT NULL,
  rx INTEGER NOT NULL DEFAULT 0, tx INTEGER NOT NULL DEFAULT 0,
  pico_rx INTEGER NOT NULL DEFAULT 0, pico_tx INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (serie, nivel, ts)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS trafico_nivel_ts ON trafico (nivel, ts);
CREATE TABLE IF NOT EXISTS router_salud (
  router_id INTEGER NOT NULL, ts INTEGER NOT NULL,
  cpu INTEGER, mem_pct INTEGER, conectados INTEGER,
  PRIMARY KEY (router_id, ts)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS conexiones (
  id INTEGER PRIMARY KEY,
  cliente_id INTEGER NOT NULL, router_id INTEGER NOT NULL,
  inicio INTEGER NOT NULL, fin INTEGER, ip TEXT, mac TEXT
);
CREATE INDEX IF NOT EXISTS conexiones_cliente ON conexiones (cliente_id, inicio);
CREATE INDEX IF NOT EXISTS conexiones_abiertas ON conexiones (router_id, fin);
CREATE TABLE IF NOT EXISTS router_ultima_lectura (router_id INTEGER PRIMARY KEY, ts INTEGER, error TEXT);
`);

const ahora = () => Math.floor(Date.now() / 1000);
const inicioDia = (s) => { const d = new Date(s * 1000); return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000); };

// Sentencia preparada por base (cada empresa tiene la suya)
const sumarPorBase = new Map();
const qSumar = { run: (...a) => {
  const base = db.location();
  if (!sumarPorBase.has(base)) sumarPorBase.set(base, db.prepare(`INSERT INTO trafico (serie, nivel, ts, rx, tx, pico_rx, pico_tx) VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (serie, nivel, ts) DO UPDATE SET rx = rx + excluded.rx, tx = tx + excluded.tx,
  pico_rx = max(pico_rx, excluded.pico_rx), pico_tx = max(pico_tx, excluded.pico_tx)`));
  return sumarPorBase.get(base).run(...a);
} };

// Guarda un intervalo en los tres niveles.
function sumar(serie, t, rx, tx, segundos) {
  const brx = Math.round((rx * 8) / segundos), btx = Math.round((tx * 8) / segundos);
  qSumar.run(serie, 'm', Math.floor(t / 60) * 60, rx, tx, brx, btx);
  qSumar.run(serie, 'h', Math.floor(t / 3600) * 3600, rx, tx, brx, btx);
  qSumar.run(serie, 'd', inicioDia(t), rx, tx, brx, btx);
}

function transaccion(fn) {
  db.exec('BEGIN');
  try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// "1w2d03:04:05" o "2d3h4m5s" -> segundos
function segundosUptime(u) {
  if (!u) return 0;
  let s = 0;
  const hms = u.match(/(\d+):(\d+):(\d+)$/);
  if (hms) s += +hms[1] * 3600 + +hms[2] * 60 + +hms[3];
  for (const [, n, uni] of u.matchAll(/(\d+)([wdhms])/g)) s += +n * { w: 604800, d: 86400, h: 3600, m: 60, s: 1 }[uni];
  return s;
}

const anteriores = new Map(); // routerId -> { t, contadores: Map(nombreInterfaz -> {rx, tx}) }

async function leerRouter(router) {
  const t = ahora();
  const datos = await mk.leerTodo(router);
  // Cada cliente es la serie "c:<id>"; cada conexión adicional, "x:<id>" (con código C0010-2…)
  const clientes = db.prepare("SELECT id, codigo, pppoe_usuario, ip, conexion, 'c:' || id serie FROM clientes WHERE router_id = ? AND estado != 'retirado'").all(router.id);
  try {
    clientes.push(...db.prepare(`SELECT x.id, c.codigo || '-' || x.numero codigo, x.pppoe_usuario, x.ip, x.conexion, 'x:' || x.id serie FROM cliente_conexiones x
      JOIN clientes c ON c.id = x.cliente_id WHERE x.router_id = ? AND x.estado != 'retirado'`).all(router.id));
  } catch { /* sin conexiones adicionales todavía */ }
  const porUsuario = new Map(clientes.filter((c) => c.pppoe_usuario && c.conexion !== 'cola').map((c) => [c.pppoe_usuario, c.serie]));
  const colaCli = clientes.filter((c) => c.ip && (c.conexion === 'cola' || !c.pppoe_usuario));
  const porIp = new Map(colaCli.map((c) => [`${c.ip}/32`, c.serie])), porCom = new Map(colaCli.map((c) => [`AuraNet ${c.codigo}`, c.serie]));
  const previo = anteriores.get(llaveBase(router.id));
  const contadores = new Map();

  transaccion(() => {
    let redRx = 0, redTx = 0;
    const dt = previo ? Math.max(1, t - previo.t) : 60;
    for (const itf of datos.interfaces) {
      const rx = Number(itf['rx-byte'] || 0), tx = Number(itf['tx-byte'] || 0);
      contadores.set(itf.name, { rx, tx });
      if (!previo || dt > 600) continue; // primera lectura o hueco largo: solo tomar base
      const ant = previo.contadores.get(itf.name);
      // Interfaz nueva (cliente que se acaba de conectar): cuenta desde 0. Contador reiniciado: igual.
      let drx = ant && rx >= ant.rx ? rx - ant.rx : rx;
      let dtx = ant && tx >= ant.tx ? tx - ant.tx : tx;
      if (!ant && itf.type !== 'pppoe-in') continue;
      if (drx === 0 && dtx === 0) continue;
      if (itf.type === 'pppoe-in') {
        const usuario = String(itf.name).replace(/^<pppoe-/, '').replace(/>$/, '');
        const serie = porUsuario.get(usuario);
        if (!serie) continue;
        sumar(serie, t, drx, dtx, dt);
        redRx += drx; redTx += dtx;
      } else {
        sumar(`i:${router.id}:${itf.name}`, t, drx, dtx, dt);
      }
    }
    // Colas simples: contador "bytes" = subida/bajada del cliente. Solo colas de un equipo (/32), sin las colas padre.
    for (const q of datos.colas || []) {
      const objetivo = String(q.target || '').split(',')[0];
      if (!/\/32$/.test(objetivo) || q.disabled === 'true') continue;
      const [up, down] = String(q.bytes || '0/0').split('/').map(Number);
      const clave = `q:${q['.id']}`;
      contadores.set(clave, { rx: up || 0, tx: down || 0 });
      if (!previo || dt > 600) continue;
      const ant = previo.contadores.get(clave);
      if (!ant) continue;
      const drx = up >= ant.rx ? up - ant.rx : up, dtx = down >= ant.tx ? down - ant.tx : down;
      if (!drx && !dtx) continue;
      redRx += drx; redTx += dtx;
      const serie = porCom.get(q.comment) || porIp.get(objetivo);
      if (serie) sumar(serie, t, drx, dtx, dt);
    }
    if (previo && dt <= 600) sumar(`red:${router.id}`, t, redRx, redTx, dt);

    // Salud del router
    const r = datos.recursos || {};
    const tot = Number(r['total-memory'] || 0), libre = Number(r['free-memory'] || 0);
    db.prepare('INSERT OR REPLACE INTO router_salud (router_id, ts, cpu, mem_pct, conectados) VALUES (?, ?, ?, ?, ?)')
      .run(router.id, Math.floor(t / 60) * 60, Number(r['cpu-load'] || 0), tot ? Math.round(((tot - libre) / tot) * 100) : null, datos.activos.length);

    // Sesiones PPPoE: quién se conectó y quién se cayó
    // Una sola sesión abierta por cliente: si quedaron repetidas (dos lecturas a la vez) o en otro router, se cierran
    db.prepare(`UPDATE conexiones SET fin = ? WHERE fin IS NULL AND cliente_id IN (SELECT cliente_id FROM conexiones WHERE fin IS NULL GROUP BY cliente_id HAVING COUNT(*) > 1)
      AND id NOT IN (SELECT MAX(id) FROM conexiones WHERE fin IS NULL GROUP BY cliente_id)`).run(t);
    const abiertas = db.prepare('SELECT * FROM conexiones WHERE router_id = ? AND fin IS NULL').all(router.id);
    const abiertaPorCliente = new Map(abiertas.map((a) => [a.cliente_id, a]));
    const activosIds = new Set();
    for (const a of datos.activos) {
      const ser = porUsuario.get(a.name);
      if (!ser || !ser.startsWith('c:')) continue; // las sesiones se guardan solo de la conexión principal
      const cid = Number(ser.slice(2));
      activosIds.add(cid);
      const inicio = t - segundosUptime(a.uptime);
      const ab = abiertaPorCliente.get(cid);
      if (ab && Math.abs(ab.inicio - inicio) > 120) {
        db.prepare('UPDATE conexiones SET fin = ? WHERE id = ?').run(inicio, ab.id); // se reconectó entre lecturas
        abiertaPorCliente.delete(cid);
      }
      if (!abiertaPorCliente.has(cid)) {
        db.prepare('INSERT INTO conexiones (cliente_id, router_id, inicio, ip, mac) VALUES (?, ?, ?, ?, ?)')
          .run(cid, router.id, inicio, a.address || null, a['caller-id'] || null);
      }
    }
    for (const a of abiertas) if (!activosIds.has(a.cliente_id)) db.prepare('UPDATE conexiones SET fin = ? WHERE id = ?').run(t, a.id);
    db.prepare('INSERT OR REPLACE INTO router_ultima_lectura (router_id, ts, error) VALUES (?, ?, NULL)').run(router.id, t);
  });
  anteriores.set(llaveBase(router.id), { t, contadores });
}

let leyendo = false;
async function recolectar() {
  if (leyendo) return;
  leyendo = true;
  try {
    const routers = db.prepare('SELECT * FROM routers WHERE simulacion = 0').all();
    // Sesiones que ya no pueden cerrarse solas: de un router que no está, de un cliente borrado o que cambió de router
    // (pasa al mover un router de empresa o al cambiar un cliente de router)
    db.prepare(`UPDATE conexiones SET fin = ? WHERE fin IS NULL AND (router_id NOT IN (SELECT id FROM routers WHERE simulacion = 0)
      OR NOT EXISTS (SELECT 1 FROM clientes c WHERE c.id = conexiones.cliente_id AND c.router_id = conexiones.router_id AND c.estado != 'retirado'))`).run(ahora());
    const caidas = require('./caidas');
    await Promise.all(routers.map((r) => leerRouter(r).then(() => {
      try { caidas.lecturaOk('router', r); } catch (er) { console.error('Caídas:', er.message); }
    }).catch((e) => {
      const msg = String((e && e.message) || (e && e.errno === -111 ? 'El router rechazó la conexión' : e && (e.errno === -110 || e.errno === -113) ? 'El router no responde' : 'No responde'));
      db.prepare('INSERT OR REPLACE INTO router_ultima_lectura (router_id, ts, error) VALUES (?, ?, ?)').run(r.id, ahora(), msg);
      try { caidas.lecturaFallida('router', r, msg); } catch (er) { console.error('Caídas:', er.message); }
    })));
  } finally {
    leyendo = false;
  }
}

function limpiar() {
  const t = ahora();
  db.prepare("DELETE FROM trafico WHERE nivel = 'm' AND ts < ?").run(t - 3 * 86400);
  db.prepare("DELETE FROM trafico WHERE nivel = 'h' AND ts < ?").run(t - 400 * 86400);
  db.prepare('DELETE FROM router_salud WHERE ts < ?').run(t - 30 * 86400);
  db.prepare('DELETE FROM conexiones WHERE fin IS NOT NULL AND fin < ?').run(t - 365 * 86400);
}

function iniciar() {
  setTimeout(() => paraCadaEmpresa(recolectar), 5000);
  setInterval(() => paraCadaEmpresa(recolectar), 60 * 1000);
  setInterval(() => paraCadaEmpresa(async () => limpiar()), 6 * 3600 * 1000);
}

// ---------- consultas para las páginas ----------
const RANGOS = {
  '24h': { nivel: 'm', segundos: 86400, paso: 300, texto: 'Últimas 24 horas' },
  '7d': { nivel: 'h', segundos: 7 * 86400, paso: 3600, texto: 'Últimos 7 días' },
  '30d': { nivel: 'h', segundos: 30 * 86400, paso: 3600 * 4, texto: 'Últimos 30 días' },
  '12m': { nivel: 'd', segundos: 365 * 86400, paso: 86400, texto: 'Últimos 12 meses' },
};
const rango = (r) => RANGOS[r] || RANGOS['24h'];

// Serie temporal agrupada en pasos: velocidad promedio y pico (bits/s) y volumen (bytes).
function serieTiempo(patronSerie, r) {
  const R = rango(r);
  const desde = ahora() - R.segundos;
  const comp = patronSerie.includes('%') ? 'LIKE' : '=';
  const diario = R.nivel === 'd';
  const filas = db.prepare(`SELECT ${diario ? 'ts' : 'ts - (ts % ?)'} AS t, SUM(rx) rx, SUM(tx) tx, MAX(pico_rx) prx, MAX(pico_tx) ptx
    FROM trafico WHERE nivel = ? AND serie ${comp} ? AND ts >= ? GROUP BY t ORDER BY t`)
    .all(...(diario ? [] : [R.paso]), R.nivel, patronSerie, diario ? inicioDia(desde) : desde);
  const mapa = new Map(filas.map((f) => [f.t, f]));
  const ts = [], rx = [], tx = [], prx = [], ptx = [], vrx = [], vtx = [];
  const fin = ahora();
  const pasos = [];
  if (diario) {
    const d = new Date(inicioDia(desde) * 1000);
    while (d.getTime() / 1000 <= fin) { pasos.push(Math.floor(d.getTime() / 1000)); d.setDate(d.getDate() + 1); }
  } else {
    for (let t = Math.floor(desde / R.paso) * R.paso; t <= fin; t += R.paso) pasos.push(t);
  }
  for (const t of pasos) {
    const f = mapa.get(t);
    ts.push(t);
    rx.push(f ? Math.round((f.rx * 8) / R.paso) : 0);   // velocidad promedio del paso (bits/s)
    tx.push(f ? Math.round((f.tx * 8) / R.paso) : 0);
    prx.push(f ? f.prx : 0);                            // pico (bits/s, promedio del minuto más alto)
    ptx.push(f ? f.ptx : 0);
    vrx.push(f ? f.rx : 0);                             // volumen (bytes)
    vtx.push(f ? f.tx : 0);
  }
  return { ts, rx, tx, pico_rx: prx, pico_tx: ptx, vol_rx: vrx, vol_tx: vtx, paso: R.paso, nivel: R.nivel, rango: R.texto };
}

function totales(patronSerie, desde, hasta = ahora()) {
  const comp = patronSerie.includes('%') ? 'LIKE' : '=';
  const nivel = hasta - desde <= 3 * 86400 ? 'm' : 'h';
  return db.prepare(`SELECT COALESCE(SUM(rx),0) rx, COALESCE(SUM(tx),0) tx, COALESCE(MAX(pico_rx),0) pico_rx, COALESCE(MAX(pico_tx),0) pico_tx
    FROM trafico WHERE nivel = ? AND serie ${comp} ? AND ts >= ? AND ts < ?`).get(nivel, patronSerie, desde, hasta);
}

function mayoresConsumos(r, routerId, limite = 50) {
  const R = rango(r);
  const nivel = R.nivel === 'd' ? 'd' : 'h';
  const desde = ahora() - R.segundos;
  return db.prepare(`SELECT c.id, c.codigo, c.nombre, c.estado, p.nombre plan, p.bajada vel,
      SUM(t.tx) bajada, SUM(t.rx) subida, MAX(t.pico_tx) pico_bajada, MAX(t.pico_rx) pico_subida
    FROM trafico t JOIN clientes c ON t.serie = 'c:' || c.id LEFT JOIN planes p ON p.id = c.plan_id
    WHERE t.nivel = ? AND t.ts >= ? AND t.serie LIKE 'c:%' ${routerId ? 'AND c.router_id = ?' : ''}
    GROUP BY c.id ORDER BY SUM(t.tx) + SUM(t.rx) DESC LIMIT ?`).all(nivel, desde, ...(routerId ? [routerId] : []), limite);
}

function interfaces(routerId, r) {
  const R = rango(r);
  const nivel = R.nivel === 'd' ? 'd' : 'h';
  return db.prepare(`SELECT substr(serie, length(?) + 1) nombre, SUM(rx) rx, SUM(tx) tx, MAX(pico_rx) pico_rx, MAX(pico_tx) pico_tx
    FROM trafico WHERE nivel = ? AND serie LIKE ? AND ts >= ? GROUP BY serie ORDER BY SUM(rx) + SUM(tx) DESC`)
    .all(`i:${routerId}:`, nivel, `i:${routerId}:%`, ahora() - R.segundos);
}

function salud(routerId, r) {
  const R = rango(r === '12m' ? '30d' : r);
  const paso = R.paso;
  const filas = db.prepare(`SELECT ts - (ts % ?) t, ROUND(AVG(cpu)) cpu, ROUND(AVG(mem_pct)) mem, MAX(conectados) conectados
    FROM router_salud WHERE ${routerId ? 'router_id = ? AND' : ''} ts >= ? GROUP BY t ORDER BY t`)
    .all(paso, ...(routerId ? [routerId] : []), ahora() - R.segundos);
  return filas;
}

function conectadosAhora(routerId) {
  if (!routerId) return db.prepare(`SELECT COUNT(*) n FROM (${sqlConectados()})`).get().n;
  return conectadosPppoe(routerId);
}
function conectadosPppoe(routerId) {
  return db.prepare(`SELECT COUNT(DISTINCT x.cliente_id) n FROM conexiones x JOIN clientes c ON c.id = x.cliente_id AND c.router_id = x.router_id AND c.estado != 'retirado'
    WHERE x.fin IS NULL ${routerId ? 'AND x.router_id = ?' : ''}`).get(...(routerId ? [routerId] : [])).n;
}

// Conectados / desconectados ahora, cada cliente una sola vez:
// 1) PPPoE primero: si su router se leyó bien hace poco, la sesión PPPoE decide (aunque también tenga antena).
// 2) Si no (cola simple, o PPPoE con el router sin leer), deciden las antenas: su estación en un AP leído hace poco
//    o su propia antena respondiendo. Si nada dice de él, no se cuenta.
const RECIENTE = "strftime('%s','now') - 900";
const ES_PPP = `COALESCE(c.conexion, CASE WHEN c.pppoe_usuario IS NOT NULL THEN 'pppoe' ELSE 'cola' END) = 'pppoe'`;
const ROUTER_OK = `EXISTS (SELECT 1 FROM routers r JOIN router_ultima_lectura u ON u.router_id = r.id WHERE r.id = c.router_id AND r.simulacion = 0
  AND u.error IS NULL AND u.ts >= strftime('%s','now') - 600)`;
const POR_PPP = `(${ES_PPP} AND ${ROUTER_OK})`;
const PPP_CONECTADO = `EXISTS (SELECT 1 FROM conexiones x WHERE x.cliente_id = c.id AND x.router_id = c.router_id AND x.fin IS NULL)`;
const ANT_SABE = `(EXISTS (SELECT 1 FROM estaciones s JOIN antenas a ON a.id = s.antena_id WHERE s.cliente_id = c.id AND a.error IS NULL AND a.ultima_ts >= ${RECIENTE})
  OR EXISTS (SELECT 1 FROM antenas a WHERE a.cliente_id = c.id AND a.ultima_ts >= ${RECIENTE}))`;
const ANT_CONECTADO = `(EXISTS (SELECT 1 FROM estaciones s JOIN antenas a ON a.id = s.antena_id WHERE s.cliente_id = c.id AND s.conectada = 1 AND a.error IS NULL AND a.ultima_ts >= ${RECIENTE})
  OR EXISTS (SELECT 1 FROM antenas a WHERE a.cliente_id = c.id AND a.error IS NULL AND a.ultima_ts >= ${RECIENTE}))`;
const hayAntenas = () => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'estaciones'").get();
function sqlConectados() {
  const ant = hayAntenas() ? ` OR (NOT ${POR_PPP} AND ${ANT_CONECTADO})` : '';
  return `SELECT c.id FROM clientes c WHERE c.estado != 'retirado' AND ((${POR_PPP} AND ${PPP_CONECTADO})${ant})`;
}
function sqlDesconectados() {
  const ant = hayAntenas() ? ` OR (NOT ${POR_PPP} AND ${ANT_SABE} AND NOT ${ANT_CONECTADO})` : '';
  return `SELECT c.id FROM clientes c WHERE c.estado = 'activo' AND ((${POR_PPP} AND NOT ${PPP_CONECTADO})${ant})`;
}
const desconectadosAhora = () => db.prepare(`SELECT COUNT(*) n FROM (${sqlDesconectados()})`).get().n;

function sesiones(clienteId, limite = 20) {
  return db.prepare('SELECT * FROM conexiones WHERE cliente_id = ? ORDER BY inicio DESC LIMIT ?').all(clienteId, limite);
}

function caidas(clienteId, dias = 7) {
  return db.prepare('SELECT COUNT(*) n FROM conexiones WHERE cliente_id = ? AND fin IS NOT NULL AND fin >= ?').get(clienteId, ahora() - dias * 86400).n;
}

module.exports = { sqlConectados, sqlDesconectados, desconectadosAhora, leerRouter, iniciar, recolectar, sumar, inicioDia, serieTiempo, totales, mayoresConsumos, interfaces, salud, conectadosAhora, sesiones, caidas, segundosUptime, RANGOS, ahora };
