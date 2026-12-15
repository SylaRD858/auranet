// Copias de seguridad: cada 6 horas guarda la base de datos completa (todo el sistema) y, una vez por noche, también
// la configuración de los routers;
// deja las últimas copias en el servidor y las sube a una carpeta propia en Google Drive.
// Google Drive se conecta con el flujo "de dispositivo" (código en google.com/device) y el permiso
// drive.file: el sistema solo ve los archivos que él mismo crea, nunca el resto del Drive.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { db, config, registrar, DATA_DIR, empresas, baseDe, paraCadaEmpresa } = require('./db');

const DIR = path.join(DATA_DIR, 'respaldos');
fs.mkdirSync(DIR, { recursive: true });
const LOCALES = 12;         // copias que se quedan en el servidor (3 días)
const EN_DRIVE = 30;        // copias que se quedan en Drive
const HORA = 3;             // 3:00 a. m. (hora de RD): la copia completa, con los routers
const TURNOS = [3, 9, 15, 21]; // horas de las copias de la base de datos
const ALCANCE = 'https://www.googleapis.com/auth/drive.file';
// Carpetas en el Drive con el nombre de la empresa (las que ya existen se siguen usando por su id o por el código ya publicado)
const conNombre = (t) => { const n = String(config().nombre_empresa || '').trim(); return n ? `${t} · ${n}` : t; };
const nombreCarpeta = () => conNombre('Copias de seguridad');

const set = (k, v) => db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run(k, v == null ? '' : String(v));
const hoyRD = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
const horaRD = () => Number(new Date().toLocaleString('en-US', { timeZone: 'America/Santo_Domingo', hour: 'numeric', hour12: false }));
const sello = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Santo_Domingo' }).replace(' ', '_').replace(/:/g, '-').slice(0, 16);

function estado() {
  const c = config();
  let ultimo = null; try { ultimo = c.respaldo_ultimo ? JSON.parse(c.respaldo_ultimo) : null; } catch { /* nada */ }
  return {
    conectado: !!(c.drive_script_url || c.drive_refresh), carpetaUrl: c.drive_carpeta_url || '', cliente: !!(c.drive_client_id && c.drive_client_secret), cuenta: c.drive_cuenta || '',
    auto: c.respaldo_auto !== '0', ultimo, locales: locales(), intentoUrl: c.drive_intento_url || '',
    intento: (() => { try { return c.drive_intento ? JSON.parse(c.drive_intento) : null; } catch { return null; } })(),
  };
}
function locales() {
  return fs.readdirSync(DIR).filter((f) => /^auranet-.*\.(db|json)\.gz$/.test(f))
    .map((f) => { const s = fs.statSync(path.join(DIR, f)); return { nombre: f, bytes: s.size, fecha: s.mtimeMs }; })
    .sort((a, b) => b.fecha - a.fecha);
}
const archivoLocal = (nombre) => (/^auranet-[\w.-]+\.(db|json)\.gz$/.test(nombre) && fs.existsSync(path.join(DIR, nombre)) ? path.join(DIR, nombre) : null);

// ---------- Google: autorización por código ----------
async function pedirJson(url, opciones) {
  const r = await fetch(url, opciones);
  const t = await r.text();
  let d = {}; try { d = t ? JSON.parse(t) : {}; } catch { d = { error: t.slice(0, 200) }; }
  if (!r.ok) { const e = new Error((d.error && (d.error.message || d.error_description || d.error)) || `HTTP ${r.status}`); e.codigo = d.error; e.status = r.status; throw e; }
  return d;
}
const form = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });

