// WhatsApp con IA: webhook, reintentos, identificación, herramientas, falla de la IA y bandeja (Meta y Gemini simulados)
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/antenas'); require('../src/facturacion'); require('../src/tickets'); require('../src/servicios');
const po = require('../src/portal'), wa = require('../src/whatsapp');
const set = (k, v) => db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run(k, v);

// Simulador: guarda lo enviado a Meta y contesta Gemini con lo que diga la cola "gem"
const enviados = [], gem = [];
let n = 0;
wa._http(async (url, op = {}) => {
  const json = (o, ok = true, status = 200) => ({ ok, status, json: async () => o, arrayBuffer: async () => Buffer.from('foto') });
  if (url.includes('generativelanguage')) { const r = gem.shift(); if (r === 429) return json({ error: { message: 'Resource exhausted' } }, false, 429); return json({ candidates: [{ content: { role: 'model', parts: r } }] }); }
  if (url.endsWith('/messages')) { enviados.push(JSON.parse(op.body)); return json({ messages: [{ id: 'wamid.out' + (++n) }] }); }
  if (/graph.*\/MEDIA1$/.test(url)) return json({ url: 'https://lookaside.example/MEDIA1' });
  if (url.includes('lookaside')) return json({});
  throw new Error('url inesperada ' + url);
});
const msg = (from, id, extra) => ({ entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: 'Ana' } }], messages: [{ from, id, ...extra }] } }] }] });
const texto = (from, id, t) => msg(from, id, { type: 'text', text: { body: t } });

test('configuración y cliente', () => {
  set('wa_modo', 'meta'); set('wa_activo', '1'); set('wa_phone_id', '123'); set('wa_token', 'tok'); set('wa_gemini_clave', 'g'); set('wa_ia', '1'); set('nombre_empresa', 'Mi ISP');
  const id = Number(db.prepare("INSERT INTO clientes (codigo, nombre, telefono, estado) VALUES ('C0001', 'Ana Pérez', '809-555-1234', 'activo')").run().lastInsertRowid);
  po.nuevoPin(id);
  db.prepare("INSERT INTO facturas (numero, cliente_id, periodo, descripcion, monto, emision, vence) VALUES ('F-1', ?, '2026-12', 'Internet', 900, date('now'), date('now','+5 day'))").run(id);
  assert.ok(wa.listo());
});

test('el cliente pregunta cuánto debe: la IA ve sus datos y contesta una sola vez aunque Meta repita', async () => {
  gem.push([{ text: 'Hola Ana, debes RD$ 900.00.' }]);
  await wa.recibir(texto('18095551234', 'wamid.1', '¿cuánto debo?'));
  await wa.recibir(texto('18095551234', 'wamid.1', '¿cuánto debo?')); // reintento de Meta
  assert.strictEqual(enviados.length, 1);
  assert.strictEqual(enviados[0].to, '18095551234');
  const chat = db.prepare('SELECT * FROM wa_chats').get();
  assert.ok(chat.cliente_id, 'reconocido por su teléfono');
  assert.match(wa.instrucciones(chat), /RD\$ 900\.00/);
});

test('foto + monto: la IA reporta el pago con la foto', async () => {
  gem.push([{ text: '¿De cuánto fue?' }]);
  await wa.recibir(msg('18095551234', 'wamid.2', { type: 'image', image: { id: 'MEDIA1', caption: 'ya pagué' } }));
  gem.push([{ functionCall: { name: 'reportar_pago', args: { monto: 900, referencia: 'T1' } } }], [{ text: 'Listo, tu pago queda por confirmar.' }]);
  await wa.recibir(texto('18095551234', 'wamid.3', 'fueron 900'));
  const r = db.prepare('SELECT * FROM pagos_reportados').get();
  assert.ok(r && r.foto, 'pago reportado con foto');
  assert.strictEqual(r.monto, 900);
  assert.match(enviados.at(-1).text.body, /por confirmar/);
});

test('un número desconocido no ve datos hasta dar código y PIN', async () => {
  const pin = db.prepare("SELECT portal_pin FROM clientes WHERE codigo = 'C0001'").get().portal_pin;
  gem.push([{ functionCall: { name: 'reportar_averia', args: { categoria: 'sin_internet' } } }], [{ text: 'Necesito tu código y PIN' }]);
  await wa.recibir(texto('18299990000', 'wamid.4', 'no tengo internet'));
  const chat = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18299990000'").get();
  assert.strictEqual(chat.cliente_id, null);
  assert.doesNotMatch(wa.instrucciones(chat), /Ana Pérez/);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM tickets').get().n, 0, 'sin identificar no crea nada');
  assert.deepStrictEqual(await wa.herramienta(chat, 'identificar_cliente', { codigo: 'C0001', pin: '000000' === pin ? '111111' : '000000' }), { ok: false, mensaje: 'Código o PIN incorrectos' });
  assert.strictEqual((await wa.herramienta(chat, 'identificar_cliente', { codigo: 'C0001', pin })).ok, true);
  assert.strictEqual((await wa.herramienta(chat, 'enviar_acceso_portal', {})).ok, false, 'el PIN no se manda a otro teléfono');
});

