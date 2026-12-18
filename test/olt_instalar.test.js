// Asistente "Instalar OLT": detección de puertos (clientes PPPoE y gestión), VLAN, y lista de cambios que faltan
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oi-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
require('../src/db');
const oi = require('../src/olt_instalar');
const eth = (n, run = true) => ({ name: n, type: 'ether', running: run ? 'true' : 'false' });

test('router como el tuyo: PPPoE en bridge con clientes y otro puerto de gestión → no hay nada que cambiar', () => {
  const a = oi.analizar({
    interfaces: [eth('ether1'), eth('ether2'), eth('ether3'), eth('ether4'), eth('ether5', false)],
    puertosBridge: [{ interface: 'ether2', bridge: 'bridge1' }, { interface: 'ether3', bridge: 'bridge1' }],
    servidores: [{ interface: 'bridge1' }], direcciones: [{ address: '192.168.0.1/24', interface: 'ether4', comment: 'Gestion OLT' }],
    hosts: [{ 'mac-address': 'aa:1', 'on-interface': 'ether2' }, { 'mac-address': 'aa:2', 'on-interface': 'ether2' }, { 'mac-address': 'bb:1', 'on-interface': 'ether3' }],
    activos: [{ 'caller-id': 'AA:1' }, { 'caller-id': 'AA:2' }], arp: [{ address: '192.168.0.88', interface: 'ether4' }],
  });
  assert.strictEqual(a.sugerido.clientes, 'ether2'); assert.strictEqual(a.sugerido.gestion, 'ether4'); assert.strictEqual(a.sugerido.oltIp, '192.168.0.88');
  assert.deepStrictEqual(oi.plan(a, { gestion: 'ether4', clientes: 'ether2' }), []);
  const p = oi.plan(a, { gestion: 'ether4', clientes: 'ether2', crearPppoe: true });
  assert.strictEqual(p.length, 1); assert.strictEqual(p[0].cmd, null, 'ya tiene PPPoE: no se toca');
});

test('router nuevo: pone la IP de gestión y crea bridge, rango, perfil y servidor PPPoE', () => {
  const a = oi.analizar({ interfaces: [eth('ether1'), eth('ether2'), eth('ether3')], direcciones: [{ address: '10.0.0.2/30', interface: 'ether1' }], arp: [{ address: '192.168.0.88', interface: 'ether3' }] });
  assert.strictEqual(a.sugerido.clientes, null);
  assert.strictEqual(a.sugerido.gestion, 'ether3', 'la OLT se ve en el ARP de ether3');
  const p = oi.plan(a, { gestion: 'ether3', clientes: 'ether2', crearPppoe: true, perfiles: ['fo20'] });
  const cmds = p.map((x) => x.cmd);
  assert.deepStrictEqual(cmds, ['/ip/address/add', '/interface/bridge/add', '/interface/bridge/port/add', '/ip/pool/add', '/ppp/profile/add', 'perfil', '/interface/pppoe-server/server/add']);
  assert.ok(p[0].args.includes('=address=192.168.0.1/24') && p[0].args.includes('=interface=ether3'));
  assert.ok(p[6].args.includes('=interface=bridge-fibra'));
});

test('con VLAN: la crea sobre el puerto y el PPPoE va en la VLAN; si ya existe, la detecta', () => {
  const nuevo = oi.analizar({ interfaces: [eth('ether1'), eth('ether2')], direcciones: [{ address: '192.168.0.1/24', interface: 'ether1' }] });
  const p = oi.plan(nuevo, { gestion: 'ether1', clientes: 'ether2', vlan: 100, crearPppoe: true });
  const v = p.find((x) => x.cmd === '/interface/vlan/add');
  assert.ok(v && v.args.includes('=vlan-id=100') && v.args.includes('=interface=bridge-fibra'));
  assert.ok(p.find((x) => x.cmd === '/interface/pppoe-server/server/add').args.includes('=interface=vlan100-fibra'));
  const ya = oi.analizar({ interfaces: [eth('ether1'), eth('ether2')], vlans: [{ name: 'vlan200', 'vlan-id': '200', interface: 'ether2' }], servidores: [{ interface: 'vlan200' }],
    hosts: [{ 'mac-address': 'cc:1', 'on-interface': 'ether2' }], activos: [{ 'caller-id': 'CC:1' }], direcciones: [{ address: '192.168.0.1/24', interface: 'ether1' }] });
  assert.strictEqual(ya.sugerido.clientes, 'ether2'); assert.strictEqual(ya.sugerido.vlan, 200);
  assert.deepStrictEqual(oi.plan(ya, { gestion: 'ether1', clientes: 'ether2', vlan: 200 }), []);
});

test('OLT en otra IP: la IP de gestión se pone en esa red', () => {
  const a = oi.analizar({ interfaces: [eth('ether1'), eth('ether2')] }, '192.168.8.100');
  const p = oi.plan(a, { gestion: 'ether1', oltIp: '192.168.8.100' });
  assert.ok(p[0].args.includes('=address=192.168.8.1/24'));
  assert.throws(() => oi.plan(a, { gestion: 'etherX' }), /puerto de gestión/);
});
