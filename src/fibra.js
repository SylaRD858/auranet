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
for (const c of ['nap_id', 'nap_puerto']) if (!db.prepare('PRAGMA table_info(clientes)').all().some((x) => x.name === c)) db.exec(`ALTER TABLE clientes ADD COLUMN ${c} INTEGER`);

const TIPOS = { nap: 'NAP', mufa: 'Mufa', reserva: 'Reserva', poste: 'Poste', splitter: 'Splitter', otro: 'Otro' };
const CABLES = { troncal: 'Troncal', distribucion: 'Distribución', drop: 'Drop (al cliente)' };
const USOS = { libre: 'Libre', potencia: 'Lleva potencia', reservado: 'Reservado', danado: 'Dañado' };
// Código de colores de los hilos (TIA-598): se repite en cada tubo de 12
const COLORES = [['Azul', '#1f6feb'], ['Naranja', '#f28c28'], ['Verde', '#2e9e5b'], ['Marrón', '#8b5a2b'], ['Gris', '#8a94a6'], ['Blanco', '#f4f4f4'],
  ['Rojo', '#d64545'], ['Negro', '#222222'], ['Amarillo', '#f2c200'], ['Violeta', '#7b4bd1'], ['Rosa', '#f08bb4'], ['Aqua', '#2ec4c4']];
const colorHilo = (n) => { const c = COLORES[(n - 1) % 12]; return { nombre: c[0], hex: c[1], tubo: Math.ceil(n / 12) }; };

const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : null; };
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
  return { proyectos, elementos, cables, fusiones, enNap, TIPOS, CABLES, USOS, COLORES };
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
  const hilos = Math.max(1, Math.min(288, Math.round(num(v.hilos) || (antes ? antes.hilos : 12))));
  const info = hilosInfo(hilos, antes && antes.hilos_info, v.hilos_info);
  const vals = [num(v.proyecto_id) || null, txt(v.nombre, 80), CABLES[v.tipo] ? v.tipo : 'distribucion', hilos, JSON.stringify(puntos), largo(puntos), JSON.stringify(info), txt(v.notas, 500)];
  if (antes) { db.prepare('UPDATE fibra_cables SET proyecto_id = ?, nombre = ?, tipo = ?, hilos = ?, puntos = ?, metros = ?, hilos_info = ?, notas = ? WHERE id = ?').run(...vals, antes.id); return antes.id; }
  return Number(db.prepare('INSERT INTO fibra_cables (proyecto_id, nombre, tipo, hilos, puntos, metros, hilos_info, notas, grabado, quien) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...vals, v.grabado ? 1 : 0, quien || null).lastInsertRowid);
}
function borrarCable(id) {
  db.prepare('DELETE FROM fibra_fusiones WHERE cable_a = ? OR cable_b = ?').run(Number(id), Number(id));
  db.prepare('DELETE FROM fibra_cables WHERE id = ?').run(Number(id));
}

// ---------- fusiones y puertos ----------
function fusionar(v) {
  const e = db.prepare('SELECT * FROM fibra_elementos WHERE id = ?').get(Number(v.elemento_id));
  if (!e) throw new Error('Elemento no encontrado');
  const ca = db.prepare('SELECT * FROM fibra_cables WHERE id = ?').get(Number(v.cable_a)), cb = db.prepare('SELECT * FROM fibra_cables WHERE id = ?').get(Number(v.cable_b));
  if (!ca || !cb) throw new Error('Elige los dos cables');
  const ha = Math.round(num(v.hilo_a)), hb = Math.round(num(v.hilo_b));
  if (!(ha >= 1 && ha <= ca.hilos) || !(hb >= 1 && hb <= cb.hilos)) throw new Error('Ese hilo no existe en el cable');
  if (ca.id === cb.id && ha === hb) throw new Error('Es el mismo hilo');
  const ocupado = db.prepare('SELECT 1 FROM fibra_fusiones WHERE elemento_id = ? AND ((cable_a = ? AND hilo_a = ?) OR (cable_b = ? AND hilo_b = ?) OR (cable_a = ? AND hilo_a = ?) OR (cable_b = ? AND hilo_b = ?))')
    .get(e.id, ca.id, ha, ca.id, ha, cb.id, hb, cb.id, hb);
  if (ocupado) throw new Error('Uno de esos hilos ya está fusionado aquí');
  return Number(db.prepare('INSERT INTO fibra_fusiones (elemento_id, cable_a, hilo_a, cable_b, hilo_b, nota) VALUES (?, ?, ?, ?, ?, ?)').run(e.id, ca.id, ha, cb.id, hb, txt(v.nota, 120)).lastInsertRowid);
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

module.exports = { TIPOS, CABLES, USOS, COLORES, colorHilo, datos, guardarProyecto, borrarProyecto, guardarElemento, borrarElemento, guardarCable, borrarCable, fusionar, borrarFusion, ponerEnPuerto };
