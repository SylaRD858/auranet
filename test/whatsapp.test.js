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
  set('wa_activo', '1'); set('wa_phone_id', '123'); set('wa_token', 'tok'); set('wa_gemini_clave', 'g'); set('nombre_empresa', 'Mi ISP');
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
  gem.push(429);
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
