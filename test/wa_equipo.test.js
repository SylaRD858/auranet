// WhatsApp con el equipo: se reconoce por el teléfono de su usuario; busca clientes y prepara pagos; registra solo con "sí"
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waeq-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db'); process.env.WA_SIN_ESPERA = '1';
const test = require('node:test'), assert = require('node:assert');
const bcrypt = require('bcryptjs');
const { db } = require('../src/db');
require('../src/antenas'); require('../src/facturacion'); require('../src/tickets'); require('../src/servicios'); require('../src/instalaciones'); require('../src/inventario');
const wa = require('../src/whatsapp'), eq = require('../src/wa_equipo');
const set = (k, v) => db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run(k, v);

const enviados = [], gem = [], pedidos = [];
wa._http(async (url, op = {}) => {
  const json = (o) => ({ ok: true, status: 200, json: async () => o });
  if (url.includes('generativelanguage')) { pedidos.push(JSON.parse(op.body)); return json({ candidates: [{ content: { role: 'model', parts: gem.shift() || [{ text: '' }] } }] }); }
  if (url.endsWith('/messages')) { enviados.push(JSON.parse(op.body)); return json({ messages: [{ id: 'wamid.o' + enviados.length }] }); }
  throw new Error('url inesperada ' + url);
});
const ultimo = () => enviados[enviados.length - 1].text.body;
let rosa, cobra, cli;

test('preparar', () => {
  set('wa_modo', 'meta'); set('wa_activo', '1'); set('wa_phone_id', '1'); set('wa_token', 't'); set('wa_gemini_clave', 'g'); set('wa_ia', '1');
  const rol = (n, p) => Number(db.prepare('INSERT INTO roles (nombre, permisos) VALUES (?, ?)').run(n, JSON.stringify(p)).lastInsertRowid);
  rosa = Number(db.prepare("INSERT INTO usuarios (nombre, usuario, password_hash, rol_id, activo, telefono) VALUES ('Rosa Pérez', 'rosa', ?, ?, 1, '829-555-0101')").run(bcrypt.hashSync('x', 4), rol('Secretaria prueba', ['clientes.ver', 'pagos.registrar', 'pagos.ver'])).lastInsertRowid);
  cobra = Number(db.prepare("INSERT INTO usuarios (nombre, usuario, password_hash, rol_id, activo) VALUES ('Luis Técnico', 'luis', ?, ?, 1)").run(bcrypt.hashSync('x', 4), rol('Técnico prueba', ['tickets.atender'])).lastInsertRowid);
  const plan = db.prepare("INSERT INTO planes (nombre, bajada, subida, precio, perfil_pppoe) VALUES ('FO 20MB', '20M', '5M', 1000, 'fo20')").run().lastInsertRowid;
  cli = Number(db.prepare("INSERT INTO clientes (codigo, nombre, telefono, estado, plan_id) VALUES ('C0031', 'Francisco Tejeda', '809-111-2222', 'activo', ?)").run(plan).lastInsertRowid);
});

test('Rosa escribe desde su teléfono: se reconoce y la IA la atiende como compañera', async () => {
  gem.push([{ functionCall: { name: 'buscar_cliente', args: { texto: 'francisco tejeda' } } }],
    [{ functionCall: { name: 'preparar_pago', args: { codigo: 'C0031', monto: 2000, metodo: 'efectivo', detalle: 'enero y febrero 2027 adelantado' } } }]);
  await wa.entrante({ telefono: '18295550101', nombre: 'Rosa', id: 'r1', texto: 'agrégale pago adelantado de enero y febrero a francisco tejeda' });
  const ch = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18295550101'").get();
  assert.strictEqual(ch.tipo, 'equipo'); assert.strictEqual(ch.usuario_id, rosa);
  assert.match(pedidos[0].systemInstruction.parts[0].text, /Rosa Pérez \(usuario "rosa"\)/);
  const r = pedidos[1].contents.find((c) => c.parts.some((p) => p.functionResponse)).parts[0].functionResponse.response;
  assert.strictEqual(r.clientes[0].codigo, 'C0031'); assert.strictEqual(r.clientes[0].mensualidad, 1000);
  assert.match(ultimo(), /¿Registro RD\$ 2,000\.00 \(efectivo\) a Francisco Tejeda \(C0031\) por enero y febrero 2027 adelantado\? Contesta \*sí\* o \*no\*/);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM pagos').get().n, 0, 'todavía no se registró');
});

