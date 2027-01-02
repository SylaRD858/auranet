// WhatsApp por código QR (como WhatsApp Web), con Baileys. AuraNet queda como un "dispositivo vinculado" del número de la
// empresa. No es oficial: WhatsApp puede bloquear el número si lo ve como un robot. Para bajar el riesgo: solo se contesta a
// quien escribe, se espera y se muestra "escribiendo…" antes de contestar, y nada de envíos masivos.
const fs = require('fs'), path = require('path');
// Nombre con el que sale en "Dispositivos vinculados" del WhatsApp: el de la empresa
const nombreDispositivo = () => { try { return String(require('./db').config().nombre_empresa || 'Sistema').slice(0, 30); } catch { return 'Sistema'; } };
const { DATA_DIR, conEmpresa, config, empresas } = require('./db');

const conexiones = new Map(); // empresa ('0' = principal) → { sock, qr, estado, numero, error, desde, propios }
let crear = null; // makeWASocket (se cambia en las pruebas)
const carpeta = (emp) => path.join(DATA_DIR, 'whatsapp-sesion', String(emp));
const conCtx = (emp, fn) => conEmpresa(Number(emp) || null, fn);
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// El número de teléfono de quien escribe. Si WhatsApp solo manda su código interno (LID), se busca su número;
// si todavía no se sabe, el chat queda como "lid:…" y se junta con el de su número cuando se sepa.
const W = () => require('./whatsapp');
async function traerContactos(emp, c, B, forzar = false) {
  if (!c.sock || c.estado !== 'conectado') return false;
  if (!forzar && c.contactosTs && Date.now() - c.contactosTs < 24 * 3600 * 1000) return false;
  c.contactosTs = Date.now();
  await c.sock.resyncAppState(B.ALL_WA_PATCH_NAMES || ['critical_block', 'critical_unblock_low', 'regular_high', 'regular_low', 'regular'], true);
  return true;
}
// Botón "Traer nombres de mis contactos"
async function actualizarContactos(emp) {
  const c = conexiones.get(String(emp)); if (!c || !c.sock || c.estado !== 'conectado') throw new Error('WhatsApp no está conectado.');
  const B = await libreria(); await traerContactos(String(emp), c, B, true); return true;
}
async function telefonoDe(c, jid, alt) {
  const num = (x) => String(x).split('@')[0].split(':')[0];
  if (alt && /@s\.whatsapp\.net$/.test(alt)) { if (/@lid$/.test(jid)) W().mapearLid(jid, num(alt)); return num(alt); }
  if (!/@lid$/.test(jid || '')) return num(jid);
  try { const pn = c.sock && c.sock.signalRepository && c.sock.signalRepository.lidMapping && await c.sock.signalRepository.lidMapping.getPNForLID(jid); if (pn) { W().mapearLid(jid, num(pn)); return num(pn); } } catch { /* no se sabe */ }
  const ya = W().chatPorJid(jid); if (ya) return ya.telefono;
  return 'lid:' + num(jid);
}
async function libreria() {
  const B = await import('@whiskeysockets/baileys');
  return { ...B, makeWASocket: crear || B.makeWASocket || B.default };
}
const estadoDe = (emp) => { const c = conexiones.get(String(emp)); return c ? { estado: c.estado, numero: c.numero, error: c.error, qr: c.qr } : { estado: fs.existsSync(carpeta(emp)) ? 'apagado' : 'sin_vincular' }; };

