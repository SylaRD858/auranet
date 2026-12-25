// Conectados / desconectados / sin datos: PPPoE por su sesión, cola simple por el router (ARP dinámico o tráfico de su cola)
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'con-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
const mk = require('../src/mikrotik');
require('../src/facturacion'); require('../src/antenas');
const tr = require('../src/trafico');

let lectura;
mk.leerTodo = async () => lectura;
const cola = (id, ip, bytes, com) => ({ '.id': id, target: ip + '/32', bytes, comment: com });
const ids = {};

test('preparar', () => {
  const r = db.prepare("INSERT INTO routers (nombre, host, usuario, simulacion) VALUES ('R1', '10.0.0.1', 'u', 0)").run().lastInsertRowid;
  const add = (cod, extra) => { ids[cod] = Number(db.prepare(`INSERT INTO clientes (codigo, nombre, estado, router_id, ${Object.keys(extra).join(', ')}) VALUES (?, ?, 'activo', ?, ${Object.keys(extra).map(() => '?').join(', ')})`).run(cod, cod, r, ...Object.values(extra)).lastInsertRowid); };
  add('PPP1', { pppoe_usuario: 'ppp1', conexion: 'pppoe' }); // conectado
  add('PPP2', { pppoe_usuario: 'ppp2', conexion: 'pppoe' }); // desconectado
  add('COLA1', { ip: '192.168.1.10', conexion: 'cola' }); // ARP dinámico: conectado
  add('COLA2', { ip: '192.168.1.11', conexion: 'cola' }); // ARP fijo y sin tráfico: desconectado
  add('COLA3', { ip: '192.168.1.12', conexion: 'cola' }); // tráfico en su cola: conectado
  add('COLA4', { ip: '', conexion: 'cola' }); // sin IP: sin datos
});

test('primera lectura: el ARP dinámico ya dice quién está; lo demás todavía sin datos', async () => {
  lectura = { interfaces: [], recursos: {}, activos: [{ name: 'ppp1', uptime: '1h', address: '10.1.1.1' }],
    colas: [cola('*1', '192.168.1.10', '100/100', 'AuraNet COLA1'), cola('*2', '192.168.1.11', '100/100', 'AuraNet COLA2'), cola('*3', '192.168.1.12', '100/100', 'AuraNet COLA3')],
    arp: [{ address: '192.168.1.10', 'mac-address': 'AA', dynamic: 'true', complete: 'true' }, { address: '192.168.1.11', 'mac-address': 'BB', dynamic: 'false' }] };
  await tr.leerRouter(db.prepare('SELECT * FROM routers').get());
  const con = db.prepare(tr.sqlConectados()).all().map((x) => x.id), des = db.prepare(tr.sqlDesconectados()).all().map((x) => x.id);
  assert.ok(con.includes(ids.PPP1) && con.includes(ids.COLA1));
  assert.ok(des.includes(ids.PPP2));
  assert.strictEqual(tr.sinDatosAhora(), 3, 'COLA2, COLA3 y COLA4 todavía sin medir');
});

test('segunda lectura: tráfico en la cola = conectado; ARP fijo sin tráfico = desconectado; todo suma el total', async () => {
  lectura.colas = [cola('*1', '192.168.1.10', '100/100', 'AuraNet COLA1'), cola('*2', '192.168.1.11', '150/150', 'AuraNet COLA2'), cola('*3', '192.168.1.12', '90000/400000', 'AuraNet COLA3')];
  await tr.leerRouter(db.prepare('SELECT * FROM routers').get());
  const con = db.prepare(tr.sqlConectados()).all().map((x) => x.id), des = db.prepare(tr.sqlDesconectados()).all().map((x) => x.id), sin = db.prepare(tr.sqlSinDatos()).all().map((x) => x.id);
  assert.ok(con.includes(ids.COLA3), 'tráfico en su cola');
  assert.ok(des.includes(ids.COLA2), 'ARP fijo no cuenta como conectado');
  assert.deepStrictEqual(sin, [ids.COLA4]);
  assert.strictEqual(con.length + des.length + sin.length, 6);
  assert.match(tr.porQueSinDatos(db.prepare('SELECT * FROM clientes WHERE id = ?').get(ids.COLA4)), /No tiene IP/);
});

