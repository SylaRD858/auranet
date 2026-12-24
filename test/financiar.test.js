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
