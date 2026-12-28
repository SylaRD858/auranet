// OLT HiOSO EPON (HA7304 / HA7302 y similares) por SNMP v2c.
// Lee cada 5 minutos: ONUs con nombre, MAC, estado (en línea / caída), potencia Rx (dBm) y distancia.
// Referencia de OIDs: base 1.3.6.1.4.1.25355.3.2.6 — índices {PON}.{ONU} (HA7302: PON siempre 1).
const snmp = require('net-snmp');
const { db, registrar, paraCadaEmpresa } = require('./db');
const mk = require('./mikrotik');

db.exec(`
CREATE TABLE IF NOT EXISTS olts (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,
  marca TEXT NOT NULL DEFAULT 'hioso',
  ip TEXT NOT NULL,
  comunidad TEXT NOT NULL DEFAULT '',
  puerto_snmp INTEGER NOT NULL DEFAULT 161,
  router_id INTEGER REFERENCES routers(id),
  acceso TEXT NOT NULL DEFAULT 'nat',
  puerto_nat INTEGER,
  modelo TEXT, firmware TEXT, nombre_sistema TEXT, uptime INTEGER,
  ultima_ts INTEGER, error TEXT,
  creada TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS onus (
  id INTEGER PRIMARY KEY,
  olt_id INTEGER NOT NULL REFERENCES olts(id),
  pon INTEGER NOT NULL, onu INTEGER NOT NULL,
  mac TEXT, nombre TEXT, estado TEXT, rx REAL, distancia INTEGER,
  cliente_id INTEGER REFERENCES clientes(id),
  visto INTEGER, en_linea_desde INTEGER, caida_desde INTEGER, faltas INTEGER NOT NULL DEFAULT 0,
  UNIQUE (olt_id, pon, onu)
);
CREATE TABLE IF NOT EXISTS onu_lecturas (
  onu_id INTEGER NOT NULL, ts INTEGER NOT NULL, rx REAL, en_linea INTEGER,
  PRIMARY KEY (onu_id, ts)
) WITHOUT ROWID;
`);

{
  const co = db.prepare('PRAGMA table_info(olts)').all().map((c) => c.name);
  if (!co.includes('lat')) db.exec('ALTER TABLE olts ADD COLUMN lat REAL');
  if (!co.includes('lng')) db.exec('ALTER TABLE olts ADD COLUMN lng REAL');
  // Lectura por la página web (OLT sin SNMP): usuario/clave de la web y su propio NAT TCP.
  if (!co.includes('lectura')) db.exec("ALTER TABLE olts ADD COLUMN lectura TEXT NOT NULL DEFAULT 'snmp'");
  if (!co.includes('usuario_web')) db.exec('ALTER TABLE olts ADD COLUMN usuario_web TEXT');
  if (!co.includes('clave_web')) db.exec('ALTER TABLE olts ADD COLUMN clave_web TEXT');
  if (!co.includes('puerto_web')) db.exec('ALTER TABLE olts ADD COLUMN puerto_web INTEGER NOT NULL DEFAULT 80');
  if (!co.includes('puerto_nat_web')) db.exec('ALTER TABLE olts ADD COLUMN puerto_nat_web INTEGER');
  const cu = db.prepare('PRAGMA table_info(onus)').all().map((c) => c.name);
  if (!cu.includes('temp')) db.exec('ALTER TABLE onus ADD COLUMN temp REAL');
  if (!cu.includes('tx')) db.exec('ALTER TABLE onus ADD COLUMN tx REAL');
  if (!cu.includes('conexion_id')) db.exec('ALTER TABLE onus ADD COLUMN conexion_id INTEGER'); // servicio del cliente: 0 = el principal, otro = cliente_conexiones.id, vacío = no se sabe
}

const BASE = '1.3.6.1.4.1.25355.3.2.6';
const COL = {
  nombre: `${BASE}.3.2.1.37.1`,
  mac: `${BASE}.3.2.1.11.1`,
  estado: `${BASE}.3.2.1.39.1`,
  distancia: `${BASE}.3.2.1.25.1`,
  rx: `${BASE}.14.2.1.8.1`,
};
const FIRMA = '1.3.6.1.4.1.25355.3.1.8.1.1.2.1';
const SYS = { descr: '1.3.6.1.2.1.1.1.0', uptime: '1.3.6.1.2.1.1.3.0', nombre: '1.3.6.1.2.1.1.5.0', objeto: '1.3.6.1.2.1.1.2.0' };
const COMUNIDADES_FABRICA = ['public', 'SNMPREAD', 'private', 'hioso'];

const ahora = () => Math.floor(Date.now() / 1000);
const texto = (v) => (Buffer.isBuffer(v) ? v.toString('latin1') : v == null ? '' : String(v)).replace(/\0/g, '').trim();
const macBonita = (m) => { const h = texto(m).replace(/[^0-9a-f]/gi, ''); return h.length === 12 ? h.toUpperCase().match(/../g).join(':') : texto(m); };

