// La OLT guarda la misma ONU en cada PON donde se conectó: la vieja (caída) se quita sola y su cliente pasa a la que está en línea
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oltrep-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
const olt = require('../src/olt');

test('misma MAC en dos PON: la caída se quita y el cliente pasa a la que está en línea', () => {
  const oltId = Number(db.prepare("INSERT INTO olts (nombre, ip) VALUES ('OLT prueba', '10.0.0.2')").run().lastInsertRowid);
  const cli = Number(db.prepare("INSERT INTO clientes (codigo, nombre, estado) VALUES ('C0001', 'Ana', 'activo')").run().lastInsertRowid);
  const mac = 'E4:2D:7B:E5:8E:BF';
  // Se configuró en el PON 3 (en la casa) y se le puso a Ana
  olt.guardar(oltId, { web: true, sistema: {}, onus: [{ pon: 3, onu: 4, mac, nombre: '', estado: 'en_linea', rx: -18, distancia: null }] });
  const vieja = db.prepare('SELECT * FROM onus WHERE pon = 3').get();
  db.prepare('UPDATE onus SET cliente_id = ?, conexion_id = 0 WHERE id = ?').run(cli, vieja.id);
  // Ahora la OLT la ve en línea en el PON 1 y todavía la recuerda (caída) en el PON 3
  const lect = { web: true, sistema: {}, onus: [{ pon: 1, onu: 7, mac, nombre: '', estado: 'en_linea', rx: -19, distancia: null }, { pon: 3, onu: 4, mac, nombre: '', estado: 'caida', rx: null, distancia: null }] };
  olt.guardar(oltId, lect); olt.guardar(oltId, lect);
  const v3 = db.prepare('SELECT * FROM onus WHERE pon = 3').get(), v1 = db.prepare('SELECT * FROM onus WHERE pon = 1').get();
  assert.strictEqual(v3.estado, 'eliminada'); assert.strictEqual(v3.cliente_id, null);
  assert.strictEqual(v1.cliente_id, cli); assert.strictEqual(v1.conexion_id, 0);
  // Sigue oculta en las próximas lecturas mientras siga caída
  olt.guardar(oltId, lect);
  assert.strictEqual(db.prepare('SELECT estado FROM onus WHERE pon = 3').get().estado, 'eliminada');
});

test('quitar a mano una ONU caída; una en línea no se puede quitar', () => {
  const oltId = db.prepare('SELECT id FROM olts').get().id;
  olt.guardar(oltId, { web: true, sistema: {}, onus: [{ pon: 1, onu: 7, mac: 'E4:2D:7B:E5:8E:BF', nombre: '', estado: 'en_linea', rx: -19, distancia: null }, { pon: 2, onu: 1, mac: 'AA:BB:CC:DD:EE:01', nombre: '', estado: 'caida', rx: null, distancia: null }] });
  const c = db.prepare('SELECT * FROM onus WHERE pon = 2').get();
  olt.eliminar(c.id);
  assert.strictEqual(db.prepare('SELECT estado FROM onus WHERE id = ?').get(c.id).estado, 'eliminada');
  assert.throws(() => olt.eliminar(db.prepare('SELECT id FROM onus WHERE pon = 1').get().id), /en línea/);
  // Si vuelve a estar en línea, reaparece
  olt.guardar(oltId, { web: true, sistema: {}, onus: [{ pon: 2, onu: 1, mac: 'AA:BB:CC:DD:EE:01', nombre: '', estado: 'en_linea', rx: -20, distancia: null }] });
  assert.strictEqual(db.prepare('SELECT estado FROM onus WHERE id = ?').get(c.id).estado, 'en_linea');
});

test('ONU dada de baja en el inventario: sale de la lista de la OLT', () => {
  const inv = require('../src/inventario');
  const oltId = db.prepare('SELECT id FROM olts').get().id;
  olt.guardar(oltId, { web: true, sistema: {}, onus: [{ pon: 1, onu: 7, mac: 'E4:2D:7B:E5:8E:BF', nombre: '', estado: 'en_linea', rx: -19, distancia: null }, { pon: 2, onu: 1, mac: 'AA:BB:CC:DD:EE:01', nombre: '', estado: 'en_linea', rx: -20, distancia: null }, { pon: 4, onu: 2, mac: '11:22:33:44:55:66', nombre: '', estado: 'caida', rx: null, distancia: null }] });
  const id = Number(db.prepare("INSERT INTO inv_equipos (tipo, mac, estado) VALUES ('onu', '11:22:33:44:55:66', 'revision')").run().lastInsertRowid);
  inv.accionEquipo(id, 'baja', {}, 'prueba');
  assert.strictEqual(db.prepare('SELECT estado FROM onus WHERE pon = 4').get().estado, 'eliminada');
});
