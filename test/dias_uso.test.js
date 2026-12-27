// Días de uso: la primera factura del cliente nuevo se rebaja por los días que no tuvo servicio
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'du-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
const fac = require('../src/facturacion');
require('../src/instalaciones');

const plan = Number(db.prepare("INSERT INTO planes (nombre, bajada, subida, precio, perfil_pppoe) VALUES ('Básico', '5M', '2M', 1550, 'basico')").run().lastInsertRowid);
const nuevo = (cod, creado) => Number(db.prepare("INSERT INTO clientes (codigo, nombre, plan_id, estado, creado) VALUES (?, 'X', ?, 'activo', ?)").run(cod, plan, creado).lastInsertRowid);
const lineas = (f) => db.prepare('SELECT * FROM factura_lineas WHERE factura_id = ? ORDER BY orden').all(f.id);

test('apagado: el mes completo', () => {
  db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('fac_dias_uso', '0')").run();
  const id = nuevo('C0001', '2027-01-12 10:00:00');
  const f = fac.facturarCliente(db.prepare('SELECT * FROM clientes WHERE id = ?').get(id), '2027-01-12');
  assert.strictEqual(f.monto, 1550);
});

test('encendido: instalado el 12 de enero paga 20 de 31 días', () => {
  db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('fac_dias_uso', '1')").run();
  const id = nuevo('C0002', '2027-01-12 10:00:00');
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
  const f = fac.facturarCliente(c, '2027-01-12');
  assert.strictEqual(f.periodo, '2027-01');
  const d = lineas(f).find((l) => l.tipo === 'dias');
  assert.ok(d, 'tiene la línea de días sin uso');
  assert.strictEqual(d.monto, -550); // 1550 / 31 = 50 por día × 11 días
  assert.strictEqual(f.monto, 1000);
  assert.match(d.concepto, /usa 20 de 31 días/);
  // la siguiente ya es completa
  const f2 = fac.facturarCliente(c, '2027-01-26');
  assert.strictEqual(f2.monto, 1550);
});

test('usa la fecha de la instalación y no rebaja si se instaló antes del mes', () => {
  const id = nuevo('C0003', '2027-01-02 10:00:00');
  db.prepare("INSERT INTO instalaciones (nombre, estado, cliente_id, instalada) VALUES ('X', 'instalada', ?, '2027-01-08 09:00:00')").run(id);
  const f = fac.facturarCliente(db.prepare('SELECT * FROM clientes WHERE id = ?').get(id), '2027-01-08');
  assert.strictEqual(f.monto, 1550); // se instaló el 8: hasta el día 10 paga entero
  db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('fac_dias_uso_desde', '5')").run();
  db.exec("DELETE FROM factura_lineas WHERE factura_id = " + f.id + "; DELETE FROM facturas WHERE id = " + f.id);
  const g = fac.facturarCliente(db.prepare('SELECT * FROM clientes WHERE id = ?').get(id), '2027-01-08');
  assert.strictEqual(g.monto, 1550 - 350); // con el límite en 5, el 8 sí rebaja 7 días × 50
  db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('fac_dias_uso_desde', '10')").run();
  const id2 = nuevo('C0004', '2026-12-28 10:00:00'); // ciclo de febrero: se instaló antes del 1
  const f3 = fac.facturarCliente(db.prepare('SELECT * FROM clientes WHERE id = ?').get(id2), '2027-01-26');
  assert.strictEqual(f3.monto, 1550);
});
