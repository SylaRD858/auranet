// "Leer ahora" en la antena del cliente: si el AP no dice cómo está el LAN, se lee la antena del cliente directamente
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'estleer-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/facturacion'); require('../src/acs');
const air = require('../src/airos');
const ant = require('../src/antenas');

test('el LAN viejo "desconectado" se actualiza leyendo la antena del cliente', async () => {
  const rid = Number(db.prepare("INSERT INTO routers (nombre, host, usuario, simulacion) VALUES ('R1', '10.0.0.1', 'u', 0)").run().lastInsertRowid);
  const ap = Number(db.prepare("INSERT INTO antenas (nombre, tipo, ip, usuario, clave, router_id) VALUES ('AP Sur', 'ap', '10.0.0.5', 'ubnt', 'x', ?)").run(rid).lastInsertRowid);
  const sta = { mac: 'AA:BB:CC:00:11:22', nombre: 'Meleni', ip: '192.168.25.111', senal: -58, senal_remota: -60, ccq: 90, enlace: 38, calidad: 38, distancia: 300, tx: 100, rx: 100, modelo: 'LiteBeam', cap_bajada: null, cap_subida: null, bytes_bajada: null, bytes_subida: null };
  // Antes: el AP decía LAN desconectado
  ant.guardarEstaciones(ap, [{ ...sta, lan: [{ nombre: 'eth0', conectado: false }] }], Math.floor(Date.now() / 1000) - 3600);
  const est = db.prepare('SELECT * FROM estaciones').get();
  // Ahora el AP ya no manda el LAN de esa antena, y la antena del cliente sí dice conectado
  air.leer = async (des) => des.port ? { modo: 'estacion', lan: [{ nombre: 'eth0', conectado: true, velocidad: 100 }] }
    : { modo: 'ap', senal: -50, ruido: -95, ccq: 90, calidad: 50, capacidad: 50, tx: 100, rx: 100, estaciones: [{ ...sta, lan: [] }], crudo: {} };
  const mk = { natAcceso: async () => {}, quitarNat: async () => {} };
  const config = () => ({ cpe_clave_m: 'clave-prueba' });
  const r = await ant.leerEstacion(est.id, { config, mk });
  assert.strictEqual(r.directo, true, JSON.stringify({ aviso: r.aviso, ap: r.ap && r.ap.error, con: r.e.conectada }));
  assert.deepStrictEqual(ant.leerLan(r.e.lan), [{ nombre: 'eth0', conectado: true, velocidad: 100 }]);
});
