// Antenas de clientes: historial de conexiones/desconexiones y calidad del enlace en equipos AC (sin CCQ)
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'est-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/facturacion');
const ant = require('../src/antenas'), airos = require('../src/airos');

const ap = Number(db.prepare("INSERT INTO antenas (nombre, tipo, ip) VALUES ('AP Norte', 'ap', '10.0.0.2')").run().lastInsertRowid);
const eq = (mac, senal) => ({ mac, nombre: 'Casa ' + mac.slice(-2), ip: '10.1.0.' + mac.slice(-2), senal, tx: 65, rx: 65, ccq: null, enlace: 38, calidad: null, distancia: null, senal_remota: null, lan: [], modelo: '', cap_bajada: null, cap_subida: null, bytes_bajada: null, bytes_subida: null });

test('registra cuando se conecta y cuando se desconecta, sin repetir mientras sigue igual', () => {
  ant.guardarEstaciones(ap, [eq('AA:00:00:00:00:01', -60), eq('AA:00:00:00:00:02', -70)], 1000);
  ant.guardarEstaciones(ap, [eq('AA:00:00:00:00:01', -61), eq('AA:00:00:00:00:02', -70)], 1300); // sigue igual: nada nuevo
  ant.guardarEstaciones(ap, [eq('AA:00:00:00:00:01', -61)], 1600); // la 02 se cayó
  ant.guardarEstaciones(ap, [eq('AA:00:00:00:00:01', -61), eq('AA:00:00:00:00:02', -72)], 1900); // volvió
  const h = ant.historialConexiones({ mac: 'AA:00:00:00:00:02' });
  assert.deepStrictEqual(h.map((v) => [v.tipo, v.ts]), [['conecta', 1900], ['desconecta', 1600], ['conecta', 1000]]);
  assert.strictEqual(ant.historialConexiones({ antenaId: ap }).length, 4);
  assert.strictEqual(db.prepare("SELECT conectada FROM estaciones WHERE mac = 'AA:00:00:00:00:02'").get().conectada, 1);
});

test('calidad del enlace en AC: velocidad real contra la máxima para ese ancho de canal', () => {
  assert.strictEqual(airos.calidadEnlace(324, 324, 40), 90);   // PtP a 324 de 360 posibles en 40 MHz
  assert.strictEqual(airos.calidadEnlace(65, 65, 20), 38);     // 65 de 173 en 20 MHz
  assert.strictEqual(airos.calidadEnlace(null, null, 20), null);
  const d = airos.normalizar({ host: {}, wireless: { mode: 'ap-ptmp', chanbw: 40, sta: [{ mac: 'BB:00:00:00:00:01', signal: -55, tx_rate: 360, rx_rate: 180 }] } }, null, 8);
  assert.strictEqual(d.estaciones[0].enlace, 75); assert.strictEqual(d.ccq, null); assert.strictEqual(d.enlace, 75);
});
