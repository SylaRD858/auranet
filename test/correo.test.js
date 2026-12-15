// Correos: factura, recibo, recordatorio/vencida sin repetir, avisos al personal y envío de la cola
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'correo-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db'); process.env.CORREO_PRUEBA = '1';
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/antenas'); const fac = require('../src/facturacion'); const tk = require('../src/tickets'); const sv = require('../src/servicios');
const correo = require('../src/correo'); require('../src/portal');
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

test('plantilla editada: el correo y el mensaje de acceso usan el texto nuevo con las variables', () => {
  correo.guardarPlantilla('recordatorio', { asunto: 'Ojo {nombre}: vence el {vence}', titulo: 'Recordatorio', texto: 'Debes {monto} de la factura {numero}.', formas: '1', boton: '1' });
  const id = Number(db.prepare("INSERT INTO clientes (codigo, nombre, email, telefono, estado) VALUES ('C0009', 'Luis Gómez', 'luis@correo.com', '8095550009', 'activo')").run().lastInsertRowid);
  db.prepare("INSERT INTO facturas (numero, cliente_id, periodo, descripcion, monto, emision, vence) VALUES ('F-9', ?, '2026-12', 'Internet', 1200, date('now'), date('now','+2 day'))").run(id);
  correo.revisarAvisos();
  const m = db.prepare("SELECT * FROM correos WHERE tipo = 'recordatorio' ORDER BY id DESC LIMIT 1").get();
  assert.match(m.asunto, /^Ojo Luis: vence el \d\d\/\d\d\/\d{4}$/);
  assert.match(m.html, /Debes RD\$ 1,200\.00 de la factura F-9\./);
  correo.guardarPlantilla('acceso', { asunto: 'x', titulo: 'Saludos {nombre}', texto: 'Tu PIN es {pin}. Entra en {portal}', boton: '1' });
  db.prepare("UPDATE clientes SET portal_pin = '123456' WHERE id = ?").run(id);
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
  assert.strictEqual(require('../src/portal').mensajeAcceso(c, {}, 'https://isp.test/portal'), 'Saludos Luis, Tu PIN es 123456. Entra en https://isp.test/portal');
  correo.restaurarPlantilla('acceso');
  assert.match(correo.textoAcceso(c, 'u'), /PIN: 123456/);
  assert.match(correo.vistaPrevia('factura').html, /María/);
});

test('PDF: la factura y el recibo se arman y van adjuntos al correo', async () => {
  const pdf = require('../src/pdf');
  const f = db.prepare('SELECT * FROM facturas ORDER BY id LIMIT 1').get();
  const b = await pdf.facturaPdf(f.id);
  assert.strictEqual(b.slice(0, 4).toString(), '%PDF');
  const p = db.prepare('SELECT * FROM pagos ORDER BY id LIMIT 1').get();
  assert.strictEqual((await pdf.reciboPdf(p.id)).slice(0, 4).toString(), '%PDF');
  set('correo_personal', '1');
  const id = Number(db.prepare("INSERT INTO correos (para, asunto, html, tipo, ref, adjunto) VALUES ('a@b.com', 'x', 'x', 'prueba-pdf', '1', ?)").run(JSON.stringify({ tipo: 'factura', id: f.id })).lastInsertRowid);
  const nodemailer = require('nodemailer'), orig = nodemailer.createTransport; let enviado = null;
  nodemailer.createTransport = () => ({ sendMail: async (m) => { enviado = m; return {}; } });
  await correo.enviarPendientes(50);
  nodemailer.createTransport = orig;
  assert.ok(enviado && enviado.attachments && enviado.attachments.length === 1, 'adjunto');
  assert.match(enviado.attachments[0].filename, /^Factura-\d+\.pdf$/);
  assert.strictEqual(db.prepare('SELECT estado FROM correos WHERE id = ?').get(id).estado, 'enviado');
});