test('si el router no se lee hace rato, sus clientes pasan a sin datos', () => {
  db.prepare('UPDATE router_ultima_lectura SET ts = ts - 3600').run();
  assert.strictEqual(tr.sinDatosAhora(), 6);
  assert.match(tr.porQueSinDatos(db.prepare('SELECT * FROM clientes WHERE id = ?').get(ids.PPP1)), /no se ha podido leer/);
});

test('cliente de cola sin usar internet un rato (de noche) sigue conectado; a los 20 minutos sin tráfico, desconectado', async () => {
  db.prepare('UPDATE router_ultima_lectura SET ts = ts + 3600').run(); // el router vuelve a estar al día
  // COLA3 tuvo tráfico; ahora su cola no se mueve
  lectura.colas = [cola('*1', '192.168.1.10', '100/100', 'AuraNet COLA1'), cola('*2', '192.168.1.11', '150/150', 'AuraNet COLA2'), cola('*3', '192.168.1.12', '90000/400000', 'AuraNet COLA3')];
  await tr.leerRouter(db.prepare('SELECT * FROM routers').get());
  assert.ok(db.prepare(tr.sqlConectados()).all().some((x) => x.id === ids.COLA3), 'hace un momento tuvo tráfico');
  db.prepare('UPDATE cola_estado SET visto = visto - 1500 WHERE cliente_id = ?').run(ids.COLA3);
  await tr.leerRouter(db.prepare('SELECT * FROM routers').get());
  assert.ok(db.prepare(tr.sqlDesconectados()).all().some((x) => x.id === ids.COLA3), '25 minutos sin tráfico');
});

test('si su antena está conectada al AP, cuenta como conectado aunque su cola no se mueva', () => {
  const ap = db.prepare("INSERT INTO antenas (nombre, tipo, ip, ultima_ts) VALUES ('AP', 'ap', '10.0.0.5', ?)").run(Math.floor(Date.now() / 1000)).lastInsertRowid;
  db.prepare('INSERT INTO estaciones (antena_id, mac, cliente_id, conectada) VALUES (?, ?, ?, 1)').run(ap, 'FC:EC:DA:C6:B2:14', ids.COLA3);
  assert.ok(db.prepare(tr.sqlConectados()).all().some((x) => x.id === ids.COLA3));
  assert.ok(!db.prepare(tr.sqlDesconectados()).all().some((x) => x.id === ids.COLA3));
});

test('sin tráfico hace rato pero responde el ping desde el router: sigue conectado', async () => {
  db.prepare('DELETE FROM estaciones').run();
  let pedidos = null;
  mk.leerTodo = async (r, op) => { pedidos = op.ping; return { ...lectura, pings: { '192.168.1.12': true } }; };
  db.prepare('UPDATE cola_estado SET visto = visto - 5000 WHERE cliente_id = ?').run(ids.COLA3);
  await tr.leerRouter(db.prepare('SELECT * FROM routers').get());
  assert.ok(pedidos.includes('192.168.1.12'), 'se le pidió ping');
  assert.ok(!pedidos.includes(''), 'sin IP no se hace ping');
  assert.ok(db.prepare(tr.sqlConectados()).all().some((x) => x.id === ids.COLA3));
  mk.leerTodo = async () => ({ ...lectura, pings: { '192.168.1.12': false } });
  db.prepare('UPDATE cola_estado SET visto = visto - 5000 WHERE cliente_id = ?').run(ids.COLA3);
  await tr.leerRouter(db.prepare('SELECT * FROM routers').get());
  assert.ok(db.prepare(tr.sqlDesconectados()).all().some((x) => x.id === ids.COLA3), 'no responde: desconectado');
});

test('la lectura del router también anota el registro de conexiones (Ley 53-07)', () => {
  const { db } = require('../src/db');
  const n = db.prepare('SELECT COUNT(*) n FROM registro_conexiones').get().n;
  assert.ok(n > 0, 'debió anotar al menos una conexión');
});
