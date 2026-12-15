// Central de fibra: varias OLT del sistema, ODF y cables que salen
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'central-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/olt');
const fib = require('../src/fibra');

const P0 = [19.0, -70.0], P1 = [19.0, -69.9905];
const oltA = Number(db.prepare("INSERT INTO olts (nombre, ip) VALUES ('Hioso A', '10.0.0.2')").run().lastInsertRowid);
const oltB = Number(db.prepare("INSERT INTO olts (nombre, ip) VALUES ('Hioso B', '10.0.0.3')").run().lastInsertRowid);

test('la OLT de antes se lee como una central con esa OLT (slot 0) y sus fusiones siguen', () => {
  const v = fib.guardarElemento(null, { tipo: 'olt', nombre: 'Vieja', lat: P0[0], lng: P0[1], olt_id: oltA, puertos: 4, potencia: 5 });
  const e = fib.datos().elementos.find((x) => x.id === v);
  assert.strictEqual(e.datos.olts.length, 1); assert.strictEqual(e.datos.olts[0].slot, 0); assert.strictEqual(e.datos.olts[0].olt_id, oltA);
  assert.ok(fib.oltsEnCentral().has(oltA), 'la OLT del sistema queda en la central');
  fib.borrarElemento(v);
});

test('dos OLT en la central: el PON de la segunda pasa por el ODF y llega al cable', () => {
  const c = fib.guardarElemento(null, { tipo: 'olt', nombre: 'Central VS', lat: P0[0], lng: P0[1], olts: [{ olt_id: oltA, puertos: 8, potencia: 5 }, { olt_id: oltB, puertos: 4, potencia: 7 }] });
  const e = fib.datos().elementos.find((x) => x.id === c);
  assert.deepStrictEqual(e.datos.olts.map((o) => o.slot), [0, 1]);
  const cab = fib.guardarCable(null, { nombre: 'Sale 1', hilos: 12, puntos: [P0, P1] });
  const odf = fib.guardarSplitterCaja({ elemento_id: c, tipo: 'odf', puertos: 24 });
  assert.throws(() => fib.conectar({ elemento_id: c, a: { t: 'pon', n: 1005 }, b: { t: 's', id: odf, puerto: 1 } }), /PON/, 'la OLT B tiene 4 PON');
  fib.conectar({ elemento_id: c, a: { t: 'pon', n: 1002 }, b: { t: 's', id: odf, puerto: 3 } });
  fib.conectar({ elemento_id: c, a: { t: 's', id: odf, puerto: 1003 }, b: { t: 'c', cable: cab, hilo: 2, lado: 'fin' } });
  const q = fib.datos().potencia;
  const sale = q.puntas[c]['c:' + cab + ':2:fin'];
  assert.ok(Math.abs(sale - (7 - 0.1 - 0.5 - 0.1)) < 0.01, 'PON B (7 dBm) − fusión − ODF − fusión; dio ' + sale);
  assert.match(q.hilos[cab + ':2'].origen, /Hioso B · PON 2/);
});

test('una OLT del sistema va en una sola central; quitar una OLT suelta sus PON', () => {
  assert.throws(() => fib.guardarElemento(null, { tipo: 'olt', lat: 19.1, lng: -70, olts: [{ olt_id: oltA }] }), /ya está en la central/);
  const c = db.prepare("SELECT id FROM fibra_elementos WHERE nombre = 'Central VS'").get().id;
  const e = fib.datos().elementos.find((x) => x.id === c);
  fib.guardarElemento(c, { tipo: 'olt', nombre: 'Central VS', lat: P0[0], lng: P0[1], olts: [e.datos.olts[0]] }); // se quita la B
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM fibra_fusiones WHERE elemento_id = ? AND cable_a = 0').get(c).n, 0);
  assert.ok(!fib.oltsEnCentral().has(oltB));
});

test('una sola OLT en el sistema y una sola central sin OLT: se unen solas', () => {
  db.exec('DELETE FROM fibra_fusiones; DELETE FROM fibra_elementos; DELETE FROM olts');
  const o = Number(db.prepare("INSERT INTO olts (nombre, ip) VALUES ('Única', '10.0.0.9')").run().lastInsertRowid);
  const c = Number(db.prepare("INSERT INTO fibra_elementos (tipo, nombre, lat, lng, datos) VALUES ('olt', 'Vieja', 19, -70, ?)").run(JSON.stringify({ olt_id: null, puertos: 8, potencia: 5, potencias: [null, 6.5] })).lastInsertRowid);
  fib.unirOltUnica();
  const l = fib.oltsDe(db.prepare('SELECT * FROM fibra_elementos WHERE id = ?').get(c));
  assert.strictEqual(l[0].olt_id, o); assert.strictEqual(l[0].potencias[1], 6.5, 'conserva la potencia por PON');
  assert.ok(fib.oltsEnCentral().has(o));
});

test('parear en lote: PON de la OLT con el frente del ODF y el atrás del ODF con el cable', () => {
  db.exec('DELETE FROM fibra_fusiones; DELETE FROM fibra_elementos; DELETE FROM fibra_cables; DELETE FROM fibra_splitters');
  const c = fib.guardarElemento(null, { tipo: 'olt', nombre: 'Central', lat: P0[0], lng: P0[1], olts: [{ puertos: 8, potencia: 5 }] });
  const cab = fib.guardarCable(null, { nombre: 'Sale', hilos: 12, puntos: [P0, P1] });
  const odf = fib.guardarSplitterCaja({ elemento_id: c, tipo: 'odf', puertos: 24 });
  assert.strictEqual(fib.parear({ elemento_id: c, a: { t: 'pon', slot: 0, desde: 1 }, b: { t: 'odf', id: odf, cara: 'f', desde: 1 }, cantidad: 8 }), 8);
  assert.strictEqual(fib.parear({ elemento_id: c, a: { t: 'odf', id: odf, cara: 'b', desde: 1 }, b: { cable: cab, lado: 'fin', desde: 1 }, cantidad: 8 }), 8);
  const q = fib.datos().potencia.puntas[c];
  assert.ok(Math.abs(q['c:' + cab + ':8:fin'] - (5 - 0.1 - 0.5 - 0.1)) < 0.01, 'el PON 8 llega al hilo 8');
  assert.throws(() => fib.parear({ elemento_id: c, a: { t: 'pon', slot: 0, desde: 1 }, b: { t: 'odf', id: odf, cara: 'f', desde: 9 }, cantidad: 2 }), /PON 1 con ODF 9/);
});
