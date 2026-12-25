// Parte fiscal: NCF, 606/607/608 y nómina de ley
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
const fac = require('../src/facturacion'); require('../src/inventario');
const fisc = require('../src/fiscal'), nl = require('../src/nomina_legal');
const set = (k, v) => db.prepare('INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').run(k, v);

test('NCF: B01 al que tiene RNC, B02 al que no; impuestos incluidos; 607 y 608', () => {
  set('fiscal_activo', '1'); set('fiscal_rnc', '130000001');
  fisc.agregarSecuencia({ tipo: 'B01', desde: '1', hasta: '10', vence: '2099-12-31' });
  fisc.agregarSecuencia({ tipo: 'B02', desde: '1', hasta: '10', vence: '2099-12-31' });
  const plan = Number(db.prepare("INSERT INTO planes (nombre, bajada, subida, precio, perfil_pppoe) VALUES ('P', '5M', '2M', 1180, 'p')").run().lastInsertRowid);
  db.prepare("INSERT INTO clientes (codigo, nombre, cedula, plan_id, estado) VALUES ('C1', 'Empresa SRL', '131-00000-2', ?, 'activo')").run(plan);
  db.prepare("INSERT INTO clientes (codigo, nombre, cedula, plan_id, estado) VALUES ('C2', 'Ana', '', ?, 'activo')").run(plan);
  const n = fac.generarAutomatico('2026-12-25');
  assert.strictEqual(n.length, 2);
  const f = db.prepare('SELECT f.*, c.codigo FROM facturas f JOIN clientes c ON c.id = f.cliente_id ORDER BY c.codigo').all();
  assert.strictEqual(f[0].ncf, 'B0100000001'); assert.strictEqual(f[1].ncf, 'B0200000001');
  assert.strictEqual(f[0].f_base, 1000); assert.strictEqual(f[0].f_itbis, 180);
  const t607 = fisc.txt607('2026-12').split('\r\n');
  assert.strictEqual(t607[0], '607|130000001|202612|2');
  const l = t607.find((x) => x.includes('B0100000001')).split('|');
  assert.strictEqual(l.length, 23); assert.strictEqual(l[0], '131000002'); assert.strictEqual(l[1], '1'); assert.strictEqual(l[7], '1000.00'); assert.strictEqual(l[8], '180.00');
  assert.strictEqual(l[19], '1180.00'); // sin cobrar: a crédito
  fac.anularFactura(f[1].id);
  assert.strictEqual(fisc.txt608('2026-12'), '608|130000001|202612|1\r\nB0200000001|20261225|04');
  assert.strictEqual(fisc.ventas('2026-12').length, 1);
});

test('606: compras con NCF del proveedor; sin RNC no van', () => {
  db.prepare("INSERT INTO inv_compras (tipo, fecha, total, itbis, subtotal, rnc, ncf, categoria) VALUES ('compra', '2026-12-10', 1180, 180, 1000, '101000001', 'B0100000099', 'materiales')").run();
  db.prepare("INSERT INTO inv_compras (tipo, fecha, total, itbis, ncf, categoria) VALUES ('gasto', '2026-12-11', 500, 0, 'B0200000005', 'comida')").run();
  const t = fisc.txt606('2026-12').split('\r\n');
  assert.strictEqual(t[0], '606|130000001|202612|1');
  const l = t[1].split('|');
  assert.strictEqual(l.length, 23); assert.strictEqual(l[0], '101000001'); assert.strictEqual(l[2], '09'); assert.strictEqual(l[8], '1000.00'); assert.strictEqual(l[10], '180.00'); assert.strictEqual(l[22], '01');
  const r = fisc.resumen('2026-12');
  assert.strictEqual(r.it1.itbisCobrado, 180); assert.strictEqual(r.it1.itbisPagado, 180); assert.strictEqual(r.it1.aPagar, 0);
});

test('Nómina de ley: TSS e ISR 2026', () => {
  const c = nl.calcular(50000, '2026-12');
  assert.strictEqual(c.afp, 1435); assert.strictEqual(c.sfs, 1520); assert.strictEqual(c.isr, 1854); assert.strictEqual(c.neto, 45191);
  assert.strictEqual(nl.calcular(30000, '2026-12').isr, 0);
  // tope del SFS: 10 salarios mínimos
  assert.strictEqual(nl.calcular(300000, '2026-12').sfs, Math.round(232230 * 3.04) / 100);
});

test('Pago al equipo con descuentos de ley', () => {
  require('../src/tickets'); const nom = require('../src/nomina');
  set('nomina_legal', '1');
  const rol = Number(db.prepare("INSERT INTO roles (nombre, permisos, sistema) VALUES ('T', '[]', 0)").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO usuarios (nombre, usuario, password_hash, rol_id, activo) VALUES ('Tec', 'tec', 'x', ?, 1)").run(rol).lastInsertRowid);
  nom.guardarEsquema(u, { sueldo: '50000' });
  const p = nom.pagar(u, '2026-12', { metodo: 'efectivo' }, 'prueba');
  assert.strictEqual(p.total, 45191);
  assert.ok(p.descuentos.some((d) => d.legal === 'isr'));
  nom.guardarEsquema(u, { sueldo: '50000', legal_marca: '1' }); // sin marcar: se le quitan
  assert.strictEqual(nom.esquema(u).legal, 0);
});
