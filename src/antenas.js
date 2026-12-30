// Antenas Ubiquiti: datos, acceso (directo o por NAT del MikroTik con VPN) y lecturas cada 5 minutos.
const { db, registrar, paraCadaEmpresa, llaveBase } = require('./db');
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
CREATE TABLE IF NOT EXISTS estaciones (
  id INTEGER PRIMARY KEY,
  antena_id INTEGER NOT NULL REFERENCES antenas(id),
  mac TEXT NOT NULL UNIQUE,
  nombre TEXT, ip TEXT, senal INTEGER, senal_remota INTEGER, ccq REAL, calidad INTEGER, distancia INTEGER, tx REAL, rx REAL,
  cliente_id INTEGER REFERENCES clientes(id),
  conectada INTEGER NOT NULL DEFAULT 1,
  visto INTEGER
);
`);

// Historial de cuándo cada antena de cliente se conecta y se desconecta de su AP
db.exec(`CREATE TABLE IF NOT EXISTS estacion_eventos (id INTEGER PRIMARY KEY, antena_id INTEGER NOT NULL, mac TEXT NOT NULL, cliente_id INTEGER,
  tipo TEXT NOT NULL, ts INTEGER NOT NULL, senal INTEGER)`);
db.exec('CREATE INDEX IF NOT EXISTS estacion_eventos_mac ON estacion_eventos (mac, ts)');
db.exec('CREATE INDEX IF NOT EXISTS estacion_eventos_ant ON estacion_eventos (antena_id, ts)');
{
  const cols = db.prepare('PRAGMA table_info(estaciones)').all().map((c) => c.name);
  if (!cols.includes('enlace')) db.exec('ALTER TABLE estaciones ADD COLUMN enlace INTEGER'); // calidad del enlace (en AC, en lugar del CCQ)
  if (!cols.includes('lan')) db.exec('ALTER TABLE estaciones ADD COLUMN lan TEXT');
  if (!cols.includes('lan_visto')) db.exec('ALTER TABLE estaciones ADD COLUMN lan_visto INTEGER');
  try { if (!db.prepare('PRAGMA table_info(antenas)').all().some((c) => c.name === 'altura_equipo')) db.exec('ALTER TABLE antenas ADD COLUMN altura_equipo REAL'); } catch { /* sin tabla */ }
  if (!cols.includes('modelo')) db.exec('ALTER TABLE estaciones ADD COLUMN modelo TEXT');
  for (const c of ['cap_bajada REAL', 'cap_subida REAL', 'bytes_bajada INTEGER', 'bytes_subida INTEGER', 'bytes_ts INTEGER', 'bps_bajada INTEGER', 'bps_subida INTEGER']) {
    if (!cols.includes(c.split(' ')[0])) db.exec(`ALTER TABLE estaciones ADD COLUMN ${c}`);
  }
  const ca = db.prepare('PRAGMA table_info(antenas)').all().map((c) => c.name);
  for (const c of ['lat REAL', 'lng REAL', 'enlace_id INTEGER']) {
    if (!ca.includes(c.split(' ')[0])) db.exec(`ALTER TABLE antenas ADD COLUMN ${c}`);
  }
  for (const c of ['zonas_extra TEXT', 'inal_tx INTEGER', 'inal_rx INTEGER', 'inal_ts INTEGER', 'compartida_con TEXT']) {
    if (!ca.includes(c.split(' ')[0])) db.exec(`ALTER TABLE antenas ADD COLUMN ${c}`);
  }
}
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

async function leerAntena(id, opciones = {}) {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(id);
  if (!a) throw new Error('Antena no encontrada');
  try {
    const d = await air.leer(destino(a), a.usuario, a.clave);
    crudos.set(llaveBase(a.id), { ts: Date.now(), ...d.crudo }); delete d.crudo;
    const t = ahora();
    if (d.bytes_inal) {
      const dt = a.inal_ts ? t - a.inal_ts : 0;
      const bps = (x, y) => (dt > 10 && x != null && y != null && y >= x ? Math.round((y - x) * 8 / dt) : null);
      const ap = d.modo === 'ap';
      d.consumo = { bajada: bps(ap ? a.inal_tx : a.inal_rx, ap ? d.bytes_inal.tx : d.bytes_inal.rx), subida: bps(ap ? a.inal_rx : a.inal_tx, ap ? d.bytes_inal.rx : d.bytes_inal.tx) };
      db.prepare('UPDATE antenas SET inal_tx = ?, inal_rx = ?, inal_ts = ? WHERE id = ?').run(d.bytes_inal.tx, d.bytes_inal.rx, t, a.id);
      delete d.bytes_inal;
    }
    db.prepare(`UPDATE antenas SET ultima = ?, ultima_ts = ?, error = NULL, modelo = ?, firmware = ?, nombre_equipo = ?,
      protocolo = CASE WHEN protocolo = 'auto' THEN ? ELSE protocolo END WHERE id = ?`)
      .run(JSON.stringify(d), t, d.modelo || null, d.firmware || null, d.nombre_equipo || null, d.proto, a.id);
    if (d.modo === 'ap') guardarEstaciones(a.id, d.estaciones, t);
    db.prepare(`INSERT OR REPLACE INTO antena_lecturas (antena_id, ts, senal, ruido, ccq, calidad, capacidad, tx, rx, estaciones)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(a.id, Math.floor(t / 60) * 60, d.senal, d.ruido, d.ccq, d.calidad, d.capacidad, d.tx, d.rx, d.estaciones.length);
    return d;
  } catch (e) {
    // Muchas antenas tienen la web solo por HTTP (80): si el 443 rechaza y está en "Detectar", se pasa a HTTP/80.
    // También si el 443 no contesta (algunas antenas tienen la web solo por HTTP y no responden nada por el 443).
    if (!opciones.sinCambio && /rechazó|no respondió/.test(e.message) && a.puerto_web === 443 && a.protocolo === 'auto') {
      db.prepare("UPDATE antenas SET puerto_web = 80, protocolo = 'http' WHERE id = ?").run(a.id);
      let ultimo = e;
      try {
        if (a.acceso === 'nat') await prepararAcceso(a.id);
        // El router tarda un momento en aplicar la regla nueva: se reintenta unas veces.
        for (const espera of [800, 2000, 4000]) {
          await new Promise((ok) => setTimeout(ok, espera));
          try { return await leerAntena(a.id, { sinCambio: true }); } catch (e2) { ultimo = e2; if (e2.auth) break; }
        }
      } catch (e3) { ultimo = e3; }
      db.prepare("UPDATE antenas SET puerto_web = 443, protocolo = 'auto' WHERE id = ?").run(a.id);
      if (a.acceso === 'nat') await prepararAcceso(a.id).catch(() => {});
      const msg = `No responde por HTTPS (443) ni por HTTP (80): ${ultimo.message || ultimo}`;
      db.prepare('UPDATE antenas SET error = ?, ultima_ts = ? WHERE id = ?').run(msg, ahora(), a.id);
      const err = new Error(msg); err.auth = ultimo.auth; throw err;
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
    const caidas = require('./caidas');
    const lista = db.prepare('SELECT * FROM antenas').all();
    // AP y enlaces se vigilan (caídas con aviso); las antenas de clientes no.
    const vigilar = (a, ok, e) => {
      if (!['ap', 'ptp'].includes(a.tipo)) return;
      const r = a.router_id ? db.prepare('SELECT simulacion FROM routers WHERE id = ?').get(a.router_id) : null;
      if (r && r.simulacion) return;
      try { if (ok) caidas.lecturaOk('antena', a); else if (!(e && e.auth)) caidas.lecturaFallida('antena', a, e && e.message); } catch (er) { console.error('Caídas:', er.message); }
      if (ok && a.tipo === 'ap') { try { require('./calidad').trasLectura(a); } catch (er) { console.error('Calidad:', er.message); } }
    };
    for (let i = 0; i < lista.length; i += 5) {
      await Promise.all(lista.slice(i, i + 5).map((a) => leerAntena(a.id).then(() => vigilar(a, true)).catch((e) => vigilar(a, false, e))));
    }
    db.prepare('DELETE FROM antena_lecturas WHERE ts < ?').run(ahora() - 30 * 86400);
  } finally { leyendo = false; }
}

