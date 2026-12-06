// Antenas Ubiquiti: datos, acceso (directo o por NAT del MikroTik con VPN) y lecturas cada 5 minutos.
const { db, registrar } = require('./db');
const mk = require('./mikrotik');
const air = require('./airos');

db.exec(`
CREATE TABLE IF NOT EXISTS antenas (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,
  tipo TEXT NOT NULL DEFAULT 'cpe',          -- ap | cpe | ptp
  ip TEXT NOT NULL,
  puerto_web INTEGER NOT NULL DEFAULT 443,
  protocolo TEXT NOT NULL DEFAULT 'auto',    -- auto | https | http
  usuario TEXT NOT NULL DEFAULT 'ubnt',
  clave TEXT NOT NULL DEFAULT '',
  router_id INTEGER REFERENCES routers(id),
  acceso TEXT NOT NULL DEFAULT 'nat',        -- nat (por la VPN del router) | directa
  puerto_nat INTEGER,
  cliente_id INTEGER REFERENCES clientes(id),
  zona_id INTEGER REFERENCES zonas(id),
  notas TEXT,
  modelo TEXT, firmware TEXT, nombre_equipo TEXT,
  ultima TEXT,           -- JSON de la última lectura
  ultima_ts INTEGER,
  error TEXT,
  creada TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS antena_lecturas (
  antena_id INTEGER NOT NULL, ts INTEGER NOT NULL,
  senal INTEGER, ruido INTEGER, ccq REAL, calidad INTEGER, capacidad INTEGER, tx REAL, rx REAL, estaciones INTEGER,
  PRIMARY KEY (antena_id, ts)
) WITHOUT ROWID;
`);

const ahora = () => Math.floor(Date.now() / 1000);

function destino(a) {
  const proto = a.protocolo === 'auto' ? null : a.protocolo;
  if (a.acceso === 'directa') return { host: a.ip, port: a.puerto_web, proto };
  const r = a.router_id ? db.prepare('SELECT * FROM routers WHERE id = ?').get(a.router_id) : null;
  if (!r || r.conexion !== 'vpn' || !r.vpn_ip) throw new Error('Para entrar por el router, el router tiene que estar conectado por VPN');
  return { host: r.vpn_ip, port: a.puerto_nat, proto };
}

function puertoLibre() {
  const usados = new Set(db.prepare('SELECT puerto_nat FROM antenas WHERE puerto_nat IS NOT NULL').all().map((x) => x.puerto_nat));
  for (let p = 20001; p < 29999; p++) if (!usados.has(p)) return p;
  throw new Error('No quedan puertos');
}

// Crea o rehace la regla NAT en el router (solo acceso por router).
async function prepararAcceso(antenaId) {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(antenaId);
  if (a.acceso !== 'nat') return { pasos: ['Acceso directo: no hace falta NAT'] };
  if (!a.puerto_nat) { db.prepare('UPDATE antenas SET puerto_nat = ? WHERE id = ?').run(puertoLibre(), a.id); }
  const b = db.prepare('SELECT * FROM antenas WHERE id = ?').get(antenaId);
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(b.router_id);
  if (!r) throw new Error('Elige el router por el que se llega a la antena');
  if (r.conexion !== 'vpn') throw new Error('El router no está conectado por VPN: usa acceso directo o conéctalo por VPN');
  if (r.simulacion) throw new Error(`${r.nombre} está en modo simulación y no se le envía nada. Ponlo en modo real (Routers → Verificar conexión → "Usar este router de verdad") y luego pulsa "Rehacer acceso"`);
  return mk.natAntena(r, b);
}

async function quitarAcceso(a) {
  if (a.acceso !== 'nat' || !a.router_id) return;
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(a.router_id);
  if (r && r.conexion === 'vpn' && !r.simulacion) await mk.quitarNatAntena(r, a.id).catch(() => {});
}

async function leerAntena(id) {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(id);
  if (!a) throw new Error('Antena no encontrada');
  try {
    const d = await air.leer(destino(a), a.usuario, a.clave);
    crudos.set(a.id, { ts: Date.now(), ...d.crudo }); delete d.crudo;
    const t = ahora();
    db.prepare(`UPDATE antenas SET ultima = ?, ultima_ts = ?, error = NULL, modelo = ?, firmware = ?, nombre_equipo = ?,
      protocolo = CASE WHEN protocolo = 'auto' THEN ? ELSE protocolo END WHERE id = ?`)
      .run(JSON.stringify(d), t, d.modelo || null, d.firmware || null, d.nombre_equipo || null, d.proto, a.id);
    db.prepare(`INSERT OR REPLACE INTO antena_lecturas (antena_id, ts, senal, ruido, ccq, calidad, capacidad, tx, rx, estaciones)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(a.id, Math.floor(t / 60) * 60, d.senal, d.ruido, d.ccq, d.calidad, d.capacidad, d.tx, d.rx, d.estaciones.length);
    return d;
  } catch (e) {
    // Muchas antenas tienen la web solo por HTTP (80): si el 443 rechaza y está en "Detectar", se pasa a HTTP/80.
    if (/rechazó/.test(e.message) && a.puerto_web === 443 && a.protocolo === 'auto') {
      db.prepare("UPDATE antenas SET puerto_web = 80, protocolo = 'http' WHERE id = ?").run(a.id);
      try {
        if (a.acceso === 'nat') await prepararAcceso(a.id);
        return await leerAntena(a.id);
      } catch (e2) {
        db.prepare("UPDATE antenas SET puerto_web = 443, protocolo = 'auto' WHERE id = ?").run(a.id);
        if (a.acceso === 'nat') await prepararAcceso(a.id).catch(() => {});
        db.prepare('UPDATE antenas SET error = ?, ultima_ts = ? WHERE id = ?').run(String(e.message || e), ahora(), a.id);
        throw e;
      }
    }
    db.prepare('UPDATE antenas SET error = ?, ultima_ts = ? WHERE id = ?').run(String(e.message || e), ahora(), a.id);
    throw e;
  }
}

let leyendo = false;
async function leerTodas() {
  if (leyendo) return;
  leyendo = true;
  try {
    const ids = db.prepare('SELECT id FROM antenas').all().map((x) => x.id);
    for (let i = 0; i < ids.length; i += 5) await Promise.all(ids.slice(i, i + 5).map((id) => leerAntena(id).catch(() => {})));
    db.prepare('DELETE FROM antena_lecturas WHERE ts < ?').run(ahora() - 30 * 86400);
  } finally { leyendo = false; }
}

function iniciar() {
  setTimeout(() => leerTodas().catch(() => {}), 15000);
  setInterval(() => leerTodas().catch(() => {}), 5 * 60 * 1000);
}

function historial(id, horas = 24) {
  const paso = horas > 48 ? 3600 : 300;
  return db.prepare(`SELECT ts - (ts % ?) t, ROUND(AVG(senal)) senal, ROUND(AVG(ruido)) ruido, ROUND(AVG(calidad)) calidad, ROUND(AVG(ccq)) ccq
    FROM antena_lecturas WHERE antena_id = ? AND ts >= ? GROUP BY t ORDER BY t`).all(paso, id, ahora() - horas * 3600);
}

const crudos = new Map();
module.exports = { crudos, prepararAcceso, quitarAcceso, leerAntena, leerTodas, iniciar, historial, puertoLibre, calificar: air.calificar };
