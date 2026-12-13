// Fibra (FTTH) en el mapa: cables con sus hilos, NAP, mufas, reservas, postes y splitters, sus fusiones,
// y proyectos (lo que está en diseño y lo que ya está montado).
const { db, registrar } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS fibra_proyectos (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'proyecto', -- proyecto | montado
  color TEXT, notas TEXT, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS fibra_elementos (id INTEGER PRIMARY KEY, proyecto_id INTEGER, tipo TEXT NOT NULL, -- nap | mufa | reserva | poste | splitter | otro
  nombre TEXT, lat REAL NOT NULL, lng REAL NOT NULL, datos TEXT, notas TEXT, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')), quien TEXT);
CREATE TABLE IF NOT EXISTS fibra_cables (id INTEGER PRIMARY KEY, proyecto_id INTEGER, nombre TEXT, tipo TEXT NOT NULL DEFAULT 'distribucion', -- troncal | distribucion | drop
  hilos INTEGER NOT NULL DEFAULT 12, puntos TEXT NOT NULL, metros REAL, hilos_info TEXT, notas TEXT, grabado INTEGER NOT NULL DEFAULT 0,
  creado TEXT NOT NULL DEFAULT (datetime('now','localtime')), quien TEXT);
CREATE TABLE IF NOT EXISTS fibra_fusiones (id INTEGER PRIMARY KEY, elemento_id INTEGER NOT NULL, cable_a INTEGER NOT NULL, hilo_a INTEGER NOT NULL,
  cable_b INTEGER NOT NULL, hilo_b INTEGER NOT NULL, nota TEXT, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')));
`);
db.exec(`CREATE TABLE IF NOT EXISTS fibra_tipos (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, uso TEXT NOT NULL DEFAULT 'distribucion', hilos INTEGER NOT NULL DEFAULT 12,
  atenuacion REAL NOT NULL DEFAULT 0.35, notas TEXT, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);
const columna = (t, c, def) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
columna('fibra_cables', 'tipo_fibra_id', 'INTEGER');
columna('fibra_fusiones', 'splitter', 'TEXT'); // la fusión pasa por un splitter (1x2, 1x4…) dentro de la mufa
for (const c of ['nap_id', 'nap_puerto']) if (!db.prepare('PRAGMA table_info(clientes)').all().some((x) => x.name === c)) db.exec(`ALTER TABLE clientes ADD COLUMN ${c} INTEGER`);

const TIPOS = { olt: 'OLT', nap: 'NAP', mufa: 'Mufa', reserva: 'Reserva', poste: 'Poste', splitter: 'Splitter', otro: 'Otro' };
const CABLES = { troncal: 'Troncal', distribucion: 'Distribución', drop: 'Drop (al cliente)' };
const USOS = { libre: 'Libre', potencia: 'Lleva potencia', reservado: 'Reservado', danado: 'Dañado' };
// Código de colores de los hilos (TIA-598): se repite en cada tubo de 12
const COLORES = [['Azul', '#1f6feb'], ['Naranja', '#f28c28'], ['Verde', '#2e9e5b'], ['Marrón', '#8b5a2b'], ['Gris', '#8a94a6'], ['Blanco', '#f4f4f4'],
  ['Rojo', '#d64545'], ['Negro', '#222222'], ['Amarillo', '#f2c200'], ['Violeta', '#7b4bd1'], ['Rosa', '#f08bb4'], ['Aqua', '#2ec4c4']];
// Pérdidas típicas (dB) para calcular la potencia que llega
const PERDIDA = { fusion: 0.1, splitter: { 2: 3.7, 4: 7.3, 8: 10.5, 16: 13.7, 32: 17.1, 64: 20.5 } };
// 1x2 desbalanceados: pérdida (dB) de la rama chica y de la grande, según tablas de fabricante
const DESB = { 1: [20.0, 0.3], 5: [13.7, 0.32], 10: [10.6, 0.56], 15: [8.9, 0.85], 20: [7.4, 1.06], 25: [6.3, 1.4], 30: [5.6, 1.65], 35: [4.9, 2.0], 40: [4.4, 2.4], 45: [3.8, 2.9] };
// "1x8" (balanceado) o "10/90:10" (desbalanceado, por la rama del 10 %)
function splitterDe(t) {
  const x = String(t || '').trim(); if (!x) return null;
  let m = /^(\d{1,2})\s*\/\s*(\d{2})(?:\s*:\s*(\d{1,2}))?$/.exec(x);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]), rama = m[3] != null ? Number(m[3]) : null;
    if (a + b !== 100 || !DESB[Math.min(a, b)]) return { error: 'Ese desbalanceado no existe (ej.: 10/90, 20/80, 30/70)' };
    if (rama != null && rama !== a && rama !== b) return { error: 'La rama tiene que ser ' + a + ' o ' + b };
    const chico = Math.min(a, b), [pc, pg] = DESB[chico];
    return { desb: true, familia: chico + '/' + (100 - chico), rama, salidas: 2, perdida: rama == null ? null : rama === chico ? pc : pg };
  }
  m = /^1\s*[x×:]\s*(\d+)$/i.exec(x);
  if (m) { const n = Number(m[1]); return { familia: '1x' + n, salidas: n, perdida: PERDIDA.splitter[n] ?? 10 * Math.log10(n) + 0.7 }; }
  return { error: 'El splitter se escribe así: 1x2, 1x8… o desbalanceado 10/90' };
}
const perdidaSplitter = (t) => { const x = splitterDe(t); return x && !x.error ? x.perdida || 0 : 0; };
const salidasSplitter = (t) => { const x = splitterDe(t); return x && !x.error ? x.salidas : 0; };
// Lista para elegir en las fusiones
const SPLITTERS = [...[2, 4, 8, 16, 32, 64].map((n) => ({ v: '1x' + n, t: '1x' + n + ' (−' + PERDIDA.splitter[n] + ' dB)' })),
  ...Object.entries(DESB).flatMap(([c, [pc, pg]]) => [{ v: `${c}/${100 - c}:${c}`, t: `${c}/${100 - c} · rama ${c}% (−${pc} dB)`, desb: true }, { v: `${c}/${100 - c}:${100 - c}`, t: `${c}/${100 - c} · rama ${100 - c}% (−${pg} dB)`, desb: true }])];
