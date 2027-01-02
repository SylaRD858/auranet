// WhatsApp con IA por empresa: recibe los mensajes de Meta (WhatsApp Cloud API), contesta con Gemini usando los datos
// de AuraNet y, cuando hace falta, pasa el chat a una persona (bandeja de chats). Apagado por defecto.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { db, dbPrincipal, DATA_DIR, config, empresaActual, registrar } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS wa_chats (id INTEGER PRIMARY KEY, telefono TEXT NOT NULL UNIQUE, nombre TEXT, cliente_id INTEGER,
  modo TEXT NOT NULL DEFAULT 'ia', asignado_id INTEGER, motivo TEXT, no_leidos INTEGER NOT NULL DEFAULT 0, ultimo TEXT, ultimo_texto TEXT,
  ventana_hasta INTEGER, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);
db.exec(`CREATE TABLE IF NOT EXISTS wa_mensajes (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, de TEXT NOT NULL, -- cliente | ia | humano | sistema
  tipo TEXT NOT NULL DEFAULT 'texto', texto TEXT, media TEXT, wa_id TEXT UNIQUE, estado TEXT, error TEXT, usuario_id INTEGER,
  creado TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);
db.exec('CREATE INDEX IF NOT EXISTS wa_mensajes_chat ON wa_mensajes (chat_id, id)');
if (!db.prepare('PRAGMA table_info(wa_chats)').all().some((c) => c.name === 'jid')) db.exec('ALTER TABLE wa_chats ADD COLUMN jid TEXT'); // a quién contestar por QR
for (const col of ['lat REAL', 'lng REAL', 'para_manana INTEGER NOT NULL DEFAULT 0', 'tipo TEXT']) if (!db.prepare('PRAGMA table_info(wa_chats)').all().some((c) => c.name === col.split(' ')[0])) db.exec('ALTER TABLE wa_chats ADD COLUMN ' + col); // ubicación que mandó
// Mensajes personales (el número de trabajo es también el personal del dueño): solo los ve el administrador
if (!db.prepare('PRAGMA table_info(wa_mensajes)').all().some((c) => c.name === 'privado')) db.exec('ALTER TABLE wa_mensajes ADD COLUMN privado INTEGER NOT NULL DEFAULT 0');
// Clientes que hablan otro idioma (kreyòl, francés, inglés…): la traducción al español de lo que se dijo, para el dueño
if (!db.prepare('PRAGMA table_info(wa_mensajes)').all().some((c) => c.name === 'traduccion')) db.exec('ALTER TABLE wa_mensajes ADD COLUMN traduccion TEXT');
const MARCA_ES = '⟦ES⟧';
// "respuesta ⟦ES⟧ traducción": lo que se manda y lo que queda en español para ti
function separarTraduccion(t) {
  const i = String(t || '').indexOf(MARCA_ES);
  return i < 0 ? { texto: String(t || '').trim(), traduccion: null } : { texto: t.slice(0, i).trim(), traduccion: t.slice(i + MARCA_ES.length).trim() || null };
}
const ponerTraduccion = (chatId, de, traduccion) => { if (traduccion) db.prepare('UPDATE wa_mensajes SET traduccion = ? WHERE id = (SELECT max(id) FROM wa_mensajes WHERE chat_id = ? AND de = ?)').run(traduccion.slice(0, 2000), chatId, de); };
// Marca como personales los mensajes del contacto desde la última respuesta de la IA o del equipo
function marcarPrivado(chatId) {
  const ult = (db.prepare("SELECT max(id) id FROM wa_mensajes WHERE chat_id = ? AND de IN ('ia')").get(chatId) || {}).id || 0;
  db.prepare("UPDATE wa_mensajes SET privado = 1 WHERE chat_id = ? AND de = 'cliente' AND id > ?").run(chatId, ult);
}
// Lo que la IA aprende de cómo contesta el equipo; solo se usa cuando el administrador la aprueba
db.exec(`CREATE TABLE IF NOT EXISTS wa_lecciones (id INTEGER PRIMARY KEY, texto TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'pendiente', -- pendiente | aprobada
  chat_id INTEGER, pregunta TEXT, respuesta TEXT, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);

const GRAPH = 'https://graph.facebook.com/v22.0';
const MODELO = 'gemini-flash-latest'; // entiende mejor; si está saturado o sin cuota, cae al ligero
const RESPALDO = 'gemini-flash-lite-latest';
// El modelo que se usa: el que pusiste en la configuración, o el de siempre (el ligero viejo por defecto pasa al mejor)
const modeloIA = () => { const m = String(cfg().wa_gemini_modelo || '').trim(); return !m || m === RESPALDO ? MODELO : m; };
// Tarifas de Meta (USD por mensaje entregado, desde el 1 de octubre de 2026) para "Resto de Latinoamérica", donde está RD
const TARIFAS = { region: 'Resto de Latinoamérica (incluye República Dominicana)', servicio: 0.0113, utilidad: 0.0113, marketing: 0.074, gratisMes: 1000, desde: '1 de octubre de 2026' };
let http = (...a) => fetch(...a); // se cambia en las pruebas

const ultimos10 = (t) => String(t || '').replace(/\D/g, '').slice(-10);
const ahora = () => Math.floor(Date.now() / 1000);
const cfg = () => config();
// Cómo se conecta: 'meta' (plataforma oficial; con coexistencia usa el mismo número de la app WhatsApp Business) o 'qr' (como WhatsApp Web)
const modo = () => (cfg().wa_modo === 'qr' ? 'qr' : 'meta'); // por defecto: Meta con coexistencia (mismo número)
const listo = () => { const c = cfg(); return c.wa_activo === '1' && (modo() === 'qr' || (!!c.wa_phone_id && !!c.wa_token)); };
const empId = () => String((empresaActual() || {}).id || 0);
function tokenVerificacion() {
  let t = cfg().wa_verify;
  if (!t) { t = crypto.randomBytes(12).toString('hex'); db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('wa_verify', ?)").run(t); }
  return t;
}
const firmaValida = (raw, firma, secreto) => {
  const s = secreto ?? cfg().wa_app_secret; if (!s) return true; // sin App Secret no se puede comprobar (se avisa en la configuración)
  if (!firma || !Buffer.isBuffer(raw)) return false; // sin el cuerpo original no se puede comprobar
  const esperado = 'sha256=' + crypto.createHmac('sha256', s).update(raw).digest('hex');
  return esperado.length === String(firma).length && crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(String(firma)));
};

// ---------- chats ----------
// ¿Es un número de verdad o un código interno de WhatsApp (LID)?
const esLid = (t) => /^lid:/.test(String(t || ''));
function chatDe(telefono, nombre, jid = null) {
  let c = db.prepare('SELECT * FROM wa_chats WHERE telefono = ?').get(telefono);
  // Si solo llegó el código interno (LID), el chat puede existir ya con su número de verdad
  if (!c && jid && /@lid$/.test(jid)) c = db.prepare("SELECT * FROM wa_chats WHERE jid = ? ORDER BY telefono LIKE 'lid:%', id LIMIT 1").get(jid);
  if (!c) {
    const t10 = esLid(telefono) ? null : ultimos10(telefono); // un código interno no es un teléfono: no se busca cliente con él
    const cl = t10 ? db.prepare("SELECT id, telefono, telefono2 FROM clientes WHERE estado != 'retirado'").all().find((x) => ultimos10(x.telefono) === t10 || ultimos10(x.telefono2) === t10) : null;
    db.prepare('INSERT INTO wa_chats (telefono, nombre, cliente_id) VALUES (?, ?, ?)').run(telefono, nombre || null, cl ? cl.id : null);
    c = db.prepare('SELECT * FROM wa_chats WHERE telefono = ?').get(telefono);
  } else if (nombre && !c.nombre) db.prepare('UPDATE wa_chats SET nombre = ? WHERE id = ?').run(nombre, c.id);
  return c;
}
// Junta dos chats de la misma persona (uno con su número y otro con el código interno de WhatsApp)
function unirChats(destino, origen) {
  if (!destino || !origen || destino === origen) return;
  const d = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(destino), o = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(origen);
  if (!d || !o) return;
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE wa_mensajes SET chat_id = ? WHERE chat_id = ?').run(d.id, o.id);
    for (const t of ['wa_gastos', 'wa_por_confirmar', 'wa_lecciones']) { try { db.prepare(`UPDATE ${t} SET chat_id = ? WHERE chat_id = ?`).run(d.id, o.id); } catch { /* tabla aún no existe */ } }
    db.prepare(`UPDATE wa_chats SET nombre = coalesce(nombre, ?), cliente_id = coalesce(cliente_id, ?), tipo = coalesce(tipo, ?), usuario_id = coalesce(usuario_id, ?),
      jid = coalesce(jid, ?), no_leidos = no_leidos + ?, ultimo = max(coalesce(ultimo, ''), coalesce(?, '')),
      ultimo_texto = CASE WHEN coalesce(?, '') > coalesce(ultimo, '') THEN ? ELSE ultimo_texto END WHERE id = ?`)
      .run(o.nombre, o.cliente_id, o.tipo, o.usuario_id ?? null, o.jid, o.no_leidos || 0, o.ultimo, o.ultimo, o.ultimo_texto, d.id);
    db.prepare('DELETE FROM wa_chats WHERE id = ?').run(o.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
// Ya se sabe el número de un código interno (LID): el chat queda con el número y, si había dos, se juntan
function mapearLid(lidJid, telefono) {
  telefono = String(telefono || '').replace(/\D/g, ''); if (!lidJid || !/@lid$/.test(lidJid) || telefono.length < 7) return;
  const lid = lidJid.split('@')[0].split(':')[0];
  const conNumero = db.prepare('SELECT * FROM wa_chats WHERE telefono = ?').get(telefono);
  const sinNumero = db.prepare("SELECT * FROM wa_chats WHERE (telefono = ? OR telefono = ? OR (jid = ? AND telefono LIKE 'lid:%')) AND telefono != ?").all('lid:' + lid, lid, lidJid, telefono);
  for (const o of sinNumero) {
    if (conNumero) unirChats(conNumero.id, o.id);
    else {
      const t10 = ultimos10(telefono);
      const cl = o.cliente_id ? null : db.prepare("SELECT id, telefono, telefono2 FROM clientes WHERE estado != 'retirado'").all().find((x) => ultimos10(x.telefono) === t10 || ultimos10(x.telefono2) === t10);
      db.prepare('UPDATE wa_chats SET telefono = ?, jid = coalesce(jid, ?), cliente_id = coalesce(cliente_id, ?) WHERE id = ?').run(telefono, lidJid, cl ? cl.id : null, o.id);
    }
  }
  if (conNumero && !conNumero.jid) db.prepare('UPDATE wa_chats SET jid = ? WHERE id = ?').run(lidJid, conNumero.id);
}
// Nombre de tus contactos del teléfono (o el que la persona puso en su WhatsApp)
function nombreContacto({ telefono, lid, nombre, perfil }) {
  const n = String(nombre || '').trim().slice(0, 80), p = String(perfil || '').trim().slice(0, 80);
  if (!n && !p) return;
  const tel = String(telefono || '').replace(/\D/g, ''), l = lid ? String(lid).split('@')[0].split(':')[0] : '';
  const chats = db.prepare('SELECT * FROM wa_chats WHERE (? != \'\' AND telefono = ?) OR (? != \'\' AND (telefono = ? OR jid = ?))').all(tel, tel, l, 'lid:' + l, String(lid || ''));
  for (const c of chats) {
    if (n && c.nombre !== n) db.prepare('UPDATE wa_chats SET nombre = ? WHERE id = ?').run(n, c.id); // el nombre con que lo guardaste manda
    else if (!n && p && !c.nombre) db.prepare('UPDATE wa_chats SET nombre = ? WHERE id = ?').run(p, c.id);
  }
}
// Arreglo de chats viejos: el que quedó con el código interno como "número" se junta con el de su número
function limpiarDuplicados() {
  let n = 0;
  for (const g of db.prepare("SELECT jid FROM wa_chats WHERE jid LIKE '%@lid' GROUP BY jid HAVING COUNT(*) > 1").all()) {
    const l = db.prepare('SELECT * FROM wa_chats WHERE jid = ? ORDER BY id').all(g.jid);
    const lid = g.jid.split('@')[0];
    const bueno = l.find((c) => c.telefono !== lid && !esLid(c.telefono)) || l[0];
    for (const c of l) if (c.id !== bueno.id) { unirChats(bueno.id, c.id); n++; }
  }
  // chats que quedaron con el código como número: se marcan como código
  for (const c of db.prepare("SELECT * FROM wa_chats WHERE jid LIKE '%@lid'").all()) if (c.telefono === c.jid.split('@')[0]) db.prepare('UPDATE wa_chats SET telefono = ? WHERE id = ?').run('lid:' + c.telefono, c.id);
  return n;
}
function guardar(chatId, m) {
  if (m.texto && String(m.texto).includes(MARCA_ES)) { const x = separarTraduccion(m.texto); m = { ...m, texto: x.texto, traduccion: m.traduccion || x.traduccion }; }
  const r = db.prepare('INSERT OR IGNORE INTO wa_mensajes (chat_id, de, tipo, texto, media, wa_id, estado, error, usuario_id, traduccion) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(chatId, m.de, m.tipo || 'texto', m.texto || null, m.media || null, m.wa_id || null, m.estado || null, m.error || null, m.usuario_id || null, m.traduccion || null);
  if (!r.changes) return null; // ya estaba (Meta reintenta)
  if (m.de === 'sistema' && !/^🧾/.test(m.texto || '')) return Number(r.lastInsertRowid); // las notas del sistema no tapan el último mensaje
  db.prepare("UPDATE wa_chats SET ultimo = datetime('now','localtime'), ultimo_texto = ? WHERE id = ?").run(String(m.tipo === 'audio' ? '🎤 ' + (m.texto && m.texto !== '[audio]' ? m.texto : 'Nota de voz') : (m.tipo === 'documento' ? '📄 ' : '') + (m.texto || (m.tipo === 'imagen' ? '📷 Foto' : ''))).slice(0, 120), chatId);
  return Number(r.lastInsertRowid);
}
const historial = (chatId, n = 20) => db.prepare('SELECT * FROM wa_mensajes WHERE chat_id = ? ORDER BY id DESC LIMIT ?').all(chatId, n).reverse();

// ---------- recibir (webhook) ----------
// Un mensaje que llega (de Meta o del QR) o que tú mandaste desde el teléfono (deMi)
async function entrante({ telefono, jid = null, nombre = null, id = null, tipo = 'texto', texto = null, media = null, deMi = false, ubicacion = null }) {
  const chat = chatDe(String(telefono), nombre, jid);
  if (jid && chat.jid !== jid) db.prepare('UPDATE wa_chats SET jid = ? WHERE id = ?').run(jid, chat.id);
  if (deMi) { // contestaste desde el teléfono: se guarda y la IA se calla en este chat
    let errAudio = null;
    if (tipo === 'audio') texto = (media && cfg().wa_gemini_clave ? await transcribir(media).catch((e) => { errAudio = e.message; return null; }) : null) || '[audio]';
    const mid = guardar(chat.id, { de: 'humano', tipo, texto, media, wa_id: id, estado: 'enviado', error: errAudio ? 'No se pudo escuchar: ' + errAudio : null });
    if (!mid) return null;
    const previo = db.prepare("SELECT privado FROM wa_mensajes WHERE chat_id = ? AND de = 'cliente' ORDER BY id DESC LIMIT 1").get(chat.id);
    if (chat.tipo === 'personal' || (previo && previo.privado)) db.prepare('UPDATE wa_mensajes SET privado = 1 WHERE id = ?').run(mid); // le contestas algo personal
    if (chat.tipo === 'equipo') { db.prepare('UPDATE wa_chats SET no_leidos = 0 WHERE id = ?').run(chat.id); return chat.id; } // con tu equipo la IA sigue separando lo de trabajo
    require('./wa_gastos').revisar(chat.id, mid).catch((e) => console.error('WhatsApp gastos:', e.message));
    aprenderDe(chat.id);
    if (chat.modo !== 'humano') { db.prepare("UPDATE wa_chats SET modo = 'humano', motivo = 'Contestaste desde el teléfono', no_leidos = 0 WHERE id = ?").run(chat.id); guardar(chat.id, { de: 'sistema', texto: 'Contestaste desde el teléfono: la IA se calla en este chat' }); }
    else db.prepare('UPDATE wa_chats SET no_leidos = 0 WHERE id = ?').run(chat.id);
    return null;
  }
  if (id && db.prepare('SELECT 1 FROM wa_mensajes WHERE wa_id = ?').get(id)) return null; // repetido (Meta reintenta)
  if (tipo === 'ubicacion' && ubicacion) {
    db.prepare('UPDATE wa_chats SET lat = ?, lng = ? WHERE id = ?').run(ubicacion.lat, ubicacion.lng, chat.id);
    texto = `📍 Ubicación (${ubicacion.lat.toFixed(5)}, ${ubicacion.lng.toFixed(5)}). ${cobertura(ubicacion.lat, ubicacion.lng).texto}`;
  }
  let errAudio = null;
  if (tipo === 'audio') texto = (media && cfg().wa_gemini_clave ? await transcribir(media).catch((e) => { console.error('WhatsApp audio:', e.message); errAudio = e.message; return null; }) : null) || '[audio]';
  if (tipo === 'audio' && !media) errAudio = 'No se pudo bajar el audio de WhatsApp';
  const mid = guardar(chat.id, { de: 'cliente', tipo, texto, media, wa_id: id, error: errAudio ? 'No se pudo escuchar: ' + errAudio : null });
  if (!mid) return null; // repetido
  db.prepare('UPDATE wa_chats SET no_leidos = no_leidos + 1, ventana_hasta = ? WHERE id = ?').run(ahora() + 24 * 3600, chat.id);
  const actual = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(chat.id);
  require('./wa_gastos').esProveedor(actual); // si su teléfono es de un proveedor de Inventario, queda marcado
  const miembro = require('./wa_equipo').reconocer(actual); // alguien de tu equipo (por el teléfono de su usuario)
  if (miembro) {
    if (actual.modo === 'humano') { avisarEquipo(actual, 'Mensaje de ' + miembro.nombre); return actual.id; } // le estás contestando tú
    const ok = await require('./wa_equipo').atender(actual, miembro).catch((e) => { console.error('WhatsApp equipo:', e.message); return false; });
    if (!ok) avisarEquipo(actual, 'Mensaje de ' + miembro.nombre);
    return actual.id;
  }
  if (actual.tipo === 'personal') db.prepare('UPDATE wa_mensajes SET privado = 1 WHERE id = ?').run(mid);
  if (actual.tipo === 'proveedor' || actual.tipo === 'personal') { // la IA no le contesta a proveedores ni a contactos personales
    if (actual.tipo === 'proveedor') require('./wa_gastos').revisar(actual.id, mid).catch((e) => console.error('WhatsApp gastos:', e.message));
    avisarEquipo(actual, 'Mensaje nuevo de ' + (actual.nombre || actual.telefono));
    return actual.id;
  }
  if (actual.modo === 'ia' && cfg().wa_ia === '1') await responder(actual).catch((e) => console.error('WhatsApp IA:', e.message));
  else avisarEquipo(actual, 'Mensaje nuevo de ' + (actual.nombre || actual.telefono));
  return actual.id;
}
// Webhook de Meta
async function recibir(body) {
  let n = 0;
  for (const e of (body && body.entry) || []) for (const ch of e.changes || []) {
    const v = ch.value || {};
    for (const s of v.statuses || []) db.prepare('UPDATE wa_mensajes SET estado = ?, error = ? WHERE wa_id = ?').run(s.status, s.errors ? JSON.stringify(s.errors).slice(0, 300) : null, s.id);
    const nombres = Object.fromEntries((v.contacts || []).map((x) => [x.wa_id, x.profile && x.profile.name]));
    if (ch.field === 'smb_message_echoes') { // lo que contestaste desde la app WhatsApp Business (coexistencia)
      for (const m of v.message_echoes || []) {
        const { tipo, texto } = contenido(m);
        await entrante({ telefono: m.to || 'u:' + m.to_user_id, id: m.id, tipo, texto, deMi: true });
      }
      continue;
    }
    if (ch.field === 'history') { guardarHistorial(v); continue; }
    if (ch.field === 'account_update' && /PARTNER_REMOVED/.test(JSON.stringify(v))) {
      db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('wa_activo', '0')").run();
      db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('wa_error', ?)").run('Se desconectó el sistema desde la app WhatsApp Business. Vuelve a conectarlo en Ajustes → WhatsApp con IA.');
      continue;
    }
    for (const m of v.messages || []) {
      let tipo = 'texto', texto = null, media = null, ubic = null;
      if (m.type === 'text') texto = m.text && m.text.body;
      else if (m.type === 'image') { tipo = 'imagen'; texto = (m.image && m.image.caption) || null; media = await bajarMedia(m.image && m.image.id).catch(() => null); }
      else if (m.type === 'location' && m.location) { tipo = 'ubicacion'; ubic = { lat: Number(m.location.latitude), lng: Number(m.location.longitude) }; }
      else if (m.type === 'document' && m.document) { tipo = 'documento'; texto = m.document.caption || m.document.filename || '[documento]'; const ext = /pdf/i.test(m.document.mime_type || '') ? 'pdf' : /image/i.test(m.document.mime_type || '') ? 'jpg' : null; media = ext ? await bajarMedia(m.document.id, ext).catch(() => null) : null; }
      else if (m.type === 'audio') { tipo = 'audio'; media = await bajarMedia(m.audio && m.audio.id, 'ogg').catch(() => null); }
      else if (m.type === 'interactive') texto = (m.interactive.button_reply || m.interactive.list_reply || {}).title || null;
      else if (m.type === 'button') texto = m.button && m.button.text;
      else { tipo = m.type; texto = `[${m.type}]`; }
      if (await entrante({ telefono: m.from || 'u:' + m.from_user_id, nombre: nombres[m.from], id: m.id, tipo, texto, media, ubicacion: ubic && isFinite(ubic.lat) && isFinite(ubic.lng) ? ubic : null })) n++;
    }
  }
  return n;
}
const contenido = (m) => (m.type === 'text' ? { tipo: 'texto', texto: m.text && m.text.body } : m.type === 'image' ? { tipo: 'imagen', texto: (m.image && m.image.caption) || null } : { tipo: m.type || 'otro', texto: `[${m.type}]` });
// Historial de la app (coexistencia): se guarda tal cual, sin IA y sin marcar como no leído
function guardarHistorial(v) {
  for (const h of v.history || []) for (const th of h.threads || []) for (const m of th.messages || []) {
    const deMi = !!m.to && !m.from_user_id && m.from !== th.id;
    const tel = th.id || (deMi ? m.to : m.from);
    if (!tel) continue;
    const chat = chatDe(String(tel), null), { tipo, texto } = contenido(m);
    guardar(chat.id, { de: deMi ? 'humano' : 'cliente', tipo, texto, wa_id: m.id, estado: 'historial' });
  }
}
function guardarMedia(id, buf, ext = 'jpg') {
  const dir = path.join(DATA_DIR, 'whatsapp', empId()); fs.mkdirSync(dir, { recursive: true });
  const f = String(id || Date.now()).replace(/\W/g, '') + '.' + ext; fs.writeFileSync(path.join(dir, f), buf); return f;
}
async function bajarMedia(mediaId, ext = 'jpg') {
  if (!mediaId) return null;
  const t = cfg().wa_token, h = { Authorization: 'Bearer ' + t };
  const info = await (await http(`${GRAPH}/${mediaId}`, { headers: h })).json();
  if (!info.url) return null;
  return guardarMedia(mediaId, Buffer.from(await (await http(info.url, { headers: h })).arrayBuffer()), ext);
}
const rutaMedia = (f) => path.join(DATA_DIR, 'whatsapp', empId(), path.basename(String(f || '')));

// ---------- enviar ----------
async function enviar(chat, texto, { de = 'ia', usuarioId = null } = {}) {
  texto = String(texto || '').trim().slice(0, 4000); if (!texto) return null;
  if (modo() === 'qr') {
    let id;
    try { id = await require('./whatsapp_qr').enviarTexto(empId(), chat.jid || chat.telefono + '@s.whatsapp.net', texto); }
    catch (e) { guardar(chat.id, { de, texto, estado: 'error', error: e.message, usuario_id: usuarioId }); throw e; }
    guardar(chat.id, { de, texto, wa_id: id, estado: 'enviado', usuario_id: usuarioId });
    return true;
  }
  if (!chat.ventana_hasta || chat.ventana_hasta < ahora()) throw new Error('Pasaron más de 24 horas desde el último mensaje del cliente: WhatsApp no deja escribirle hasta que él vuelva a escribir.');
  const c = cfg();
  const r = await http(`${GRAPH}/${c.wa_phone_id}/messages`, { method: 'POST', headers: { Authorization: 'Bearer ' + c.wa_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: chat.telefono, type: 'text', text: { body: texto, preview_url: true } }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const err = (j.error && j.error.message) || 'HTTP ' + r.status;
    guardar(chat.id, { de, texto, estado: 'error', error: err, usuario_id: usuarioId });
    db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('wa_error', ?)").run('Meta no aceptó el envío: ' + err.slice(0, 200));
    throw new Error('WhatsApp no aceptó el mensaje: ' + err);
  }
  guardar(chat.id, { de, texto, wa_id: j.messages && j.messages[0] && j.messages[0].id, estado: 'enviado', usuario_id: usuarioId });
  if (c.wa_error) db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('wa_error', '')").run();
  return true;
}

// ---------- la IA ----------
const dinero = (n) => `${cfg().moneda || 'RD$'} ${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
function datosCliente(id) {
  const c = db.prepare('SELECT c.*, p.nombre plan, p.bajada, p.subida, p.precio FROM clientes c LEFT JOIN planes p ON p.id = c.plan_id WHERE c.id = ?').get(id);
  if (!c) return null;
  const fs_ = db.prepare("SELECT numero, descripcion, monto, pagado, vence FROM facturas WHERE cliente_id = ? AND estado = 'pendiente' ORDER BY vence").all(id);
  const tk = db.prepare("SELECT numero, estado FROM tickets WHERE cliente_id = ? AND estado IN ('abierto','en_proceso','en_espera') ORDER BY id DESC LIMIT 1").get(id);
  return { nombre: c.nombre, codigo: c.codigo, estado_servicio: c.estado === 'activo' ? 'activo' : c.estado === 'suspendido' ? 'suspendido (cortado por falta de pago)' : c.estado,
    plan: c.plan ? `${c.plan} (${c.bajada}/${c.subida}) ${dinero(c.precio)} al mes` : null, pagado_hasta: c.pagado_hasta,
    debe_total: dinero(fs_.reduce((s, f) => s + f.monto - (f.pagado || 0), 0)), facturas_pendientes: fs_.map((f) => `${f.numero}: ${dinero(f.monto - (f.pagado || 0))}, vence ${f.vence}`),
    averia_abierta: tk ? `${tk.numero} (${tk.estado})` : null };
}
function instrucciones(chat, { abriendo = false, desconocido = false } = {}) {
  const c = cfg(), base = (c.url_publica || '').replace(/\/$/, '');
  const formas = String(c.fac_formas_pago || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const cli = chat.cliente_id ? datosCliente(chat.cliente_id) : null;
  const caidos = averiaGeneral(), h = horario(), fuera = !enHorario() && !abriendo;
  const sectores = db.prepare("SELECT sector, COUNT(*) n FROM clientes WHERE estado != 'retirado' AND trim(coalesce(sector, '')) != '' GROUP BY lower(trim(sector)) ORDER BY n DESC LIMIT 40").all().map((x) => x.sector.trim());
  const lecciones = db.prepare("SELECT texto FROM wa_lecciones WHERE estado = 'aprobada' ORDER BY id").all().map((x) => '- ' + x.texto);
  const planes = db.prepare('SELECT nombre, bajada, subida, precio FROM planes WHERE activo = 1 ORDER BY precio').all().map((p) => `${p.nombre} (${p.bajada} bajada / ${p.subida} subida) ${dinero(p.precio)} al mes`);
  return `Eres el asistente de WhatsApp de ${c.nombre_empresa || 'un proveedor de internet'} en República Dominicana. Responde amable y corto (máximo 3 o 4 líneas), sin inventar nada, EN EL MISMO IDIOMA en que te escribe el cliente: español dominicano sencillo, kreyòl ayisyen (criollo haitiano), francés o inglés. Si te escribe en kreyòl, contéstale en kreyòl sencillo, como se habla. Si una herramienta te da un mensaje para el cliente, pásalo a su idioma.
Si el cliente NO te escribe en español: al final de tu respuesta agrega una línea que empiece con ${MARCA_ES} y, en español, qué dijo el cliente y qué le contestaste (eso es para el dueño, el cliente no lo ve).
Datos de la empresa: teléfono ${c.fac_telefono || 'no indicado'}; ${c.wa_horario ? 'nota sobre el horario: ' + c.wa_horario + '; ' : ''}${formas.length ? 'formas de pago: ' + formas.join(' | ') + '; ' : ''}${base ? 'portal del cliente: ' + base + '/portal (entra con su teléfono y su PIN); ' : ''}${c.wa_info ? 'otra información: ' + c.wa_info : ''}
${(() => { const sb = require('./wa_notas').saber(); return sb.length ? 'El dueño también tiene otros negocios (esto lo sabes por el equipo): ' + sb.map((x) => '[' + x.negocio + '] ' + x.texto).join(' | ') + '. Si alguien pregunta por esos servicios, dile que sí los trabajan y pasa a una persona (no des precios que no estén aquí).\n' : ''; })()}Horario de atención: ${h.texto}.
${caidos.length ? 'AVERÍA GENERAL AHORA: están caídos ' + caidos.join('; ') + '. Si el cliente dice que no tiene internet o está lento, dile con calma que es una falla general que ya estamos trabajando para resolver, sin dar hora exacta, y NO uses reportar_averia.\n' : ''}${fuera ? `AHORA ESTAMOS FUERA DE HORARIO. Solo atiende: (1) averías: sin internet, lento o intermitente; (2) pagos: cuánto debe, cómo pagar o reportar un pago. Para CUALQUIER otra cosa (planes, ventas, cobertura, cambios, preguntas generales) NO la respondas: usa dejar_para_manana.\n` : ''}${desconocido ? 'ESTA PERSONA NO ES CLIENTE Y NUNCA LA HAS ATENDIDO. Puede ser un conocido del dueño que escribe por otra cosa: NO la trates como cliente ni la saludes como tal. Contesta SOLO si su mensaje es claramente sobre el servicio de internet (contratar, precios, planes, cobertura, una avería o un pago). Si es solo un saludo o cualquier otra cosa, usa no_responder y no escribas nada.\n' : ''}${abriendo ? 'El cliente escribió fuera de horario y le dijimos que le respondíamos hoy. Salúdalo, dile que ya estamos atendiendo y contesta lo que pidió.\n' : ''}${sectores.length ? 'Sectores donde ya tenemos clientes (hay cobertura): ' + sectores.join(', ') + '. Si preguntan por otro sitio, pídeles que manden su ubicación por WhatsApp (📍) para revisarlo en el mapa.\n' : ''}${lecciones.length ? 'Lo que te enseñó el equipo (úsalo):\n' + lecciones.join('\n') + '\n' : ''}${planes.length ? 'Planes que vendemos (el precio puede variar un poco según la zona; si no está claro, dilo): ' + planes.join(' | ') : ''}
Reglas:
- Solo hablas del servicio de internet de esta empresa (y de los otros negocios del dueño si aparecen arriba, pasando a una persona). Si te preguntan otra cosa, dilo con amabilidad.
- Nunca des claves de WiFi, PPPoE ni datos de otros clientes. No prometas visitas ni horas exactas.
- Si el cliente dice que pagó: pídele la foto del comprobante y el monto; cuando tengas ambos usa reportar_pago. Explica que queda por confirmar.
- Las fotos que manda el cliente las ves tú. Míralas antes de contestar. Solo es un comprobante si se ve un pago o transferencia (banco, monto, fecha, referencia). Si es otra cosa (un saludo, una cadena de felicitación, un meme, una foto de la casa o del equipo), NO la tomes como pago ni uses reportar_pago ni le pidas un comprobante: contesta a lo que es (a un saludo, devuélvele el saludo con cariño). Si es una foto del equipo o de las luces, úsala para entender la avería.
- Si no tiene internet o está lento: pregunta lo básico (si reinició el equipo, si las luces están normales) y si sigue igual usa reportar_averia.
- Si pide hablar con una persona, está molesto o no sabes resolver, usa pasar_a_humano.
- Este número de WhatsApp también es el personal del dueño. Si el mensaje es PERSONAL para él (cosas de familia o de amistad, una conversación privada, algo que no tiene que ver con el internet ni con la cuenta del cliente), usa no_responder y no escribas nada.
- Contesta por escrito, salvo que: el cliente diga que no sabe leer o no ve bien, pida audio, o te hable SOLO con notas de voz (sin escribir). En esos casos usa enviar_nota_de_voz, en su idioma, y sigue con voz en esta conversación. Que las notas de voz sean cortas.
- Si te mandan una nota de voz, la recibes ya escrita: contéstala normal, por escrito.
- Si mandan su ubicación, recibes lo que dice el mapa sobre la cobertura. Nunca prometas la instalación: di que un técnico lo confirma.
- Si no sabes algo de la empresa (precios, reglas, cobertura), no lo inventes: dile al cliente que lo vas a consultar y usa pasar_a_humano con la pregunta en el motivo.
- Si piden el enlace de su cuenta o su PIN, usa enviar_acceso_portal. Si dicen que olvidaron la contraseña o el PIN, usa enviar_acceso_portal con olvido = true.
- Si quien escribe NO es cliente y quiere contratar el servicio: pídele su nombre, la dirección o sector y, si sabe, el plan que quiere; cuando tengas nombre y dirección usa registrar_venta y dile que lo van a llamar para coordinar la instalación. No prometas fecha.
${cli ? 'El cliente que escribe (identificado por su teléfono) es: ' + JSON.stringify(cli) : 'El número que escribe NO está registrado como cliente. Para darle datos de una cuenta pídele su código de cliente y el PIN de su portal y usa identificar_cliente. Sin eso solo das información general.'}`;
}
const HERRAMIENTAS = [{ functionDeclarations: [
  { name: 'identificar_cliente', description: 'Identifica al cliente con su código de cliente y el PIN de su portal, cuando su teléfono no está registrado.', parameters: { type: 'OBJECT', properties: { codigo: { type: 'STRING' }, pin: { type: 'STRING' } }, required: ['codigo', 'pin'] } },
  { name: 'reportar_pago', description: 'Registra que el cliente pagó, con el monto y la foto del comprobante que envió. Queda por confirmar por la empresa.', parameters: { type: 'OBJECT', properties: { monto: { type: 'NUMBER' }, referencia: { type: 'STRING', description: 'Número de la transferencia si lo dio' } }, required: ['monto'] } },
  { name: 'reportar_averia', description: 'Crea un reporte de avería para que un técnico lo atienda.', parameters: { type: 'OBJECT', properties: { categoria: { type: 'STRING', enum: ['sin_internet', 'lento', 'intermitente', 'equipo'] }, descripcion: { type: 'STRING' } }, required: ['categoria'] } },
  { name: 'enviar_acceso_portal', description: 'Envía al cliente el enlace de su portal (Mi cuenta) y su código. Si tiene PIN, también el PIN. Si olvidó su contraseña o PIN, usa olvido = true para crearle un PIN nuevo.', parameters: { type: 'OBJECT', properties: { olvido: { type: 'BOOLEAN', description: 'true solo si el cliente dice que olvidó su contraseña o PIN' } } } },
  { name: 'registrar_venta', description: 'Registra a una persona que NO es cliente y quiere contratar el internet, para que la oficina la llame y agende la instalación.', parameters: { type: 'OBJECT', properties: { nombre: { type: 'STRING' }, direccion: { type: 'STRING', description: 'Dirección o sector donde quiere el servicio' }, plan: { type: 'STRING', description: 'Plan que le interesa, si lo dijo' }, nota: { type: 'STRING', description: 'Otros detalles útiles' } }, required: ['nombre', 'direccion'] } },
  { name: 'no_responder', description: 'No contestar: el mensaje es personal para el dueño (familia, amigos, conversación privada) o no es sobre el servicio de internet. El dueño lo ve en su teléfono.', parameters: { type: 'OBJECT', properties: {} } },
  { name: 'dejar_para_manana', description: 'Fuera de horario: deja la conversación para contestarla cuando abramos. Solo para lo que no es avería ni pago.', parameters: { type: 'OBJECT', properties: {} } },
  { name: 'enviar_nota_de_voz', description: 'Contesta con una nota de voz en vez de texto, en el idioma del cliente. Si el cliente no sabe leer, pidió audio o solo habla con notas de voz.', parameters: { type: 'OBJECT', properties: { texto: { type: 'STRING', description: 'Lo que se va a decir, corto y claro, en el idioma del cliente' }, traduccion: { type: 'STRING', description: 'Si no es español: lo mismo en español, para el dueño' } }, required: ['texto'] } },
  { name: 'pasar_a_humano', description: 'Pasa la conversación a una persona del equipo.', parameters: { type: 'OBJECT', properties: { motivo: { type: 'STRING' } }, required: ['motivo'] } },
] }];

async function herramienta(chat, nombre, a) {
  const po = require('./portal');
  const cliente = () => (chat.cliente_id ? db.prepare('SELECT * FROM clientes WHERE id = ?').get(chat.cliente_id) : null);
  if (nombre === 'identificar_cliente') {
    const c = po.buscarAcceso(db, String(a.codigo || ''), String(a.pin || ''));
    if (!c) return { ok: false, mensaje: 'Código o PIN incorrectos' };
    db.prepare('UPDATE wa_chats SET cliente_id = ? WHERE id = ?').run(c.id, chat.id); chat.cliente_id = c.id;
    return { ok: true, cliente: datosCliente(c.id) };
  }
  if (nombre === 'pasar_a_humano') { pasarAHumano(chat, a.motivo); return { ok: true, mensaje: 'Una persona del equipo seguirá la conversación' }; }
  if (nombre === 'no_responder') return { ok: true };
  if (nombre === 'dejar_para_manana') {
    const ya = (db.prepare('SELECT para_manana FROM wa_chats WHERE id = ?').get(chat.id) || {}).para_manana === 1;
    db.prepare('UPDATE wa_chats SET para_manana = 1 WHERE id = ?').run(chat.id);
    if (ya) return { ok: true, ya_avisado: true, mensaje: 'Ya se le dijo que se le responde al abrir. No escribas nada.' };
    return { ok: true, mensaje_para_el_cliente: `Recibimos tu mensaje 🙏. Nuestro horario es ${horario().texto}. Te respondemos en cuanto abramos, a partir de las ${horario().abre}. Si no tienes internet o es sobre un pago, dime y te ayudo ahora.` };
  }
  if (nombre === 'enviar_nota_de_voz') {
    try { await enviarVoz(db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(chat.id), a.texto); ponerTraduccion(chat.id, 'ia', a.traduccion || null); return { ok: true, mensaje: 'Nota de voz enviada. No escribas nada más.' }; }
    catch (e) { console.error('WhatsApp voz:', e.message); return { ok: false, mensaje: 'No se pudo mandar la nota de voz; contesta por escrito' }; }
  }
  if (nombre === 'registrar_venta') {
    if (chat.cliente_id) return { ok: false, mensaje: 'Esta persona ya es cliente; si quiere otro servicio, pásalo a una persona' };
    const ins = require('./instalaciones');
    const ya = db.prepare("SELECT id FROM instalaciones WHERE telefono = ? AND estado IN ('" + ins.ABIERTAS.join("','") + "') LIMIT 1").get(chat.telefono);
    if (ya) return { ok: true, mensaje: 'Ya estaba registrada; la oficina la va a llamar' };
    const plan = a.plan ? db.prepare('SELECT id, nombre FROM planes').all().find((p) => p.nombre.toLowerCase().includes(String(a.plan).toLowerCase()) || String(a.plan).toLowerCase().includes(p.nombre.toLowerCase())) : null;
    try {
      const ub = db.prepare('SELECT lat, lng FROM wa_chats WHERE id = ?').get(chat.id) || {};
      const id = ins.crear({ nombre: a.nombre || chat.nombre, telefono: chat.telefono, direccion: a.direccion, plan_id: plan ? plan.id : '', lat: ub.lat ?? '', lng: ub.lng ?? '', nota: ['(WhatsApp, registrado por la IA)', a.plan && !plan ? 'Plan que pidió: ' + a.plan : '', a.nota || ''].filter(Boolean).join(' ') }, null);
      ins.avisarOficina(id, null);
      guardar(chat.id, { de: 'sistema', texto: 'Venta nueva registrada en Instalaciones (#' + id + ')' });
      return { ok: true, mensaje: 'Registrado. La oficina lo va a llamar para coordinar la instalación' };
    } catch (e) { return { ok: false, mensaje: e.message }; }
  }
  const c = cliente();
  if (!c) return { ok: false, mensaje: 'Primero hay que identificar al cliente con su código y PIN' };
  if (nombre === 'reportar_pago') {
    const foto = db.prepare("SELECT media FROM wa_mensajes WHERE chat_id = ? AND de = 'cliente' AND tipo = 'imagen' AND media IS NOT NULL AND creado >= datetime('now','localtime','-3 hours') ORDER BY id DESC LIMIT 1").get(chat.id);
    let fotoData = null;
    if (foto) { try { fotoData = 'data:image/jpeg;base64,' + fs.readFileSync(rutaMedia(foto.media)).toString('base64'); } catch { /* sin foto */ } }
    try { po.reportarPago(c, { monto: a.monto, referencia: a.referencia, foto: fotoData, nota: 'Reportado por WhatsApp' }); return { ok: true, mensaje: 'Pago reportado; la empresa lo confirmará al revisarlo' }; }
    catch (e) { return { ok: false, mensaje: e.message }; }
  }
  if (nombre === 'reportar_averia') {
    try { const t = po.reportarAveria(c, { categoria: a.categoria, descripcion: '(WhatsApp) ' + (a.descripcion || ''), telefono: chat.telefono }); return { ok: true, numero: t.numero }; }
    catch (e) { return { ok: false, mensaje: e.message }; }
  }
  if (nombre === 'enviar_acceso_portal') {
    if (ultimos10(c.telefono) !== ultimos10(chat.telefono) && ultimos10(c.telefono2) !== ultimos10(chat.telefono)) return { ok: false, mensaje: 'Por seguridad el acceso solo se envía al teléfono registrado del cliente' };
    const base = (cfg().url_publica || '').replace(/\/$/, '');
    if (!c.portal_pin && c.portal_propia && !a.olvido) { // puso su propia contraseña: no se le borra
      registrar('Enlace del portal enviado por WhatsApp', { cliente_id: c.id });
      return { ok: true, mensaje_para_el_cliente: `Entra a ${base}/portal con tu teléfono o tu código ${c.codigo} y la contraseña que tú pusiste. Si no la recuerdas, dime y te mando un PIN nuevo.` };
    }
    if (!c.portal_pin || a.olvido) { po.nuevoPin(c.id); registrar(a.olvido ? 'PIN nuevo del portal por WhatsApp (olvidó la contraseña)' : 'PIN del portal creado por WhatsApp', { cliente_id: c.id }); }
    else registrar('Acceso al portal enviado por WhatsApp', { cliente_id: c.id });
    const c2 = db.prepare('SELECT * FROM clientes WHERE id = ?').get(c.id);
    return { ok: true, mensaje_para_el_cliente: po.mensajeAcceso(c2, cfg(), base + '/portal') };
  }
  return { ok: false, mensaje: 'Herramienta desconocida' };
}
async function gemini(contents, chat, opciones = {}) {
  return geminiPedir(modeloIA(), { systemInstruction: { parts: [{ text: instrucciones(chat, opciones) }] }, contents, tools: HERRAMIENTAS, generationConfig: { temperature: 0.3, maxOutputTokens: 1024 } });
}
async function responder(chat, opciones = {}) {
  if (!cfg().wa_gemini_clave) return pasarAHumano(chat, 'La IA no tiene clave de Gemini');
  const hist = historial(chat.id).filter((m) => m.de !== 'sistema' && !m.privado && (m.texto || m.tipo === 'imagen'));
  // La IA ve las últimas 3 fotos del cliente (no solo "envió una foto"): así distingue un comprobante de un saludo o una cadena
  const verFotos = new Set(hist.filter((m) => m.de === 'cliente' && m.tipo === 'imagen' && m.media).slice(-3).map((m) => m.id));
  const fotoParte = (m) => {
    if (!verFotos.has(m.id)) return null;
    try {
      const b = fs.readFileSync(rutaMedia(m.media));
      if (b.length > 4e6) return null;
      return { inlineData: { mimeType: /\.png$/i.test(m.media) ? 'image/png' : /\.webp$/i.test(m.media) ? 'image/webp' : 'image/jpeg', data: b.toString('base64') } };
    } catch { return null; }
  };
  const contents = hist.map((m) => ({ role: m.de === 'cliente' ? 'user' : 'model',
    parts: m.tipo === 'imagen' && fotoParte(m) ? [{ text: `[El cliente envió esta foto${m.texto ? ', con el texto: ' + m.texto : ''}]` }, fotoParte(m)] : [{ text: m.tipo === 'imagen' ? `[El cliente envió una foto${m.texto ? ': ' + m.texto : ''}]`
      : m.tipo === 'audio' ? (m.de === 'cliente' ? `[Nota de voz del cliente] ${m.texto && m.texto !== '[audio]' ? m.texto : '(no se pudo escuchar; pídele que lo escriba)'}` : `[Nota de voz enviada] ${m.texto}`) : m.texto }] }));
  // Gemini quiere que la conversación empiece con el cliente
  while (contents.length && contents[0].role !== 'user') contents.shift();
  if (!contents.length) return null;
  // Alguien que no es cliente y que la IA nunca ha atendido: puede ser un conocido que escribe por otra cosa
  const desconocido = !chat.cliente_id && !db.prepare("SELECT 1 FROM wa_mensajes WHERE chat_id = ? AND de = 'ia' LIMIT 1").get(chat.id);
  opciones = { ...opciones, desconocido };
  try {
    for (let i = 0; i < 4; i++) {
      const out = await gemini(contents, chat, opciones);
      const llamadas = (out.parts || []).filter((p) => p.functionCall);
      if (!llamadas.length) {
        const { texto, traduccion } = separarTraduccion((out.parts || []).map((p) => p.text || '').join('').trim());
        const actual = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(chat.id);
        if (texto && actual.modo === 'ia') { await enviar(actual, texto, { de: 'ia' }); ponerTraduccion(chat.id, 'ia', traduccion); }
        return texto;
      }
      contents.push({ role: 'model', parts: out.parts });
      const respuestas = [];
      for (const p of llamadas) {
        const res = await herramienta(chat, p.functionCall.name, p.functionCall.args || {});
        const nota = notaHerramienta(p.functionCall.name, res);
        if (nota) guardar(chat.id, { de: 'sistema', texto: nota });
        respuestas.push({ functionResponse: { name: p.functionCall.name, response: res } });
      }
      contents.push({ role: 'user', parts: respuestas });
      if (respuestas.some((r) => r.functionResponse.name === 'enviar_nota_de_voz' && r.functionResponse.response.ok)) return null; // ya contestó con voz
      if (llamadas.some((p) => p.functionCall.name === 'no_responder')) { marcarPrivado(chat.id); return null; } // personal o no es del servicio: lo ves en tu teléfono
      if (respuestas.some((r) => r.functionResponse.name === 'dejar_para_manana' && r.functionResponse.response.ya_avisado)) return null; // ya sabe que se le contesta al abrir
      if (llamadas.some((p) => p.functionCall.name === 'pasar_a_humano')) { // ya lo atiende una persona: se le avisa y la IA se calla
        await enviar(db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(chat.id), 'Listo, una persona de nuestro equipo te va a escribir por aquí en cuanto pueda.', { de: 'ia' });
        return null;
      }
    }
  } catch (e) {
    db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('wa_error', ?)").run('La IA falló: ' + e.message.slice(0, 200));
    const actual = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(chat.id);
    if (desconocido) { avisarEquipo(actual, 'Mensaje nuevo de ' + (actual.nombre || actual.telefono)); return null; } // a un desconocido no se le escribe nada
    if (actual.modo === 'ia') {
      await enviar(actual, 'Gracias por escribirnos. En este momento una persona de nuestro equipo te va a contestar.', { de: 'ia' }).catch(() => {});
      pasarAHumano(actual, 'La IA no pudo contestar (' + e.message.slice(0, 80) + ')');
    }
  }
  return null;
}
// ---------- horario: fuera de él la IA solo atiende averías y pagos ----------
const horaRD = () => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santo_Domingo', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { min: (Number(p.hour) % 24) * 60 + Number(p.minute), domingo: p.weekday === 'Sun' }; };
const aMin = (t, def) => { const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : def; };
function horario() {
  const c = cfg(), ini = aMin(c.wa_hora_inicio, 8 * 60), fin = aMin(c.wa_hora_fin, 19 * 60);
  const txt = (m) => { const h = Math.floor(m / 60), mi = String(m % 60).padStart(2, '0'); return (h % 12 || 12) + ':' + mi + (h < 12 ? ' a. m.' : ' p. m.'); };
  return { ini, fin, domingo: c.wa_domingo === '1', texto: `de ${txt(ini)} a ${txt(fin)}, ${c.wa_domingo === '1' ? 'todos los días' : 'de lunes a sábado'}`, abre: txt(ini) };
}
function enHorario(ahoraRD = horaRD()) {
  const h = horario();
  if (ahoraRD.domingo && !h.domingo) return false;
  return ahoraRD.min >= h.ini && ahoraRD.min < h.fin;
}
// Routers y antenas de distribución caídos ahora mismo (avería general)
function averiaGeneral() {
  try {
    return require('./caidas').todosCaidos().filter((x) => x.tipo === 'router' || (x.tipo === 'antena' && (db.prepare('SELECT tipo FROM antenas WHERE id = ?').get(x.equipo_id) || {}).tipo !== 'cpe'))
      .map((x) => `${x.nombre || x.etiqueta} desde ${String(x.inicio || '').slice(11, 16)}`);
  } catch { return []; }
}
// Al abrir: contesta los chats que quedaron para el día siguiente
async function contestarPendientes() {
  if (!listo() || cfg().wa_ia !== '1' || !enHorario()) return 0;
  const l = db.prepare("SELECT * FROM wa_chats WHERE para_manana = 1 AND modo = 'ia' ORDER BY ultimo LIMIT 20").all();
  for (const ch of l) {
    db.prepare('UPDATE wa_chats SET para_manana = 0 WHERE id = ?').run(ch.id);
    await responder(ch, { abriendo: true }).catch((e) => console.error('WhatsApp pendientes:', e.message));
  }
  return l.length;
}

// Notas de voz que no se pudieron escuchar (Google saturado, etc.): se reintentan unas veces durante el día
async function reintentarAudios() {
  if (!cfg().wa_gemini_clave) return 0;
  const l = db.prepare(`SELECT * FROM wa_mensajes WHERE tipo = 'audio' AND texto = '[audio]' AND media IS NOT NULL AND creado >= datetime('now','localtime','-1 day')
    AND coalesce(error, '') NOT LIKE '%[5 intentos]%' ORDER BY id DESC LIMIT 3`).all();
  let n = 0;
  for (const m of l) {
    let motivo = null; const t = await transcribir(m.media).catch((e) => { motivo = e.message; return null; });
    if (!t) { const n = Number((String(m.error || '').match(/\[(\d) intentos?\]/) || [])[1] || 0) + 1; db.prepare('UPDATE wa_mensajes SET error = ? WHERE id = ?').run(`No se pudo escuchar: ${motivo} [${n} intento${n > 1 ? 's' : ''}]`.slice(0, 300), m.id); continue; }
    { const x = separarTraduccion(t); db.prepare('UPDATE wa_mensajes SET texto = ?, traduccion = ?, error = NULL WHERE id = ?').run(x.texto, x.traduccion, m.id); } n++;
    const chat = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(m.chat_id);
    const ultimo = db.prepare('SELECT max(id) id FROM wa_mensajes WHERE chat_id = ? AND de != ?').get(m.chat_id, 'sistema').id;
    if (ultimo === m.id) db.prepare('UPDATE wa_chats SET ultimo_texto = ? WHERE id = ?').run(('🎤 ' + t).slice(0, 120), m.chat_id);
    // si era lo último que dijo el cliente y nadie le ha contestado, la IA le contesta ahora
    if (m.de === 'cliente' && ultimo === m.id && chat && !chat.tipo && chat.modo === 'ia' && cfg().wa_ia === '1') await responder(chat).catch(() => null);
  }
  return n;
}

// ---------- cobertura según el mapa ----------
const metros = (a, b, c, d) => { const R = 6371000, r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r * Math.cos(((a + c) / 2) * r); return Math.round(R * Math.sqrt(x * x + y * y)); };
function cobertura(lat, lng) {
  const montado = "(e.proyecto_id IS NULL OR e.proyecto_id IN (SELECT id FROM fibra_proyectos WHERE estado = 'montado'))";
  let naps = [], aps = [], cerca = 0;
  try {
    naps = db.prepare(`SELECT e.id, e.nombre, e.lat, e.lng, e.datos FROM fibra_elementos e WHERE e.tipo = 'nap' AND ${montado}`).all()
      .map((e) => { let d = {}; try { d = JSON.parse(e.datos || '{}'); } catch { /* nada */ } const usados = db.prepare("SELECT COUNT(*) n FROM clientes WHERE nap_id = ? AND estado != 'retirado'").get(e.id).n;
        return { nombre: e.nombre || 'NAP ' + e.id, m: metros(lat, lng, e.lat, e.lng), libres: Math.max(0, (d.puertos || 8) - usados) }; })
      .filter((x) => x.m <= 300).sort((a, b) => a.m - b.m);
  } catch { /* sin fibra */ }
  try {
    aps = db.prepare("SELECT a.nombre, coalesce(a.lat, t.lat) lat, coalesce(a.lng, t.lng) lng FROM antenas a LEFT JOIN torres t ON t.id = a.torre_id WHERE a.tipo = 'ap'").all()
      .filter((a) => a.lat != null && a.lng != null).map((a) => ({ nombre: a.nombre, m: metros(lat, lng, a.lat, a.lng) })).filter((a) => a.m <= 3000).sort((a, b) => a.m - b.m);
  } catch { /* sin antenas */ }
  try { cerca = db.prepare("SELECT lat, lng FROM clientes WHERE estado != 'retirado' AND lat IS NOT NULL AND lng IS NOT NULL").all().filter((c) => metros(lat, lng, c.lat, c.lng) <= 300).length; } catch { /* nada */ }
  const nap = naps.find((x) => x.libres > 0);
  const partes = [];
  if (nap) partes.push(`hay una caja de fibra (${nap.nombre}) a ${nap.m} m con ${nap.libres} puerto(s) libre(s)`);
  else if (naps.length) partes.push(`hay caja de fibra a ${naps[0].m} m pero sin puertos libres`);
  if (aps.length) partes.push(`hay una antena (${aps[0].nombre}) a ${(aps[0].m / 1000).toFixed(1)} km`);
  if (cerca) partes.push(`${cerca} cliente(s) nuestro(s) a menos de 300 m`);
  const hay = !!(nap || aps.length || cerca);
  return { hay, texto: 'Según el mapa: ' + (partes.length ? partes.join('; ') : 'no vemos red cerca') + '. ' + (hay ? 'Probablemente hay cobertura; un técnico lo confirma.' : 'Hay que verificar con un técnico.') };
}

// ---------- aprender de cómo contesta el equipo ----------
// La primera respuesta de una persona después de que la IA pasó el chat: se saca una lección general (o nada)
function aprenderDe(chatId) {
  try {
    if (!cfg().wa_gemini_clave) return;
    const pase = db.prepare("SELECT id FROM wa_mensajes WHERE chat_id = ? AND de = 'sistema' AND texto LIKE 'Pasado a una persona%' ORDER BY id DESC LIMIT 1").get(chatId);
    if (!pase) return;
    const humanos = db.prepare("SELECT COUNT(*) n FROM wa_mensajes WHERE chat_id = ? AND de = 'humano' AND id > ?").get(chatId, pase.id).n;
    if (humanos !== 1) return; // solo la primera respuesta tras el pase
    const msgs = db.prepare("SELECT de, texto FROM wa_mensajes WHERE chat_id = ? AND id <= (SELECT max(id) FROM wa_mensajes WHERE chat_id = ? AND de = 'humano') AND de IN ('cliente','ia','humano') ORDER BY id DESC LIMIT 10").all(chatId, chatId).reverse();
    const respuesta = (msgs.filter((m) => m.de === 'humano').pop() || {}).texto, pregunta = (msgs.filter((m) => m.de === 'cliente').pop() || {}).texto;
    if (!respuesta) return;
    const conv = msgs.map((m) => (m.de === 'cliente' ? 'Cliente' : m.de === 'ia' ? 'IA' : 'Equipo') + ': ' + String(m.texto || '').slice(0, 400)).join('\n');
    geminiPedir(modeloIA(), { contents: [{ role: 'user', parts: [{ text: `Esta es una conversación de WhatsApp de un proveedor de internet. La IA no supo contestar y una persona del equipo respondió.
Saca UNA regla general de la empresa que la IA pueda usar con OTROS clientes (precios, cobertura, horarios, cómo se hace algo). Escríbela en una sola oración corta, en español.
Si la respuesta del equipo es solo sobre este cliente en particular (su cuenta, su caso, un saludo, una cita), responde exactamente: NADA

${conv}` }] }], generationConfig: { temperature: 0, maxOutputTokens: 400 } })
      .then((out) => {
        const t = (out.parts || []).map((p) => p.text || '').join('').trim().replace(/^["'\-\s]+|["'\s]+$/g, '');
        if (!t || /^NADA\b/i.test(t) || t.length < 8) return;
        if (db.prepare('SELECT 1 FROM wa_lecciones WHERE lower(texto) = lower(?)').get(t)) return;
        db.prepare('INSERT INTO wa_lecciones (texto, chat_id, pregunta, respuesta) VALUES (?, ?, ?, ?)').run(t.slice(0, 300), chatId, String(pregunta || '').slice(0, 400), String(respuesta).slice(0, 400));
        try { require('./tickets').avisar(require('./portal').conPermiso('config.gestionar'), { titulo: '🧠 La IA aprendió algo nuevo', texto: t.slice(0, 200) + ' — Apruébalo para que lo use.', url: '/whatsapp/configuracion#lecciones' }); } catch { /* sin avisos */ }
      }).catch((e) => console.error('WhatsApp aprender:', e.message));
  } catch (e) { console.error('WhatsApp aprender:', e.message); }
}
const lecciones = () => db.prepare("SELECT * FROM wa_lecciones ORDER BY estado = 'aprobada', id DESC").all();
function leccion(id, accion, texto) {
  id = Number(id);
  if (accion === 'borrar') return db.prepare('DELETE FROM wa_lecciones WHERE id = ?').run(id);
  if (accion === 'aprobar') return db.prepare("UPDATE wa_lecciones SET estado = 'aprobada' WHERE id = ?").run(id);
  if (accion === 'editar') { const t = String(texto || '').trim().slice(0, 300); if (!t) throw new Error('Escribe la lección'); return db.prepare('UPDATE wa_lecciones SET texto = ? WHERE id = ?').run(t, id); }
  if (accion === 'nueva') { const t = String(texto || '').trim().slice(0, 300); if (!t) throw new Error('Escribe la lección'); return db.prepare("INSERT INTO wa_lecciones (texto, estado) VALUES (?, 'aprobada')").run(t); }
  throw new Error('Acción desconocida');
}

// ---------- notas de voz ----------
const MODELO_VOZ = 'gemini-2.5-flash-preview-tts';
// Si Google está saturado (pasa a ratos en el plan gratis): espera y reintenta, y si sigue, usa otro modelo
const saturado = (st, msg) => st === 503 || st === 500 || /high demand|overloaded|unavailable|try again later/i.test(msg || '');
async function geminiUna(modelo, cuerpo) {
  const r = await http(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg().wa_gemini_clave || '' }, body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(45000) })
    .catch((e) => { throw Object.assign(new Error(e && e.name === 'TimeoutError' ? 'Gemini tardó demasiado en contestar' : 'No se pudo hablar con Gemini (sin conexión). Intenta en un momento.'), { saturado: true }); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { const m = (j.error && j.error.message) || 'Gemini respondió ' + r.status; throw Object.assign(new Error(m), { saturado: saturado(r.status, m), cupo: r.status === 429 }); }
  return ((j.candidates || [])[0] || {}).content || { parts: [] };
}
async function geminiPedir(modelo, cuerpo) {
  const intentos = [modelo, modelo, ...(modelo !== RESPALDO && !/tts/.test(modelo) ? [RESPALDO] : [])];
  let ult;
  for (let i = 0; i < intentos.length; i++) {
    try { return await geminiUna(intentos[i], cuerpo); } catch (e) {
      ult = e;
      if (e.cupo && intentos[i] !== RESPALDO && !/tts/.test(intentos[i])) { intentos.splice(i + 1, intentos.length, RESPALDO); continue; } // sin cuota del mejor: el ligero
      if (!e.saturado) break;
      if (i < intentos.length - 1) await new Promise((r) => setTimeout(r, process.env.WA_SIN_ESPERA ? 0 : 1500 * (i + 1)));
    }
  }
  if (ult && ult.saturado) throw new Error('Google (Gemini) está saturado en este momento. Intenta de nuevo en unos minutos.');
  if (ult && ult.cupo) throw new Error('Se acabó la cuota gratis de Gemini por ahora. Se renueva cada día.');
  throw ult;
}
// Lo que dijo el cliente en su nota de voz, escrito
// Si el modelo bueno no devuelve nada (a veces gasta la respuesta "pensando"), se prueba con el ligero.
// Si nada funciona, lanza el motivo para que quede anotado en el mensaje.
async function transcribir(archivo) {
  const data = fs.readFileSync(rutaMedia(archivo)).toString('base64');
  const cuerpo = { contents: [{ role: 'user', parts: [{ inline_data: { mime_type: 'audio/ogg', data } },
    { text: `Escribe exactamente lo que dice esta nota de voz, en el idioma en que habla (español, kreyòl ayisyen, francés, inglés…), sin agregar nada. Si NO habla en español, en una línea aparte escribe ${MARCA_ES} y la traducción al español. Si no se entiende nada, responde solo: (no se entiende)` }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 4000 } };
  let motivo = 'Gemini no devolvió texto';
  for (const m of [...new Set([modeloIA(), RESPALDO])]) {
    try {
      const out = await geminiPedir(m, cuerpo);
      const t = (out.parts || []).map((p) => (p.thought ? '' : p.text || '')).join('').trim();
      if (t) return t.slice(0, 2000);
    } catch (e) { motivo = e.message; }
  }
  throw new Error(motivo);
}
// Para el botón "Escuchar otra vez" y los reintentos: guarda el texto o el motivo
async function escucharMensaje(id) {
  const m = db.prepare("SELECT * FROM wa_mensajes WHERE id = ? AND tipo = 'audio'").get(Number(id));
  if (!m || !m.media) throw new Error('Esa nota de voz no se pudo bajar de WhatsApp');
  try {
    const t = await transcribir(m.media);
    const x = separarTraduccion(t);
    db.prepare('UPDATE wa_mensajes SET texto = ?, traduccion = ?, error = NULL WHERE id = ?').run(x.texto, x.traduccion, m.id);
    return x.texto + (x.traduccion ? ' (' + x.traduccion + ')' : '');
  } catch (e) { db.prepare('UPDATE wa_mensajes SET error = ? WHERE id = ?').run(('No se pudo escuchar: ' + e.message).slice(0, 300), m.id); throw e; }
}
const ffmpeg = () => { try { return require('ffmpeg-static') || 'ffmpeg'; } catch { return 'ffmpeg'; } };
// Audio PCM de Gemini (24 kHz, 16 bits) -> OGG/Opus, que es lo que WhatsApp toca como nota de voz
function aOpus(pcm) {
  return new Promise((ok, mal) => {
    const p = require('child_process').spawn(ffmpeg(), ['-loglevel', 'error', '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', 'pipe:0', '-c:a', 'libopus', '-b:a', '24k', '-f', 'ogg', 'pipe:1']);
    const partes = [], err = []; p.stdout.on('data', (d) => partes.push(d)); p.stderr.on('data', (d) => err.push(d));
    p.on('error', mal); p.on('close', (c) => (c === 0 ? ok(Buffer.concat(partes)) : mal(new Error('No se pudo convertir el audio: ' + Buffer.concat(err).toString().slice(0, 120)))));
    p.stdin.end(pcm);
  });
}
async function voz(texto) {
  const out = await geminiPedir(cfg().wa_gemini_voz || MODELO_VOZ, { contents: [{ role: 'user', parts: [{ text: 'Dilo amable, despacio y claro, en el idioma del texto (si es español, con acento dominicano; si es kreyòl ayisyen, como lo habla un haitiano): ' + texto }] }],
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } } });
  const p = (out.parts || []).find((x) => x.inlineData || x.inline_data); const d = p && (p.inlineData || p.inline_data);
  if (!d || !d.data) throw new Error('Gemini no devolvió audio');
  return aOpus(Buffer.from(d.data, 'base64'));
}
async function enviarVoz(chat, texto) {
  texto = String(texto || '').trim().slice(0, 600); if (!texto) throw new Error('Sin texto');
  const audio = await voz(texto), archivo = guardarMedia('ia' + Date.now(), audio, 'ogg');
  let id = null;
  if (modo() === 'qr') id = await require('./whatsapp_qr').enviarAudio(empId(), chat.jid || chat.telefono + '@s.whatsapp.net', audio);
  else {
    if (!chat.ventana_hasta || chat.ventana_hasta < ahora()) throw new Error('Pasaron más de 24 horas desde el último mensaje del cliente');
    const c = cfg(), fd = new FormData();
    fd.append('messaging_product', 'whatsapp'); fd.append('type', 'audio/ogg'); fd.append('file', new Blob([audio], { type: 'audio/ogg' }), 'voz.ogg');
    const up = await (await http(`${GRAPH}/${c.wa_phone_id}/media`, { method: 'POST', headers: { Authorization: 'Bearer ' + c.wa_token }, body: fd })).json();
    if (!up.id) throw new Error((up.error && up.error.message) || 'Meta no aceptó el audio');
    const j = await (await http(`${GRAPH}/${c.wa_phone_id}/messages`, { method: 'POST', headers: { Authorization: 'Bearer ' + c.wa_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: chat.telefono, type: 'audio', audio: { id: up.id } }) })).json();
    if (j.error) throw new Error(j.error.message);
    id = j.messages && j.messages[0] && j.messages[0].id;
  }
  guardar(chat.id, { de: 'ia', tipo: 'audio', texto, media: archivo, wa_id: id, estado: 'enviado' });
  return true;
}

// ---------- enviar un PDF (factura o recibo) por el chat ----------
async function enviarPdf(chat, buf, nombre, caption, { de = 'ia', usuarioId = null } = {}) {
  const archivo = guardarMedia('doc' + Date.now(), buf, 'pdf');
  let id = null;
  try {
    if (modo() === 'qr') id = await require('./whatsapp_qr').enviarDocumento(empId(), chat.jid || chat.telefono + '@s.whatsapp.net', buf, nombre, caption);
    else {
      if (!chat.ventana_hasta || chat.ventana_hasta < ahora()) throw new Error('Pasaron más de 24 horas desde el último mensaje del cliente: WhatsApp no deja mandarle archivos hasta que vuelva a escribir.');
      const c = cfg(), fd = new FormData();
      fd.append('messaging_product', 'whatsapp'); fd.append('type', 'application/pdf'); fd.append('file', new Blob([buf], { type: 'application/pdf' }), nombre);
      const up = await (await http(`${GRAPH}/${c.wa_phone_id}/media`, { method: 'POST', headers: { Authorization: 'Bearer ' + c.wa_token }, body: fd })).json();
      if (!up.id) throw new Error((up.error && up.error.message) || 'Meta no aceptó el archivo');
      const j = await (await http(`${GRAPH}/${c.wa_phone_id}/messages`, { method: 'POST', headers: { Authorization: 'Bearer ' + c.wa_token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: chat.telefono, type: 'document', document: { id: up.id, filename: nombre, caption: caption || undefined } }) })).json();
      if (j.error) throw new Error(j.error.message);
      id = j.messages && j.messages[0] && j.messages[0].id;
    }
  } catch (e) { guardar(chat.id, { de, tipo: 'documento', texto: nombre, media: archivo, estado: 'error', error: e.message, usuario_id: usuarioId }); throw e; }
  guardar(chat.id, { de, tipo: 'documento', texto: caption ? nombre + ' · ' + caption : nombre, media: archivo, wa_id: id, estado: 'enviado', usuario_id: usuarioId });
  return true;
}
// El chat de WhatsApp de un cliente: el que ya tiene, o (con WhatsApp por QR) uno nuevo con su teléfono
function chatDeCliente(c) {
  let ch = db.prepare("SELECT * FROM wa_chats WHERE cliente_id = ? ORDER BY ultimo DESC LIMIT 1").get(c.id);
  if (!ch) {
    const t = [c.telefono, c.telefono2].map(ultimos10).filter((x) => x && x.length === 10);
    ch = db.prepare("SELECT * FROM wa_chats WHERE telefono NOT LIKE 'lid:%' ORDER BY ultimo DESC").all().find((x) => t.includes(ultimos10(x.telefono)));
    if (!ch && t.length && modo() === 'qr') ch = chatDe('1' + t[0], c.nombre);
    if (ch && !ch.cliente_id) db.prepare('UPDATE wa_chats SET cliente_id = ? WHERE id = ?').run(c.id, ch.id);
  }
  return ch || null;
}
// Manda la factura (en PDF) al cliente por su chat de WhatsApp
async function enviarFactura(facturaId, { usuarioId = null, de = 'ia', texto = null } = {}) {
  if (!listo()) throw new Error('WhatsApp no está conectado (Ajustes → WhatsApp con IA)');
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(Number(facturaId));
  if (!f) throw new Error('No encontré esa factura');
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(f.cliente_id);
  const ch = chatDeCliente(c);
  if (!ch) throw new Error(modo() === 'qr' ? 'El cliente no tiene un teléfono válido' : 'Este cliente no tiene chat de WhatsApp todavía (tiene que escribir primero)');
  const buf = await require('./pdf').facturaPdf(f.id);
  const nombre = `Factura-${f.numero || f.id}.pdf`;
  const caption = texto || (f.estado === 'pagada' ? `Aquí tienes tu factura ${f.numero || ''} pagada ✅. ¡Gracias por tu pago!` : `Aquí tienes tu factura ${f.numero || ''} por ${dinero(f.monto - (f.pagado || 0))}.`);
  await enviarPdf(ch, buf, nombre, caption.replace(/\s+/g, ' ').trim(), { de, usuarioId });
  registrar('Factura enviada por WhatsApp', { cliente_id: c.id, usuario_id: usuarioId, detalle: f.numero || String(f.id) });
  return ch;
}

// ---------- "Pregúntale a la IA": el equipo le pregunta qué hizo (solo consulta) ----------
function actividad(dias = 7, admin = true) {
  const filas = db.prepare(`SELECT m.privado, m.traduccion, m.chat_id, m.de, m.tipo, m.texto, m.creado, w.telefono, w.nombre, w.modo, w.tipo wtipo, c.codigo, c.nombre cliente, u.nombre usuario
    FROM wa_mensajes m JOIN wa_chats w ON w.id = m.chat_id LEFT JOIN clientes c ON c.id = w.cliente_id LEFT JOIN usuarios u ON u.id = m.usuario_id
    WHERE m.creado >= datetime('now','localtime', ?) AND (m.estado IS NULL OR m.estado != 'historial') ORDER BY m.id DESC LIMIT 1500`).all(`-${Math.max(1, Math.min(7, dias))} day`).reverse()
    .filter((f) => admin || (!f.privado && !['personal', 'equipo'].includes(f.wtipo)));
  const quien = (f) => (f.cliente ? `${f.cliente} (${f.codigo})` : f.nombre || '+' + f.telefono);
  let txt = '', antes = null;
  for (const f of filas) {
    if (f.chat_id !== antes) { txt += `\n== Chat ${f.chat_id}: ${quien(f)}${f.wtipo === 'equipo' ? ' (DEL EQUIPO)' : f.wtipo === 'proveedor' ? ' (PROVEEDOR)' : f.wtipo === 'personal' ? ' (contacto personal)' : f.cliente ? '' : ' (no es cliente)'} · ahora lo atiende: ${f.modo === 'humano' ? 'una persona' : 'la IA'}\n`; antes = f.chat_id; }
    const de = f.de === 'cliente' ? 'Cliente' : f.de === 'ia' ? 'IA' : f.de === 'humano' ? (f.usuario || 'Equipo') : 'Sistema';
    txt += `[${f.creado.slice(5, 16)}] ${de}${f.tipo === 'audio' ? ' (nota de voz)' : f.tipo === 'imagen' ? ' (foto)' : ''}: ${String(f.texto || '').replace(/\s+/g, ' ').slice(0, 300)}${f.traduccion ? ' [en español: ' + String(f.traduccion).replace(/\s+/g, ' ').slice(0, 300) + ']' : ''}\n`;
  }
  return txt.length > 120000 ? txt.slice(-120000) : txt;
}
async function preguntar(pregunta, previas = [], { admin = true } = {}) {
  if (!cfg().wa_gemini_clave) throw new Error('Falta la clave de Gemini en WhatsApp → Configuración');
  pregunta = String(pregunta || '').trim().slice(0, 1000); if (!pregunta) throw new Error('Escribe tu pregunta');
  const hoy = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santo_Domingo' });
  const datos = actividad(7, admin);
  const sistema = `Eres el asistente de WhatsApp de ${cfg().nombre_empresa || 'la empresa'} y hablas con el equipo de la empresa (no con clientes). Te preguntan qué hiciste en los chats de WhatsApp.
Hoy es ${hoy}. Abajo están las conversaciones de los últimos 7 días (hora local, formato mes-día hora). "Sistema" son las acciones que hiciste (herramientas, pasar a una persona, ventas registradas).
Contesta en español sencillo y corto, con lo importante primero. Si no te dicen el período, habla de hoy. No inventes nada: si algo no está en los datos, dilo.
El dueño tiene varios negocios además de la empresa de internet. Lo que sabes de ellos y las notas pendientes:
${require('./wa_notas').paraIA({ conNotas: true })}
Si te piden apuntar algo de trabajo (pendiente, idea, pedido), usa tomar_nota con su negocio. Si te enseñan algo de un negocio (qué hace, a cuál pertenece un trabajo), usa aprender_negocio. Si preguntan por notas, contesta con las NOTAS PENDIENTES de arriba.
Si te dicen que un contacto es proveedor, familiar/amigo, cliente o del equipo (secretaria, técnico, cobrador…), usa marcar_contacto con su número de chat; para el equipo pon su usuario (no lo guardes como lección).
USUARIOS DEL EQUIPO (nombre · usuario · teléfono): ${db.prepare('SELECT nombre, usuario, telefono FROM usuarios WHERE activo = 1 ORDER BY nombre').all().map((x) => `${x.nombre} · ${x.usuario} · ${x.telefono || 'SIN TELÉFONO'}`).join(' | ')}
La IA reconoce a cada miembro del equipo cuando escribe desde el teléfono de su usuario. Si alguien no tiene teléfono, dile al administrador que se lo ponga en Equipo (o que te diga cuál es su chat).
Cuando nombres un chat, escribe su enlace así: [[chat:NÚMERO|Nombre]], con el número de chat de los datos.
No puedes escribirle a clientes desde aquí. Lo único que puedes guardar son reglas: si te piden que apuntes, aprendas o recuerdes algo para atender a los clientes, usa guardar_leccion con la regla escrita en una oración clara (por ejemplo: "Si escribe alguien que no es cliente, no lo saludes como cliente").

DATOS:
${datos || '(no hubo mensajes en estos días)'}`;
  const contents = [];
  for (const m of (Array.isArray(previas) ? previas : []).slice(-10)) if (m && m.texto) contents.push({ role: m.rol === 'ia' ? 'model' : 'user', parts: [{ text: String(m.texto).slice(0, 2000) }] });
  while (contents.length && contents[0].role !== 'user') contents.shift();
  contents.push({ role: 'user', parts: [{ text: pregunta }] });
  const out = await geminiPedir(modeloIA(), { systemInstruction: { parts: [{ text: sistema }] }, contents, generationConfig: { temperature: 0.2, maxOutputTokens: 2048 },
    tools: [{ functionDeclarations: [{ name: 'marcar_contacto', description: 'Marca qué es un contacto de WhatsApp: proveedor, personal (amigo o familiar), cliente, o equipo (alguien que trabaja en la empresa: entonces pon su usuario del sistema). Usa el número de chat de los datos.', parameters: { type: 'OBJECT', properties: { chat: { type: 'INTEGER' }, tipo: { type: 'STRING', enum: ['proveedor', 'personal', 'cliente', 'equipo'] }, usuario: { type: 'STRING', description: 'Solo para equipo: nombre de usuario del sistema (de la lista USUARIOS DEL EQUIPO)' } }, required: ['chat', 'tipo'] } },
      { name: 'guardar_leccion', description: 'Guarda una regla que te enseña el equipo para atender a los clientes por WhatsApp.', parameters: { type: 'OBJECT', properties: { regla: { type: 'STRING' } }, required: ['regla'] } },
      { name: 'tomar_nota', description: 'Apunta una nota de trabajo en el negocio que corresponda.', parameters: { type: 'OBJECT', properties: { negocio: { type: 'STRING' }, texto: { type: 'STRING' } }, required: ['negocio', 'texto'] } },
      { name: 'aprender_negocio', description: 'Guarda algo de uno de los negocios del dueño (qué hace, a cuál pertenece un tipo de trabajo, nombres, precios).', parameters: { type: 'OBJECT', properties: { negocio: { type: 'STRING' }, dato: { type: 'STRING' } }, required: ['negocio', 'dato'] } }] }] });
  const nn = (out.parts || []).filter((p) => p.functionCall && ['tomar_nota', 'aprender_negocio'].includes(p.functionCall.name));
  if (nn.length) {
    const hechas = [];
    for (const l of nn) {
      const a = l.functionCall.args || {};
      if (l.functionCall.name === 'tomar_nota') { require('./wa_notas').anotar({ negocio: a.negocio, texto: a.texto }); hechas.push(`📝 Anotado en **${a.negocio || 'General'}**: ${a.texto}`); }
      else { const r = require('./wa_notas').aprender({ negocio: a.negocio, texto: a.dato }); hechas.push(r.repetido ? `Eso ya lo sabía: ${a.dato}` : `🧠 Aprendido de **${a.negocio || 'General'}**: ${a.dato}`); }
    }
    return hechas.join('\n') + '\nLo ves en WhatsApp → Notas y negocios.';
  }
  const marca = (out.parts || []).find((p) => p.functionCall && p.functionCall.name === 'marcar_contacto');
  if (marca) {
    const a = marca.functionCall.args || {}, ch = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(Number(a.chat));
    if (!ch) return 'No encontré ese chat. Ábrelo en la bandeja y márcalo arriba.';
    if (a.tipo === 'equipo') {
      const txt = String(a.usuario || '').trim().toLowerCase();
      const u = db.prepare('SELECT * FROM usuarios WHERE activo = 1').all().find((x) => x.usuario.toLowerCase() === txt) || db.prepare('SELECT * FROM usuarios WHERE activo = 1').all().find((x) => txt && x.nombre.toLowerCase().includes(txt));
      if (!u) return 'No encontré ese usuario del equipo. Dime su nombre de usuario tal como está en Equipo.';
      require('./wa_equipo').marcar(ch.id, u.id);
      return `Listo ✅: [[chat:${ch.id}|${ch.nombre || '+' + ch.telefono}]] es ${u.nombre} (usuario ${u.usuario}). La atiendo como compañera del equipo: puedo buscar clientes y preparar pagos, y antes de registrar uno le pido que confirme con "sí". Solo hago lo que su usuario tiene permitido.`;
    }
    require('./wa_gastos').marcar(ch.id, a.tipo);
    return `Listo ✅: [[chat:${ch.id}|${ch.nombre || '+' + ch.telefono}]] queda como ${a.tipo === 'proveedor' ? 'proveedor. No le contesto y, cuando mande una factura o le mandes un comprobante, te pregunto si va a Gastos' : a.tipo === 'personal' ? 'contacto personal. No le contesto' : 'cliente o interesado. Lo atiendo normal'}.`;
  }
  const llamada = (out.parts || []).find((p) => p.functionCall && p.functionCall.name === 'guardar_leccion');
  if (llamada) {
    const t = String((llamada.functionCall.args || {}).regla || '').trim().slice(0, 300);
    if (!t) return 'No entendí qué quieres que apunte. Escríbelo de otra forma.';
    if (db.prepare('SELECT 1 FROM wa_lecciones WHERE lower(texto) = lower(?)').get(t)) return `Eso ya lo tenía apuntado: «${t}».`;
    db.prepare('INSERT INTO wa_lecciones (texto, estado) VALUES (?, ?)').run(t, admin ? 'aprobada' : 'pendiente');
    return admin ? `Anotado ✅: «${t}». Desde ahora lo uso con los clientes. Lo puedes ver o borrar en WhatsApp → Configuración → Lo que la IA aprendió.`
      : `Anotado: «${t}». Un administrador tiene que aprobarlo en WhatsApp → Configuración para que lo use.`;
  }
  return (out.parts || []).map((p) => p.text || '').join('').trim() || 'No pude contestar ahora. Intenta de nuevo en un momento.';
}
function pasarAHumano(chat, motivo) {
  db.prepare("UPDATE wa_chats SET modo = 'humano', motivo = ? WHERE id = ?").run(String(motivo || '').slice(0, 200) || null, chat.id);
  guardar(chat.id, { de: 'sistema', texto: 'Pasado a una persona' + (motivo ? ': ' + motivo : '') });
  avisarEquipo(chat, 'Un cliente necesita una persona' + (motivo ? ': ' + motivo : ''));
}
const ultimoAviso = new Map();
// Lo que hizo la IA, en palabras (se ve en el chat como nota del sistema)
const NOTAS = { identificar_cliente: 'La IA buscó al cliente por su código o cédula', reportar_pago: 'La IA registró el reporte de pago', reportar_averia: 'La IA abrió un reporte de avería',
  enviar_acceso_portal: 'La IA mandó el acceso al portal', dejar_para_manana: 'Fuera de horario: se le contesta al abrir', no_responder: 'La IA no contestó: parece un mensaje personal' };
function notaHerramienta(nombre, res = {}) {
  if (['pasar_a_humano', 'registrar_venta', 'enviar_nota_de_voz'].includes(nombre)) return null; // ya dejan su propia nota
  if (nombre === 'dejar_para_manana' && res.ya_avisado) return null;
  const base = NOTAS[nombre] || 'La IA usó ' + nombre.replace(/_/g, ' ');
  return res.ok === false ? base + ' (no se pudo: ' + String(res.mensaje || res.error || '').slice(0, 120) + ')' : base;
}
const guardarSistema = (chatId, texto) => guardar(chatId, { de: 'sistema', texto });
function avisarEquipo(chat, texto) {
  const k = empId() + ':' + chat.id; if (Date.now() - (ultimoAviso.get(k) || 0) < 5 * 60000) return; ultimoAviso.set(k, Date.now());
  try {
    const ids = chat.asignado_id ? [chat.asignado_id] : require('./portal').conPermiso('whatsapp.atender');
    require('./tickets').avisar(ids, { titulo: '💬 WhatsApp · ' + (chat.nombre || chat.telefono), texto, url: '/whatsapp?chat=' + chat.id });
  } catch { /* sin avisos */ }
}

// ---------- coexistencia: AuraNet como Tech Provider, cada empresa conecta su WhatsApp Business con el registro integrado ----------
function appMeta() {
  const c = Object.fromEntries(dbPrincipal.prepare("SELECT clave, valor FROM config WHERE clave LIKE 'saas_meta_%'").all().map((r) => [r.clave, r.valor]));
  if (!c.saas_meta_verify) { c.saas_meta_verify = crypto.randomBytes(12).toString('hex'); dbPrincipal.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('saas_meta_verify', ?)").run(c.saas_meta_verify); }
  return { appId: c.saas_meta_app_id || '', secreto: c.saas_meta_app_secret || '', configId: c.saas_meta_config_id || '', verify: c.saas_meta_verify, lista: !!(c.saas_meta_app_id && c.saas_meta_app_secret && c.saas_meta_config_id) };
}
async function graph(ruta, { token, metodo = 'GET', cuerpo } = {}) {
  const r = await http(`${GRAPH}/${ruta}`, { method: metodo, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(cuerpo ? { 'Content-Type': 'application/json' } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error((j.error && (j.error.error_user_msg || j.error.message)) || 'Meta respondió ' + r.status);
  return j;
}
// Busca la cuenta de WhatsApp Business (WABA) a la que el usuario dio permiso
async function wabaDelToken(token, a) {
  const dbg = await graph(`debug_token?input_token=${encodeURIComponent(token)}`, { token: `${a.appId}|${a.secreto}` });
  const sc = ((dbg.data && dbg.data.granular_scopes) || []).find((x) => x.scope === 'whatsapp_business_management' && (x.target_ids || []).length);
  if (sc) return sc.target_ids[sc.target_ids.length - 1];
  return null;
}
async function conectarCoexistencia({ code, waba_id, phone_number_id, pagina }) {
  const a = appMeta(); if (!a.lista) throw new Error('Falta configurar la app de Meta del sistema');
  if (!code) throw new Error('Meta no devolvió los datos de la conexión. Intenta de nuevo.');
  // Meta a veces pide el redirect_uri de la página donde se abrió la ventana, y a veces ninguno: se prueban los dos
  const base = `oauth/access_token?client_id=${encodeURIComponent(a.appId)}&client_secret=${encodeURIComponent(a.secreto)}&code=${encodeURIComponent(code)}`;
  let tk;
  try { tk = await graph(base); } catch (e) {
    if (!/redirect_uri/i.test(e.message) || !/^https:\/\//.test(pagina || '')) throw e;
    tk = await graph(`${base}&redirect_uri=${encodeURIComponent(pagina)}`);
  }
  const token = tk.access_token; if (!token) throw new Error('Meta no dio el permiso de acceso');
  // A veces la ventana de Meta no avisa qué cuenta se eligió: se busca en los permisos que dio
  if (!waba_id) waba_id = await wabaDelToken(token, a).catch(() => null);
  if (!waba_id) throw new Error('Meta no dijo qué cuenta de WhatsApp elegiste. Vuelve a conectar y en la ventana de Meta elige tu número de la app WhatsApp Business.');
  let phoneId = phone_number_id, numero = null;
  const nums = await graph(`${waba_id}/phone_numbers?fields=id,display_phone_number,verified_name`, { token }).catch(() => ({ data: [] }));
  const n = (nums.data || []).find((x) => !phoneId || x.id === phoneId) || (nums.data || [])[0];
  if (n) { phoneId = phoneId || n.id; numero = n.display_phone_number || null; }
  if (!phoneId) throw new Error('No encontré el número en tu cuenta de WhatsApp Business');
  await graph(`${waba_id}/subscribed_apps`, { token, metodo: 'POST' }); // que los mensajes lleguen a AuraNet
  const up = db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)');
  for (const [k, v] of [['wa_modo', 'meta'], ['wa_coexistencia', '1'], ['wa_token', token], ['wa_phone_id', phoneId], ['wa_waba_id', waba_id], ['wa_numero', numero || ''], ['wa_activo', '1'], ['wa_error', '']]) up.run(k, v);
  // Meta pide sincronizar contactos e historial en las primeras 24 horas (una vez cada uno)
  for (const sync of ['smb_app_state_sync', 'history']) await graph(`${phoneId}/smb_app_data`, { token, metodo: 'POST', cuerpo: { messaging_product: 'whatsapp', sync_type: sync } }).catch((e) => console.error('WhatsApp sync', sync, e.message));
  return { phoneId, numero };
}

// ---------- bandeja ----------
const chats = (admin = true) => db.prepare(`SELECT w.*, c.codigo, c.nombre cliente, u.nombre asignado, us.nombre miembro FROM wa_chats w LEFT JOIN clientes c ON c.id = w.cliente_id LEFT JOIN usuarios u ON u.id = w.asignado_id LEFT JOIN usuarios us ON us.id = w.usuario_id
  ORDER BY (w.modo = 'humano' AND w.no_leidos > 0) DESC, w.ultimo DESC LIMIT 200`).all().filter((x) => puedeVerChat(x, admin)).map((x) => {
    let t = x.ultimo_texto;
    if (!admin) { const u = db.prepare("SELECT privado FROM wa_mensajes WHERE chat_id = ? AND de != 'sistema' ORDER BY id DESC LIMIT 1").get(x.id); if (u && u.privado) t = '🔒 Mensaje personal'; }
    return { ...x, ultimo_texto: t, abierta: modo() === 'qr' || !!(x.ventana_hasta && x.ventana_hasta > ahora()) };
  });
// Lo que puede ver alguien que no es administrador: sin chats personales ni de tu equipo, y sin mensajes personales
const puedeVerChat = (c, admin) => admin || !['personal', 'equipo'].includes(c.tipo);
function abrir(id, admin = true) {
  const chat = db.prepare('SELECT w.*, c.codigo, c.nombre cliente, us.nombre miembro, us.usuario miembro_usuario FROM wa_chats w LEFT JOIN clientes c ON c.id = w.cliente_id LEFT JOIN usuarios us ON us.id = w.usuario_id WHERE w.id = ?').get(Number(id));
  if (!chat) return null;
  db.prepare('UPDATE wa_chats SET no_leidos = 0 WHERE id = ?').run(chat.id);
  if (!puedeVerChat(chat, admin)) return null;
  const mensajes = db.prepare('SELECT m.*, u.nombre usuario FROM wa_mensajes m LEFT JOIN usuarios u ON u.id = m.usuario_id WHERE m.chat_id = ? ORDER BY m.id DESC LIMIT 200').all(chat.id).reverse()
    .map((m) => (m.privado && !admin ? { ...m, texto: '🔒 Mensaje personal', media: null, tipo: 'texto' } : m));
  let gastos = []; try { gastos = require('./wa_gastos').pendientesDe(chat.id); } catch { /* nada */ }
  return { chat: { ...chat, abierta: modo() === 'qr' || !!(chat.ventana_hasta && chat.ventana_hasta > ahora()) }, mensajes, gastos };
}
function tomar(id, usuarioId) { db.prepare("UPDATE wa_chats SET modo = 'humano', asignado_id = ? WHERE id = ?").run(usuarioId, Number(id)); guardar(Number(id), { de: 'sistema', texto: 'Una persona tomó el chat' }); }
function devolverIA(id) { db.prepare("UPDATE wa_chats SET modo = 'ia', asignado_id = NULL, motivo = NULL WHERE id = ?").run(Number(id)); guardar(Number(id), { de: 'sistema', texto: 'Devuelto a la IA' }); }
async function contestar(id, texto, usuarioId) {
  const chat = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(Number(id)); if (!chat) throw new Error('Chat no encontrado');
  if (chat.modo !== 'humano') tomar(chat.id, usuarioId);
  const r = await enviar(db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(chat.id), texto, { de: 'humano', usuarioId });
  aprenderDe(chat.id);
  return r;
}
const pendientes = () => db.prepare("SELECT COUNT(*) n FROM wa_chats WHERE modo = 'humano' AND no_leidos > 0").get().n;

// ---------- tarifas y uso del mes ----------
function usoMes() {
  const n = db.prepare("SELECT COUNT(*) n FROM wa_mensajes WHERE de IN ('ia','humano') AND estado != 'error' AND creado >= date('now','localtime','start of month')").get().n;
  const recibidos = db.prepare("SELECT COUNT(*) n FROM wa_mensajes WHERE de = 'cliente' AND creado >= date('now','localtime','start of month')").get().n;
  return { enviados: n, recibidos, gratis: Math.min(n, TARIFAS.gratisMes), cobrados: Math.max(0, n - TARIFAS.gratisMes), costo: Math.round(Math.max(0, n - TARIFAS.gratisMes) * TARIFAS.servicio * 100) / 100 };
}
// Estimado: cada cliente escribe ~1.5 veces al mes y la empresa contesta ~4 mensajes cada vez
function estimado(clientes) {
  const enviados = Math.round(clientes * 1.5 * 4);
  return { enviados, costo: Math.round(Math.max(0, enviados - TARIFAS.gratisMes) * TARIFAS.servicio * 100) / 100 };
}
async function probarIA() {
  const out = await gemini([{ role: 'user', parts: [{ text: 'Hola, ¿qué horario tienen?' }] }], { cliente_id: null });
  return (out.parts || []).map((p) => p.text || (p.functionCall ? '[' + p.functionCall.name + ']' : '')).join('').trim();
}

module.exports = { enviarPdf, enviarFactura, chatDeCliente, escucharMensaje, marcarPrivado, chatPorJid: (jid) => db.prepare("SELECT * FROM wa_chats WHERE jid = ? ORDER BY telefono LIKE 'lid:%', id LIMIT 1").get(jid), esLid, unirChats, mapearLid, nombreContacto, limpiarDuplicados, modeloIA, RESPALDO, reintentarAudios, guardarSistema, geminiPedir, rutaMedia, avisarEquipo, horario, enHorario, contestarPendientes, averiaGeneral, cobertura, aprenderDe, lecciones, leccion, preguntar, actividad, transcribir, enviarVoz, aOpus, appMeta, conectarCoexistencia, modo, entrante, guardarMedia, TARIFAS, MODELO, GRAPH, listo, tokenVerificacion, firmaValida, recibir, enviar, responder, herramienta, chats, abrir, tomar, devolverIA, contestar, pendientes, usoMes, estimado, probarIA, rutaMedia, instrucciones,
  _http: (f) => { http = f; } };