let pendiente = null; // autorización en curso
async function iniciarConexion() {
  const c = config();
  if (!c.drive_client_id || !c.drive_client_secret) throw new Error('Primero guarda el ID y el secreto del cliente de Google');
  const d = await pedirJson('https://oauth2.googleapis.com/device/code', form({ client_id: c.drive_client_id, scope: ALCANCE }));
  pendiente = { codigo: d.device_code, usuario: d.user_code, url: d.verification_url || d.verification_uri, cada: (d.interval || 5) * 1000, vence: Date.now() + d.expires_in * 1000, listo: false, error: null };
  esperar();
  return { codigo: pendiente.usuario, url: pendiente.url };
}
async function esperar() {
  const p = pendiente; if (!p) return;
  while (pendiente === p && !p.listo && Date.now() < p.vence) {
    await new Promise((ok) => setTimeout(ok, p.cada));
    try {
      const c = config();
      const t = await pedirJson('https://oauth2.googleapis.com/token', form({ client_id: c.drive_client_id, client_secret: c.drive_client_secret, device_code: p.codigo, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }));
      set('drive_refresh', t.refresh_token || '');
      set('drive_carpeta', '');
      p.listo = true;
      try { const yo = await pedirJson('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { headers: { Authorization: `Bearer ${t.access_token}` } }); set('drive_cuenta', yo.user && yo.user.emailAddress); } catch { /* sin correo */ }
      registrar('Google Drive conectado para copias de seguridad', {});
    } catch (e) {
      if (e.codigo === 'authorization_pending') continue;
      if (e.codigo === 'slow_down') { p.cada += 5000; continue; }
      p.error = e.codigo === 'access_denied' ? 'Se rechazó el permiso en Google' : e.codigo === 'expired_token' ? 'El código venció: vuelve a intentarlo' : e.message;
      return;
    }
  }
  if (!p.listo && !p.error) p.error = 'El código venció: vuelve a intentarlo';
}
const estadoConexion = () => (pendiente ? { codigo: pendiente.usuario, url: pendiente.url, listo: pendiente.listo, error: pendiente.error } : null);
function desconectar() { for (const k of ['drive_refresh', 'drive_carpeta', 'drive_cuenta', 'drive_script_url', 'drive_carpeta_url']) set(k, ''); pendiente = null; }

async function token() {
  const c = config();
  if (!c.drive_refresh) throw new Error('Google Drive no está conectado');
  try {
    const t = await pedirJson('https://oauth2.googleapis.com/token', form({ client_id: c.drive_client_id, client_secret: c.drive_client_secret, refresh_token: c.drive_refresh, grant_type: 'refresh_token' }));
    return t.access_token;
  } catch (e) {
    if (e.codigo === 'invalid_grant') throw new Error('Google quitó el permiso (o venció): vuelve a conectar Google Drive en Configuración');
    throw e;
  }
}
async function carpeta(tk) {
  const c = config();
  if (c.drive_carpeta) {
    try { const f = await pedirJson(`https://www.googleapis.com/drive/v3/files/${c.drive_carpeta}?fields=id,trashed`, { headers: { Authorization: `Bearer ${tk}` } }); if (!f.trashed) return f.id; } catch { /* se crea otra */ }
  }
  const f = await pedirJson('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST', headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: nombreCarpeta(), mimeType: 'application/vnd.google-apps.folder', description: 'Copias automáticas del sistema. No las compartas: tienen los datos de los clientes y las claves de los equipos.' }),
  });
  set('drive_carpeta', f.id);
  return f.id;
}
async function subir(tk, carpetaId, archivo) {
  const limite = 'auranet' + Date.now();
  const meta = JSON.stringify({ name: path.basename(archivo), parents: [carpetaId] });
  const cuerpo = Buffer.concat([
    Buffer.from(`--${limite}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${limite}\r\nContent-Type: application/gzip\r\n\r\n`),
    fs.readFileSync(archivo), Buffer.from(`\r\n--${limite}--`),
  ]);
  return pedirJson('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size', {
    method: 'POST', headers: { Authorization: `Bearer ${tk}`, 'Content-Type': `multipart/related; boundary=${limite}` }, body: cuerpo,
  });
}
async function limpiarDrive(tk, carpetaId) {
  const q = encodeURIComponent(`'${carpetaId}' in parents and trashed = false`);
  const l = await pedirJson(`https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=createdTime desc&pageSize=200&fields=files(id,name,createdTime)`, { headers: { Authorization: `Bearer ${tk}` } });
  // cada copia son 2 archivos (base de datos + routers)
  const viejos = (l.files || []).slice(EN_DRIVE * 2);
  for (const f of viejos) await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tk}` } }).catch(() => {});
  return { total: (l.files || []).length - viejos.length, borrados: viejos.length };
}

// ---------- Apps Script en el Drive del dueño (no vence, sin cliente de Google) ----------
const crypto = require('crypto');
function claveScript() {
  let k = config().drive_script_clave;
  if (!k) { k = crypto.randomBytes(24).toString('base64url'); set('drive_script_clave', k); }
  return k;
}
function codigoScript() {
  return `// Sistema · recibe las copias de seguridad y las guarda en tu Google Drive.
