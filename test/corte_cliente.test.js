// Suspensión por cliente: con otra cantidad de facturas o sin suspender (sigue facturando)
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
const fac = require('../src/facturacion');

test('no suspender y suspender con 2 facturas', () => {
  const plan = Number(db.prepare("INSERT INTO planes (nombre, bajada, subida, precio, perfil_pppoe) VALUES ('P', '5M', '2M', 1000, 'p')").run().lastInsertRowid);
  const id = Number(db.prepare("INSERT INTO clientes (codigo, nombre, plan_id, estado, creado) VALUES ('C0001', 'X', ?, 'activo', '2026-01-01')").run(plan).lastInsertRowid);
  const fact = (p, vence) => db.prepare("INSERT INTO facturas (cliente_id, numero, periodo, descripcion, monto, pagado, estado, emision, vence) VALUES (?, ?, ?, 'Internet', 1000, 0, 'pendiente', ?, ?)").run(id, 'F' + p, p, vence, vence);
  fact('2026-11', '2026-11-06');
  const c = () => db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
  assert.ok(fac.paraCorte('2026-12-20').some((x) => x.id === id), 'con 1 factura (su zona) se suspende');
  db.prepare('UPDATE clientes SET corte_facturas = 0 WHERE id = ?').run(id);
  assert.ok(!fac.paraCorte('2026-12-20').some((x) => x.id === id), 'no suspender');
  assert.strictEqual(fac.cumpleCorte(c(), '2026-12-20'), false);
  db.prepare('UPDATE clientes SET corte_facturas = 2 WHERE id = ?').run(id);
  assert.ok(!fac.paraCorte('2026-12-20').some((x) => x.id === id), 'con 1 todavía no');
  fact('2026-12', '2026-12-06');
  assert.ok(fac.paraCorte('2026-12-20').some((x) => x.id === id), 'con 2 sí');
});
