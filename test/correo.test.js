// Correos: factura, recibo, recordatorio/vencida sin repetir, avisos al personal y envío de la cola
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'correo-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db'); process.env.CORREO_PRUEBA = '1';
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/antenas'); const fac = require('../src/facturacion'); const tk = require('../src/tickets'); const sv = require('../src/servicios');
const correo = require('../src/correo');
const set = (k, v) => db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run(k, v);
const cola = (tipo) => db.prepare('SELECT * FROM correos WHERE tipo IS ? ORDER BY id').all(tipo);

test('sin configurar no se encola nada', () => {
  assert.strictEqual(correo.encolar({ para: 'a@b.com', asunto: 'x', html: 'x' }), null);
});

test('factura, recibo y avisos llegan a la cola y se envían', async () => {
  set('correo_activo', '1'); set('correo_usuario', 'isp@gmail.com'); set('correo_clave', 'abcdabcdabcdabcd');
  const plan = Number(db.prepare("INSERT INTO planes (nombre, bajada, subida, precio, perfil_pppoe) VALUES ('Básico', '5M', '2M', 900, 'basico')").run().lastInsertRowid);
  const id = Number(db.prepare("INSERT INTO clientes (codigo, nombre, email, plan_id, estado) VALUES ('C0001', 'Ana Pérez', 'ana@correo.com', ?, 'activo')").run(plan).lastInsertRowid);
  const f = fac.facturarCliente(db.prepare('SELECT * FROM clientes WHERE id = ?').get(id));
  assert.ok(f, 'se facturó');
  assert.strictEqual(cola('factura').length, 1);
  assert.match(cola('factura')[0].html, /Ana/);
  // vence pronto: recordatorio una sola vez aunque se revise varias veces
  db.prepare("UPDATE facturas SET vence = date('now', '+2 day') WHERE id = ?").run(f.id);
  correo.revisarAvisos(); correo.revisarAvisos();
  assert.strictEqual(cola('recordatorio').length, 1);
  db.prepare("UPDATE facturas SET vence = date('now', '-1 day') WHERE id = ?").run(f.id);
  correo.revisarAvisos();
  assert.strictEqual(cola('vencida').length, 1);
  await sv.registrarPago(id, { monto: f.monto, metodo: 'efectivo' }, null);
  assert.strictEqual(cola('recibo').length, 1);
  const n = await correo.enviarPendientes(50);
  assert.ok(n >= 4, 'enviados ' + n);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM correos WHERE estado != 'enviado'").get().n, 0);
});

test('los avisos al personal van a quien tiene correo; apagados no salen', () => {
  const rol = db.prepare('SELECT id FROM roles WHERE sistema = 1').get().id;
  const u = Number(db.prepare("INSERT INTO usuarios (nombre, usuario, password_hash, rol_id, email) VALUES ('Jefe', 'jefe', 'x', ?, 'jefe@isp.com')").run(rol).lastInsertRowid);
  db.prepare("INSERT INTO usuarios (nombre, usuario, password_hash, rol_id) VALUES ('Sin correo', 'otro', 'x', ?)").run(rol);
  const antes = db.prepare('SELECT COUNT(*) n FROM correos').get().n;
  tk.avisar([u], { titulo: '💵 Pago reportado', texto: 'C0001 reportó un pago', url: '/pagos/reportados' });
  const ult = db.prepare('SELECT * FROM correos ORDER BY id DESC LIMIT 1').get();
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM correos').get().n, antes + 1);
  assert.strictEqual(ult.para, 'jefe@isp.com'); assert.strictEqual(ult.asunto, 'Pago reportado');
  set('correo_personal', '0');
  tk.avisar([u], { titulo: 'Otro', texto: 'x' });
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM correos').get().n, antes + 1);
});