// Las salidas de un mismo splitter: misma familia; en el desbalanceado, una por cada rama
function cabeEnSplitter(spl, existentes) {
  const n = splitterDe(spl);
  if (!n || n.error) return false;
  if (!existentes.every((u) => { const e = splitterDe(u.splitter); return e && !e.error && e.familia === n.familia; })) return false;
  if (existentes.length >= n.salidas) return false;
  if (n.desb && existentes.some((u) => splitterDe(u.splitter).rama === n.rama)) return false;
  return true;
}
const TIPOS_INICIALES = [['ADSS 24 hilos', 'troncal', 24], ['ADSS 12 hilos', 'distribucion', 12], ['Figura 8 · 6 hilos', 'distribucion', 6], ['Drop plano 1 hilo', 'drop', 1], ['Drop 2 hilos', 'drop', 2]];
const colorHilo = (n) => { const c = COLORES[(n - 1) % 12]; return { nombre: c[0], hex: c[1], tubo: Math.ceil(n / 12) }; };

const num = (x) => { if (x == null || String(x).trim() === '') return null; const n = Number(String(x).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const txt = (x, n = 200) => String(x ?? '').trim().slice(0, n) || null;
function distancia(a, b) {
  const R = 6371000, r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const largo = (pts) => Math.round(pts.reduce((s, p, i) => (i ? s + distancia(pts[i - 1], p) : 0), 0));
function puntosValidos(p) {
  let a = p; if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = []; } }
  a = (Array.isArray(a) ? a : []).map((x) => [num(x[0]), num(x[1])]).filter((x) => x[0] != null && x[1] != null && Math.abs(x[0]) <= 90 && Math.abs(x[1]) <= 180)
    .map((x) => [Math.round(x[0] * 1e6) / 1e6, Math.round(x[1] * 1e6) / 1e6]);
  if (a.length < 2) throw new Error('El cable necesita al menos 2 puntos');
  return a;
}
function hilosInfo(n, viejo, nuevo) {
  let v = []; try { v = JSON.parse(viejo || '[]'); } catch { v = []; }
  let w = nuevo; if (typeof w === 'string') { try { w = JSON.parse(w); } catch { w = null; } }
  const out = [];
  for (let i = 1; i <= n; i++) {
    const d = (Array.isArray(w) ? w.find((x) => Number(x.n) === i) : null) || v.find((x) => x.n === i) || {};
    out.push({ n: i, uso: USOS[d.uso] ? d.uso : 'libre', nota: txt(d.nota, 80) });
  }
  return out;
}

// ---------- datos para el mapa ----------
function datos() {
  const proyectos = db.prepare('SELECT * FROM fibra_proyectos ORDER BY estado DESC, nombre').all();
  const elementos = db.prepare('SELECT * FROM fibra_elementos ORDER BY id').all().map((e) => ({ ...e, datos: (() => { try { return JSON.parse(e.datos || '{}'); } catch { return {}; } })() }));
  const cables = db.prepare('SELECT * FROM fibra_cables ORDER BY id').all().map((c) => ({ ...c, puntos: JSON.parse(c.puntos), hilos_info: hilosInfo(c.hilos, c.hilos_info) }));
  const fusiones = db.prepare('SELECT * FROM fibra_fusiones ORDER BY id').all();
  const enNap = db.prepare("SELECT id, codigo, nombre, estado, nap_id, nap_puerto FROM clientes WHERE nap_id IS NOT NULL AND estado != 'retirado'").all();
  const tipos = tiposFibra();
  let olts = []; try { olts = db.prepare('SELECT id, nombre FROM olts ORDER BY nombre').all(); } catch { /* sin OLT */ }
  return { proyectos, elementos, cables, fusiones, enNap, tipos, olts, potencia: potencias(elementos, cables, fusiones, tipos), SPLITTERS, TIPOS, CABLES, USOS, COLORES, PERDIDA };
}

// ---------- tipos de fibra (catálogo para elegir al desplegar) ----------
function tiposFibra() {
  const fila = db.prepare("SELECT valor FROM config WHERE clave = 'fibra_tipos_listos'").get();
  if (!fila) {
    const ins = db.prepare('INSERT INTO fibra_tipos (nombre, uso, hilos) VALUES (?, ?, ?)');
    if (!db.prepare('SELECT 1 FROM fibra_tipos').get()) for (const t of TIPOS_INICIALES) ins.run(...t);
    db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('fibra_tipos_listos', '1')").run();
  }
  return db.prepare('SELECT * FROM fibra_tipos ORDER BY uso DESC, hilos DESC, nombre').all();
}
function guardarTipo(id, v) {
  const nombre = txt(v.nombre, 60); if (!nombre) throw new Error('Ponle nombre al tipo de fibra');
  const d = [nombre, CABLES[v.uso] ? v.uso : 'distribucion', Math.max(1, Math.min(288, Math.round(num(v.hilos) || 12))), Math.max(0, Math.min(5, num(v.atenuacion) ?? 0.35)), txt(v.notas, 200)];
  if (id) { db.prepare('UPDATE fibra_tipos SET nombre = ?, uso = ?, hilos = ?, atenuacion = ?, notas = ? WHERE id = ?').run(...d, Number(id)); return Number(id); }
  return Number(db.prepare('INSERT INTO fibra_tipos (nombre, uso, hilos, atenuacion, notas) VALUES (?, ?, ?, ?, ?)').run(...d).lastInsertRowid);
}
function borrarTipo(id) { db.prepare('UPDATE fibra_cables SET tipo_fibra_id = NULL WHERE tipo_fibra_id = ?').run(Number(id)); db.prepare('DELETE FROM fibra_tipos WHERE id = ?').run(Number(id)); }

// ---------- potencia: sale de la OLT y sigue por los hilos y las fusiones ----------
// Distancia a lo largo del cable hasta el punto del cable más cercano a un lugar
function posEnCable(pts, lugar) {
  let mejor = { d: Infinity, pos: 0 }, acum = 0;
  const k = Math.cos(lugar[0] * Math.PI / 180);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], seg = distancia(a, b);
    const ax = (a[1] - lugar[1]) * k, ay = a[0] - lugar[0], bx = (b[1] - lugar[1]) * k, by = b[0] - lugar[0];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], d = distancia(p, lugar);
    if (d < mejor.d) mejor = { d, pos: acum + seg * t };
    acum += seg;
  }
  return mejor.pos;
}
function potencias(elementos, cables, fusiones, tipos) {
  const E = new Map(elementos.map((e) => [e.id, e])), C = new Map(cables.map((c) => [c.id, c])), T = new Map(tipos.map((t) => [t.id, t]));
  const aten = (c) => { const t = T.get(c.tipo_fibra_id); return t ? t.atenuacion : 0.35; };
  const pos = (c, e) => posEnCable(c.puntos, [e.lat, e.lng]);
  const r2 = (x) => Math.round(x * 100) / 100;
  const hilos = {}, naps = {}, enElemento = {}, cola = [];
  const llegar = (cab, h, dbm, eId, origen) => {
    const k = cab + ':' + h, ant = hilos[k];
    if (ant && ant.entrada >= dbm - 0.01) return;
    const c = C.get(cab), e = E.get(eId); if (!c || !e) return;
    const p0 = pos(c, e), lejos = Math.abs(c.metros - p0) >= p0 ? c.metros : 0;
    hilos[k] = { entrada: r2(dbm), salida: r2(dbm - aten(c) * Math.abs(lejos - p0) / 1000), elemento: eId, origen, pos: p0 };
    cola.push(k);
  };
  // salidas de cada OLT
  for (const f of fusiones) {
    const e = E.get(f.elemento_id);
    if (!e || e.tipo !== 'olt' || f.cable_a) continue;
    const d = e.datos || {}, base = num((d.potencias || [])[f.hilo_a - 1]) ?? num(d.potencia) ?? 5;
    llegar(f.cable_b, f.hilo_b, base - PERDIDA.fusion - perdidaSplitter(f.splitter), e.id, `${e.nombre || 'OLT'} · PON ${f.hilo_a}`);
  }
  for (let vuelta = 0; cola.length && vuelta < 20000; vuelta++) {
    const k = cola.shift(), [cab, h] = k.split(':').map(Number), H = hilos[k], c = C.get(cab);
    for (const f of fusiones) {
      let lado = null;
      if (f.cable_a === cab && f.hilo_a === h) lado = 'a'; else if (f.cable_b === cab && f.hilo_b === h) lado = 'b'; else continue;
      if (f.elemento_id === H.elemento && lado === 'b' && !f.cable_a) continue; // es la salida de la OLT por donde entró
      const e = E.get(f.elemento_id); if (!e) continue;
      const aqui = H.entrada - aten(c) * Math.abs(pos(c, e) - H.pos) / 1000;
      (enElemento[e.id] = enElemento[e.id] || []).push({ cable: cab, hilo: h, dbm: r2(aqui) });
      const otroCab = lado === 'a' ? f.cable_b : f.cable_a, otroH = lado === 'a' ? f.hilo_b : f.hilo_a;
      if (!otroCab) { // entra al splitter de la NAP
        if (e.tipo === 'nap') { const sal = aqui - PERDIDA.fusion - perdidaSplitter((e.datos || {}).splitter); if (!naps[e.id] || naps[e.id].entrada < aqui) naps[e.id] = { entrada: r2(aqui), salida: r2(sal), origen: H.origen }; }
        continue;
      }
      llegar(otroCab, otroH, aqui - PERDIDA.fusion - perdidaSplitter(f.splitter), e.id, H.origen);
    }
  }
  for (const k of Object.keys(hilos)) delete hilos[k].pos;
  return { hilos, naps, enElemento };
}

