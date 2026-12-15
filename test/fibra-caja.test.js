// Caja de fibra: sangría con splitter desbalanceado, fusiones viejas, pareo y lazos
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caja-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const fib = require('../src/fibra');
const { db } = require('../src/db');
const viejo = require('./fibra-viejo')(fib.perdidaSplitter);

// Troncal recto de oeste a este, ~1 km; OLT en el oeste, NAP a la mitad
const P0 = [19.0, -70.0], P1 = [19.0, -69.9905];
const mk = () => {
  db.exec('DELETE FROM fibra_fusiones; DELETE FROM fibra_elementos; DELETE FROM fibra_cables; DELETE FROM fibra_splitters; DELETE FROM fibra_pasan');
  const olt = fib.guardarElemento(null, { tipo: 'olt', nombre: 'OLT', lat: P0[0], lng: P0[1], potencia: 5, puertos: 4 });
  const nap = fib.guardarElemento(null, { tipo: 'nap', nombre: 'NAP-04', lat: 19.0, lng: -69.99525, puertos: 8, splitter: '1x8' });
  const cab = fib.guardarCable(null, { nombre: 'Troncal', hilos: 12, puntos: [P0, P1] });
  return { olt, nap, cab };
};
const D = () => fib.datos();

test('sangría: h3 cortado en la NAP, 10 % al splitter de la NAP y 90 % sigue por h3', () => {
  const { olt, nap, cab } = mk();
  fib.conectar({ elemento_id: olt, a: { t: 'pon', n: 1 }, b: { t: 'c', cable: cab, hilo: 3, lado: 'fin' } });
  fib.conectar({ elemento_id: olt, a: { t: 'pon', n: 2 }, b: { t: 'c', cable: cab, hilo: 1, lado: 'fin' } });
  const s = fib.guardarSplitterCaja({ elemento_id: nap, tipo: '10/90' });
  fib.conectar({ elemento_id: nap, a: { t: 'c', cable: cab, hilo: 3, lado: 'ini' }, b: { t: 's', id: s, puerto: 0 } });
  fib.conectar({ elemento_id: nap, a: { t: 's', id: s, puerto: 1 }, b: { t: 'nap' } });
  fib.conectar({ elemento_id: nap, a: { t: 's', id: s, puerto: 2 }, b: { t: 'c', cable: cab, hilo: 3, lado: 'fin' } });
  const d = D(), q = d.potencia, c = d.cables[0], llega = 5 - 0.1 - 0.35 * (c.metros / 2) / 1000;
  const enNap = q.puntas[nap]['c:' + cab + ':3:ini'];
  assert.ok(Math.abs(enNap - llega) < 0.05, 'llega a la NAP ' + enNap + ' ≈ ' + llega);
  assert.ok(Math.abs(q.naps[nap].salida - (llega - 0.1 - 10.6 - 0.1 - 10.5)) < 0.05, 'salida NAP ' + q.naps[nap].salida);
  const sigue = q.puntas[nap]['c:' + cab + ':3:fin'];
  assert.ok(Math.abs(sigue - (llega - 0.1 - 0.56 - 0.1)) < 0.05, 'sigue por h3 ' + sigue);
  // el troncal está abierto en la NAP: h1, sin fusión, llega pero no sigue al otro lado
  assert.ok(q.puntas[nap]['c:' + cab + ':1:ini'] != null, 'h1 llega a la NAP');
  assert.strictEqual(q.puntas[nap]['c:' + cab + ':1:fin'], undefined, 'h1 no sigue sin fusión');
  assert.ok(Math.abs(q.hilos[cab + ':1'].salida - (5 - 0.1 - 0.35 * (c.metros / 2) / 1000)) < 0.05, 'h1 termina en la NAP');
  assert.strictEqual(q.puntas[nap]['c:' + cab + ':2:ini'], undefined, 'h2 sin potencia');
  assert.strictEqual(q.llegan[nap][cab], 'ini');
  assert.ok(d.cajas[nap].some((x) => x.cable === cab && x.lados.join() === 'ini,fin' && x.hacia.ini === 'OLT'));
  assert.deepStrictEqual(d.cajas[olt].find((x) => x.cable === cab).lados, ['fin']);
});