function sesion(destino, comunidad) {
  return snmp.createSession(destino.host, comunidad, { port: destino.port, version: snmp.Version2c, timeout: 5000, retries: 2 });
}
const get = (s, oids) => new Promise((ok, mal) => s.get(oids, (e, vb) => (e ? mal(e) : ok(vb))));
function walk(s, oid) {
  return new Promise((ok, mal) => {
    const filas = [];
    s.subtree(oid, 20, (vbs) => { for (const vb of vbs) if (!snmp.isVarbindError(vb)) filas.push(vb); }, (e) => (e ? mal(e) : ok(filas)));
  });
}

// Índice {PON}.{ONU} al final del OID
const indice = (oid, base) => { const p = oid.slice(base.length + 1).split('.').map(Number); return p.length >= 2 ? [p[p.length - 2], p[p.length - 1]] : [1, p[0]]; };

// Lee la OLT. walkFn/getFn se pueden cambiar en pruebas.
async function consultar(destino, comunidad, { walkFn = walk, getFn = get } = {}) {
  const s = sesion(destino, comunidad);
  try {
    const sys = await getFn(s, [SYS.descr, SYS.uptime, SYS.nombre, SYS.objeto]);
    let firma = '';
    try { firma = texto((await getFn(s, [FIRMA]))[0].value); } catch { /* opcional */ }
    if (!/HA\d/i.test(firma)) { try { const f = (await walkFn(s, FIRMA.replace(/\.1$/, ''))).find((vb) => /HA\d/i.test(texto(vb.value))); if (f) firma = texto(f.value); } catch { /* opcional */ } }
    const cols = {};
    for (const [k, oid] of Object.entries(COL)) {
      cols[k] = new Map();
      try { for (const vb of await walkFn(s, oid)) cols[k].set(indice(vb.oid, oid).join('.'), vb.value); } catch (e) { if (k === 'nombre' || k === 'estado') throw e; }
    }
    const claves = new Set([...cols.nombre.keys(), ...cols.estado.keys(), ...cols.mac.keys()]);
    const onus = [...claves].map((k) => {
      const [pon, onu] = k.split('.').map(Number);
      const rxT = texto(cols.rx.get(k));
      const rx = /^-?\d+(\.\d+)?$/.test(rxT) && Number(rxT) !== 0 ? Number(rxT) : null;
      const est = Number(texto(cols.estado.get(k)) || cols.estado.get(k));
      return { pon, onu, nombre: texto(cols.nombre.get(k)), mac: macBonita(cols.mac.get(k)), estado: est === 1 ? 'en_linea' : est === 2 ? 'caida' : 'desconocido',
        rx: rx != null && Math.abs(rx) >= 100 ? rx / 100 : rx, distancia: Number(texto(cols.distancia.get(k))) || null };
    }).sort((a, b) => a.pon - b.pon || a.onu - b.onu);
    const descr = texto(sys[0].value);
    const modelo = (firma.match(/HA\d{4}\w*/i) || descr.match(/HA\d{4}\w*/i) || [''])[0];
    return { sistema: { descr, uptime: Math.floor(Number(sys[1].value) / 100) || null, nombre: texto(sys[2].value), objeto: texto(sys[3].value), firma, modelo,
      firmware: firma.split('/')[0] || '' }, onus };
  } finally { s.close(); }
}

// Prueba la comunidad configurada y, si falla, las de fábrica.
async function consultarConComunidad(destino, comunidad, opciones) {
  const lista = [comunidad, ...COMUNIDADES_FABRICA].filter((c, i, a) => c && a.indexOf(c) === i);
  let ultimo;
  for (const c of lista) {
    try { return { ...(await consultar(destino, c, opciones)), comunidad: c }; }
    catch (e) { ultimo = e; }
  }
  const m = String(ultimo && ultimo.message || ultimo);
  throw new Error(/timed? ?out|RequestTimedOut/i.test(m) ? 'La OLT no respondió por SNMP (revisa la IP, que SNMP esté activo y la comunidad)' : m);
}

