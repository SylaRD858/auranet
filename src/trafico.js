// Recolector de tráfico: cada minuto lee los contadores de cada MikroTik y los guarda
// por minuto (3 días), por hora (400 días) y por día (siempre).
//
// Series:
//   c:<clienteId>          interfaz PPPoE del cliente
//   red:<routerId>         suma de todos los clientes de ese router
//   i:<routerId>:<nombre>  interfaz física del router (ether1, sfp1, vlan...)
// rx / tx son desde el punto de vista del router. Para un cliente: tx = su bajada, rx = su subida.
const { db, paraCadaEmpresa, llaveBase } = require('./db');
const registro = require('./registro');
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
-- Clientes de cola simple (por IP): si están conectados según el router (ARP dinámico o tráfico en su cola)
CREATE TABLE IF NOT EXISTS cola_estado (cliente_id INTEGER PRIMARY KEY, router_id INTEGER NOT NULL, conectado INTEGER NOT NULL, ts INTEGER NOT NULL);
`);
if (!db.prepare('PRAGMA table_info(cola_estado)').all().some((c) => c.name === 'visto')) db.exec('ALTER TABLE cola_estado ADD COLUMN visto INTEGER'); // última vez con tráfico o ARP vivo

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
  // Clientes de cola simple que llevan rato sin tráfico: se les hace ping desde el router antes de darlos por desconectados
  let porPing = [];
  try {
    porPing = db.prepare(`SELECT c.ip FROM clientes c LEFT JOIN cola_estado e ON e.cliente_id = c.id AND e.router_id = c.router_id
      WHERE c.router_id = ? AND c.estado = 'activo' AND coalesce(c.ip, '') != '' AND coalesce(c.pppoe_usuario, '') = '' AND coalesce(c.conexion, 'cola') != 'pppoe'
        AND (e.visto IS NULL OR e.visto < ?) ORDER BY e.visto IS NULL, e.visto DESC LIMIT 8`).all(router.id, ahora() - 900).map((x) => x.ip);
  } catch { /* nada */ }
  const datos = await mk.leerTodo(router, { ping: porPing });
  // Cada cliente es la serie "c:<id>"; cada conexión adicional, "x:<id>" (con código C0010-2…)
  const clientes = db.prepare("SELECT id, id cliente_id, NULL conexion_id, codigo, nombre, pppoe_usuario, ip, conexion, 'c:' || id serie FROM clientes WHERE router_id = ? AND estado != 'retirado'").all(router.id);
  try {
    clientes.push(...db.prepare(`SELECT x.id, c.id cliente_id, x.id conexion_id, c.codigo || '-' || x.numero codigo, c.nombre, x.pppoe_usuario, x.ip, x.conexion, 'x:' || x.id serie FROM cliente_conexiones x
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

    // Cola simple: conectado si el router lo ve en el ARP (entrada dinámica completa) o si pasó tráfico por su cola.
    // Un ARP fijo (amarre) no sirve para saberlo: está aunque el equipo esté apagado.
    if (datos.arp && datos.arp.length + (datos.colas || []).length) {
      const arpVivo = new Set(datos.arp.filter((x) => x.dynamic === 'true' && x['mac-address'] && x.complete !== 'false' && x.invalid !== 'true').map((x) => x.address));
      const traficoCola = new Map(); // serie -> bytes en esta lectura
      for (const q of datos.colas || []) {
        const objetivo = String(q.target || '').split(',')[0];
        if (!/\/32$/.test(objetivo) || q.disabled === 'true') continue;
        const serie = porCom.get(q.comment) || porIp.get(objetivo); if (!serie) continue;
        const ant = previo && dt <= 600 ? previo.contadores.get(`q:${q['.id']}`) : null;
        if (!ant) continue;
        const [up, down] = String(q.bytes || '0/0').split('/').map(Number);
        traficoCola.set(serie, (up >= ant.rx ? up - ant.rx : up) + (down >= ant.tx ? down - ant.tx : down));
      }
      // Un cliente sin usar internet un rato (de noche) no está desconectado: solo cuenta como desconectado
      // si su cola lleva 20 minutos sin tráfico (y sin ARP vivo)
      const up = db.prepare(`INSERT INTO cola_estado (cliente_id, router_id, conectado, ts, visto) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(cliente_id) DO UPDATE SET router_id = excluded.router_id, ts = excluded.ts,
          visto = coalesce(excluded.visto, CASE WHEN cola_estado.router_id = excluded.router_id THEN cola_estado.visto END),
          conectado = CASE WHEN coalesce(excluded.visto, CASE WHEN cola_estado.router_id = excluded.router_id THEN cola_estado.visto END, 0) >= excluded.ts - 1200 THEN 1 ELSE 0 END`);
      for (const c of colaCli) {
        if (!c.serie.startsWith('c:')) continue;
        const vivo = arpVivo.has(c.ip) || (datos.pings || {})[c.ip] === true, bytes = traficoCola.get(c.serie);
        if (vivo || bytes > 1000) up.run(c.id, router.id, 1, t, t);
        else if (bytes !== undefined) up.run(c.id, router.id, 0, t, null); // se pudo medir su cola y no pasó nada
      }
    }
    // Registro de conexiones (Ley 53-07): PPPoE activos y equipos de IP fija que el router ve en el ARP
    try {
      const porSerie = new Map(clientes.map((c) => [c.serie, c]));
      const quien = (c) => c && { id: c.cliente_id, conexion_id: c.conexion_id, codigo: c.codigo, nombre: c.nombre };
      const vistos = datos.activos.map((a) => ({ tipo: 'pppoe', usuario: a.name, ip: a.address || null, mac: String(a['caller-id'] || '').toUpperCase() || null,
        inicio: t - segundosUptime(a.uptime), cliente: quien(porSerie.get(porUsuario.get(a.name))) }));
      const ipCli = new Map(colaCli.map((c) => [c.ip, c]));
      for (const x of datos.arp || []) {
        if (x.dynamic !== 'true' || !x['mac-address'] || x.complete === 'false' || x.invalid === 'true') continue;
        const c = ipCli.get(x.address);
        if (c) vistos.push({ tipo: 'ip', usuario: null, ip: x.address, mac: String(x['mac-address']).toUpperCase(), inicio: t, cliente: quien(c) });
      }
      registro.anotar(router, vistos, t);
    } catch (e) { console.error('Registro de conexiones:', e.message); }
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
  try { registro.limpiar(t); } catch (e) { console.error('Registro de conexiones:', e.message); }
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
// Cola simple: decide lo que vio el router en su última lectura (si fue hace poco)
const POR_COLA = `(NOT ${ES_PPP} AND ${ROUTER_OK} AND EXISTS (SELECT 1 FROM cola_estado e WHERE e.cliente_id = c.id AND e.router_id = c.router_id AND e.ts >= ${RECIENTE}))`;
const COLA_CONECTADO = `EXISTS (SELECT 1 FROM cola_estado e WHERE e.cliente_id = c.id AND e.router_id = c.router_id AND e.conectado = 1)`;
const PPP_CONECTADO = `EXISTS (SELECT 1 FROM conexiones x WHERE x.cliente_id = c.id AND x.router_id = c.router_id AND x.fin IS NULL)`;
const ANT_SABE = `(EXISTS (SELECT 1 FROM estaciones s JOIN antenas a ON a.id = s.antena_id WHERE s.cliente_id = c.id AND a.error IS NULL AND a.ultima_ts >= ${RECIENTE})
  OR EXISTS (SELECT 1 FROM antenas a WHERE a.cliente_id = c.id AND a.ultima_ts >= ${RECIENTE}))`;