// No cambies nada: la clave ya viene puesta y solo el sistema la conoce.
const CLAVE = '${claveScript()}';
const CARPETA = '${nombreCarpeta().replace(/'/g, '')}';
const GUARDAR = ${EN_DRIVE * 2}; // archivos que se quedan (cada copia son 2)

function doPost(e) {
  const d = JSON.parse(e.postData.contents);
  if (d.clave !== CLAVE) return salida({ ok: false, error: 'Clave incorrecta' });
  const carpeta = buscarCarpeta();
  if (d.prueba) return salida({ ok: true, version: 2, correo: Session.getEffectiveUser().getEmail(), carpeta: carpeta.getUrl() });
  if (d.carpeta) {
    // Otros archivos (fotos de facturas): van a su propia carpeta y no se borran
    const it2 = DriveApp.getFoldersByName(d.carpeta);
    const otra = it2.hasNext() ? it2.next() : DriveApp.createFolder(d.carpeta);
    const f = otra.createFile(Utilities.newBlob(Utilities.base64Decode(d.contenido), d.tipo || 'application/octet-stream', d.nombre));
    return salida({ ok: true, id: f.getId(), url: f.getUrl() });
  }
  carpeta.createFile(Utilities.newBlob(Utilities.base64Decode(d.contenido), 'application/gzip', d.nombre));
  const archivos = [];
  const it = carpeta.getFiles();
  while (it.hasNext()) archivos.push(it.next());
  archivos.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  archivos.slice(GUARDAR).forEach(function (f) { f.setTrashed(true); });
  return salida({ ok: true, total: Math.min(archivos.length, GUARDAR), borrados: Math.max(0, archivos.length - GUARDAR) });
}
function buscarCarpeta() {
  const it = DriveApp.getFoldersByName(CARPETA);
  return it.hasNext() ? it.next() : DriveApp.createFolder(CARPETA);
}
function salida(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
`;
}
async function llamarScript(cuerpo, url) {
  url = url || config().drive_script_url;
  let r;
  try { r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ clave: claveScript(), ...cuerpo }), redirect: 'follow', signal: AbortSignal.timeout(120000) }); }
  catch (e) { throw new Error(`No se pudo llegar a Google (${e.cause ? e.cause.code || e.cause.message : e.message})`); }
  const t = await r.text();
  let d; try { d = JSON.parse(t); } catch {
    const login = /accounts\.google\.com|ServiceLogin|Sign in|Iniciar sesión/i.test(t);
    const noExiste = r.status === 404 || /no se ha encontrado|not found|unable to open/i.test(t);
    throw new Error(login ? 'Google pide iniciar sesión: en la implementación, "Quién tiene acceso" debe ser "Cualquier persona" (no "con cuenta de Google" ni "Solo yo"). Cámbialo y vuelve a implementar.'
      : noExiste ? 'Google no deja abrir el script. Casi siempre es porque en la implementación "Quién tiene acceso" está en "Solo yo": cámbialo a "Cualquier persona" (Implementar → Gestionar implementaciones → lápiz → Versión nueva → Implementar). Si no, revisa que la URL esté completa.'
      : /authoriz|autoriz|permission|permiso/i.test(t) ? 'Falta autorizar el script: en Apps Script toca Ejecutar (función doPost) o vuelve a implementar y acepta los permisos.'
      : `El script no respondió bien (HTTP ${r.status}). Revisa que está implementado como "Aplicación web" con acceso "Cualquier persona".`);
  }
  if (!d.ok) throw new Error(d.error === 'Clave incorrecta' ? 'La clave del script no coincide: vuelve a copiar el código del sistema y publica una versión nueva' : d.error || 'El script dio error');
  return d;
}
async function probarScript(url) {
  url = String(url || '').trim().replace(/\s+/g, '');
  set('drive_intento_url', url);
  // Acepta también las direcciones de cuentas de empresa (/a/macros/dominio/s/…) y quita lo que venga después de /exec.
  const m = url.match(/^https:\/\/script\.google\.com\/(?:a\/macros\/[^/]+|macros)\/s\/([\w-]+)\/(exec|dev)/);
  if (!m) throw new Error('Esa no es la URL de la aplicación web. Debe empezar con https://script.google.com/macros/s/ y terminar en /exec (está en Implementar → Gestionar implementaciones).');
  if (m[2] === 'dev') throw new Error('Esa es la URL de prueba (/dev). Copia la que termina en /exec.');
  url = m[0];
  const d = await llamarScript({ prueba: true }, url);
  set('drive_script_url', url); set('drive_script_version', d.version || 1); set('drive_cuenta', d.correo || ''); set('drive_carpeta_url', d.carpeta || '');
  registrar('Google Drive conectado para copias de seguridad', { detalle: d.correo || '' });
  return d;
}
async function subirConScript(archivo) {
  return llamarScript({ nombre: path.basename(archivo), contenido: fs.readFileSync(archivo).toString('base64') });
}

// Sube otro archivo (foto de factura) a su carpeta en el Drive. Devuelve { url } o lanza el motivo.
const carpetaFacturas = () => conNombre('Facturas de compras');
async function subirArchivo(nombre, buf, tipo = 'image/jpeg') {
  const c = config();
  if (c.drive_script_url) {
    if (String(c.drive_script_version || '1') !== '2') {
      const p = await llamarScript({ prueba: true });
      if (p.version !== 2) throw new Error('El script de Google Drive es de antes: en Configuración → Copias de seguridad copia el código nuevo, pégalo en Apps Script y publica una versión nueva');
      set('drive_script_version', 2);
    }
    const d = await llamarScript({ nombre, contenido: buf.toString('base64'), tipo, carpeta: carpetaFacturas() });
    return { url: d.url };
  }
  if (c.drive_refresh) {
    const tk = await token();
    let carp = c.drive_carpeta_facturas;
    if (carp) { try { const f = await pedirJson(`https://www.googleapis.com/drive/v3/files/${carp}?fields=id,trashed`, { headers: { Authorization: `Bearer ${tk}` } }); if (f.trashed) carp = null; } catch { carp = null; } }
    if (!carp) {
      carp = (await pedirJson('https://www.googleapis.com/drive/v3/files?fields=id', { method: 'POST', headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: carpetaFacturas(), mimeType: 'application/vnd.google-apps.folder' }) })).id;
      set('drive_carpeta_facturas', carp);
    }
    const limite = 'auranet' + Date.now();
    const cuerpo = Buffer.concat([Buffer.from(`--${limite}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: nombre, parents: [carp] })}\r\n--${limite}\r\nContent-Type: ${tipo}\r\n\r\n`), buf, Buffer.from(`\r\n--${limite}--`)]);
    const f = await pedirJson('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink', { method: 'POST', headers: { Authorization: `Bearer ${tk}`, 'Content-Type': `multipart/related; boundary=${limite}` }, body: cuerpo });
    return { url: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view` };
  }
  throw new Error('Google Drive no está conectado (Configuración → Copias de seguridad)');
}

// ---------- la copia ----------
async function configRouters() {
  const mk = require('./mikrotik');
  const MENUS = ['/system/identity', '/interface', '/interface/bridge/port', '/interface/vlan', '/ip/address', '/ip/route', '/ip/pool',
    '/ip/dhcp-server', '/ip/dhcp-server/network', '/ip/dhcp-server/lease', '/ip/dhcp-client', '/ip/dns', '/ip/arp', '/ip/firewall/filter', '/ip/firewall/nat',
    '/ip/firewall/mangle', '/ip/firewall/address-list', '/ip/hotspot/ip-binding', '/ip/proxy', '/ip/proxy/access', '/queue/simple', '/queue/type',
    '/ppp/profile', '/ppp/secret', '/interface/pppoe-server/server', '/ip/service', '/system/scheduler', '/system/script', '/user'];
  const salida = { generado: new Date().toISOString(), routers: [] };
  const todos = [];
  await paraCadaEmpresa(async () => { todos.push(...db.prepare('SELECT * FROM routers WHERE simulacion = 0').all()); });
  for (const r of todos) {
    const uno = { id: r.id, nombre: r.nombre, menus: {}, error: null };
    try {
      const api = await mk.conectar(r);
      try {
        for (const m of MENUS) { try { uno.menus[m] = await mk.consultar(api, `${m}/print`); } catch (e) { uno.menus[m] = { error: e.message }; } }
      } finally { api.close().catch(() => {}); }
    } catch (e) { uno.error = e.message || 'No responde'; }
    salida.routers.push(uno);
  }
  return salida;
}

let corriendo = null;
// Turno actual: "2026-12-11 09" (la última hora de copia ya pasada hoy, o la de las 21 de ayer).
function turnoActual() {
  const h = horaRD(), hoy = hoyRD();
  const t = [...TURNOS].reverse().find((x) => x <= h);
  if (t != null) return `${hoy} ${String(t).padStart(2, '0')}`;
  const ayer = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
  return `${ayer} ${TURNOS[TURNOS.length - 1]}`;
}
async function hacerCopia({ manual = false, conRouters = true } = {}) {
  if (corriendo) return corriendo;
  corriendo = (async () => {
    const t0 = Date.now(), s = sello(), pasos = [];
    const fDb = path.join(DIR, `auranet-${s}.db.gz`), fR = path.join(DIR, `auranet-${s}-routers.json.gz`);
    const tmp = path.join(DIR, `tmp-${s}.db`);
    const res = { fecha: Date.now(), manual, ok: false, archivos: [], drive: null, error: null };
    try {
      // 1) base de datos: copia consistente aunque el sistema esté en uso
      fs.rmSync(tmp, { force: true });
      db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      fs.writeFileSync(fDb, zlib.gzipSync(fs.readFileSync(tmp), { level: 9 }));
      fs.rmSync(tmp, { force: true });
      res.archivos.push({ nombre: path.basename(fDb), bytes: fs.statSync(fDb).size });
      pasos.push('base de datos');
      // 1b) la base de cada empresa aparte
      const fEmp = [];
      for (const e of empresas()) {
        const tmpE = path.join(DIR, `tmp-${s}-e${e.id}.db`), fE = path.join(DIR, `auranet-${s}-empresa${e.id}.db.gz`);
        fs.rmSync(tmpE, { force: true });
        baseDe(e.id).exec(`VACUUM INTO '${tmpE.replace(/'/g, "''")}'`);
        fs.writeFileSync(fE, zlib.gzipSync(fs.readFileSync(tmpE), { level: 9 }));
        fs.rmSync(tmpE, { force: true });
        res.archivos.push({ nombre: path.basename(fE), bytes: fs.statSync(fE).size });
        fEmp.push(fE);
      }
      if (fEmp.length) pasos.push(`${fEmp.length} empresa(s)`);
      // 2) configuración de los routers (solo en la copia de la noche y en las manuales)
      if (conRouters) {
      const cr = await Promise.race([configRouters(), new Promise((_, no) => setTimeout(() => no(new Error('Los routers tardaron demasiado')), 120000))]).catch((e) => ({ error: e.message, routers: [] }));
      fs.writeFileSync(fR, zlib.gzipSync(Buffer.from(JSON.stringify(cr)), { level: 9 }));
      res.archivos.push({ nombre: path.basename(fR), bytes: fs.statSync(fR).size });
      res.routers = (cr.routers || []).map((r) => ({ nombre: r.nombre, ok: !r.error, error: r.error }));
      pasos.push(`config. de ${(cr.routers || []).filter((r) => !r.error).length} router(s)`);
      }
      // 3) quedarse con las últimas en el servidor
      const ls = locales(), fechas = [...new Set(ls.map((f) => f.nombre.slice(8, 24)))];
      for (const f of ls) if (!fechas.slice(0, LOCALES).includes(f.nombre.slice(8, 24))) fs.rmSync(path.join(DIR, f.nombre), { force: true });
      // 4) subir a Drive
      if (config().drive_script_url) {
        let ult = null;
        for (const f of [fDb, fR, ...fEmp]) if (fs.existsSync(f)) ult = await subirConScript(f);
        res.drive = { total: ult.total, borrados: ult.borrados };
        pasos.push('subida a Google Drive');
      } else if (config().drive_refresh) {
        const tk = await token(), cid = await carpeta(tk);
        for (const f of [fDb, fR, ...fEmp]) if (fs.existsSync(f)) await subir(tk, cid, f);
        res.drive = await limpiarDrive(tk, cid);
        pasos.push('subida a Google Drive');
      }
      res.ok = true;
    } catch (e) {
      res.error = e.message || String(e);
      fs.rmSync(tmp, { force: true });
    }
    res.segundos = Math.round((Date.now() - t0) / 1000);
    res.pasos = pasos;
    set('respaldo_ultimo', JSON.stringify(res));
    if (res.ok) { set('respaldo_ultimo_ok', String(res.fecha)); set('respaldo_turno', turnoActual()); if (conRouters) set('respaldo_dia', hoyRD()); }
    registrar(res.ok ? 'Copia de seguridad hecha' : 'Copia de seguridad con error', { detalle: res.ok ? pasos.join(', ') : res.error });
    if (!res.ok || (!manual && !config().drive_refresh && !config().drive_script_url)) avisarAdmins(res);
    return res;
  })().finally(() => { corriendo = null; });
  return corriendo;
}
function avisarAdmins(res) {
  try {
    const tk = require('./tickets');
    const admins = db.prepare('SELECT u.id FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1 AND r.sistema = 1').all().map((u) => u.id);
    if (!res.ok) tk.avisar(admins, { titulo: '⚠️ La copia de seguridad falló', texto: res.error, url: '/configuracion#copias', urgente: true });
    else tk.avisar(admins, { titulo: 'Copia hecha solo en el servidor', texto: 'Conecta Google Drive para tener la copia fuera del servidor.', url: '/configuracion#copias' });
  } catch { /* sin avisos */ }
}

function iniciar() {
  // Revisa cada 10 min: a partir de las 3 a. m., si hoy no se ha hecho, la hace.
  // Cada 6 horas (3, 9, 15 y 21 h) copia la base de datos; la de las 3 a. m. lleva también los routers.
  const revisar = () => {
    const c = config();
    if (c.respaldo_auto === '0' || c.respaldo_turno === turnoActual()) return;
    let u = null; try { u = c.respaldo_ultimo ? JSON.parse(c.respaldo_ultimo) : null; } catch { /* nada */ }
    if (u && !u.ok && Date.now() - u.fecha < 60 * 60 * 1000) return; // si falló, reintenta cada hora
    const conRouters = c.respaldo_dia !== hoyRD() && horaRD() >= HORA;
    hacerCopia({ conRouters }).catch(() => {});
  };
  setTimeout(revisar, 60 * 1000);
  setInterval(revisar, 10 * 60 * 1000);
}

module.exports = { subirArchivo, codigoScript, probarScript, iniciar, hacerCopia, estado, archivoLocal, iniciarConexion, estadoConexion, desconectar, DIR };
