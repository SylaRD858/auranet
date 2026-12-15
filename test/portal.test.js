// Portal del cliente: PIN, acceso por teléfono, pagos reportados y averías
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/antenas'); require('../src/facturacion'); require('../src/tickets'); require('../src/servicios');
const po = require('../src/portal');

const nuevo = (codigo, tel) => Number(db.prepare("INSERT INTO clientes (codigo, nombre, telefono, estado, pagado_hasta) VALUES (?, ?, ?, 'activo', date('now'))").run(codigo, 'Cliente ' + codigo, tel).lastInsertRowid);

test('PIN de 6 números y se entra con el teléfono o el código', () => {
  const a = nuevo('C0001', '(809) 555-1234'), b = nuevo('C0002', '8095551234');
  const pa = po.nuevoPin(a), pb = po.nuevoPin(b);
  assert.match(pa, /^\d{6}$/);
  assert.strictEqual(po.buscarAcceso(db, '809-555-1234', pa).id, a, 'mismo teléfono: entra el del PIN');
  assert.strictEqual(po.buscarAcceso(db, '18095551234', pb).id, b);
  assert.strictEqual(po.buscarAcceso(db, 'c0001', pa).id, a, 'por código');
  assert.strictEqual(po.buscarAcceso(db, '8095551234', '000000' === pa ? '111111' : '000000'), null);
});

test('el lote de PIN no pisa la contraseña que el cliente puso', () => {
  const c = nuevo('C0003', '8295550000'), d = nuevo('C0004', '8295550001');
  po.contrasenaPropia(c, 'mi-clave-propia');
  const n = po.pinsFaltantes();
  assert.ok(n >= 1);
  assert.strictEqual(db.prepare('SELECT portal_pin FROM clientes WHERE id = ?').get(c).portal_pin, null);
  assert.ok(po.buscarAcceso(db, '8295550000', 'mi-clave-propia'));
  assert.match(db.prepare('SELECT portal_pin FROM clientes WHERE id = ?').get(d).portal_pin, /^\d{6}$/);
});

test('pago reportado: queda por confirmar y al confirmarlo se registra una sola vez', async () => {
  const id = nuevo('C0005', '8495550000'), c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
  assert.throws(() => po.reportarPago(c, { monto: '1000' }), /foto|número/);
  const r = po.reportarPago(c, { monto: '1,000', referencia: 'ABC123', foto: 'data:image/jpeg;base64,' + Buffer.from('x').toString('base64') });
  assert.ok(fs.existsSync(po.fotoDe(r)));
  assert.strictEqual(po.reportados().length, 1);
  const res = await po.confirmar(r, {}, null);
  assert.ok(res.pago_id);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM pagos WHERE cliente_id = ?').get(id).n, 1);
  await assert.rejects(() => po.confirmar(r, {}, null), /ya fue confirmado/);
});

test('avería desde el portal crea un ticket y no deja abrir otra igual', () => {
  const id = nuevo('C0006', '8095559999'), c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
  const tk = po.reportarAveria(c, { categoria: 'sin_internet', descripcion: 'desde ayer' });
  assert.match(tk.numero, /^T-/);
  assert.throws(() => po.reportarAveria(c, { categoria: 'lento' }), /Ya tienes una avería/);
  assert.strictEqual(po.misAverias(id).length, 1);
});
