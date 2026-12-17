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

const GRAPH = 'https://graph.facebook.com/v22.0';
const MODELO = 'gemini-flash-lite-latest';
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
function chatDe(telefono, nombre) {
  let c = db.prepare('SELECT * FROM wa_chats WHERE telefono = ?').get(telefono);
  if (!c) {
    const t10 = ultimos10(telefono);
    const cl = db.prepare("SELECT id, telefono, telefono2 FROM clientes WHERE estado != 'retirado'").all().find((x) => ultimos10(x.telefono) === t10 || ultimos10(x.telefono2) === t10);
    db.prepare('INSERT INTO wa_chats (telefono, nombre, cliente_id) VALUES (?, ?, ?)').run(telefono, nombre || null, cl ? cl.id : null);
    c = db.prepare('SELECT * FROM wa_chats WHERE telefono = ?').get(telefono);
  } else if (nombre && !c.nombre) db.prepare('UPDATE wa_chats SET nombre = ? WHERE id = ?').run(nombre, c.id);
  return c;
}
function guardar(chatId, m) {
  const r = db.prepare('INSERT OR IGNORE INTO wa_mensajes (chat_id, de, tipo, texto, media, wa_id, estado, error, usuario_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(chatId, m.de, m.tipo || 'texto', m.texto || null, m.media || null, m.wa_id || null, m.estado || null, m.error || null, m.usuario_id || null);
  if (!r.changes) return null; // ya estaba (Meta reintenta)
  db.prepare("UPDATE wa_chats SET ultimo = datetime('now','localtime'), ultimo_texto = ? WHERE id = ?").run(String(m.texto || (m.tipo === 'imagen' ? '📷 Foto' : '')).slice(0, 120), chatId);
  return Number(r.lastInsertRowid);
}
const historial = (chatId, n = 20) => db.prepare('SELECT * FROM wa_mensajes WHERE chat_id = ? ORDER BY id DESC LIMIT ?').all(chatId, n).reverse();

// ---------- recibir (webhook) ----------
// Un mensaje que llega (de Meta o del QR) o que tú mandaste desde el teléfono (deMi)
async function entrante({ telefono, jid = null, nombre = null, id = null, tipo = 'texto', texto = null, media = null, deMi = false }) {
  const chat = chatDe(String(telefono), nombre);
  if (jid && chat.jid !== jid) db.prepare('UPDATE wa_chats SET jid = ? WHERE id = ?').run(jid, chat.id);
  if (deMi) { // contestaste desde el teléfono: se guarda y la IA se calla en este chat
    if (!guardar(chat.id, { de: 'humano', tipo, texto, media, wa_id: id, estado: 'enviado' })) return null;
    if (chat.modo !== 'humano') { db.prepare("UPDATE wa_chats SET modo = 'humano', motivo = 'Contestaste desde el teléfono', no_leidos = 0 WHERE id = ?").run(chat.id); guardar(chat.id, { de: 'sistema', texto: 'Contestaste desde el teléfono: la IA se calla en este chat' }); }
    else db.prepare('UPDATE wa_chats SET no_leidos = 0 WHERE id = ?').run(chat.id);
    return null;
  }
  if (!guardar(chat.id, { de: 'cliente', tipo, texto, media, wa_id: id })) return null; // repetido
  db.prepare('UPDATE wa_chats SET no_leidos = no_leidos + 1, ventana_hasta = ? WHERE id = ?').run(ahora() + 24 * 3600, chat.id);
  const actual = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(chat.id);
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
      let tipo = 'texto', texto = null, media = null;
      if (m.type === 'text') texto = m.text && m.text.body;
      else if (m.type === 'image') { tipo = 'imagen'; texto = (m.image && m.image.caption) || null; media = await bajarMedia(m.image && m.image.id).catch(() => null); }
      else if (m.type === 'interactive') texto = (m.interactive.button_reply || m.interactive.list_reply || {}).title || null;
      else if (m.type === 'button') texto = m.button && m.button.text;
      else { tipo = m.type; texto = `[${m.type}]`; }
      if (await entrante({ telefono: m.from || 'u:' + m.from_user_id, nombre: nombres[m.from], id: m.id, tipo, texto, media })) n++;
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
function guardarMedia(id, buf) {
  const dir = path.join(DATA_DIR, 'whatsapp', empId()); fs.mkdirSync(dir, { recursive: true });
  const f = String(id || Date.now()).replace(/\W/g, '') + '.jpg'; fs.writeFileSync(path.join(dir, f), buf); return f;
}
async function bajarMedia(mediaId) {
  if (!mediaId) return null;
  const t = cfg().wa_token, h = { Authorization: 'Bearer ' + t };
  const info = await (await http(`${GRAPH}/${mediaId}`, { headers: h })).json();
  if (!info.url) return null;
  return guardarMedia(mediaId, Buffer.from(await (await http(info.url, { headers: h })).arrayBuffer()));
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
function instrucciones(chat) {
  const c = cfg(), base = (c.url_publica || '').replace(/\/$/, '');
  const formas = String(c.fac_formas_pago || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const cli = chat.cliente_id ? datosCliente(chat.cliente_id) : null;
  return `Eres el asistente de WhatsApp de ${c.nombre_empresa || 'un proveedor de internet'} en República Dominicana. Responde en español dominicano sencillo, amable y corto (máximo 3 o 4 líneas), sin inventar nada.
Datos de la empresa: teléfono ${c.fac_telefono || 'no indicado'}; ${c.wa_horario ? 'horario ' + c.wa_horario + '; ' : ''}${formas.length ? 'formas de pago: ' + formas.join(' | ') + '; ' : ''}${base ? 'portal del cliente: ' + base + '/portal (entra con su teléfono y su PIN); ' : ''}${c.wa_info ? 'otra información: ' + c.wa_info : ''}
Reglas:
- Solo hablas del servicio de internet de esta empresa. Si te preguntan otra cosa, dilo con amabilidad.
- Nunca des claves de WiFi, PPPoE ni datos de otros clientes. No prometas visitas ni horas exactas.
- Si el cliente dice que pagó: pídele la foto del comprobante y el monto; cuando tengas ambos usa reportar_pago. Explica que queda por confirmar.
- Si no tiene internet o está lento: pregunta lo básico (si reinició el equipo, si las luces están normales) y si sigue igual usa reportar_averia.
- Si pide hablar con una persona, está molesto o no sabes resolver, usa pasar_a_humano.
${cli ? 'El cliente que escribe (identificado por su teléfono) es: ' + JSON.stringify(cli) : 'El número que escribe NO está registrado como cliente. Para darle datos de una cuenta pídele su código de cliente y el PIN de su portal y usa identificar_cliente. Sin eso solo das información general.'}`;
}
const HERRAMIENTAS = [{ functionDeclarations: [
  { name: 'identificar_cliente', description: 'Identifica al cliente con su código de cliente y el PIN de su portal, cuando su teléfono no está registrado.', parameters: { type: 'OBJECT', properties: { codigo: { type: 'STRING' }, pin: { type: 'STRING' } }, required: ['codigo', 'pin'] } },
  { name: 'reportar_pago', description: 'Registra que el cliente pagó, con el monto y la foto del comprobante que envió. Queda por confirmar por la empresa.', parameters: { type: 'OBJECT', properties: { monto: { type: 'NUMBER' }, referencia: { type: 'STRING', description: 'Número de la transferencia si lo dio' } }, required: ['monto'] } },
  { name: 'reportar_averia', description: 'Crea un reporte de avería para que un técnico lo atienda.', parameters: { type: 'OBJECT', properties: { categoria: { type: 'STRING', enum: ['sin_internet', 'lento', 'intermitente', 'equipo'] }, descripcion: { type: 'STRING' } }, required: ['categoria'] } },
  { name: 'enviar_acceso_portal', description: 'Envía al cliente el enlace y el PIN de su portal (Mi cuenta).', parameters: { type: 'OBJECT', properties: {} } },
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
    if (!c.portal_pin) po.nuevoPin(c.id);
    const c2 = db.prepare('SELECT * FROM clientes WHERE id = ?').get(c.id), base = (cfg().url_publica || '').replace(/\/$/, '');
    return { ok: true, mensaje_para_el_cliente: po.mensajeAcceso(c2, cfg(), base + '/portal') };
  }
  return { ok: false, mensaje: 'Herramienta desconocida' };
}
async function gemini(contents, chat) {
  const c = cfg(), modelo = c.wa_gemini_modelo || MODELO;
  const r = await http(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': c.wa_gemini_clave || '' },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: instrucciones(chat) }] }, contents, tools: HERRAMIENTAS, generationConfig: { temperature: 0.3, maxOutputTokens: 400 } }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error((j.error && j.error.message) || 'Gemini respondió ' + r.status);
  return ((j.candidates || [])[0] || {}).content || { parts: [] };
}
async function responder(chat) {
  if (!cfg().wa_gemini_clave) return pasarAHumano(chat, 'La IA no tiene clave de Gemini');
  const contents = historial(chat.id).filter((m) => m.de !== 'sistema' && (m.texto || m.tipo === 'imagen')).map((m) => ({ role: m.de === 'cliente' ? 'user' : 'model',
    parts: [{ text: m.tipo === 'imagen' ? `[El cliente envió una foto${m.texto ? ': ' + m.texto : ''}]` : m.texto }] }));
  // Gemini quiere que la conversación empiece con el cliente
  while (contents.length && contents[0].role !== 'user') contents.shift();
  if (!contents.length) return null;
  try {
    for (let i = 0; i < 4; i++) {
      const out = await gemini(contents, chat);
      const llamadas = (out.parts || []).filter((p) => p.functionCall);
      if (!llamadas.length) {
        const texto = (out.parts || []).map((p) => p.text || '').join('').trim();
        const actual = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(chat.id);
        if (texto && actual.modo === 'ia') await enviar(actual, texto, { de: 'ia' });
        return texto;
      }
      contents.push({ role: 'model', parts: out.parts });
      const respuestas = [];
      for (const p of llamadas) {
        const res = await herramienta(chat, p.functionCall.name, p.functionCall.args || {});
        guardar(chat.id, { de: 'sistema', texto: `IA usó ${p.functionCall.name}: ${JSON.stringify(res).slice(0, 300)}` });
        respuestas.push({ functionResponse: { name: p.functionCall.name, response: res } });
      }
      contents.push({ role: 'user', parts: respuestas });
      if (llamadas.some((p) => p.functionCall.name === 'pasar_a_humano')) { // ya lo atiende una persona: se le avisa y la IA se calla
        await enviar(db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(chat.id), 'Listo, una persona de nuestro equipo te va a escribir por aquí en cuanto pueda.', { de: 'ia' });
        return null;
      }
    }
  } catch (e) {
    db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('wa_error', ?)").run('La IA falló: ' + e.message.slice(0, 200));
    const actual = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(chat.id);
    if (actual.modo === 'ia') {
      await enviar(actual, 'Gracias por escribirnos. En este momento una persona de nuestro equipo te va a contestar.', { de: 'ia' }).catch(() => {});
      pasarAHumano(actual, 'La IA no pudo contestar (' + e.message.slice(0, 80) + ')');
    }
  }
  return null;
}
function pasarAHumano(chat, motivo) {
  db.prepare("UPDATE wa_chats SET modo = 'humano', motivo = ? WHERE id = ?").run(String(motivo || '').slice(0, 200) || null, chat.id);
  guardar(chat.id, { de: 'sistema', texto: 'Pasado a una persona' + (motivo ? ': ' + motivo : '') });
  avisarEquipo(chat, 'Un cliente necesita una persona' + (motivo ? ': ' + motivo : ''));
}
const ultimoAviso = new Map();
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
const chats = () => db.prepare(`SELECT w.*, c.codigo, c.nombre cliente, u.nombre asignado FROM wa_chats w LEFT JOIN clientes c ON c.id = w.cliente_id LEFT JOIN usuarios u ON u.id = w.asignado_id
  ORDER BY (w.modo = 'humano' AND w.no_leidos > 0) DESC, w.ultimo DESC LIMIT 200`).all().map((x) => ({ ...x, abierta: modo() === 'qr' || !!(x.ventana_hasta && x.ventana_hasta > ahora()) }));
function abrir(id) {
  const chat = db.prepare('SELECT w.*, c.codigo, c.nombre cliente FROM wa_chats w LEFT JOIN clientes c ON c.id = w.cliente_id WHERE w.id = ?').get(Number(id));
  if (!chat) return null;
  db.prepare('UPDATE wa_chats SET no_leidos = 0 WHERE id = ?').run(chat.id);
  const mensajes = db.prepare('SELECT m.*, u.nombre usuario FROM wa_mensajes m LEFT JOIN usuarios u ON u.id = m.usuario_id WHERE m.chat_id = ? ORDER BY m.id DESC LIMIT 200').all(chat.id).reverse();
  return { chat: { ...chat, abierta: modo() === 'qr' || !!(chat.ventana_hasta && chat.ventana_hasta > ahora()) }, mensajes };
}
function tomar(id, usuarioId) { db.prepare("UPDATE wa_chats SET modo = 'humano', asignado_id = ? WHERE id = ?").run(usuarioId, Number(id)); guardar(Number(id), { de: 'sistema', texto: 'Una persona tomó el chat' }); }
function devolverIA(id) { db.prepare("UPDATE wa_chats SET modo = 'ia', asignado_id = NULL, motivo = NULL WHERE id = ?").run(Number(id)); guardar(Number(id), { de: 'sistema', texto: 'Devuelto a la IA' }); }
async function contestar(id, texto, usuarioId) {
  const chat = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(Number(id)); if (!chat) throw new Error('Chat no encontrado');
  if (chat.modo !== 'humano') tomar(chat.id, usuarioId);
  return enviar(db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(chat.id), texto, { de: 'humano', usuarioId });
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

module.exports = { appMeta, conectarCoexistencia, modo, entrante, guardarMedia, TARIFAS, MODELO, GRAPH, listo, tokenVerificacion, firmaValida, recibir, enviar, responder, herramienta, chats, abrir, tomar, devolverIA, contestar, pendientes, usoMes, estimado, probarIA, rutaMedia, instrucciones,
  _http: (f) => { http = f; } };
