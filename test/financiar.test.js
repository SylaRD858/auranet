// Tabla de recargos al financiar
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fin-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
require('../src/db');
const fac = require('../src/facturacion');

test('la tabla por defecto da el recargo según los pagos', () => {
  const t = fac.tablaRecargos('');
  assert.deepStrictEqual([1, 2, 3, 4, 6, 7, 9, 10, 12].map((n) => fac.recargoSugerido(n, t)), [0, 5, 5, 10, 10, 15, 15, 20, 20]);
  assert.strictEqual(fac.recargoSugerido(13, t), null); // fuera de la tabla: lo aprueba el supervisor
});
test('se entiende escrita a mano', () => {
  const t = fac.tablaRecargos('1:0; 2 a 4: 8 %; 5-6:12');
  assert.deepStrictEqual([1, 3, 6, 7].map((n) => fac.recargoSugerido(n, t)), [0, 8, 12, null]);
  assert.strictEqual(fac.tablaRecargos('cualquier cosa').length, 0);
});

test('Descuento mayor que la factura: sale pagada en cero y el resto queda para la próxima', () => {
  const { db } = require('../src/db'); const fac = require('../src/facturacion');
  const plan = Number(db.prepare("INSERT INTO planes (nombre, bajada, subida, precio, perfil_pppoe) VALUES ('FO 60', '70M', '10M', 2000, 'fo60')").run().lastInsertRowid);
  const c = Number(db.prepare("INSERT INTO clientes (codigo, nombre, plan_id, estado, saldo_favor) VALUES ('CM', 'Carlos', ?, 'activo', 2000)").run(plan).lastInsertRowid);
  db.prepare("INSERT INTO cargos (cliente_id, concepto, monto, tipo) VALUES (?, 'Descuento por averías', -3000, 'una_vez')").run(c);
  const f1 = fac.facturarCliente(db.prepare('SELECT * FROM clientes WHERE id = ?').get(c), '2026-12-25');
  assert.ok(f1, 'debe salir la factura');
  const r1 = db.prepare('SELECT * FROM facturas WHERE id = ?').get(f1.id);
  assert.strictEqual(r1.monto, 0); assert.strictEqual(r1.estado, 'pagada');
  const k = db.prepare('SELECT * FROM cargos WHERE cliente_id = ?').get(c);
  assert.strictEqual(k.monto, -1000); assert.strictEqual(k.activo, 1);
  assert.strictEqual(db.prepare('SELECT saldo_favor FROM clientes WHERE id = ?').get(c).saldo_favor, 2000); // el saldo no se toca
  // Próximo mes: 2000 − 1000 de descuento = 1000, y el saldo a favor lo paga
  const f2 = fac.facturarCliente(db.prepare('SELECT * FROM clientes WHERE id = ?').get(c), '2027-01-25');
  const r2 = db.prepare('SELECT * FROM facturas WHERE id = ?').get(f2.id);
  assert.strictEqual(r2.monto, 1000); assert.strictEqual(r2.estado, 'pagada');
  assert.strictEqual(db.prepare('SELECT activo FROM cargos WHERE id = ?').get(k.id).activo, 0);
  assert.strictEqual(db.prepare('SELECT saldo_favor FROM clientes WHERE id = ?').get(c).saldo_favor, 1000);
});