async function conectar(emp) {
  emp = String(emp);
  const viejo = conexiones.get(emp);
  if (viejo && ['conectado', 'conectando', 'esperando_qr'].includes(viejo.estado)) return estadoDe(emp);
  const c = { sock: null, qr: null, estado: 'conectando', numero: null, error: null, desde: Math.floor(Date.now() / 1000), propios: new Set(), intentos: viejo ? viejo.intentos || 0 : 0, parar: false };
  conexiones.set(emp, c);
  const B = await libreria();
  fs.mkdirSync(carpeta(emp), { recursive: true });
  const { state, saveCreds } = await B.useMultiFileAuthState(carpeta(emp));
  let version; try { version = (await B.fetchLatestBaileysVersion()).version; } catch { /* la que trae la librería */ }
  const logger = require('pino')({ level: 'silent' });
  const sock = B.makeWASocket({ auth: state, logger, ...(version ? { version } : {}), browser: B.Browsers ? B.Browsers.ubuntu(nombreDispositivo()) : [nombreDispositivo(), 'Chrome', '1.0'],
    markOnlineOnConnect: false, syncFullHistory: false, printQRInTerminal: false, generateHighQualityLinkPreview: false });
  c.sock = sock;
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async (u) => {
    if (u.qr) { c.qr = await require('qrcode').toDataURL(u.qr, { margin: 1, width: 280 }); c.estado = 'esperando_qr'; }
    if (u.connection === 'open') {
      c.estado = 'conectado'; c.qr = null; c.error = null; c.intentos = 0; c.desde = Math.floor(Date.now() / 1000);
      c.numero = String((sock.user && sock.user.id) || '').split(':')[0].split('@')[0] || null;
      conCtx(emp, () => require('./db').db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('wa_error', '')").run());
      // Los nombres de tus contactos WhatsApp solo los manda al vincular: se piden otra vez al conectar (y una vez al día)
      setTimeout(() => traerContactos(emp, c, B).catch(() => {}), 20000).unref();
    }
    if (u.connection === 'close') {
      const codigo = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output ? u.lastDisconnect.error.output.statusCode : 0;
      c.sock = null; if (c.diario) { clearInterval(c.diario); c.diario = null; }
      if (c.parar) { c.estado = 'apagado'; return; }
      if (codigo === (B.DisconnectReason || {}).loggedOut || codigo === 401) { // lo desvincularon desde el teléfono
        c.estado = 'sin_vincular'; c.qr = null; c.error = 'Se cerró la sesión desde el teléfono. Vuelve a escanear el código.';
        fs.rmSync(carpeta(emp), { recursive: true, force: true }); return;
      }
      if (codigo === 440) { c.estado = 'error'; c.error = 'Otra conexión con esta sesión la reemplazó.'; return; }
      c.intentos++; c.estado = 'conectando';
      c.error = 'Se perdió la conexión, reconectando…';
      await esperar(Math.min(60000, 3000 * c.intentos));
      conexiones.delete(emp); conectar(emp).catch((e) => console.error('WhatsApp QR:', e.message));
    }
  });
  // WhatsApp identifica a muchos con un código interno (LID): cuando dice su número, se guarda; y los nombres de tus contactos
  sock.ev.on('lid-mapping.update', (m) => conCtx(emp, () => { for (const x of [].concat(m || [])) if (x && x.lid && x.pn) W().mapearLid(x.lid, x.pn.split('@')[0].split(':')[0]); }));
  const contactos = (l) => conCtx(emp, () => {
    for (const x of l || []) {
      const pn = [x.phoneNumber, x.id].find((v) => /@s\.whatsapp\.net$/.test(v || '')), lid = [x.lid, x.id].find((v) => /@lid$/.test(v || ''));
      const tel = pn ? pn.split('@')[0].split(':')[0] : '';
      if (lid && tel) W().mapearLid(lid, tel);
      W().nombreContacto({ telefono: tel, lid, nombre: x.name, perfil: x.notify || x.verifiedName });
    }
  });
  sock.ev.on('contacts.upsert', contactos);
  if (!c.diario) { c.diario = setInterval(() => libreria().then((B2) => traerContactos(emp, c, B2)).catch(() => {}), 6 * 3600 * 1000); c.diario.unref(); }
  sock.ev.on('contacts.update', contactos);
  sock.ev.on('messaging-history.set', (h) => { conCtx(emp, () => { for (const x of h.lidPnMappings || []) if (x.lid && x.pn) W().mapearLid(x.lid, x.pn.split('@')[0].split(':')[0]); }); contactos(h.contacts); });
  sock.ev.on('messages.upsert', (ev) => conCtx(emp, () => recibir(emp, c, ev)).catch((e) => console.error('WhatsApp QR mensajes:', e.message)));
  return estadoDe(emp);
}

// Mensajes que llegan (de clientes, o los que tú mandas desde el teléfono)
async function recibir(emp, c, ev) {
  const wa = require('./whatsapp');
  for (const m of ev.messages || []) {
    const k = m.key || {}, jid = k.remoteJid || '';
    if (!jid || /@g\.us$|@broadcast$|@newsletter$/.test(jid) || jid === 'status@broadcast') continue; // grupos, estados, canales
    const ts = Number(m.messageTimestamp && (m.messageTimestamp.low ?? m.messageTimestamp)) || 0;
    if (ts && ts < c.desde - 120) continue; // historial viejo al conectar
    // Los mensajes pueden venir envueltos (temporales, ver una vez, documento con texto, editado)
    let cont = m.message || {};
    for (let i = 0; i < 4; i++) {
      const env = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage'].find((x) => cont[x] && cont[x].message);
      if (!env) break; cont = cont[env].message;
    }
    const bajar = async (ext) => {
      try { const B = await libreria(); const buf = await B.downloadMediaMessage({ ...m, message: cont }, 'buffer', {}, { reuploadRequest: c.sock.updateMediaMessage });
        return buf && buf.length ? wa.guardarMedia(k.id, buf, ext) : null;
      } catch (e) { console.error('WhatsApp QR: no se pudo bajar el archivo (' + ext + '):', e.message); return null; }
    };
    let tipo = 'texto', texto = cont.conversation || (cont.extendedTextMessage && cont.extendedTextMessage.text) || null, media = null;
    let ubicacion = null;
    if (cont.locationMessage || cont.liveLocationMessage) {
      const l = cont.locationMessage || cont.liveLocationMessage; tipo = 'ubicacion'; texto = null;
      if (isFinite(l.degreesLatitude) && isFinite(l.degreesLongitude)) ubicacion = { lat: Number(l.degreesLatitude), lng: Number(l.degreesLongitude) };
    } else if (cont.audioMessage) {
      tipo = 'audio'; texto = null; media = await bajar('ogg');
    } else if (cont.imageMessage) {
      tipo = 'imagen'; texto = cont.imageMessage.caption || null; media = await bajar('jpg');
    } else if (cont.documentMessage) {
      const d = cont.documentMessage, ext = /pdf/i.test(d.mimetype || '') ? 'pdf' : /image\//i.test(d.mimetype || '') ? 'jpg' : null;
      tipo = 'documento'; texto = d.caption || d.fileName || '[documento]'; media = ext ? await bajar(ext) : null;
    } else if (!texto) {
      const otro = Object.keys(cont).find((x) => /Message$/.test(x) && !/^(protocol|reaction|senderKeyDistribution|messageContextInfo)/.test(x));
      if (!otro) continue; tipo = otro.replace(/Message$/, ''); texto = `[${tipo}]`;
    }
    const tel = await telefonoDe(c, jid, k.remoteJidAlt);
    if (k.fromMe) {
      if (c.propios.has(k.id)) continue; // lo mandó AuraNet
      await wa.entrante({ telefono: tel, jid, id: k.id, tipo, texto, media, deMi: true });
    } else {
      await wa.entrante({ telefono: tel, jid, nombre: m.pushName || null, id: k.id, tipo, texto, media, ubicacion });
    }
  }
}