function iniciar() {
  setTimeout(() => paraCadaEmpresa(leerTodas), 15000);
  setInterval(() => paraCadaEmpresa(leerTodas), 2 * 60 * 1000);
}

function historial(id, horas = 24) {
  const paso = horas > 48 ? 3600 : 300;
  return db.prepare(`SELECT ts - (ts % ?) t, ROUND(AVG(senal)) senal, ROUND(AVG(ruido)) ruido, ROUND(AVG(calidad)) calidad, ROUND(AVG(ccq)) ccq
    FROM antena_lecturas WHERE antena_id = ? AND ts >= ? GROUP BY t ORDER BY t`).all(paso, id, ahora() - horas * 3600);
}

// Equipos (CPE) conectados a un AP: se guardan por MAC para poder vincularlos con clientes.
function guardarEstaciones(antenaId, lista, t) {
  const up = db.prepare(`INSERT INTO estaciones (antena_id, mac, nombre, ip, senal, senal_remota, ccq, enlace, calidad, distancia, tx, rx, lan, modelo, conectada, visto)
    VALUES (@antena_id, @mac, @nombre, @ip, @senal, @senal_remota, @ccq, @enlace, @calidad, @distancia, @tx, @rx, @lan, @modelo, 1, @visto)
    ON CONFLICT(mac) DO UPDATE SET antena_id = excluded.antena_id, nombre = excluded.nombre, ip = COALESCE(NULLIF(excluded.ip, ''), ip),
      senal = excluded.senal, senal_remota = excluded.senal_remota, ccq = excluded.ccq, enlace = excluded.enlace, calidad = excluded.calidad, distancia = excluded.distancia,
      tx = excluded.tx, rx = excluded.rx, lan = COALESCE(excluded.lan, lan), lan_visto = CASE WHEN excluded.lan IS NOT NULL THEN excluded.visto ELSE lan_visto END, modelo = COALESCE(excluded.modelo, modelo), conectada = 1, visto = excluded.visto`);
  const macs = [];
  const prev = db.prepare('SELECT bytes_bajada, bytes_subida, bytes_ts, conectada, antena_id, cliente_id FROM estaciones WHERE mac = ?');
  const evento = db.prepare('INSERT INTO estacion_eventos (antena_id, mac, cliente_id, tipo, ts, senal) VALUES (?, ?, ?, ?, ?, ?)');
  const tasa = db.prepare('UPDATE estaciones SET cap_bajada = ?, cap_subida = ?, bytes_bajada = ?, bytes_subida = ?, bytes_ts = ?, bps_bajada = ?, bps_subida = ? WHERE mac = ?');
  for (const e of lista) {
    if (!e.mac) continue;
    const mac = String(e.mac).toUpperCase();
    macs.push(mac);
    const p = prev.get(mac);
    const dt = p && p.bytes_ts ? t - p.bytes_ts : 0;
    const bps = (a, b) => (dt > 10 && a != null && b != null && b >= a ? Math.round((b - a) * 8 / dt) : null);
    e._bps = [p ? bps(p.bytes_bajada, e.bytes_bajada) : null, p ? bps(p.bytes_subida, e.bytes_subida) : null];
    // Se conectó (era nueva, estaba desconectada o se pasó a este AP)
    if (!p || !p.conectada || p.antena_id !== antenaId) evento.run(antenaId, mac, p ? p.cliente_id : null, p && p.conectada && p.antena_id !== antenaId ? 'cambio' : 'conecta', t, e.senal ?? null);
    up.run({ antena_id: antenaId, mac, nombre: e.nombre || null, ip: e.ip && e.ip !== '0.0.0.0' ? e.ip : null, senal: e.senal, senal_remota: e.senal_remota, ccq: e.ccq, enlace: e.enlace ?? null,
      calidad: e.calidad, distancia: e.distancia, tx: e.tx, rx: e.rx, lan: e.lan && e.lan.length ? JSON.stringify(e.lan) : null, modelo: e.modelo || null, visto: t });
    tasa.run(e.cap_bajada, e.cap_subida, e.bytes_bajada, e.bytes_subida, t, e._bps[0], e._bps[1], mac);
    delete e._bps;
  }
  // Las que estaban conectadas a este AP y ya no aparecen: se desconectaron
  const fuera = `antena_id = ? AND conectada = 1 AND mac NOT IN (${macs.map(() => '?').join(',') || "''"})`;
  for (const x of db.prepare(`SELECT mac, cliente_id, senal FROM estaciones WHERE ${fuera}`).all(antenaId, ...macs)) evento.run(antenaId, x.mac, x.cliente_id, 'desconecta', t, x.senal ?? null);
  db.prepare(`UPDATE estaciones SET conectada = 0 WHERE ${fuera}`).run(antenaId, ...macs);
}
// Cuándo se conectó y se desconectó (de un AP o de una antena de cliente por su MAC)
function historialConexiones({ antenaId, mac, desde } = {}, limite = 60) {
  const w = [], p = [];
  if (antenaId) { w.push('v.antena_id = ?'); p.push(antenaId); }
  if (mac) { w.push('v.mac = ?'); p.push(String(mac).toUpperCase()); }
  if (desde) { w.push('v.ts >= ?'); p.push(desde); }
  return db.prepare(`SELECT v.*, e.nombre equipo, a.nombre ap, c.codigo, c.nombre cliente FROM estacion_eventos v LEFT JOIN estaciones e ON e.mac = v.mac
    LEFT JOIN antenas a ON a.id = v.antena_id LEFT JOIN clientes c ON c.id = COALESCE(v.cliente_id, e.cliente_id)
    ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY v.ts DESC, v.id DESC LIMIT ?`).all(...p, limite);
}
// Cuántas veces se cayó en las últimas 24 h (para marcar las antenas que se desconectan mucho)
function caidas24h(mac) {
  return db.prepare("SELECT COUNT(*) n FROM estacion_eventos WHERE mac = ? AND tipo = 'desconecta' AND ts >= ?").get(String(mac).toUpperCase(), Math.floor(Date.now() / 1000) - 86400).n;
}