test('fusiones viejas (sin lado) dan la misma potencia que antes', () => {
  const { olt, nap, cab } = mk();
  const mufa = fib.guardarElemento(null, { tipo: 'mufa', nombre: 'M', lat: 19.0, lng: -69.993 });
  const ramal = fib.guardarCable(null, { nombre: 'Ramal', hilos: 6, puntos: [[19.0, -69.993], [19.004, -69.993]] });
  const nap2 = fib.guardarElemento(null, { tipo: 'nap', nombre: 'N2', lat: 19.004, lng: -69.993, splitter: '1x16' });
  fib.fusionar({ elemento_id: olt, puerto: 1, cable_b: cab, hilo_b: 2 });
  fib.fusionar({ elemento_id: olt, puerto: 2, cable_b: cab, hilo_b: 5, splitter: '1x2' });
  fib.fusionar({ elemento_id: mufa, cable_a: cab, hilo_a: 2, cable_b: ramal, hilo_b: 4, splitter: '20/80:20' });
  fib.fusionar({ elemento_id: mufa, cable_a: cab, hilo_a: 2, cable_b: ramal, hilo_b: 5, splitter: '20/80:80' });
  fib.fusionar({ elemento_id: nap, a_nap: 1, cable_a: cab, hilo_a: 5 });
  fib.fusionar({ elemento_id: nap2, a_nap: 1, cable_a: ramal, hilo_a: 4 });
  const d = D(), n = d.potencia, o = viejo(d.elementos, d.cables, d.fusiones, d.tipos);
  assert.deepStrictEqual(Object.keys(n.hilos).sort(), Object.keys(o.hilos).sort());
  for (const k of Object.keys(o.hilos)) { assert.ok(Math.abs(n.hilos[k].entrada - o.hilos[k].entrada) < 0.011, k); assert.ok(Math.abs(n.hilos[k].salida - o.hilos[k].salida) < 0.011, k); }
  for (const k of Object.keys(o.naps)) { assert.ok(Math.abs(n.naps[k].entrada - o.naps[k].entrada) < 0.011); assert.ok(Math.abs(n.naps[k].salida - o.naps[k].salida) < 0.011); }
});

test('en una caja sin fusiones el hilo no sigue, salvo que el cable pase de largo', () => {
  const { olt, nap, cab } = mk();
  fib.conectar({ elemento_id: olt, a: { t: 'pon', n: 1 }, b: { t: 'c', cable: cab, hilo: 1, lado: 'fin' } });
  let q = D().potencia;
  assert.ok(q.puntas[nap]['c:' + cab + ':1:ini'] != null, 'llega');
  assert.strictEqual(q.puntas[nap]['c:' + cab + ':1:fin'], undefined, 'no sigue sin fusión');
  fib.pasaDeLargo({ elemento_id: nap, cable: cab, pasa: true });
  q = D().potencia;
  assert.ok(q.puntas[nap]['c:' + cab + ':1:fin'] != null, 'pasa de largo: sigue');
  fib.pasaDeLargo({ elemento_id: nap, cable: cab, pasa: false });
  assert.strictEqual(D().potencia.puntas[nap]['c:' + cab + ':1:fin'], undefined);
});