// ---------- Lectura por la página web (HiOSO sin SNMP) ----------
// La web habla con /sw.cgi por POST ("get=…"/"set=…") y responde XML con <item …/>.
// Entrada: set=login&user=base64("usuario&clave") → <item value="0"/> si entró.
// Lista por PON: get=info&sysUnit=1&ponport=N&displayfunc=displayAll → <item onu="16 campos separados por coma"/>
const attrs = (tag) => { const o = {}; for (const m of tag.matchAll(/([\w-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) o[m[1]] = m[3] != null ? m[3] : m[4]; return o; };
const itemsXml = (xml, etiqueta = 'item') => [...String(xml).matchAll(new RegExp(`<${etiqueta}\\b([^>]*)>`, 'gi'))].map((m) => attrs(m[1]));
const numero = (v) => { const t = String(v == null ? '' : v).trim(); return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null; };

// Convierte una fila "onu" (16 campos) de la web en ONU
function onuWeb(csv, ponPedido) {
  const f = String(csv).split(',').map((x) => x.trim());
  const m = (f[0] || '').match(/(\d+)\/(\d+):(\d+)/);
  const pon = m ? Number(m[2]) : ponPedido;
  const onu = m ? Number(m[3]) : Number((f[0] || '').split(/[:/]/).pop());
  if (!onu) return null;
  const est = (f[3] || '').toLowerCase();
  const crudo = numero(f[10]);
  let distancia = null;
  if (crudo != null) { const d = crudo * 1.6393; distancia = Math.round(d > 157 ? d - 157 : 1); }
  const vivo = est === 'up' || est === 'loopdetected';
  const rx = vivo ? numero(f[15]) : null;
  return { pon, onu, nombre: !f[1] || /^na$/i.test(f[1]) ? '' : f[1], mac: macBonita(f[2]),
    estado: est === 'up' ? 'en_linea' : est === 'loopdetected' ? 'en_linea' : 'caida', lazo: est === 'loopdetected',
    rx, tx: vivo ? numero(f[14]) : null, temp: vivo ? numero(f[11]) : null, distancia };
}

// Petición como la hace el navegador. Algunas OLT cortan la conexión si faltan cabeceras de navegador
// o si llega con keep-alive; por eso se manda con Connection: close y, si cuelga, se reintenta en HTTP/1.0 crudo.
function cabecerasWeb(destino, cuerpo, cookie) {
  const host = destino.hostHeader || destino.host;
  return { Host: host, 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    'Content-Type': 'uni_mars_ap', 'X-Requested-With': 'XMLHttpRequest', Accept: '*/*', Origin: `http://${host}`, Referer: `http://${host}${destino.referer || '/'}`,
    'Content-Length': String(Buffer.byteLength(cuerpo)), Connection: 'close', ...(cookie ? { Cookie: cookie } : {}) };
}
function errorWeb(e) {
  const m = String(e && e.message || e);
  if (/timeout|ETIMEDOUT|EHOSTUNREACH/i.test(m)) return new Error('La página web de la OLT no respondió (revisa el acceso en el router)');
  if (/ECONNREFUSED/.test(m) || (e && e.code === 'ECONNREFUSED')) return new Error('La OLT rechazó la conexión web (revisa el puerto web)');
  if (/hang up|ECONNRESET|vacía/i.test(m)) return new Error('La OLT cortó la conexión sin responder');
  return new Error(m);
}
function postHttp(destino, cuerpo, cookie, tiempo) {
  const http = require('http');
  return new Promise((ok, mal) => {
    const req = http.request({ host: destino.host, port: destino.port, path: '/sw.cgi', method: 'POST', agent: false, headers: cabecerasWeb(destino, cuerpo, cookie) }, (r) => {
      let d = ''; r.setEncoding('latin1');
      r.on('data', (c) => { d += c; });
      r.on('end', () => ok({ status: r.statusCode, cuerpo: d, cookie: (r.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ') }));
      r.on('error', mal);
    });
    req.setTimeout(tiempo, () => req.destroy(new Error('timeout')));
    req.on('error', mal);
    req.end(cuerpo);
  });
}
// HTTP/1.0 escrito a mano, todo en un solo paquete (servidores embebidos muy simples)
function postCrudo(destino, cuerpo, cookie, tiempo) {
  const net = require('net');
  return new Promise((ok, mal) => {
    const h = cabecerasWeb(destino, cuerpo, cookie);
    delete h['X-Requested-With']; delete h.Origin;
    const pedido = `POST /sw.cgi HTTP/1.0\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n${cuerpo}`;
    const so = net.connect({ host: destino.host, port: destino.port }, () => so.write(pedido));
    const partes = [];
    so.setTimeout(tiempo, () => so.destroy(new Error('timeout')));
    so.on('data', (c) => partes.push(c));
    so.on('error', mal);
    so.on('close', () => {
      const t = Buffer.concat(partes).toString('latin1');
      if (!t) return mal(new Error('respuesta vacía'));
      // Algunas OLT separan las cabeceras con \n y no con \r\n
      const sep = t.match(/\r?\n\r?\n/);
      const tieneCab = /^HTTP\/\d/.test(t) && sep;
      const cab = tieneCab ? t.slice(0, sep.index) : '';
      const status = Number((cab.match(/^HTTP\/\d\.\d\s+(\d+)/) || [])[1]) || 200;
      const cookie2 = [...cab.matchAll(/^set-cookie:\s*([^;\r\n]+)/gim)].map((m) => m[1]).join('; ');
      ok({ status, cuerpo: tieneCab ? t.slice(sep.index + sep[0].length) : t, cookie: cookie2 });
    });
  });
}
// GET crudo de una página de la OLT (para abrir la principal después de entrar, como el navegador)
function getWeb(destino, ruta, tiempo = 10000) {
  const net = require('net');
  return new Promise((ok, mal) => {
    const host = destino.hostHeader || destino.host;
    const pedido = `GET ${ruta} HTTP/1.0\r\nHost: ${host}\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0\r\nAccept: text/html,*/*\r\nReferer: http://${host}/\r\nConnection: close\r\n\r\n`;
    const so = net.connect({ host: destino.host, port: destino.port }, () => so.write(pedido));
    const partes = [];
    so.setTimeout(tiempo, () => so.destroy(new Error('timeout')));
    so.on('data', (c) => partes.push(c));
    so.on('error', mal);
    so.on('close', () => { const t = Buffer.concat(partes).toString('latin1'); const sep = t.match(/\r?\n\r?\n/); ok({ cuerpo: sep ? t.slice(sep.index + sep[0].length) : t }); });
  });
}

let modoWeb = 'http';
let unidadWeb = 1; // sysUnit que respondió la última vez // se recuerda el modo que funcionó
async function postWeb(destino, cuerpo, cookie, tiempo = 10000) {
  const orden = modoWeb === 'crudo' ? [postCrudo, postHttp] : [postHttp, postCrudo];
  let ultimo;
  for (const f of orden) {
    try { const r = await f(destino, cuerpo, cookie, tiempo); modoWeb = f === postCrudo ? 'crudo' : 'http'; return r; }
    catch (e) { ultimo = e; if (/timeout|ECONNREFUSED|EHOSTUNREACH/i.test(String(e.message)) || e.code === 'ECONNREFUSED') break; }
  }
  throw errorWeb(ultimo);
}

async function consultarWeb(destino, usuario, clave, { postFn = postWeb, getFn = getWeb, maxPon = 8 } = {}) {
  if (!usuario || !clave) throw new Error('Pon el usuario y la contraseña de la página web de la OLT (Editar OLT)');
  // Igual que la página: el base64 va tal cual, sin codificar (el "=" del final no se convierte en %3D).
  const login = await postFn(destino, `set=login&user=${Buffer.from(`${usuario}&${clave}`, 'latin1').toString('base64')}`);
  const v = itemsXml(login.cuerpo).find((i) => i.value != null);
  if (!v) throw new Error(`La OLT respondió algo inesperado al entrar: ${String(login.cuerpo).replace(/\s+/g, ' ').slice(0, 120) || '(vacío)'}`);
  if (Number(v.value) !== 0) throw new Error('La OLT no aceptó el usuario o la contraseña de su página web');
  const cookie = login.cookie;
  const onus = [];
  // Como el navegador: después de entrar abre la página principal (y sus marcos). Ahí sale el sysUnit.
  let textos = '';
  try {
    textos = (await getFn(destino, '/')).cuerpo || '';
    const marcos = [...textos.matchAll(/<i?frame\b[^>]*\bsrc\s*=\s*["']?([^"' >]+)/gi)].map((m) => m[1]).filter((f) => !/^https?:/i.test(f)).slice(0, 4);
    for (const f of marcos) { try { textos += '\n' + ((await getFn(destino, '/' + f.replace(/^\/+/, ''))).cuerpo || ''); } catch { /* sigue */ } }
  } catch { /* sigue sin la principal */ }
  const halladas = [...textos.matchAll(/sysUnit\s*[=:]\s*["']?(\d+)/gi)].map((m) => Number(m[1]));
  const pista = [...textos.matchAll(/sysUnit/gi)].slice(0, 3).map((m) => textos.slice(Math.max(0, m.index - 40), m.index + 60)).join(' … ').replace(/\s+/g, ' ');
  const pedir = (p, unidad) => postFn({ ...destino, referer: `/m/onu_info.htm?ponport=${p}` }, `get=info${unidad == null ? '' : `&sysUnit=${unidad}`}&ponport=${p}&displayfunc=displayAll`, cookie);
  // sysUnit: el de la página principal; si no, 1, 0 o sin él. Se recuerda el que respondió.
  let unidad = unidadWeb;
  let primera = null;
  const candidatas = [...halladas, unidadWeb, 1, 0, null].filter((x, i, a) => a.indexOf(x) === i);
  for (const u of candidatas) {
    const r = await pedir(1, u);
    if (r.status === 503) throw new Error('La OLT cerró la sesión web (vuelve a intentar)');
    if (!primera) primera = r;
    if (/<portitem\b|onu\s*=/i.test(r.cuerpo)) { unidad = u; primera = r; unidadWeb = u; break; }
  }
  for (let p = 1; p <= maxPon; p++) {
    let r;
    if (p === 1) r = primera;
    else { try { r = await pedir(p, unidad); } catch (e) { break; } }
    const puertos = itemsXml(r.cuerpo, 'portitem').map((i) => Number(i.ponport)).filter(Boolean);
    if (p > 1 && puertos.length && !puertos.includes(p)) break; // ese PON no existe: la OLT devolvió otro
    const filas = itemsXml(r.cuerpo).filter((i) => i.onu != null);
    if (!filas.length && !puertos.length && p > 4) break;
    for (const f of filas) { const u = onuWeb(f.onu, p); if (u) onus.push(u); }
  }
  if (!onus.length) {
    const t = String(primera && primera.cuerpo || '').replace(/\s+/g, ' ').trim();
    throw new Error(`Entró a la OLT pero la lista vino vacía. Respuesta del PON 1 (código ${primera && primera.status}): ${t.slice(0, 300) || '(vacía)'} · Sesión: ${cookie ? 'con cookie' : 'sin cookie'} · Probé sysUnit: ${candidatas.map((x) => x == null ? 'sin' : x).join(', ')} · Principal: ${(pista || textos.replace(/\s+/g, ' ').slice(0, 200) || '(vacía)')}`);
  }
  onus.sort((a, b) => a.pon - b.pon || a.onu - b.onu);
  return { sistema: { modelo: '', firmware: '', nombre: '', uptime: null }, onus, web: true };
}

function destino(o) {
  const web = o.lectura === 'web';
  if (o.acceso === 'directa') return { host: o.ip, port: web ? o.puerto_web || 80 : o.puerto_snmp, hostHeader: o.ip };
  const r = o.router_id ? db.prepare('SELECT * FROM routers WHERE id = ?').get(o.router_id) : null;
  if (!r || r.conexion !== 'vpn' || !r.vpn_ip) throw new Error('Para entrar por el router, el router tiene que estar conectado por VPN');
  const pn = web ? o.puerto_nat_web : o.puerto_nat;
  if (!pn) throw new Error('Falta crear el acceso en el router (botón "Rehacer acceso")');
  return { host: r.vpn_ip, port: pn, hostHeader: o.ip };
}

function puertoLibre() {
  const usados = new Set(db.prepare('SELECT puerto_nat p FROM olts WHERE puerto_nat IS NOT NULL UNION SELECT puerto_nat_web FROM olts WHERE puerto_nat_web IS NOT NULL').all().map((x) => x.p));
  for (let p = 30001; p < 30999; p++) if (!usados.has(p)) return p;
  throw new Error('No quedan puertos');
}

async function prepararAcceso(oltId) {
  const o = db.prepare('SELECT * FROM olts WHERE id = ?').get(oltId);
  if (o.acceso !== 'nat') return { pasos: ['Acceso directo: no hace falta NAT'] };
  const web = o.lectura === 'web';
  if (web && !o.puerto_nat_web) db.prepare('UPDATE olts SET puerto_nat_web = ? WHERE id = ?').run(puertoLibre(), o.id);
  if (!web && !o.puerto_nat) db.prepare('UPDATE olts SET puerto_nat = ? WHERE id = ?').run(puertoLibre(), o.id);
  const b = db.prepare('SELECT * FROM olts WHERE id = ?').get(oltId);
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(b.router_id);
  if (!r) throw new Error('Elige el router por el que se llega a la OLT');
  if (r.conexion !== 'vpn') throw new Error('El router no está conectado por VPN: usa acceso directo o conéctalo por VPN');
  if (r.simulacion) throw new Error(`${r.nombre} está en modo simulación y no se le envía nada. Ponlo en modo real (Routers → Verificar conexión → "Usar este router de verdad") y luego pulsa "Rehacer acceso"`);
  if (web) {
    await mk.quitarNat(r, `AuraNet OLT ${b.id}`).catch(() => {}); // la regla SNMP ya no hace falta
    return mk.natAcceso(r, { comentario: `AuraNet OLT ${b.id} web`, ip: b.ip, puerto: b.puerto_web || 80, puerto_nat: b.puerto_nat_web, protocolo: 'tcp' });
  }
  await mk.quitarNat(r, `AuraNet OLT ${b.id} web`).catch(() => {});
  return mk.natAcceso(r, { comentario: `AuraNet OLT ${b.id}`, ip: b.ip, puerto: b.puerto_snmp, puerto_nat: b.puerto_nat, protocolo: 'udp' });
}

async function quitarAcceso(o) {
  if (o.acceso !== 'nat' || !o.router_id) return;
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(o.router_id);
  if (r && r.conexion === 'vpn' && !r.simulacion) {
    await mk.quitarNat(r, `AuraNet OLT ${o.id}`).catch(() => {});
    await mk.quitarNat(r, `AuraNet OLT ${o.id} web`).catch(() => {});
  }
}

// Guarda la lectura: actualiza ONUs (con antirrebote) e historial de Rx.
function guardar(oltId, res) {
  const t = ahora();
  db.exec('BEGIN');
  try {
    const s = res.sistema;
    if (res.web) db.prepare('UPDATE olts SET ultima_ts = ?, error = NULL WHERE id = ?').run(t, oltId);
    else db.prepare('UPDATE olts SET modelo = ?, firmware = ?, nombre_sistema = ?, uptime = ?, ultima_ts = ?, error = NULL, comunidad = ? WHERE id = ?')
      .run(s.modelo || null, s.firmware || null, s.nombre || null, s.uptime, t, res.comunidad, oltId);
    const vistos = new Set();
    // Cada ONU es su MAC, no su puesto: la OLT le cambia el número (PON/ONU) cuando se reinicia o se vuelve a registrar,
    // y el cliente tiene que seguir con SU ONU. Antes de guardar, las que cambiaron de puesto se apartan (onu = -id)
    // para que no choquen, y luego cada una se pone en su puesto nuevo.
    const nm = (m) => String(m || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
    const filas = db.prepare("SELECT * FROM onus WHERE olt_id = ? AND estado != 'eliminada'").all(oltId);
    const porMac = new Map(filas.filter((x) => nm(x.mac).length >= 8).map((x) => [nm(x.mac), x]));
    const apartar = db.prepare('UPDATE onus SET onu = ? WHERE id = ?');
    // si la OLT recuerda la misma MAC en dos puestos (uno caído), la fila sigue a la que está en línea
    const elegida = new Map();
    for (const u of res.onus) { const k = nm(u.mac); if (k.length < 8) continue; const p0 = elegida.get(k); if (!p0 || (u.estado === 'en_linea' && p0.estado !== 'en_linea')) elegida.set(k, u); }
    const suFila = (u) => (elegida.get(nm(u.mac)) === u ? porMac.get(nm(u.mac)) : null);
    for (const u of res.onus) {
      const r = suFila(u);
      if (r && (r.pon !== u.pon || r.onu !== u.onu)) { apartar.run(-r.id, r.id); r.onu = -r.id; }
      // otra ONU (otra MAC) ocupaba este puesto: se aparta; si no vuelve a salir queda "no registrada" con su cliente
      const ocupa = filas.find((x) => x.pon === u.pon && x.onu === u.onu && x !== r);
      if (ocupa && (r || (nm(u.mac).length >= 8 && nm(ocupa.mac).length >= 8 && nm(ocupa.mac) !== nm(u.mac)))) { apartar.run(-ocupa.id, ocupa.id); ocupa.onu = -ocupa.id; }
    }
    for (const u of res.onus) {
      const r = suFila(u);
      if (r && r.onu < 0) db.prepare('UPDATE onus SET pon = ?, onu = ? WHERE id = ?').run(u.pon, u.onu, r.id);
      const ex = db.prepare('SELECT * FROM onus WHERE olt_id = ? AND pon = ? AND onu = ?').get(oltId, u.pon, u.onu);
      const enLinea = u.estado === 'en_linea';
      if (ex) {
        // Antirrebote: se marca caída después de 2 lecturas seguidas abajo.
        const faltas = enLinea ? 0 : ex.faltas + 1;
        const estado = enLinea ? 'en_linea' : ex.estado === 'eliminada' ? 'eliminada' : faltas >= 2 || ex.estado !== 'en_linea' ? u.estado : 'en_linea';
        db.prepare(`UPDATE onus SET mac = ?, nombre = ?, estado = ?, rx = COALESCE(?, CASE WHEN ? THEN rx END), distancia = COALESCE(?, distancia), visto = ?, faltas = ?,
          en_linea_desde = CASE WHEN ? = 'en_linea' AND estado != 'en_linea' THEN ? ELSE en_linea_desde END,
          caida_desde = CASE WHEN ? != 'en_linea' AND estado = 'en_linea' THEN ? WHEN ? = 'en_linea' THEN NULL ELSE caida_desde END WHERE id = ?`)
          .run(u.mac, u.nombre, estado, u.rx, enLinea ? 1 : 0, u.distancia, t, faltas, estado, t, estado, t, estado, ex.id);
        if (u.temp !== undefined || u.tx !== undefined) db.prepare('UPDATE onus SET temp = COALESCE(?, temp), tx = COALESCE(?, tx) WHERE id = ?').run(u.temp ?? null, u.tx ?? null, ex.id);
        vistos.add(ex.id);
        db.prepare('INSERT OR REPLACE INTO onu_lecturas (onu_id, ts, rx, en_linea) VALUES (?, ?, ?, ?)').run(ex.id, Math.floor(t / 60) * 60, u.rx, enLinea ? 1 : 0);
      } else {
        const id = db.prepare(`INSERT INTO onus (olt_id, pon, onu, mac, nombre, estado, rx, distancia, visto, en_linea_desde, caida_desde)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(oltId, u.pon, u.onu, u.mac, u.nombre, u.estado, u.rx, u.distancia, t, enLinea ? t : null, enLinea ? null : t).lastInsertRowid;
        if (u.temp != null || u.tx != null) db.prepare('UPDATE onus SET temp = ?, tx = ? WHERE id = ?').run(u.temp ?? null, u.tx ?? null, id);
        vistos.add(Number(id));
        db.prepare('INSERT OR REPLACE INTO onu_lecturas (onu_id, ts, rx, en_linea) VALUES (?, ?, ?, ?)').run(id, Math.floor(t / 60) * 60, u.rx, enLinea ? 1 : 0);
      }
    }
    // ONUs que ya no aparecen en la OLT (borradas): quedan como "no registrada".
    for (const o of db.prepare('SELECT id FROM onus WHERE olt_id = ?').all(oltId)) {
      if (!vistos.has(o.id)) db.prepare("UPDATE onus SET estado = 'no_registrada' WHERE id = ? AND estado != 'eliminada'").run(o.id);
    }
    limpiarRepetidas();
    servicioPorMac();
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

async function leerOlt(id, opciones) {
  const o = db.prepare('SELECT * FROM olts WHERE id = ?').get(id);
  if (!o) throw new Error('OLT no encontrada');
  try {
    const res = o.lectura === 'web' ? await consultarWeb(destino(o), o.usuario_web, o.clave_web, opciones) : await consultarConComunidad(destino(o), o.comunidad, opciones);
    guardar(o.id, res);
    return res;
  } catch (e) {
    db.prepare('UPDATE olts SET error = ?, ultima_ts = ? WHERE id = ?').run(String(e.message || e), ahora(), o.id);
    throw e;
  }
}

let leyendo = false;
async function leerTodas() {
  if (leyendo) return;
  leyendo = true;
  try {
    for (const o of db.prepare('SELECT id FROM olts').all()) await leerOlt(o.id).catch(() => {});
    db.prepare('DELETE FROM onu_lecturas WHERE ts < ?').run(ahora() - 30 * 86400);
  } finally { leyendo = false; }
}
function iniciar() {
  setTimeout(() => paraCadaEmpresa(leerTodas), 20000);
  setInterval(() => paraCadaEmpresa(leerTodas), 5 * 60 * 1000);
}

// Calificación de la potencia recibida (dBm) en EPON
// La OLT recuerda una ONU en cada puerto donde se conectó (ej.: se configuró en el PON 3 y se instaló en el PON 1).
// Si la misma MAC está en línea en un puerto, la de los otros puertos se quita de la lista y su cliente pasa a la que está en línea.
function limpiarRepetidas() {
  const n = (m) => String(m || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
  const vivas = db.prepare("SELECT * FROM onus WHERE estado = 'en_linea' AND coalesce(mac, '') != ''").all();
  let quitadas = 0;
  for (const v of vivas) {
    if (n(v.mac).length < 8) continue;
    for (const r of db.prepare("SELECT * FROM onus WHERE id != ? AND estado NOT IN ('en_linea', 'eliminada') AND coalesce(mac, '') != ''").all(v.id).filter((x) => n(x.mac) === n(v.mac))) {
      if (r.cliente_id && !v.cliente_id) { db.prepare('UPDATE onus SET cliente_id = ?, conexion_id = ? WHERE id = ?').run(r.cliente_id, r.conexion_id, v.id); v.cliente_id = r.cliente_id; }
      db.prepare("UPDATE onus SET estado = 'eliminada', cliente_id = NULL, conexion_id = NULL WHERE id = ?").run(r.id);
      quitadas++;
    }
  }
  return quitadas;
}
// Quitar a mano de la lista una ONU que ya no está (caída o que ya no registra la OLT). Si la misma MAC está en otro puerto, el cliente pasa a esa.
function eliminar(id) {
  const u = db.prepare('SELECT * FROM onus WHERE id = ?').get(Number(id));
  if (!u) throw new Error('Esa ONU no existe');
  if (u.estado === 'en_linea') throw new Error('Esa ONU está en línea: no se puede quitar de la lista');
  const n = (m) => String(m || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
  const otra = u.mac ? db.prepare("SELECT * FROM onus WHERE id != ? AND estado != 'eliminada'").all(u.id).find((x) => n(x.mac) && n(x.mac) === n(u.mac)) : null;
  if (otra && u.cliente_id && !otra.cliente_id) db.prepare('UPDATE onus SET cliente_id = ?, conexion_id = ? WHERE id = ?').run(u.cliente_id, u.conexion_id, otra.id);
  db.prepare("UPDATE onus SET estado = 'eliminada', cliente_id = NULL, conexion_id = NULL WHERE id = ?").run(u.id);
  return { u, otra };
}
function calificar(rx, estado) {
  if (estado && estado !== 'en_linea') return { txt: estado === 'caida' ? 'Caída' : estado === 'no_registrada' ? 'No registrada' : 'Sin datos', clase: 'suspendido' };
  if (rx == null) return { txt: 'En línea', clase: 'activo' };
  if (rx >= -24) return { txt: 'Buena', clase: 'activo' };
  if (rx >= -27) return { txt: 'Regular', clase: 'atraso' };
  if (rx >= -30) return { txt: 'Crítica', clase: 'suspendido' };
  return { txt: 'Muy crítica', clase: 'suspendido' };
}

function historial(onuId, horas = 24) {
  const paso = horas > 48 ? 3600 : 300;
  return db.prepare(`SELECT ts - (ts % ?) t, ROUND(AVG(rx), 2) rx, MIN(en_linea) en_linea FROM onu_lecturas
    WHERE onu_id = ? AND ts >= ? GROUP BY t ORDER BY t`).all(paso, onuId, ahora() - horas * 3600);
}

// Sugerencia de cliente para una ONU: por nombre de la ONU vs usuario PPPoE / nombre del cliente.
function sugerirCliente(onu) {
  const n = String(onu.nombre || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (n.length < 3) return null;
  return db.prepare(`SELECT id, codigo, nombre FROM clientes WHERE estado != 'retirado' AND (
    lower(replace(replace(pppoe_usuario, '.', ''), '_', '')) = ? OR lower(replace(replace(nombre, ' ', ''), '.', '')) = ? OR lower(codigo) = ?) LIMIT 1`).get(n, n, n) || null;
}

// ONU cruzadas: antes la ONU se guardaba por su número (PON/ONU) y, cuando la OLT las volvía a numerar, el cliente
// se quedaba con el número y no con su equipo. La MAC que se le guardó al cliente al vincularla dice cuál es la suya.
function revisarVinculos() {
  const nm = (m) => String(m || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
  const filas = db.prepare(`SELECT u.*, o.nombre olt FROM onus u JOIN olts o ON o.id = u.olt_id WHERE u.estado != 'eliminada'`).all();
  const porMac = new Map(filas.filter((x) => nm(x.mac).length >= 8).map((x) => [nm(x.mac), x]));
  const cuentas = [
    ...db.prepare("SELECT id cliente_id, 0 conexion_id, nombre, codigo, mac FROM clientes WHERE equipo_tipo = 'onu' AND estado != 'retirado' AND coalesce(mac, '') != ''").all(),
    ...(() => { try { return db.prepare("SELECT x.cliente_id, x.id conexion_id, c.nombre || ' · ' || x.nombre nombre, c.codigo || '-' || x.numero codigo, x.mac FROM cliente_conexiones x JOIN clientes c ON c.id = x.cliente_id WHERE x.equipo_tipo = 'onu' AND x.estado != 'retirado' AND coalesce(x.mac, '') != ''").all(); } catch { return []; } })(),
  ];
  const out = [];
  for (const k of cuentas) {
    const suya = porMac.get(nm(k.mac)); if (!suya) continue;
    const mismo = (u) => u.cliente_id === k.cliente_id && (u.conexion_id || 0) === (k.conexion_id || 0);
    if (mismo(suya)) continue;
    const tiene = filas.filter(mismo);
    const deOtro = suya.cliente_id ? db.prepare('SELECT nombre FROM clientes WHERE id = ?').get(suya.cliente_id) : null;
    out.push({ ...k, a: { id: suya.id, pon: suya.pon, onu: suya.onu, mac: suya.mac, olt: suya.olt, deOtro: deOtro && deOtro.nombre },
      antes: tiene.map((u) => ({ id: u.id, pon: u.pon, onu: u.onu, mac: u.mac })) });
  }
  return out;
}
// Si el cliente tiene conexiones adicionales y su ONU no dice de cuál servicio es, se sabe por la MAC:
// la MAC de la conexión principal (clientes.mac) o la de una conexión adicional.
function servicioPorMac() {
  const nm = "upper(replace(replace(replace(coalesce(%s, ''), ':', ''), '-', ''), '.', ''))";
  const m = (x) => nm.replace('%s', x);
  let n = db.prepare(`UPDATE onus SET conexion_id = 0 WHERE conexion_id IS NULL AND cliente_id IS NOT NULL AND length(${m('mac')}) >= 8
    AND ${m('mac')} = (SELECT ${m('c.mac')} FROM clientes c WHERE c.id = onus.cliente_id)`).run().changes;
  try {
    n += db.prepare(`UPDATE onus SET conexion_id = (SELECT x.id FROM cliente_conexiones x WHERE x.cliente_id = onus.cliente_id AND ${m('x.mac')} = ${m('onus.mac')} LIMIT 1)
      WHERE conexion_id IS NULL AND cliente_id IS NOT NULL AND length(${m('mac')}) >= 8
      AND EXISTS (SELECT 1 FROM cliente_conexiones x WHERE x.cliente_id = onus.cliente_id AND ${m('x.mac')} = ${m('onus.mac')})`).run().changes;
  } catch { /* sin conexiones adicionales */ }
  return n;
}
function corregirVinculos() {
  const lista = revisarVinculos();
  db.exec('BEGIN');
  try {
    for (const p of lista) for (const u of p.antes) db.prepare('UPDATE onus SET cliente_id = NULL, conexion_id = NULL WHERE id = ?').run(u.id);
    for (const p of lista) db.prepare('UPDATE onus SET cliente_id = ?, conexion_id = ? WHERE id = ?').run(p.cliente_id, p.conexion_id || 0, p.a.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return lista;
}
module.exports = { servicioPorMac, revisarVinculos, corregirVinculos, limpiarRepetidas, eliminar, consultarWeb, onuWeb, consultar, consultarConComunidad, guardar, leerOlt, leerTodas, iniciar, prepararAcceso, quitarAcceso, calificar, historial, sugerirCliente, COL, BASE };