// Sugiere el cliente de un equipo: por IP, por usuario PPPoE o por nombre igual al del equipo.
function sugerirCliente(e) {
  const n = String(e.nombre || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  return db.prepare(`SELECT id, codigo, nombre FROM clientes WHERE estado != 'retirado' AND id NOT IN (SELECT cliente_id FROM estaciones WHERE cliente_id IS NOT NULL)
    AND ((? != '' AND ip = ?) OR (length(?) >= 3 AND (lower(pppoe_usuario) = ? OR lower(codigo) = ?))) LIMIT 1`).get(e.ip || '', e.ip || '', n, n, n) || null;
}

// Vincula un equipo con un cliente (un cliente tiene un solo equipo de antena).
function vincular(estacionId, clienteId) {
  if (clienteId) db.prepare('UPDATE estaciones SET cliente_id = NULL WHERE cliente_id = ? AND id != ?').run(clienteId, estacionId);
  db.prepare('UPDATE estaciones SET cliente_id = ? WHERE id = ?').run(clienteId || null, estacionId);
}

// Papel de un equipo que no es cliente: antena registrada con esa IP, o lo que se le asignó en un router (router, antena u otro equipo).
function rolDeEquipo(ip, macs) {
  const ipN = String(ip || '').trim();
  if (ipN) {
    const a = db.prepare('SELECT id, nombre, tipo FROM antenas WHERE ip = ?').get(ipN);
    if (a) return { tipo: 'antena', id: a.id, nombre: a.nombre, enlace: '/antenas/' + a.id, txt: a.tipo === 'ptp' ? 'Enlace' : a.tipo === 'ap' ? 'AP' : 'Antena' };
  }
  const lista = (macs || []).map((m) => String(m || '').toUpperCase()).filter(Boolean);
  const q = db.prepare(`SELECT q.*, r2.nombre r_nombre, a2.nombre a_nombre, c2.nombre c_nombre FROM equipos_red q
    LEFT JOIN routers r2 ON q.tipo = 'router' AND r2.id = q.ref_id LEFT JOIN antenas a2 ON q.tipo = 'antena' AND a2.id = q.ref_id LEFT JOIN clientes c2 ON q.tipo = 'cliente' AND c2.id = q.ref_id
    WHERE ${lista.length ? 'q.mac IN (' + lista.map(() => '?').join(',') + ')' + (ipN ? ' OR ' : '') : ''}${ipN ? 'q.ip = ?' : ''} ORDER BY q.id DESC LIMIT 1`);
  if (!lista.length && !ipN) return null;
  const m = q.get(...lista, ...(ipN ? [ipN] : []));
  if (!m) return null;
  if (m.tipo === 'router') return { tipo: 'router', id: m.ref_id, nombre: m.r_nombre, enlace: '/routers/' + m.ref_id + '/ver', txt: 'Router', nota: m.nota, asig: m.id };
  if (m.tipo === 'antena') return { tipo: 'antena', id: m.ref_id, nombre: m.a_nombre, enlace: '/antenas/' + m.ref_id, txt: 'Antena', nota: m.nota, asig: m.id };
  if (m.tipo === 'cliente') return { tipo: 'cliente', id: m.ref_id, nombre: m.c_nombre, enlace: '/clientes/' + m.ref_id, txt: 'Cliente', nota: m.nota, asig: m.id };
  return { tipo: 'otro', nombre: m.nombre, txt: m.clase || 'Equipo de la red', nota: m.nota, asig: m.id };
}

function estacionesDe(antenaId) {
  return db.prepare(`SELECT e.*, c.nombre cliente, c.codigo FROM estaciones e LEFT JOIN clientes c ON c.id = e.cliente_id
    WHERE e.antena_id = ? ORDER BY e.conectada DESC, e.senal IS NULL, e.senal`).all(antenaId).map((e) => {
    const lan = leerLan(e.lan);
    const rol = e.cliente_id ? null : rolDeEquipo(e.ip, [e.mac, ...lan.map((p) => p.mac)]);
    return { ...e, lan, rol, sug: e.cliente_id || rol ? null : sugerirCliente(e) };
  });
}

function leerLan(t) { try { return t ? JSON.parse(t) : []; } catch { return []; } }

async function vivo(id) {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(id);
  if (!a) throw new Error('Antena no encontrada');
  const des = destino(a);
  if (!des.proto) des.proto = a.puerto_web === 80 ? 'http' : 'https';
  return air.muestrear(des, a.usuario, a.clave, 3);
}

async function reiniciar(id) {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(id);
  if (!a) throw new Error('Antena no encontrada');
  const des = destino(a);
  if (!des.proto) des.proto = a.puerto_web === 80 ? 'http' : 'https';
  return air.reiniciar(des, a.usuario, a.clave);
}

// Reinicia la antena de un cliente (CPE): abre un acceso temporal por el router del AP y entra con las
// claves guardadas en Configuración (una para M5/airOS 6 y otra para AC/airOS 8); al terminar quita el acceso.
const reiniciarEstacion = (estacionId, deps) => conCpe(estacionId, deps, (des, u, c) => air.reiniciar(des, u, c));
// Leer la antena del cliente: primero su AP (sin tocar nada); si el AP no dice cómo está su LAN, se lee el equipo mismo
// por el mismo acceso temporal que usa Reiniciar
async function leerEstacion(estacionId, deps) {
  const e0 = db.prepare('SELECT * FROM estaciones WHERE id = ?').get(estacionId);
  if (!e0) throw new Error('Equipo no encontrado');
  let ap = null;
  try { ap = await leerAntena(e0.antena_id); } catch (er) { ap = { error: er.message }; }
  const e = db.prepare('SELECT * FROM estaciones WHERE id = ?').get(estacionId);
  if (!e.conectada) return { e, ap, directo: false, aviso: 'El AP no lo ve conectado ahora' };
  if (ap && !ap.error && e.visto >= ahora() - 120 && e.lan_visto && e.lan_visto >= ahora() - 120) return { e, ap, directo: false };
  try {
    const d = await conCpe(estacionId, deps, (des, u, c) => air.leer(des, u, c));
    if (d && d.lan) db.prepare('UPDATE estaciones SET lan = ?, lan_visto = ? WHERE id = ?').run(d.lan.length ? JSON.stringify(d.lan) : null, ahora(), estacionId);
    return { e: db.prepare('SELECT * FROM estaciones WHERE id = ?').get(estacionId), ap, directo: true };
  } catch (er) { return { e, ap, directo: false, aviso: er.message }; }
}
async function conCpe(estacionId, { config, mk }, accion) {
  const e = db.prepare('SELECT * FROM estaciones WHERE id = ?').get(estacionId);
  if (!e) throw new Error('Equipo no encontrado');
  if (!e.ip) throw new Error('El equipo no reporta su IP en el AP; no se puede llegar a él');
  const ap = db.prepare('SELECT * FROM antenas WHERE id = ?').get(e.antena_id);
  const router = ap && ap.router_id ? db.prepare('SELECT * FROM routers WHERE id = ?').get(ap.router_id) : null;
  if (!router) throw new Error('El AP de este equipo no tiene router asignado');
  if (router.simulacion) throw new Error(`${router.nombre} está en modo simulación`);
  const cfg = config();
  const usuario = cfg.cpe_usuario || 'ubnt';
  const esAC = /\bAC\b|5AC|AC[ -]?Gen|Gen ?2|LTU|airMAX AC/i.test(`${e.modelo || ''} ${e.nombre || ''}`);
  const claves = [...new Set((esAC ? [cfg.cpe_clave_ac, cfg.cpe_clave_m] : [cfg.cpe_clave_m, cfg.cpe_clave_ac]).filter(Boolean))];
  if (!claves.length) throw new Error('Falta guardar la clave de las antenas de clientes en Configuración');
  const comentario = `AuraNet cpe ${e.id}`;
  const puerto_nat = 39000 + (e.id % 900);
  let ultimo = null;
  try {
    for (const [proto, puerto] of [['https', 443], ['http', 80]]) {
      try { await mk.natAcceso(router, { comentario, ip: e.ip, puerto, puerto_nat }); } catch (er) {
        throw new Error(`no se pudo abrir el acceso por ${router.nombre}: ${er.message || (er.errno === -111 ? 'el router rechazó la conexión' : 'no se llega al router')}`);
      }
      for (const clave of claves) {
        try {
          const r = await accion({ host: router.vpn_ip || router.host, port: puerto_nat, proto }, usuario, clave);
          return r && typeof r === 'object' && !Array.isArray(r) && r.modo !== undefined ? r : { equipo: e.nombre || e.mac, ip: e.ip, ...(r && typeof r === 'object' ? r : {}) };
        } catch (er) {
          ultimo = er;
          if (!/incorrect|sesión|permisos/i.test(er.message)) break; // no responde por este puerto: probar el otro
        }
      }
    }
  } finally {
    mk.quitarNat(router, comentario).catch(() => {});
  }
  throw new Error(ultimo && /incorrect/i.test(ultimo.message) ? 'Ninguna de las claves guardadas sirvió para este equipo' : `No responde (${ultimo ? ultimo.message : 'sin respuesta'})`);
}

// Zonas: una antena la ve quien atiende su zona, la zona de su cliente o una de sus "zonas extra" (enlaces compartidos).
function zonasDe(a) {
  const z = new Set();
  if (a.zona_id) z.add(a.zona_id);
  try { for (const x of JSON.parse(a.zonas_extra || '[]')) z.add(Number(x)); } catch { /* nada */ }
  if (a.cliente_id) { const c = db.prepare('SELECT zona_id FROM clientes WHERE id = ?').get(a.cliente_id); if (c && c.zona_id) z.add(c.zona_id); }
  return z;
}
const visible = (a, zonas) => !zonas || [...zonasDe(a)].some((z) => zonas.includes(z));

const crudos = new Map();
module.exports = { ocupado: () => leyendo, leerEstacion, historialConexiones, caidas24h, rolDeEquipo, reiniciarEstacion, reiniciar, vivo, zonasDe, visible, leerLan, crudos, guardarEstaciones, sugerirCliente, vincular, estacionesDe, prepararAcceso, quitarAcceso, leerAntena, leerTodas, iniciar, historial, puertoLibre, calificar: air.calificar };
