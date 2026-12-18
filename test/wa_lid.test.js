// WhatsApp por QR: personas que llegan con el código interno (LID) en vez del número; chats repetidos; nombres de contactos
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walid-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/antenas'); require('../src/facturacion'); require('../src/tickets'); require('../src/servicios'); require('../src/instalaciones');
const wa = require('../src/whatsapp');
const chats = () => db.prepare('SELECT id, telefono, jid, nombre, cliente_id FROM wa_chats ORDER BY id').all().map((x) => ({ ...x }));

test('llega solo con el código interno: queda como "lid:" y no se confunde con un cliente', async () => {
  db.prepare("INSERT INTO clientes (codigo, nombre, telefono, estado) VALUES ('C0001', 'Ana', '809-760-7743', 'activo')").run();
  await wa.entrante({ telefono: 'lid:50470227845219', jid: '50470227845219@lid', nombre: 'Pircilio', id: 'x1', texto: 'hola' });
  const l = chats();
  assert.strictEqual(l.length, 1); assert.strictEqual(l[0].telefono, 'lid:50470227845219'); assert.strictEqual(l[0].cliente_id, null);
});

test('cuando se sabe su número, el chat pasa a su número (y se enlaza al cliente)', () => {
  wa.mapearLid('50470227845219@lid', '18097607743');
  const l = chats();
  assert.strictEqual(l.length, 1); assert.strictEqual(l[0].telefono, '18097607743'); assert.ok(l[0].cliente_id); assert.strictEqual(l[0].nombre, 'Pircilio');
});

test('si ya había un chat con su número, los dos se juntan en uno (con todos los mensajes)', async () => {
  await wa.entrante({ telefono: 'lid:11112222333', jid: '11112222333@lid', nombre: 'Willy', id: 'w1', texto: 'uno' });
  await wa.entrante({ telefono: '16462837828', jid: '76622350782556@lid', id: 'w2', texto: 'dos', deMi: true });
  wa.mapearLid('11112222333@lid', '16462837828');
  const w = db.prepare("SELECT * FROM wa_chats WHERE telefono = '16462837828'").get();
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM wa_chats WHERE telefono LIKE 'lid:11112222333'").get().n, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM wa_mensajes WHERE chat_id = ? AND de != ?').get(w.id, 'sistema').n, 2);
  assert.strictEqual(w.nombre, 'Willy');
});

test('chats viejos repetidos (el código guardado como número): se juntan al arrancar', () => {
  db.prepare("INSERT INTO wa_chats (telefono, jid, nombre) VALUES ('99990000111', '99990000111@lid', 'Pedro')").run();
  const bueno = db.prepare("INSERT INTO wa_chats (telefono, jid) VALUES ('18091234567', '99990000111@lid')").run().lastInsertRowid;
  db.prepare("INSERT INTO wa_mensajes (chat_id, de, texto) VALUES ((SELECT id FROM wa_chats WHERE telefono = '99990000111'), 'cliente', 'viejo')").run();
  assert.strictEqual(wa.limpiarDuplicados(), 1);
  const b = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(bueno);
  assert.strictEqual(b.nombre, 'Pedro');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM wa_mensajes WHERE chat_id = ?').get(bueno).n, 1);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM wa_chats WHERE telefono = '99990000111'").get().n, 0);
});

test('nombres: el de tus contactos manda; el del perfil solo si no hay otro', () => {
  wa.nombreContacto({ telefono: '18097607743', perfil: 'Otro nombre' });
  assert.strictEqual(db.prepare("SELECT nombre FROM wa_chats WHERE telefono = '18097607743'").get().nombre, 'Pircilio');
  wa.nombreContacto({ telefono: '18097607743', nombre: 'Pircilio Finca' });
  assert.strictEqual(db.prepare("SELECT nombre FROM wa_chats WHERE telefono = '18097607743'").get().nombre, 'Pircilio Finca');
});
