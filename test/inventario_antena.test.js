// Antena reemplazada: la vieja pasa sola a "En revisión" en el inventario
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inva-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/facturacion'); require('../src/antenas'); require('../src/acs');
const inv = require('../src/inventario');
let cli, ap;
const estado = (mac) => ({ ...db.prepare('SELECT estado, cliente_id FROM inv_equipos WHERE mac = ?').get(mac) });

test('la antena instalada de un cliente entra al inventario', () => {
  cli = Number(db.prepare("INSERT INTO clientes (codigo, nombre, estado) VALUES ('C0010', 'Orlando', 'activo')").run().lastInsertRowid);
  ap = db.prepare("INSERT INTO antenas (nombre, tipo, ip) VALUES ('AP', 'ap', '10.0.0.5')").run().lastInsertRowid;
  db.prepare("INSERT INTO estaciones (antena_id, mac, cliente_id, conectada, modelo) VALUES (?, '78:8A:20:4E:E3:2D', ?, 1, 'LiteBeam M5')").run(ap, cli);
  inv.sincronizar();
  assert.deepStrictEqual(estado('78:8A:20:4E:E3:2D'), { estado: 'instalado', cliente_id: cli });
});

test('se le pone otra antena: la vieja pasa a revisión y la nueva queda instalada', () => {
  db.prepare("UPDATE estaciones SET cliente_id = NULL, conectada = 0 WHERE mac = '78:8A:20:4E:E3:2D'").run();
  db.prepare("INSERT INTO estaciones (antena_id, mac, cliente_id, conectada, modelo) VALUES (?, 'FC:EC:DA:C6:B2:14', ?, 1, 'LiteBeam M5')").run(ap, cli);
  inv.sincronizar();
  assert.deepStrictEqual(estado('78:8A:20:4E:E3:2D'), { estado: 'revision', cliente_id: null });
  assert.deepStrictEqual(estado('FC:EC:DA:C6:B2:14'), { estado: 'instalado', cliente_id: cli });
  assert.ok(db.prepare("SELECT 1 FROM inv_movimientos WHERE nota LIKE 'Reemplazada por la antena FC:EC:DA:C6:B2:14%'").get());
});

test('un cliente con dos antenas enlazadas (dos casas) no pierde ninguna', () => {
  db.prepare("INSERT INTO estaciones (antena_id, mac, cliente_id, conectada, modelo) VALUES (?, 'AA:BB:CC:00:00:01', ?, 1, 'NanoStation')").run(ap, cli);
  inv.sincronizar(); inv.sincronizar();
  assert.strictEqual(estado('FC:EC:DA:C6:B2:14').estado, 'instalado');
  assert.strictEqual(estado('AA:BB:CC:00:00:01').estado, 'instalado');
});