// Envía un texto como una persona: "escribiendo…" unos segundos y después el mensaje
async function enviarTexto(emp, jid, texto) {
  const c = conexiones.get(String(emp));
  if (!c || !c.sock || c.estado !== 'conectado') throw new Error('WhatsApp no está conectado. Revisa la conexión en Ajustes → WhatsApp con IA.');
  try { await c.sock.sendPresenceUpdate('composing', jid); } catch { /* nada */ }
  await esperar(process.env.WA_SIN_ESPERA ? 0 : Math.min(7000, 1200 + String(texto).length * 35 + Math.random() * 1500));
  try { await c.sock.sendPresenceUpdate('paused', jid); } catch { /* nada */ }
  const r = await c.sock.sendMessage(jid, { text: texto });
  const id = r && r.key && r.key.id; if (id) c.propios.add(id);
  return id || null;
}

// Nota de voz: "grabando audio…" un momento y después el audio
async function enviarAudio(emp, jid, audio) {
  const c = conexiones.get(String(emp));
  if (!c || !c.sock || c.estado !== 'conectado') throw new Error('WhatsApp no está conectado.');
  try { await c.sock.sendPresenceUpdate('recording', jid); } catch { /* nada */ }
  await esperar(process.env.WA_SIN_ESPERA ? 0 : 2500 + Math.random() * 1500);
  try { await c.sock.sendPresenceUpdate('paused', jid); } catch { /* nada */ }
  const r = await c.sock.sendMessage(jid, { audio, mimetype: 'audio/ogg; codecs=opus', ptt: true });
  const id = r && r.key && r.key.id; if (id) c.propios.add(id);
  return id || null;
}

// Un PDF (factura o recibo) como documento
async function enviarDocumento(emp, jid, buf, nombre, caption) {
  const c = conexiones.get(String(emp));
  if (!c || !c.sock || c.estado !== 'conectado') throw new Error('WhatsApp no está conectado.');
  const r = await c.sock.sendMessage(jid, { document: buf, mimetype: 'application/pdf', fileName: nombre, caption: caption || undefined });
  const id = r && r.key && r.key.id; if (id) c.propios.add(id);
  return id || null;
}

async function desconectar(emp, { cerrarSesion = false } = {}) {
  emp = String(emp);
  const c = conexiones.get(emp);
  if (c) { c.parar = true; try { if (cerrarSesion && c.sock) await c.sock.logout(); else if (c.sock) c.sock.end(undefined); } catch { /* ya estaba cerrada */ } }
  conexiones.delete(emp);
  if (cerrarSesion) fs.rmSync(carpeta(emp), { recursive: true, force: true });
}

// Al arrancar AuraNet: reconecta las empresas que ya estaban vinculadas
async function iniciarTodas() {
  for (const id of [0, ...empresas().map((e) => e.id)]) {
    try {
      const cfg = conCtx(id, () => config());
      if (cfg.wa_activo === '1' && cfg.wa_modo === 'qr' && fs.existsSync(path.join(carpeta(id), 'creds.json'))) await conectar(id);
    } catch (e) { console.error('WhatsApp QR al iniciar:', e.message); }
  }
}

module.exports = { conectar, desconectar, estadoDe, enviarTexto, enviarAudio, enviarDocumento, actualizarContactos, iniciarTodas, recibir, _crear: (f) => { crear = f; }, _conexiones: conexiones };
