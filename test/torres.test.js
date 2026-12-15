// Torres: agrupan los AP en un solo punto del mapa
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'torres-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/facturacion');
const tor = require('../src/torres');

const ant = (nombre, tipo, lat, lng) => Number(db.prepare("INSERT INTO antenas (nombre, tipo, ip, lat, lng) VALUES (?, ?, '10.0.0.1', ?, ?)").run(nombre, tipo, lat, lng).lastInsertRowid);

test('agrupar: los AP y enlaces a menos de 30 m forman una torre; los solos y los de cliente no', () => {
  const a1 = ant('AP Norte', 'ap', 19.0, -70.0), a2 = ant('AP Sur', 'ap', 19.0001, -70.0001), p1 = ant('PtP al cerro', 'ptp', 19.00005, -70.0);
  const solo = ant('AP Lejos', 'ap', 19.01, -70.0), cpe = ant('Casa Ana', 'cpe', 19.0, -70.00005);
  const r = tor.agrupar(30, null);
  assert.deepStrictEqual(r, { nuevas: 1, puestos: 3 });
  const t = tor.lista()[0];
  assert.strictEqual(t.equipos, 3); assert.match(t.nombre, /AP Norte/);
  const torreDe = (id) => db.prepare('SELECT torre_id FROM antenas WHERE id = ?').get(id).torre_id;
  assert.ok([a1, a2, p1].every((x) => torreDe(x) === t.id));
  assert.strictEqual(torreDe(solo), null); assert.strictEqual(torreDe(cpe), null);
  // un AP nuevo junto a la torre entra a esa torre al volver a agrupar
  const a3 = ant('AP Este', 'ap', 19.00002, -70.00002);
  assert.deepStrictEqual(tor.agrupar(30, null), { nuevas: 0, puestos: 1 });
  assert.strictEqual(torreDe(a3), t.id);
});

test('mover la torre mueve sus equipos; borrarla los deja sueltos; la antena del cliente no entra', () => {
  const t = tor.lista()[0];
  tor.mover(t.id, 19.5, -70.5);
  assert.ok(db.prepare('SELECT * FROM antenas WHERE torre_id = ?').all(t.id).every((a) => a.lat === 19.5 && a.lng === -70.5));
  const cpe = db.prepare("SELECT id FROM antenas WHERE tipo = 'cpe'").get().id;
  assert.throws(() => tor.ponerEquipo(cpe, t.id), /cliente/);
  assert.throws(() => tor.guardar(null, { nombre: 'X' }), /Toca en el mapa/);
  tor.borrar(t.id, null);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM antenas WHERE torre_id IS NOT NULL').get().n, 0);
});