// ---------- proyectos ----------
function guardarProyecto(id, v) {
  const nombre = txt(v.nombre, 80);
  if (!nombre) throw new Error('Ponle nombre al proyecto');
  const d = [nombre, v.estado === 'montado' ? 'montado' : 'proyecto', /^#[0-9a-f]{6}$/i.test(v.color || '') ? v.color : null, txt(v.notas, 500)];
  if (id) { db.prepare('UPDATE fibra_proyectos SET nombre = ?, estado = ?, color = ?, notas = ? WHERE id = ?').run(...d, Number(id)); return Number(id); }
  return Number(db.prepare('INSERT INTO fibra_proyectos (nombre, estado, color, notas) VALUES (?, ?, ?, ?)').run(...d).lastInsertRowid);
}
function borrarProyecto(id, { conTodo = false } = {}) {
  const p = db.prepare('SELECT * FROM fibra_proyectos WHERE id = ?').get(Number(id));
  if (!p) throw new Error('Proyecto no encontrado');
  if (conTodo) {
    for (const e of db.prepare('SELECT id FROM fibra_elementos WHERE proyecto_id = ?').all(p.id)) borrarElemento(e.id);
    for (const c of db.prepare('SELECT id FROM fibra_cables WHERE proyecto_id = ?').all(p.id)) borrarCable(c.id);
  } else {
    db.prepare('UPDATE fibra_elementos SET proyecto_id = NULL WHERE proyecto_id = ?').run(p.id);
    db.prepare('UPDATE fibra_cables SET proyecto_id = NULL WHERE proyecto_id = ?').run(p.id);
  }
  db.prepare('DELETE FROM fibra_proyectos WHERE id = ?').run(p.id);
  registrar('Proyecto de fibra borrado', { detalle: p.nombre });
}

// ---------- elementos ----------
function guardarElemento(id, v, quien) {
  const tipo = TIPOS[v.tipo] ? v.tipo : 'otro';
  const lat = num(v.lat), lng = num(v.lng);
  if (lat == null || lng == null) throw new Error('Falta la ubicación');
  const d = {};
  if (tipo === 'olt') {
    d.olt_id = num(v.olt_id) || null; d.puertos = Math.max(1, Math.min(128, Math.round(num(v.puertos) || 8)));
    d.potencia = num(v.potencia) ?? 5;
    let ps = v.potencias; if (typeof ps === 'string') ps = ps.split(',');
    d.potencias = Array.from({ length: d.puertos }, (_, i) => { const x = Array.isArray(ps) ? num(ps[i]) : null; return x == null || x === d.potencia ? null : x; });
  }
  if (tipo === 'nap') { d.puertos = Math.max(1, Math.min(64, Math.round(num(v.puertos) || 8))); d.splitter = txt(v.splitter, 20); }
  if (tipo === 'splitter') d.splitter = txt(v.splitter, 20) || '1x8';
  if (tipo === 'mufa') d.capacidad = Math.round(num(v.capacidad) || 0) || null;
  if (tipo === 'reserva') d.metros = Math.round(num(v.metros) || 0) || null;
  if (tipo === 'poste') { d.numero = txt(v.numero, 40); d.dueno = txt(v.dueno, 40); }
  const vals = [num(v.proyecto_id) || null, tipo, txt(v.nombre, 80), lat, lng, JSON.stringify(d), txt(v.notas, 500)];
  if (id) { db.prepare('UPDATE fibra_elementos SET proyecto_id = ?, tipo = ?, nombre = ?, lat = ?, lng = ?, datos = ?, notas = ? WHERE id = ?').run(...vals, Number(id)); return Number(id); }
  return Number(db.prepare('INSERT INTO fibra_elementos (proyecto_id, tipo, nombre, lat, lng, datos, notas, quien) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(...vals, quien || null).lastInsertRowid);
}
function borrarElemento(id) {
  db.prepare('DELETE FROM fibra_fusiones WHERE elemento_id = ?').run(Number(id));
  db.prepare('UPDATE clientes SET nap_id = NULL, nap_puerto = NULL WHERE nap_id = ?').run(Number(id));
  db.prepare('DELETE FROM fibra_elementos WHERE id = ?').run(Number(id));
}

// ---------- cables ----------
function guardarCable(id, v, quien) {
  const antes = id ? db.prepare('SELECT * FROM fibra_cables WHERE id = ?').get(Number(id)) : null;
  const puntos = v.puntos ? puntosValidos(v.puntos) : antes ? JSON.parse(antes.puntos) : puntosValidos([]);
  const tf = num(v.tipo_fibra_id) ? db.prepare('SELECT * FROM fibra_tipos WHERE id = ?').get(num(v.tipo_fibra_id)) : null;
  const hilos = Math.max(1, Math.min(288, Math.round(num(v.hilos) || (tf && tf.hilos) || (antes ? antes.hilos : 12))));
  if (!v.tipo && tf) v.tipo = tf.uso;
  const info = hilosInfo(hilos, antes && antes.hilos_info, v.hilos_info);
  const vals = [num(v.proyecto_id) || null, txt(v.nombre, 80), CABLES[v.tipo] ? v.tipo : 'distribucion', hilos, JSON.stringify(puntos), largo(puntos), JSON.stringify(info), txt(v.notas, 500)];
  const tfId = 'tipo_fibra_id' in v ? (tf ? tf.id : null) : antes ? antes.tipo_fibra_id : null;
  if (antes) {
    db.prepare('UPDATE fibra_cables SET proyecto_id = ?, nombre = ?, tipo = ?, hilos = ?, puntos = ?, metros = ?, hilos_info = ?, notas = ?, tipo_fibra_id = ? WHERE id = ?').run(...vals, tfId, antes.id);
    if (hilos < antes.hilos) db.prepare('DELETE FROM fibra_fusiones WHERE (cable_a = ? AND hilo_a > ?) OR (cable_b = ? AND hilo_b > ?)').run(antes.id, hilos, antes.id, hilos);
    return antes.id;
  }
  return Number(db.prepare('INSERT INTO fibra_cables (proyecto_id, nombre, tipo, hilos, puntos, metros, hilos_info, notas, tipo_fibra_id, grabado, quien) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...vals, tfId, v.grabado ? 1 : 0, quien || null).lastInsertRowid);
}
function borrarCable(id) {
  db.prepare('DELETE FROM fibra_fusiones WHERE cable_a = ? OR cable_b = ?').run(Number(id), Number(id));
  db.prepare('DELETE FROM fibra_cables WHERE id = ?').run(Number(id));
}

// ---------- fusiones y puertos ----------
function fusionar(v) {
  const e = db.prepare('SELECT * FROM fibra_elementos WHERE id = ?').get(Number(v.elemento_id));
  if (!e) throw new Error('Elemento no encontrado');
  const dE = JSON.parse(e.datos || '{}'), spl = txt(v.splitter, 12);
  if (spl) { const x = splitterDe(spl); if (x.error) throw new Error(x.error); if (x.desb && x.rama == null) throw new Error('Di por cuál rama sale (la del ' + x.familia.replace('/', '% o la del ') + '%)'); }
  // Puerto PON de la OLT → hilo de un cable
  if (v.puerto != null && v.puerto !== '') {
    if (e.tipo !== 'olt') throw new Error('Los puertos PON son de la OLT');
    const p = Math.round(num(v.puerto)), cb = db.prepare('SELECT * FROM fibra_cables WHERE id = ?').get(Number(v.cable_b)), hb = Math.round(num(v.hilo_b));
    if (!(p >= 1 && p <= (dE.puertos || 8))) throw new Error('Ese puerto PON no existe');
    if (!cb || !(hb >= 1 && hb <= cb.hilos)) throw new Error('Elige el cable y el hilo');
    const usados = db.prepare('SELECT * FROM fibra_fusiones WHERE elemento_id = ? AND cable_a = 0 AND hilo_a = ?').all(e.id, p);
    if (usados.length && !(spl && cabeEnSplitter(spl, usados))) throw new Error(`El PON ${p} ya tiene salida (para sacar varias, usa el mismo splitter en todas)`);
    if (db.prepare('SELECT 1 FROM fibra_fusiones WHERE elemento_id = ? AND ((cable_a = ? AND hilo_a = ?) OR (cable_b = ? AND hilo_b = ?))').get(e.id, cb.id, hb, cb.id, hb)) throw new Error('Ese hilo ya está conectado aquí');
    return Number(db.prepare('INSERT INTO fibra_fusiones (elemento_id, cable_a, hilo_a, cable_b, hilo_b, nota, splitter) VALUES (?, 0, ?, ?, ?, ?, ?)').run(e.id, p, cb.id, hb, txt(v.nota, 120), spl).lastInsertRowid);
  }
  // Hilo que entra al splitter de la NAP
  if (v.a_nap) {
    if (e.tipo !== 'nap') throw new Error('Solo la NAP tiene splitter de entrada');
    const ca = db.prepare('SELECT * FROM fibra_cables WHERE id = ?').get(Number(v.cable_a)), ha = Math.round(num(v.hilo_a));
    if (!ca || !(ha >= 1 && ha <= ca.hilos)) throw new Error('Elige el cable y el hilo que entra');
    db.prepare('DELETE FROM fibra_fusiones WHERE elemento_id = ? AND cable_b = 0').run(e.id);
    return Number(db.prepare('INSERT INTO fibra_fusiones (elemento_id, cable_a, hilo_a, cable_b, hilo_b, nota) VALUES (?, ?, ?, 0, 1, ?)').run(e.id, ca.id, ha, txt(v.nota, 120)).lastInsertRowid);
  }
  const ca = db.prepare('SELECT * FROM fibra_cables WHERE id = ?').get(Number(v.cable_a)), cb = db.prepare('SELECT * FROM fibra_cables WHERE id = ?').get(Number(v.cable_b));
  if (!ca || !cb) throw new Error('Elige los dos cables');
  const ha = Math.round(num(v.hilo_a)), hb = Math.round(num(v.hilo_b));
  if (!(ha >= 1 && ha <= ca.hilos) || !(hb >= 1 && hb <= cb.hilos)) throw new Error('Ese hilo no existe en el cable');
  if (ca.id === cb.id && ha === hb) throw new Error('Es el mismo hilo');
  const ocupado = db.prepare('SELECT 1 FROM fibra_fusiones WHERE elemento_id = ? AND ((cable_a = ? AND hilo_a = ?) OR (cable_b = ? AND hilo_b = ?) OR (cable_a = ? AND hilo_a = ?) OR (cable_b = ? AND hilo_b = ?))')
    .get(e.id, ca.id, ha, ca.id, ha, cb.id, hb, cb.id, hb);
  if (ocupado) {
    // Un hilo puede salir a varios si pasa por el mismo splitter (1 entrada → N salidas)
    const conA = db.prepare('SELECT * FROM fibra_fusiones WHERE elemento_id = ? AND cable_a = ? AND hilo_a = ?').all(e.id, ca.id, ha);
    const bLibre = !db.prepare('SELECT 1 FROM fibra_fusiones WHERE elemento_id = ? AND ((cable_a = ? AND hilo_a = ?) OR (cable_b = ? AND hilo_b = ?))').get(e.id, cb.id, hb, cb.id, hb);
    const otros = db.prepare('SELECT 1 FROM fibra_fusiones WHERE elemento_id = ? AND cable_b = ? AND hilo_b = ?').get(e.id, ca.id, ha);
    if (!(spl && bLibre && !otros && conA.length && cabeEnSplitter(spl, conA)))
      throw new Error(spl ? 'Ese hilo ya está fusionado aquí, el splitter ya tiene todas sus salidas o esa rama ya está usada' : 'Uno de esos hilos ya está fusionado aquí. Si sale a varios, pon el splitter.');
  }
  return Number(db.prepare('INSERT INTO fibra_fusiones (elemento_id, cable_a, hilo_a, cable_b, hilo_b, nota, splitter) VALUES (?, ?, ?, ?, ?, ?, ?)').run(e.id, ca.id, ha, cb.id, hb, txt(v.nota, 120), spl).lastInsertRowid);
}
const borrarFusion = (id) => db.prepare('DELETE FROM fibra_fusiones WHERE id = ?').run(Number(id));
function ponerEnPuerto(napId, puerto, codigo) {
  const nap = db.prepare("SELECT * FROM fibra_elementos WHERE id = ? AND tipo = 'nap'").get(Number(napId));
  if (!nap) throw new Error('NAP no encontrada');
  const p = Math.round(num(puerto));
  const max = (JSON.parse(nap.datos || '{}').puertos) || 8;
  if (!(p >= 1 && p <= max)) throw new Error('Ese puerto no existe');
  db.prepare('UPDATE clientes SET nap_id = NULL, nap_puerto = NULL WHERE nap_id = ? AND nap_puerto = ?').run(nap.id, p);
  const q = String(codigo || '').trim();
  if (!q) return null; // puerto liberado
  const c = db.prepare("SELECT id, codigo, nombre FROM clientes WHERE (UPPER(codigo) = UPPER(?) OR pppoe_usuario = ?) AND estado != 'retirado'").get(q, q);
  if (!c) throw new Error(`No encontré el cliente "${q}"`);
  db.prepare('UPDATE clientes SET nap_id = ?, nap_puerto = ? WHERE id = ?').run(nap.id, p, c.id);
  return c;
}

module.exports = { guardarTipo, borrarTipo, perdidaSplitter, TIPOS, CABLES, USOS, COLORES, colorHilo, datos, guardarProyecto, borrarProyecto, guardarElemento, borrarElemento, guardarCable, borrarCable, fusionar, borrarFusion, ponerEnPuerto };
