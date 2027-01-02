const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-')); process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'); const assert = require('node:assert');
const { db } = require('../src/db');
require('../src/antenas'); require('../src/facturacion'); require('../src/tickets'); require('../src/servicios');
const po = require('../src/portal');
test('no duplica', () => {
  const c = db.prepare("INSERT INTO clientes (codigo, nombre) VALUES ('C9','X') RETURNING *").get();
  const foto = 'data:image/jpeg;base64,' + Buffer.from('foto-uno').toString('base64');
  const a = po.reportarPago(c, { monto: 1002, foto }); const b = po.reportarPago(c, { monto: '1,002', foto });
  assert.strictEqual(a, b);
  const d = po.reportarPago(c, { monto: 500, foto: 'data:image/jpeg;base64,' + Buffer.from('otra').toString('base64') });
  assert.notStrictEqual(d, a);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM pagos_reportados').get().n, 2);
});
