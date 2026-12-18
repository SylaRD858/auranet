// WhatsApp con proveedores: la IA no les contesta; factura + comprobante = una pregunta "¿Registrar en Gastos?"; notas de voz que se reintentan
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wag-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db'); process.env.WA_SIN_ESPERA = '1';
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/antenas'); require('../src/facturacion'); require('../src/tickets'); require('../src/servicios'); require('../src/instalaciones'); require('../src/inventario');
const wa = require('../src/whatsapp'), wg = require('../src/wa_gastos');
const set = (k, v) => db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run(k, v);

const enviados = [], gem = [];
wa._http(async (url, op = {}) => {
  const json = (o) => ({ ok: true, status: 200, json: async () => o });
  if (url.includes('generativelanguage')) return json({ candidates: [{ content: { role: 'model', parts: gem.shift() || [{ text: '' }] } }] });
  if (url.endsWith('/messages')) { enviados.push(JSON.parse(op.body)); return json({ messages: [{ id: 'wamid.o' + enviados.length }] }); }
  throw new Error('url inesperada ' + url);
});
const foto = (n) => wa.guardarMedia('f' + n, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(300, n)]), 'jpg');

test('preparar', () => {
  set('wa_modo', 'meta'); set('wa_activo', '1'); set('wa_phone_id', '1'); set('wa_token', 't'); set('wa_gemini_clave', 'g'); set('wa_ia', '1');
  set('wa_hora_inicio', '00:00'); set('wa_hora_fin', '23:59'); set('wa_domingo', '1');
  db.prepare("INSERT INTO inv_proveedores (nombre, telefono) VALUES ('Distribuidora Fibra RD', '809-555-7777')").run();
});

test('un proveedor (su teléfono está en Inventario): la IA no le contesta y su factura queda para preguntar', async () => {
  gem.push([{ text: JSON.stringify({ clase: 'factura', monto: '5,250.00', fecha: '2026-12-17', concepto: '2 rollos de drop', numero: 'B0100000123', emisor: 'Distribuidora Fibra RD' }) }]);
  await wa.entrante({ telefono: '18095557777', nombre: 'Juan Fibra', id: 'm1', tipo: 'imagen', texto: null, media: foto(1) });
  await new Promise((r) => setTimeout(r, 30));
  const ch = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18095557777'").get();
  assert.strictEqual(ch.tipo, 'proveedor');
  assert.strictEqual(enviados.length, 0, 'no le escribió nada');
  const g = db.prepare('SELECT * FROM wa_gastos').get();
  assert.strictEqual(g.clase, 'factura'); assert.strictEqual(g.monto, 5250); assert.strictEqual(g.estado, 'pendiente');
  assert.ok(db.prepare("SELECT 1 FROM wa_mensajes WHERE chat_id = ? AND de = 'sistema' AND texto LIKE '%¿La registro en Gastos?%'").get(ch.id));
});

test('le mandas el comprobante desde tu teléfono: se junta con la misma factura (una sola pregunta)', async () => {
  gem.push([{ text: JSON.stringify({ clase: 'comprobante', monto: 5250, fecha: '2026-12-18', concepto: 'Transferencia', numero: '998877', emisor: 'Banreservas' }) }]);
  await wa.entrante({ telefono: '18095557777', id: 'm2', tipo: 'imagen', media: foto(2), deMi: true });
  await new Promise((r) => setTimeout(r, 30));
  const l = db.prepare('SELECT * FROM wa_gastos').all();
  assert.strictEqual(l.length, 1); assert.strictEqual(l[0].clase, 'pagada'); assert.strictEqual(l[0].fecha, '2026-12-18', 'la fecha del pago');
  const ch = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18095557777'").get();
  const d = wa.abrir(ch.id);
  assert.strictEqual(d.gastos.length, 1); assert.strictEqual(d.gastos[0].lugar, 'Distribuidora Fibra RD');
});