test('si Gemini falla, avisa al cliente y pasa el chat a una persona; la persona contesta desde la bandeja', async () => {
  gem.push(429, 429); // sin cuota en el modelo bueno ni en el ligero
  const antes = enviados.length;
  await wa.recibir(texto('18095551234', 'wamid.5', 'hola?'));
  const chat = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18095551234'").get();
  assert.strictEqual(chat.modo, 'humano');
  assert.match(enviados[antes].text.body, /persona/);
  await wa.recibir(texto('18095551234', 'wamid.6', 'sigo esperando')); // en modo humano la IA no contesta
  assert.strictEqual(enviados.length, antes + 1);
  await wa.contestar(chat.id, 'Hola Ana, te ayudo yo', null);
  assert.strictEqual(enviados.at(-1).text.body, 'Hola Ana, te ayudo yo');
  db.prepare('UPDATE wa_chats SET ventana_hasta = 1 WHERE id = ?').run(chat.id);
  await assert.rejects(() => wa.contestar(chat.id, 'otra', null), /24 horas/);
  assert.strictEqual(wa.usoMes().enviados >= 4, true);
});

test('firma de Meta', () => {
  set('wa_app_secret', 'secreto');
  const raw = Buffer.from('{"a":1}'), f = 'sha256=' + require('crypto').createHmac('sha256', 'secreto').update(raw).digest('hex');
  assert.strictEqual(wa.firmaValida(raw, f), true);
  assert.strictEqual(wa.firmaValida(raw, 'sha256=00'), false);
});

// ---------- por código QR (WhatsApp simulado) ----------
test('QR: escanear, contestar como persona, callarse si contestas desde el teléfono e ignorar grupos e historial', async () => {
  process.env.WA_SIN_ESPERA = '1';
  set('wa_modo', 'qr'); set('wa_app_secret', ''); db.exec("UPDATE wa_chats SET modo = 'ia', asignado_id = NULL");
  const qr = require('../src/whatsapp_qr');
  const salida = [], handlers = {};
  let n = 0;
  qr._crear(() => ({
    ev: { on: (e, f) => (handlers[e] = f) },
    user: { id: '18095550000:3@s.whatsapp.net' },
    sendPresenceUpdate: async (p, jid) => salida.push({ presencia: p, jid }),
    sendMessage: async (jid, m) => { salida.push({ jid, texto: m.text }); return { key: { id: 'OUT' + (++n) } }; },
    end: () => {}, logout: async () => {},
  }));
  await qr.conectar(0);
  await handlers['connection.update']({ qr: 'codigo-de-prueba' });
  assert.strictEqual(qr.estadoDe(0).estado, 'esperando_qr');
  assert.match(qr.estadoDe(0).qr, /^data:image\/png;base64,/);
  await handlers['connection.update']({ connection: 'open' });
  assert.strictEqual(qr.estadoDe(0).estado, 'conectado');
  const ahora = Math.floor(Date.now() / 1000);
  const llega = (id, extra) => qr.recibir('0', require('../src/whatsapp_qr')._conexiones.get('0'), { type: 'notify', messages: [{ key: { remoteJid: '123456789@lid', remoteJidAlt: '18095551234@s.whatsapp.net', id, ...extra.key }, pushName: 'Ana', messageTimestamp: extra.ts || ahora, message: extra.message }] });
  gem.push([{ text: 'Hola Ana 👋' }]);
  await llega('IN1', { message: { conversation: 'hola' } });
  const env = salida.filter((x) => x.texto);
  assert.strictEqual(env.at(-1).texto, 'Hola Ana 👋');
  assert.strictEqual(env.at(-1).jid, '123456789@lid', 'contesta al mismo chat');
  assert.ok(salida.some((x) => x.presencia === 'composing'), 'muestra escribiendo…');
  const chat = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18095551234'").get();
  assert.ok(chat.cliente_id, 'el teléfono real se tomó de remoteJidAlt');
  // lo que mandó AuraNet vuelve como fromMe: no cuenta como respuesta tuya
  await llega('OUT' + n, { key: { fromMe: true }, message: { conversation: 'Hola Ana 👋' } });
  assert.strictEqual(db.prepare('SELECT modo FROM wa_chats WHERE id = ?').get(chat.id).modo, 'ia');
  // contestas tú desde el teléfono: la IA se calla
  await llega('PHONE1', { key: { fromMe: true }, message: { conversation: 'Hola Ana, soy Eucar' } });
  assert.strictEqual(db.prepare('SELECT modo FROM wa_chats WHERE id = ?').get(chat.id).modo, 'humano');
  const antes = salida.filter((x) => x.texto).length;
  await llega('IN2', { message: { conversation: 'gracias' } });
  assert.strictEqual(salida.filter((x) => x.texto).length, antes, 'la IA no contesta');
  // grupos e historial viejo no se tocan
  const chats = db.prepare('SELECT COUNT(*) n FROM wa_chats').get().n;
  await qr.recibir('0', qr._conexiones.get('0'), { type: 'notify', messages: [{ key: { remoteJid: '1203630@g.us', id: 'G1' }, message: { conversation: 'grupo' } }] });
  await llega('OLD1', { ts: ahora - 86400, message: { conversation: 'viejo' } });
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM wa_chats').get().n, chats);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM wa_mensajes WHERE wa_id IN ('G1','OLD1')").get().n, 0);
  // desde la bandeja también sale por QR
  await wa.contestar(chat.id, 'Te escribo desde AuraNet', null);
  assert.strictEqual(salida.at(-1).texto, 'Te escribo desde AuraNet');
  await qr.desconectar(0);
  await assert.rejects(() => wa.contestar(chat.id, 'otra', null), /no está conectado/);
});

