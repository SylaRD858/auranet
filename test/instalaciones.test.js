// Instalaciones y ventas: venta → agendar → cliente → cerrar con materiales, equipos y cobro
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ins-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/antenas'); require('../src/facturacion'); require('../src/tickets'); require('../src/servicios'); require('../src/conexiones');
const inv = require('../src/inventario');
const ins = require('../src/instalaciones');

const usuario = (n) => Number(db.prepare("INSERT INTO usuarios (usuario, nombre, password_hash, rol_id, activo) VALUES (?, ?, 'x', (SELECT MIN(id) FROM roles), 1)").run(n, n).lastInsertRowid);
const vende = usuario('vende'), tec = usuario('tec');
const drop = Number(db.prepare("INSERT INTO inv_materiales (nombre, unidad) VALUES ('Drop', 'metros')").run().lastInsertRowid);
db.prepare("INSERT INTO inv_movimientos (fecha, tipo, material_id, cantidad) VALUES (datetime('now'), 'entrada', ?, 500)").run(drop);
const onu = Number(db.prepare("INSERT INTO inv_equipos (tipo, serie) VALUES ('onu', 'ZTEG0001')").run().lastInsertRowid);
inv.entregar({ tecnico_id: tec, equipos: [onu], materiales: [{ id: drop, cantidad: 200 }] }, 'admin');

test('la venta pide nombre y teléfono, y el vendedor queda para la comisión', () => {
  assert.throws(() => ins.crear({ nombre: '', telefono: '809' }, vende), /nombre/);
  assert.throws(() => ins.crear({ nombre: 'Ana' }, vende), /teléfono/);
  const id = ins.crear({ nombre: 'Ana Pérez', telefono: '809-555-0001', costo: '1,500', lat: '18.5', lng: '-69.9' }, vende);
  const i = ins.obtener(id);
  assert.strictEqual(i.estado, 'venta'); assert.strictEqual(i.vendedor_id, vende); assert.strictEqual(i.costo, 1500); assert.strictEqual(i.lat, 18.5);
});

test('agendar avisa al técnico y no se cierra sin cliente', () => {
  const id = ins.crear({ nombre: 'Luis', telefono: '8095550002' }, vende);
  assert.throws(() => ins.agendar(id, { tecnico_id: tec }, vende), /fecha/);
  ins.agendar(id, { tecnico_id: tec, fecha: '2030-01-05', hora: '09:30' }, vende);
  assert.strictEqual(ins.obtener(id).estado, 'agendada');
  assert.ok(db.prepare("SELECT * FROM avisos WHERE usuario_id = ? AND url = ?").get(tec, `/instalaciones/${id}`), 'aviso al técnico');
  assert.throws(() => ins.cerrar(id, {}, tec), /cliente/);
});

test('cerrar: rebaja del técnico, instala la ONU, factura y pone las comisiones', () => {
  const id = ins.crear({ nombre: 'Rosa', telefono: '8095550003', costo: 1000 }, vende);
  ins.agendar(id, { tecnico_id: tec, fecha: '2030-01-06' }, vende);
  const cli = Number(db.prepare("INSERT INTO clientes (codigo, nombre, estado) VALUES ('C0100', 'Rosa', 'activo')").run().lastInsertRowid);
  ins.vincular(id, cli, vende);
  const c = db.prepare('SELECT vendedor_id, instalador_id FROM clientes WHERE id = ?').get(cli);
  assert.deepStrictEqual([c.vendedor_id, c.instalador_id], [vende, tec]);
  // No alcanza: no se toca nada
  assert.throws(() => ins.cerrar(id, { materiales: [{ material_id: drop, cantidad: 999 }], equipos: [onu] }, tec), /No alcanza/);
  assert.strictEqual(inv.equipo(onu).estado, 'tecnico');
  assert.strictEqual(ins.obtener(id).estado, 'agendada');
  const n = ins.cerrar(id, { materiales: JSON.stringify([{ material_id: drop, cantidad: '150' }]), equipos: String(onu) }, tec);
  assert.strictEqual(n.estado, 'instalada');
  assert.strictEqual(inv.equipo(onu).estado, 'instalado'); assert.strictEqual(inv.equipo(onu).cliente_id, cli);
  assert.strictEqual(inv.porTecnico().find((t) => t.id === tec).materiales.find((m) => m.id === drop).cantidad, 50);
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(n.factura_id);
  assert.strictEqual(f.monto, 1000); assert.strictEqual(f.cliente_id, cli);
  assert.throws(() => ins.cerrar(id, {}, tec), /cerrada/);
});

test('sin cobro no hay factura; cancelar y reabrir', () => {
  const id = ins.crear({ nombre: 'Pedro', telefono: '8095550004', costo: 800 }, vende);
  const cli = Number(db.prepare("INSERT INTO clientes (codigo, nombre, estado) VALUES ('C0101', 'Pedro', 'activo')").run().lastInsertRowid);
  ins.vincular(id, cli, vende);
  assert.strictEqual(ins.cerrar(id, { cobrar: '0' }, vende).factura_id, null);
  const b = ins.crear({ nombre: 'Juana', telefono: '8095550005' }, vende);
  ins.cancelar(b, 'no hay NAP', vende);
  assert.strictEqual(ins.obtener(b).estado, 'cancelada');
  ins.reabrir(b, vende);
  assert.strictEqual(ins.obtener(b).estado, 'venta');
  assert.strictEqual(ins.lista({ estado: 'abiertas', usuarioId: tec, verTodas: false }).some((x) => x.id === b), false, 'el técnico no ve ventas ajenas');
});

test('venta sin agendar: avisa a quien agenda', () => {
  const id = ins.crear({ nombre: 'Marta', telefono: '8095550009' }, tec);
  ins.avisarOficina(id, tec);
  assert.ok(db.prepare('SELECT 1 FROM avisos WHERE usuario_id = ? AND url = ?').get(vende, `/instalaciones/${id}`), 'usuario con rol de sistema recibe el aviso');
});
