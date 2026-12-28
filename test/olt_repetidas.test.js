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

test('la OLT les cambia el número a las ONU: cada cliente sigue con su MAC', () => {
  const oltId = Number(db.prepare("INSERT INTO olts (nombre, ip) VALUES ('OLT 2', '10.0.0.3')").run().lastInsertRowid);
  const mimi = Number(db.prepare("INSERT INTO clientes (codigo, nombre, estado) VALUES ('C0101', 'Mimi', 'activo')").run().lastInsertRowid);
  const will = Number(db.prepare("INSERT INTO clientes (codigo, nombre, estado) VALUES ('C0102', 'Willis', 'activo')").run().lastInsertRowid);
  const A = '00:11:41:F1:09:4A', B = '00:11:41:F0:D1:9A', C = '00:11:41:F1:38:2A';
  const onu = (pon, n, mac, rx) => ({ pon, onu: n, mac, nombre: '', estado: 'en_linea', rx, distancia: null });
  olt.guardar(oltId, { web: true, sistema: {}, onus: [onu(1, 5, A, -17), onu(1, 3, B, -18), onu(1, 6, C, -19)] });
  const fila = (mac) => db.prepare('SELECT * FROM onus WHERE olt_id = ? AND mac = ?').get(oltId, mac);
  db.prepare('UPDATE onus SET cliente_id = ? WHERE id = ?').run(mimi, fila(A).id);
  db.prepare('UPDATE onus SET cliente_id = ? WHERE id = ?').run(will, fila(B).id);
  // La OLT las vuelve a numerar (se reiniciaron): A pasa al 3, B al 6 y C al 5
  olt.guardar(oltId, { web: true, sistema: {}, onus: [onu(1, 3, A, -17.2), onu(1, 6, B, -18.1), onu(1, 5, C, -19.1)] });
  assert.strictEqual(fila(A).cliente_id, mimi); assert.strictEqual(fila(A).onu, 3); assert.strictEqual(fila(A).rx, -17.2);
  assert.strictEqual(fila(B).cliente_id, will); assert.strictEqual(fila(B).onu, 6);
  assert.strictEqual(fila(C).cliente_id, null); assert.strictEqual(fila(C).onu, 5);
  // Una ONU nueva (otra MAC) en un puesto que era de otra: no se queda con el cliente de la vieja
  olt.guardar(oltId, { web: true, sistema: {}, onus: [onu(1, 3, 'E4:2D:7B:00:00:01', -20), onu(1, 6, B, -18), onu(1, 5, C, -19)] });
  olt.guardar(oltId, { web: true, sistema: {}, onus: [onu(1, 3, 'E4:2D:7B:00:00:01', -20), onu(1, 6, B, -18), onu(1, 5, C, -19)] });
  assert.strictEqual(fila('E4:2D:7B:00:00:01').cliente_id, null);
  assert.strictEqual(fila(A).cliente_id, mimi); assert.strictEqual(fila(A).estado, 'no_registrada');
});

test('ONU cruzadas de antes: se corrigen por la MAC guardada del cliente', () => {
  const oltId = Number(db.prepare("INSERT INTO olts (nombre, ip) VALUES ('OLT 3', '10.0.0.4')").run().lastInsertRowid);
  const A = '00:11:41:AA:00:01', B = '00:11:41:AA:00:02';
  const ca = Number(db.prepare("INSERT INTO clientes (codigo, nombre, estado, equipo_tipo, mac) VALUES ('C0201', 'Uno', 'activo', 'onu', ?)").run(A).lastInsertRowid);
  const cb = Number(db.prepare("INSERT INTO clientes (codigo, nombre, estado, equipo_tipo, mac) VALUES ('C0202', 'Dos', 'activo', 'onu', ?)").run(B).lastInsertRowid);
  olt.guardar(oltId, { web: true, sistema: {}, onus: [{ pon: 2, onu: 1, mac: A, nombre: '', estado: 'en_linea', rx: -17, distancia: null }, { pon: 2, onu: 2, mac: B, nombre: '', estado: 'en_linea', rx: -18, distancia: null }] });
  const fila = (mac) => db.prepare('SELECT * FROM onus WHERE mac = ?').get(mac);
  // Cruzadas: Uno quedó en la de B y Dos en la de A
  db.prepare('UPDATE onus SET cliente_id = ? WHERE id = ?').run(cb, fila(A).id);
  db.prepare('UPDATE onus SET cliente_id = ? WHERE id = ?').run(ca, fila(B).id);
  const l = olt.revisarVinculos().filter((p) => [ca, cb].includes(p.cliente_id));
  assert.strictEqual(l.length, 2);
  olt.corregirVinculos();
  assert.strictEqual(fila(A).cliente_id, ca); assert.strictEqual(fila(B).cliente_id, cb);
  assert.strictEqual(olt.revisarVinculos().filter((p) => [ca, cb].includes(p.cliente_id)).length, 0);
});

test('ONU sin servicio: por su MAC se sabe si es la principal o una conexión adicional', () => {
  const oltId = Number(db.prepare("INSERT INTO olts (nombre, ip) VALUES ('OLT 4', '10.0.0.5')").run().lastInsertRowid);
  const P = 'E4:2D:7B:A9:D5:3F', S = '00:11:41:F0:D1:9A';
  const cli = Number(db.prepare("INSERT INTO clientes (codigo, nombre, estado, equipo_tipo, mac) VALUES ('C0301', 'Joan', 'activo', 'onu', ?)").run(P).lastInsertRowid);
  let cx = null; try { cx = Number(db.prepare("INSERT INTO cliente_conexiones (cliente_id, numero, nombre, equipo_tipo, mac, estado) VALUES (?, 2, 'Casa 2', 'onu', ?, 'activa')").run(cli, S).lastInsertRowid); } catch { /* sin tabla en esta prueba */ }
  olt.guardar(oltId, { web: true, sistema: {}, onus: [{ pon: 1, onu: 1, mac: P, nombre: '', estado: 'en_linea', rx: -18, distancia: null }, { pon: 1, onu: 5, mac: S, nombre: '', estado: 'en_linea', rx: -17, distancia: null }] });
  db.prepare('UPDATE onus SET cliente_id = ?, conexion_id = NULL WHERE olt_id = ?').run(cli, oltId);
  olt.servicioPorMac();
  assert.strictEqual(db.prepare('SELECT conexion_id FROM onus WHERE mac = ?').get(P).conexion_id, 0);
  if (cx) assert.strictEqual(db.prepare('SELECT conexion_id FROM onus WHERE mac = ?').get(S).conexion_id, cx);
});