// ---------- coexistencia (Meta) ----------
test('coexistencia: conectar con el botón, ver tus respuestas desde la app, historial y desconexión', async () => {
  const { dbPrincipal } = require('../src/db');
  const pp = (k, v) => dbPrincipal.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run(k, v);
  pp('saas_meta_app_id', 'APP1'); pp('saas_meta_app_secret', 'SECRETO'); pp('saas_meta_config_id', 'CFG1');
  assert.strictEqual(wa.appMeta().lista, true);
  const llamadas = [];
  wa._http(async (url, op = {}) => {
    llamadas.push({ url, metodo: op.method || 'GET', cuerpo: op.body });
    const json = (o) => ({ ok: true, status: 200, json: async () => o });
    if (url.includes('oauth/access_token')) return json({ access_token: 'TOKEN-NEGOCIO' });
    if (url.includes('/phone_numbers')) return json({ data: [{ id: 'PN1', display_phone_number: '+1 809-555-0000' }] });
    if (url.includes('subscribed_apps')) return json({ success: true });
    if (url.includes('smb_app_data')) return json({ request_id: 'R1' });
    if (url.includes('generativelanguage')) { const r = gem.shift(); return json({ candidates: [{ content: { role: 'model', parts: r || [{ text: 'ok' }] } }] }); }
    if (url.endsWith('/messages')) return json({ messages: [{ id: 'wamid.x' + Math.random() }] });
    throw new Error('url inesperada ' + url);
  });
  const r = await wa.conectarCoexistencia({ code: 'CODIGO', waba_id: 'WABA1' });
  assert.deepStrictEqual(r, { phoneId: 'PN1', numero: '+1 809-555-0000' });
  assert.ok(llamadas.some((x) => x.url.includes('WABA1/subscribed_apps') && x.metodo === 'POST'));
  assert.deepStrictEqual(llamadas.filter((x) => x.url.includes('smb_app_data')).map((x) => JSON.parse(x.cuerpo).sync_type), ['smb_app_state_sync', 'history']);
  assert.ok(!llamadas.some((x) => x.url.includes('/register')), 'no se registra el número (ya está en la app)');
  const c = require('../src/db').config();
  assert.strictEqual(c.wa_modo, 'meta'); assert.strictEqual(c.wa_token, 'TOKEN-NEGOCIO'); assert.strictEqual(c.wa_coexistencia, '1');
  // cliente escribe → IA contesta
  db.exec("UPDATE wa_chats SET modo = 'ia'");
  gem.push([{ text: 'Hola, ¿en qué te ayudo?' }]);
  await wa.recibir({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'PN1' }, contacts: [{ wa_id: '18095557777', profile: { name: 'Pedro' } }], messages: [{ from: '18095557777', id: 'wamid.c1', type: 'text', text: { body: 'hola' } }] } }] }] });
  const ch = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18095557777'").get();
  assert.strictEqual(ch.modo, 'ia');
  // contestas tú desde la app WhatsApp Business → llega como echo → la IA se calla
  await wa.recibir({ entry: [{ changes: [{ field: 'smb_message_echoes', value: { metadata: { phone_number_id: 'PN1' }, message_echoes: [{ from: '18095550000', to: '18095557777', id: 'wamid.e1', type: 'text', text: { body: 'Hola Pedro, soy Eucar' } }] } }] }] });
  assert.strictEqual(db.prepare('SELECT modo FROM wa_chats WHERE id = ?').get(ch.id).modo, 'humano');
  assert.ok(db.prepare("SELECT 1 FROM wa_mensajes WHERE wa_id = 'wamid.e1' AND de = 'humano'").get());
  // historial: se guarda sin IA
  const antes = llamadas.filter((x) => x.url.includes('generativelanguage')).length;
  await wa.recibir({ entry: [{ changes: [{ field: 'history', value: { history: [{ threads: [{ id: '18095558888', messages: [{ from: '18095558888', id: 'wamid.h1', type: 'text', text: { body: 'mensaje viejo' } }] }] }] } }] }] });
  assert.ok(db.prepare("SELECT 1 FROM wa_mensajes WHERE wa_id = 'wamid.h1' AND estado = 'historial'").get());
  assert.strictEqual(llamadas.filter((x) => x.url.includes('generativelanguage')).length, antes);
  // te desconectan desde la app
  await wa.recibir({ entry: [{ changes: [{ field: 'account_update', value: { event: 'PARTNER_REMOVED' } }] }] });
  assert.strictEqual(require('../src/db').config().wa_activo, '0');
});