const ANT_CONECTADO = `(EXISTS (SELECT 1 FROM estaciones s JOIN antenas a ON a.id = s.antena_id WHERE s.cliente_id = c.id AND s.conectada = 1 AND a.error IS NULL AND a.ultima_ts >= ${RECIENTE})
  OR EXISTS (SELECT 1 FROM antenas a WHERE a.cliente_id = c.id AND a.error IS NULL AND a.ultima_ts >= ${RECIENTE}))`;
const hayAntenas = () => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'estaciones'").get();
// Orden: 1) PPPoE por el router; 2) cola simple por el router (ARP o tráfico); 3) antenas
function sqlConectados(estado = "c.estado != 'retirado'") {
  const ant = hayAntenas() ? ` OR (NOT ${POR_PPP} AND ${ANT_CONECTADO})` : ''; // cola simple: basta que lo vea el router o su antena
  return `SELECT c.id FROM clientes c WHERE ${estado} AND ((${POR_PPP} AND ${PPP_CONECTADO}) OR (${POR_COLA} AND ${COLA_CONECTADO})${ant})`;
}
function sqlDesconectados() {
  const antNo = hayAntenas() ? `NOT ${ANT_CONECTADO}` : '1';
  const ant = hayAntenas() ? ` OR (NOT ${POR_PPP} AND NOT ${POR_COLA} AND ${ANT_SABE} AND NOT ${ANT_CONECTADO})` : '';
  return `SELECT c.id FROM clientes c WHERE c.estado = 'activo' AND ((${POR_PPP} AND NOT ${PPP_CONECTADO}) OR (${POR_COLA} AND NOT ${COLA_CONECTADO} AND ${antNo})${ant})`;
}
// Activos de los que no se sabe nada ahora: así conectados + desconectados + sin datos = activos
function sqlSinDatos() {
  return `SELECT c.id FROM clientes c WHERE c.estado = 'activo' AND c.id NOT IN (${sqlConectados("c.estado = 'activo'")}) AND c.id NOT IN (${sqlDesconectados()})`;
}
const desconectadosAhora = () => db.prepare(`SELECT COUNT(*) n FROM (${sqlDesconectados()})`).get().n;
const sinDatosAhora = () => db.prepare(`SELECT COUNT(*) n FROM (${sqlSinDatos()})`).get().n;
// Por qué no se sabe de un cliente (para la lista "Sin datos")
function porQueSinDatos(c) {
  const ppp = (c.conexion || (c.pppoe_usuario ? 'pppoe' : 'cola')) === 'pppoe';
  if (!c.router_id) return 'No tiene router asignado';
  const r = db.prepare('SELECT r.simulacion, u.ts, u.error FROM routers r LEFT JOIN router_ultima_lectura u ON u.router_id = r.id WHERE r.id = ?').get(c.router_id);
  if (!r) return 'Su router ya no existe';
  if (r.simulacion) return 'Su router está en modo simulación';
  if (!r.ts || r.ts < ahora() - 600 || r.error) return 'Su router no se ha podido leer hace rato';
  if (ppp) return 'Su usuario PPPoE no aparece en el router';
  if (!c.ip) return 'No tiene IP puesta';
  return 'El router todavía no lo ha medido (se mide en la próxima lectura) o su cola no tiene su IP';
}

function sesiones(clienteId, limite = 20) {
  return db.prepare('SELECT * FROM conexiones WHERE cliente_id = ? ORDER BY inicio DESC LIMIT ?').all(clienteId, limite);
}

function caidas(clienteId, dias = 7) {
  return db.prepare('SELECT COUNT(*) n FROM conexiones WHERE cliente_id = ? AND fin IS NOT NULL AND fin >= ?').get(clienteId, ahora() - dias * 86400).n;
}

module.exports = { ocupado: () => leyendo, sqlConectados, sqlDesconectados, sqlSinDatos, sinDatosAhora, porQueSinDatos, desconectadosAhora, leerRouter, iniciar, recolectar, sumar, inicioDia, serieTiempo, totales, mayoresConsumos, interfaces, salud, conectadosAhora, sesiones, caidas, segundosUptime, RANGOS, ahora };
