// Hora de generar las facturas automáticas
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
const fac = require('../src/facturacion');

test('el día de facturación espera la hora; el día siguiente factura igual', () => {
  const plan = Number(db.prepare("INSERT INTO planes (nombre, bajada, subida, precio, perfil_pppoe) VALUES ('Básico', '5M', '2M', 900, 'basico')").run().lastInsertRowid);
  db.prepare("INSERT INTO clientes (codigo, nombre, plan_id, estado) VALUES ('C0001', 'Ana', ?, 'activo')").run(plan);
  assert.strictEqual(fac.generarAutomatico('2026-12-24', 7, 23).length, 1); // ciclo de noviembre, aún sin factura
  assert.strictEqual(fac.generarAutomatico('2026-12-25', 7, 3).length, 0);  // el día, pero son las 3
  assert.strictEqual(fac.generarAutomatico('2026-12-25', 7, 7).length, 1);  // ya son las 7
  assert.strictEqual(fac.generarAutomatico('2026-12-25', 7, 9).length, 0);  // no repite
  db.exec("DELETE FROM factura_lineas WHERE factura_id IN (SELECT id FROM facturas WHERE emision = '2026-12-25'); DELETE FROM facturas WHERE emision = '2026-12-25'");
  assert.strictEqual(fac.generarAutomatico('2026-12-26', 7, 1).length, 1);  // se pasó el día: sale igual
});