test('Sí, registrar: queda en Gastos con la foto; ya no se vuelve a preguntar', () => {
  const g = db.prepare('SELECT * FROM wa_gastos').get();
  const id = wg.registrar(g.id, { monto: 5250, fecha: '2026-12-18', lugar: 'Distribuidora Fibra RD', categoria: 'materiales' }, { nombre: 'Eucar' });
  const c = db.prepare('SELECT * FROM inv_compras WHERE id = ?').get(id);
  assert.strictEqual(c.tipo, 'gasto'); assert.strictEqual(c.total, 5250); assert.strictEqual(c.lugar, 'Distribuidora Fibra RD'); assert.ok(c.foto);
  assert.match(c.nota, /2 rollos de drop/);
  assert.throws(() => wg.registrar(g.id, { monto: 1, lugar: 'x' }), /ya se contestó/);
});

test('una foto que no es factura no pregunta nada', async () => {
  gem.push([{ text: '{"clase":"otro","monto":null}' }]);
  await wa.entrante({ telefono: '18095557777', id: 'm3', tipo: 'imagen', media: foto(3) });
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM wa_gastos WHERE estado = 'pendiente'").get().n, 0);
});

test('contacto marcado como personal: la IA no le contesta', async () => {
  await wa.entrante({ telefono: '18091112222', nombre: 'Primo', id: 'p1', texto: 'hola' }); // desconocido: la IA decide
  const ch = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18091112222'").get();
  wg.marcar(ch.id, 'personal');
  const antes = enviados.length, gAntes = gem.length;
  await wa.entrante({ telefono: '18091112222', id: 'p2', texto: '¿cuánto cuesta el internet?' });
  assert.strictEqual(enviados.length, antes); assert.strictEqual(gem.length, gAntes, 'ni siquiera se le pregunta a Gemini');
});

test('nota de voz que no se pudo escuchar: se reintenta sola y la IA contesta', async () => {
  db.prepare("INSERT INTO clientes (codigo, nombre, telefono, estado) VALUES ('C0001', 'Ana', '809-555-1234', 'activo')").run();
  gem.push([{ text: '' }]); // Gemini no devuelve nada la primera vez
  await wa.entrante({ telefono: '18095551234', id: 'a1', tipo: 'audio', media: wa.guardarMedia('a1', Buffer.from('OggS audio'), 'ogg') });
  const m = db.prepare("SELECT * FROM wa_mensajes WHERE wa_id = 'a1'").get();
  assert.strictEqual(m.texto, '[audio]');
  const antes = enviados.length;
  gem.push([{ text: 'No tengo internet' }], [{ text: '¿Ya reiniciaste el equipo?' }]);
  assert.strictEqual(await wa.reintentarAudios(), 1);
  assert.strictEqual(db.prepare("SELECT texto FROM wa_mensajes WHERE wa_id = 'a1'").get().texto, 'No tengo internet');
  assert.ok(enviados.length >= antes + 1, 'la IA contestó');
});

test('nota de voz: si el modelo bueno no devuelve texto, se prueba el ligero; si nada, queda el motivo', async () => {
  gem.push([{ text: '' }], [{ text: 'Hola, se me fue el internet' }]); // Flash vacío, Flash-Lite sí
  await wa.entrante({ telefono: '18095551234', id: 'a2', tipo: 'audio', media: wa.guardarMedia('a2', Buffer.from('OggS audio2'), 'ogg') });
  assert.strictEqual(db.prepare("SELECT texto FROM wa_mensajes WHERE wa_id = 'a2'").get().texto, 'Hola, se me fue el internet');
  gem.length = 0;
  db.prepare("UPDATE wa_chats SET modo = 'humano' WHERE telefono = '18095551234'").run();
  await wa.entrante({ telefono: '18095551234', id: 'a3', tipo: 'audio', media: wa.guardarMedia('a3', Buffer.from('OggS audio3'), 'ogg') });
  const m = db.prepare("SELECT * FROM wa_mensajes WHERE wa_id = 'a3'").get();
  assert.strictEqual(m.texto, '[audio]'); assert.match(m.error, /No se pudo escuchar: Gemini no devolvió texto/);
  gem.push([{ text: 'Ya volvió' }]);
  assert.strictEqual(await wa.escucharMensaje(m.id), 'Ya volvió');
  assert.strictEqual(db.prepare('SELECT error FROM wa_mensajes WHERE id = ?').get(m.id).error, null);
});