test('"sí": se registra a nombre de Rosa, queda como saldo a favor y no pasa por la IA', async () => {
  const antes = pedidos.length;
  await wa.entrante({ telefono: '18295550101', id: 'r2', texto: 'Sí' });
  assert.strictEqual(pedidos.length, antes, 'el sí lo decide el sistema');
  const p = db.prepare('SELECT * FROM pagos').get();
  assert.strictEqual(p.monto, 2000); assert.strictEqual(p.usuario_id, rosa); assert.match(p.nota, /pedido por Rosa Pérez/);
  assert.match(ultimo(), /✅ Registrado: RD\$ 2,000\.00 a Francisco Tejeda/);
  assert.match(ultimo(), /saldo a favor/);
  await wa.entrante({ telefono: '18295550101', id: 'r3', texto: 'si' });
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM pagos').get().n, 1, 'un segundo "sí" no registra otra vez');
});

test('"no" cancela', async () => {
  gem.push([{ functionCall: { name: 'preparar_pago', args: { codigo: 'C0031', monto: 1000, detalle: 'marzo' } } }]);
  await wa.entrante({ telefono: '18295550101', id: 'r4', texto: 'ponle marzo también' });
  await wa.entrante({ telefono: '18295550101', id: 'r5', texto: 'no, déjalo' });
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM pagos').get().n, 1);
  assert.match(ultimo(), /no lo registré/);
});

test('alguien del equipo sin permiso de pagos: no se le prepara nada', async () => {
  const ch = db.prepare('INSERT INTO wa_chats (telefono, nombre) VALUES (?, ?)').run('18095553333', 'Luis').lastInsertRowid;
  eq.marcar(ch, cobra);
  assert.strictEqual(db.prepare('SELECT telefono FROM usuarios WHERE id = ?').get(cobra).telefono, '18095553333', 'se le guarda el teléfono para reconocerlo');
  gem.push([{ functionCall: { name: 'preparar_pago', args: { codigo: 'C0031', monto: 1000, detalle: 'abril' } } }], [{ text: 'No tienes permiso para registrar pagos.' }]);
  await wa.entrante({ telefono: '18095553333', id: 'l1', texto: 'ponle abril a francisco' });
  assert.match(pedidos[pedidos.length - 2].systemInstruction.parts[0].text, /NO tiene permiso para registrar pagos/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM wa_por_confirmar WHERE estado = 'pendiente'").get().n, 0);
  assert.deepStrictEqual(eq.sinTelefono().map((u) => u.usuario).filter((x) => x !== 'admin'), []);
});

test('Pregúntale a la IA conoce a los usuarios y puede marcar un chat como del equipo', async () => {
  const ch = Number(db.prepare('INSERT INTO wa_chats (telefono, nombre) VALUES (?, ?)').run('18097770000', 'Ana nueva').lastInsertRowid);
  gem.push([{ functionCall: { name: 'marcar_contacto', args: { chat: ch, tipo: 'equipo', usuario: 'rosa' } } }]);
  const t = await wa.preguntar('ese chat es de rosa');
  assert.match(pedidos[pedidos.length - 1].systemInstruction.parts[0].text, /Rosa Pérez · rosa · 829-555-0101/);
  assert.match(t, /es Rosa Pérez \(usuario rosa\)/);
  assert.strictEqual(db.prepare('SELECT usuario_id FROM wa_chats WHERE id = ?').get(ch).usuario_id, rosa);
});
