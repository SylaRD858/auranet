// Registro de conexiones (Ley 53-07)
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const reg = require('../src/registro');
const R = { id: 1, nombre: 'Torre' }, ana = { id: 7, codigo: 'C0007', nombre: 'Ana' };

test('abre, mantiene y cierra sesiones; busca quién tenía la IP', () => {
  const t0 = 1_800_000_000;
  reg.anotar(R, [{ tipo: 'pppoe', usuario: 'ana', ip: '10.0.0.5', mac: 'AA:BB', inicio: t0 - 30, cliente: ana }], t0);
  reg.anotar(R, [{ tipo: 'pppoe', usuario: 'ana', ip: '10.0.0.5', mac: 'AA:BB', inicio: t0 - 30, cliente: ana }], t0 + 60);
  let r = reg.buscar({ clienteId: 7 });
  assert.strictEqual(r.length, 1); assert.strictEqual(r[0].fin, null);
  // se reconecta con otra IP
  reg.anotar(R, [{ tipo: 'pppoe', usuario: 'ana', ip: '10.0.0.9', mac: 'AA:BB', inicio: t0 + 100, cliente: ana }], t0 + 120);
  r = reg.buscar({ clienteId: 7 });
  assert.strictEqual(r.length, 2); assert.ok(r[1].fin);
  // se desconecta
  reg.anotar(R, [], t0 + 180);
  assert.ok(reg.buscar({ clienteId: 7 }).every((x) => x.fin));
  // ¿quién tenía 10.0.0.5 en t0+10?
  const q = reg.buscar({ ip: '10.0.0.5', momento: t0 + 10 });
  assert.strictEqual(q.length, 1); assert.strictEqual(q[0].nombre, 'Ana');
  assert.strictEqual(reg.buscar({ ip: '10.0.0.5', momento: t0 + 5000 }).length, 0);
});

test('IP fija: no se cierra hasta 20 minutos sin verse', () => {
  const t0 = 1_800_100_000, b = { id: 8, codigo: 'C0008', nombre: 'Beto' };
  reg.anotar(R, [{ tipo: 'ip', ip: '192.168.5.20', mac: 'CC:DD', inicio: t0, cliente: b }], t0);
  reg.anotar(R, [], t0 + 600);
  assert.strictEqual(reg.buscar({ clienteId: 8 })[0].fin, null);
  reg.anotar(R, [{ tipo: 'ip', ip: '192.168.5.20', mac: 'CC:DD', inicio: t0 + 700, cliente: b }], t0 + 700);
  reg.anotar(R, [], t0 + 700 + 1300);
  const r = reg.buscar({ clienteId: 8 });
  assert.strictEqual(r.length, 1); assert.strictEqual(r[0].fin, t0 + 700);
});