test('una caja que está cerca del cable pero no encima lo deja pasar de largo', () => {
  const { olt, cab } = mk();
  const lejos = fib.guardarElemento(null, { tipo: 'nap', lat: 19.0002, lng: -69.997, puertos: 8 }); // ~22 m del cable
  fib.conectar({ elemento_id: olt, a: { t: 'pon', n: 1 }, b: { t: 'c', cable: cab, hilo: 1, lado: 'fin' } });
  let d = D();
  assert.ok(d.potencia.puntas[lejos]['c:' + cab + ':1:fin'] != null, 'sigue derecho');
  assert.strictEqual(d.cajas[lejos].find((x) => x.cable === cab).pasa, true);
  assert.ok(d.cajas[lejos] && /#/.test(d.cajas[d.elementos.find((e) => e.tipo === 'nap' && e.nombre === 'NAP-04').id].find((x) => x.cable === cab).hacia.fin || 'NAP #'), 'nombre con número');
  fib.pasaDeLargo({ elemento_id: lejos, cable: cab, pasa: false });
  assert.strictEqual(D().potencia.puntas[lejos]['c:' + cab + ':1:fin'], undefined, 'entra: se corta');
});

test('una NAP pegada a la OLT ve el cable entrar desde la OLT y salir', () => {
  const { olt, cab } = mk();
  const nap1 = fib.guardarElemento(null, { tipo: 'nap', nombre: 'NAP-01', lat: 19.0, lng: -69.9999, puertos: 8 }); // ~10 m de la OLT
  const d = D();
  assert.deepStrictEqual(d.cajas[nap1].find((x) => x.cable === cab).lados, ['ini', 'fin']);
  assert.deepStrictEqual(d.cajas[olt].find((x) => x.cable === cab).lados, ['fin']);
});

test('parear 4 hilos de un cable a otro, todo o nada', () => {
  const { nap, cab } = mk();
  const ramal = fib.guardarCable(null, { nombre: 'Ramal', hilos: 12, puntos: [[19.0, -69.99525], [19.003, -69.99525]] });
  assert.strictEqual(fib.parear({ elemento_id: nap, a: { cable: cab, lado: 'fin', desde: 5 }, b: { cable: ramal, desde: 1 }, cantidad: 4 }), 4);
  const f = db.prepare('SELECT * FROM fibra_fusiones WHERE elemento_id = ? ORDER BY id').all(nap);
  assert.deepStrictEqual(f.map((x) => [x.hilo_a, x.lado_a, x.hilo_b, x.lado_b]), [[5, 'fin', 1, 'fin'], [6, 'fin', 2, 'fin'], [7, 'fin', 3, 'fin'], [8, 'fin', 4, 'fin']]);
  assert.throws(() => fib.parear({ elemento_id: nap, a: { cable: cab, lado: 'fin', desde: 1 }, b: { cable: ramal, desde: 3 }, cantidad: 3 }), /Hilo 3 con 5|ya está/);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM fibra_fusiones').get().n, 4, 'no dejó el pareo a medias');
  // el mismo hilo por el otro lado sí se puede
  fib.conectar({ elemento_id: nap, a: { t: 'c', cable: cab, hilo: 5, lado: 'ini' }, b: { t: 'c', cable: cab, hilo: 9, lado: 'fin' } });
  assert.throws(() => fib.conectar({ elemento_id: nap, a: { t: 'c', cable: cab, hilo: 5, lado: 'ini' }, b: { t: 'c', cable: cab, hilo: 10, lado: 'fin' } }), /ya está conectado/);
});

test('un lazo de fusiones no cuelga el cálculo y borrar el splitter quita sus fusiones', () => {
  const { olt, nap, cab } = mk();
  fib.conectar({ elemento_id: olt, a: { t: 'pon', n: 1 }, b: { t: 'c', cable: cab, hilo: 1, lado: 'fin' } });
  fib.conectar({ elemento_id: nap, a: { t: 'c', cable: cab, hilo: 1, lado: 'ini' }, b: { t: 'c', cable: cab, hilo: 2, lado: 'ini' } });
  fib.conectar({ elemento_id: olt, a: { t: 'c', cable: cab, hilo: 2, lado: 'fin' }, b: { t: 'c', cable: cab, hilo: 3, lado: 'fin' } });
  fib.conectar({ elemento_id: nap, a: { t: 'c', cable: cab, hilo: 3, lado: 'ini' }, b: { t: 'c', cable: cab, hilo: 1, lado: 'fin' } });
  const t0 = Date.now(); D(); assert.ok(Date.now() - t0 < 2000);
  const s = fib.guardarSplitterCaja({ elemento_id: nap, tipo: '1x4' });
  fib.conectar({ elemento_id: nap, a: { t: 'c', cable: cab, hilo: 6, lado: 'ini' }, b: { t: 's', id: s, puerto: 0 } });
  fib.borrarSplitterCaja(s);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM fibra_fusiones WHERE cable_a < 0 OR cable_b < 0').get().n, 0);
});
