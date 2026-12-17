// WhatsApp: notas de voz, acceso al portal sin borrar la contraseña propia, ventas nuevas y "Pregúntale a la IA" (Meta y Gemini simulados)
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa2-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/antenas'); require('../src/facturacion'); require('../src/tickets'); require('../src/servicios'); require('../src/instalaciones');
const po = require('../src/portal'), wa = require('../src/whatsapp');
const set = (k, v) => db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run(k, v);

const enviados = [], gem = [], pedidos = [];
let n = 0;
wa._http(async (url, op = {}) => {
  const json = (o) => ({ ok: true, status: 200, json: async () => o, arrayBuffer: async () => Buffer.from('audio-ogg') });
  if (url.includes('generativelanguage')) { pedidos.push(JSON.parse(op.body)); return json({ candidates: [{ content: { role: 'model', parts: gem.shift() || [{ text: '' }] } }] }); }
  if (url.endsWith('/messages')) { enviados.push(JSON.parse(op.body)); return json({ messages: [{ id: 'wamid.out' + (++n) }] }); }
  if (/graph.*\/AUDIO1$/.test(url)) return json({ url: 'https://lookaside.example/AUDIO1' });
  if (url.includes('lookaside')) return json({});
  throw new Error('url inesperada ' + url);
});
const msg = (from, id, extra) => ({ entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: 'Ana' } }], messages: [{ from, id, ...extra }] } }] }] });
let cid;

test('preparar', () => {
  set('wa_modo', 'meta'); set('wa_activo', '1'); set('wa_phone_id', '123'); set('wa_token', 'tok'); set('wa_gemini_clave', 'g'); set('wa_ia', '1'); set('url_publica', 'https://isp.example');
  cid = Number(db.prepare("INSERT INTO clientes (codigo, nombre, telefono, estado) VALUES ('C0001', 'Ana Pérez', '809-555-1234', 'activo')").run().lastInsertRowid);
});

test('nota de voz: se escucha, se guarda escrita y la IA contesta por escrito', async () => {
  gem.push([{ text: 'No tengo internet desde ayer' }], [{ text: 'Lo siento, ¿ya reiniciaste el equipo?' }]);
  await wa.recibir(msg('18095551234', 'wamid.a1', { type: 'audio', audio: { id: 'AUDIO1' } }));
  const m = db.prepare("SELECT * FROM wa_mensajes WHERE wa_id = 'wamid.a1'").get();
  assert.strictEqual(m.tipo, 'audio');
  assert.strictEqual(m.texto, 'No tengo internet desde ayer');
  assert.ok(m.media && m.media.endsWith('.ogg'));
  assert.ok(pedidos[0].contents[0].parts[0].inline_data, 'el audio se le mandó a Gemini');
  assert.match(JSON.stringify(pedidos[1].contents), /Nota de voz del cliente\] No tengo internet/);
  assert.strictEqual(enviados.length, 1); assert.strictEqual(enviados[0].type, 'text');
});

test('acceso al portal: con contraseña propia no se borra; si la olvidó, PIN nuevo', async () => {
  po.contrasenaPropia(cid, 'mi-clave-123');
  const antes = db.prepare('SELECT portal_password_hash h FROM clientes WHERE id = ?').get(cid).h;
  const chat = db.prepare('SELECT * FROM wa_chats').get();
  const r = await wa.herramienta(chat, 'enviar_acceso_portal', {});
  assert.ok(r.ok); assert.match(r.mensaje_para_el_cliente, /C0001/); assert.match(r.mensaje_para_el_cliente, /contraseña que tú pusiste/);
  assert.strictEqual(db.prepare('SELECT portal_password_hash h FROM clientes WHERE id = ?').get(cid).h, antes);
  const r2 = await wa.herramienta(chat, 'enviar_acceso_portal', { olvido: true });
  assert.ok(r2.ok);
  const c = db.prepare('SELECT portal_pin, portal_propia FROM clientes WHERE id = ?').get(cid);
  assert.ok(c.portal_pin); assert.strictEqual(c.portal_propia, 0);
  assert.ok(db.prepare("SELECT 1 FROM historial WHERE cliente_id = ? AND accion LIKE '%olvidó%'").get(cid));
});

test('alguien que no es cliente quiere el servicio: venta nueva en Instalaciones (una sola vez)', async () => {
  db.prepare("INSERT INTO planes (nombre, bajada, subida, precio, perfil_pppoe) VALUES ('Hogar 20', '20M', '5M', 1200, 'hogar20')").run();
  await wa.recibir(msg('18295550000', 'wamid.v0', { type: 'text', text: { body: 'hola' } })); gem.length = 0;
  const chat = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18295550000'").get();
  assert.ok(!chat.cliente_id);
  const r = await wa.herramienta(chat, 'registrar_venta', { nombre: 'Pedro Gómez', direccion: 'Villa Sombrero, calle 3', plan: 'hogar 20' });
  assert.ok(r.ok, r.mensaje);
  const i = db.prepare("SELECT * FROM instalaciones WHERE telefono = '18295550000'").get();
  assert.strictEqual(i.nombre, 'Pedro Gómez'); assert.ok(i.plan_id); assert.match(i.nota, /WhatsApp/);
  await wa.herramienta(chat, 'registrar_venta', { nombre: 'Pedro Gómez', direccion: 'Villa Sombrero' });
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM instalaciones WHERE telefono = '18295550000'").get().n, 1);
  const cli = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18095551234'").get();
  assert.ok(!(await wa.herramienta(cli, 'registrar_venta', { nombre: 'Ana', direccion: 'x' })).ok, 'a un cliente no se le registra venta');
});

test('Pregúntale a la IA: ve la actividad y no manda nada a clientes', async () => {
  const antes = enviados.length;
  gem.push([{ text: 'Hoy atendí a [[chat:1|Ana Pérez]] por falta de internet.' }]);
  const t = await wa.preguntar('¿Qué hiciste hoy?', [{ rol: 'ia', texto: 'hola' }]);
  assert.match(t, /Ana Pérez/);
  const p = pedidos[pedidos.length - 1];
  assert.match(p.systemInstruction.parts[0].text, /Ana Pérez \(C0001\)/);
  assert.match(p.systemInstruction.parts[0].text, /No tengo internet desde ayer/);
  assert.strictEqual(p.contents[0].role, 'user', 'empieza con el usuario');
  assert.strictEqual(enviados.length, antes);
  await assert.rejects(wa.preguntar('  '), /Escribe tu pregunta/);
});

test('la IA no contesta si nunca se prendió', async () => {
  set('wa_ia', ''); const antes = enviados.length;
  await wa.recibir(msg('18095551234', 'wamid.z1', { type: 'text', text: { body: 'hola' } }));
  assert.strictEqual(enviados.length, antes);
});
