// Fibra (FTTH) en el mapa: cables con sus hilos, NAP, mufas, reservas, postes y splitters, sus fusiones,
// y proyectos (lo que está en diseño y lo que ya está montado).
const { db, dbPrincipal, empresaActual, registrar } = require('./db');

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
// Lado del cable en la caja: 'ini' (hacia donde empieza el dibujo) o 'fin'. NULL = fusión vieja (no corta el hilo).
columna('fibra_fusiones', 'lado_a', 'TEXT'); columna('fibra_fusiones', 'lado_b', 'TEXT');
// Splitters dentro de una caja (NAP, mufa, OLT). En una fusión se guardan como cable = -id, hilo = puerto (0 = entrada).
// Cables que pasan cerca de una caja sin entrar en ella: por esa caja sus hilos siguen derecho
db.exec('CREATE TABLE IF NOT EXISTS fibra_pasan (elemento_id INTEGER NOT NULL, cable_id INTEGER NOT NULL, PRIMARY KEY (elemento_id, cable_id))');
columna('fibra_pasan', 'pasa', 'INTEGER NOT NULL DEFAULT 1'); // 1 = pasa de largo, 0 = entra a la caja (lo eligió el usuario)
db.exec(`CREATE TABLE IF NOT EXISTS fibra_splitters (id INTEGER PRIMARY KEY, elemento_id INTEGER NOT NULL, tipo TEXT NOT NULL, nombre TEXT,
  creado TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);
columna('fibra_splitters', 'orden', 'INTEGER'); // orden en el medio de la caja (se sube o baja)
for (const c of ['nap_id', 'nap_puerto']) if (!db.prepare('PRAGMA table_info(clientes)').all().some((x) => x.name === c)) db.exec(`ALTER TABLE clientes ADD COLUMN ${c} INTEGER`);

// 'olt' es la Central: adentro van una o varias OLT del sistema, ODF y los cables que salen
const TIPOS = { olt: 'Central', nap: 'NAP', mufa: 'Mufa', reserva: 'Reserva', poste: 'Poste', splitter: 'Splitter', otro: 'Otro' };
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
// Splitter de los puertos de la NAP: el que se le puso, o si no, 1xN según sus puertos (estimado)
const splitterNap = (e) => { const d = e.datos || {}; return d.splitter && !splitterDe(d.splitter).error ? d.splitter : '1x' + (d.puertos || 8); };
const perdidaSplitter = (t) => { const x = splitterDe(t); return x && !x.error ? x.perdida || 0 : 0; };
const salidasSplitter0 = (t) => { const x = splitterDe(t); return x && !x.error ? x.salidas : 0; };
// ODF (patch panel) de la central: "ODF 24". Cada puerto tiene frente (k, hacia la OLT) y atrás (1000 + k, hacia el cable).
const odfDe = (t) => { const m = /^ODF\s*(\d{1,3})$/i.exec(String(t || '').trim()); return m ? Number(m[1]) : 0; };
const PERDIDA_ODF = 0.5;
const salidasSplitter = (t) => odfDe(t) || salidasSplitter0(t);
// OLT dentro de la central. Cada una tiene un "slot" fijo; el PON se guarda como slot * 1000 + puerto (la primera, slot 0, queda como antes).
function oltsDe(e) {
  const d = (typeof e.datos === 'string' ? (() => { try { return JSON.parse(e.datos || '{}'); } catch { return {}; } })() : e.datos) || {};
  if (Array.isArray(d.olts)) return d.olts;
  return [{ slot: 0, olt_id: d.olt_id || null, puertos: d.puertos || 8, potencia: d.potencia ?? 5, potencias: d.potencias || [] }];
}
const ponDe = (h) => ({ slot: Math.floor(h / 1000), n: h % 1000 });
function ponValido(e, h) { const { slot, n } = ponDe(h), o = oltsDe(e).find((x) => x.slot === slot); return !!(o && n >= 1 && n <= (o.puertos || 8)); }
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
  let olts = []; try { olts = db.prepare(`SELECT o.id, o.nombre, o.modelo, (SELECT COUNT(*) FROM onus u WHERE u.olt_id = o.id AND u.estado = 'en_linea') en_linea,
    (SELECT COUNT(*) FROM onus u WHERE u.olt_id = o.id AND u.estado != 'eliminada') total, (SELECT MAX(pon) FROM onus u WHERE u.olt_id = o.id) pons FROM olts o ORDER BY o.nombre`).all(); } catch { /* sin OLT */ }
  const splitters = db.prepare('SELECT * FROM fibra_splitters ORDER BY COALESCE(orden, id), id').all().map((x) => { const no = odfDe(x.tipo); return no ? { ...x, odf: no, salidas: no, perdidas: [] } : { ...x, salidas: salidasSplitter(x.tipo), perdidas: Array.from({ length: salidasSplitter(x.tipo) }, (_, i) => perdidaSalida(x.tipo, i + 1)) }; });
  for (const e of elementos) if (e.tipo === 'olt') e.datos = { ...e.datos, olts: oltsDe(e) }; // la central siempre con su lista de OLT
  const pasan = db.prepare('SELECT * FROM fibra_pasan').all();
  return { proyectos, elementos, cables, fusiones, enNap, tipos, olts, splitters, pasan, cajas: cajasDe(elementos, cables, fusiones, pasan), potencia: potencias(elementos, cables, fusiones, tipos, splitters, pasan), SPLITTERS, TIPOS, CABLES, USOS, COLORES, PERDIDA };
}

// ---------- tipos de fibra (catálogo para elegir al desplegar) ----------
function tiposFibra() {
  // En cada empresa se ponen de ejemplo los tipos de fibra de la principal (una vez; luego cada empresa edita los suyos)
  if (empresaActual() && !db.prepare("SELECT 1 FROM config WHERE clave = 'fibra_tipos_principal'").get()) {
    const hay = new Set(db.prepare('SELECT nombre FROM fibra_tipos').all().map((t) => t.nombre.toLowerCase()));
    const ins = db.prepare('INSERT INTO fibra_tipos (nombre, uso, hilos, atenuacion, notas) VALUES (?, ?, ?, ?, ?)');
    for (const t of dbPrincipal.prepare('SELECT * FROM fibra_tipos ORDER BY id').all()) if (!hay.has(t.nombre.toLowerCase())) ins.run(t.nombre, t.uso, t.hilos, t.atenuacion, t.notas);
    db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('fibra_tipos_principal', '1')").run();
  }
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
function posEnCable(pts, lugar) { return posYdist(pts, lugar).pos; }
function posYdist(pts, lugar) {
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
  return mejor;
}
// Pérdida de cada salida de un splitter de caja: "1x8" igual en todas; "10/90" salida 1 = rama chica, 2 = grande
function perdidaSalida(tipo, puerto) {
  const x = splitterDe(tipo); if (!x || x.error) return 0;
  if (!x.desb) return x.perdida;
  const [pc, pg] = DESB[Number(x.familia.split('/')[0])];
  return puerto === 1 ? pc : pg;
}
// Una punta de fusión: hilo de cable (con su lado), puerto PON, entrada al splitter de la NAP o puerto de un splitter de caja
function punta(f, s, E) {
  const cab = s === 'a' ? f.cable_a : f.cable_b, h = s === 'a' ? f.hilo_a : f.hilo_b, lado = (s === 'a' ? f.lado_a : f.lado_b) || null;
  if (cab > 0) return { t: 'c', cable: cab, hilo: h, lado, k: 'c:' + cab + ':' + h + ':' + (lado || 'x') };
  if (cab < 0) return { t: 's', id: -cab, puerto: h, k: 's:' + -cab + ':' + h };
  return E && E.tipo === 'olt' ? { t: 'pon', n: h, k: 'pon:' + h } : { t: 'nap', k: 'nap' };
}
const LADO_CERCA = 15, CAJA_CERCA = 30, ENCIMA = 8;
// ¿El cable pasa de largo por esta caja (sus hilos siguen derecho) o entra en ella (solo sigue lo fusionado)?
// Lo que el usuario marcó manda; si la caja tiene fusiones viejas (sin lado) del cable, pasa; si tiene fusiones con lado, entra;
// si no, entra cuando la caja está encima del cable (≤ 8 m) y pasa de largo cuando solo está cerca.
function reglaPasa(fusiones, pasan) {
  const marcado = new Map(pasan.map((x) => [x.elemento_id + ':' + x.cable_id, x.pasa !== 0])), viejas = new Set(), conLado = new Set();
  for (const f of fusiones) for (const [c, l] of [[f.cable_a, f.lado_a], [f.cable_b, f.lado_b]]) if (c > 0) (l ? conLado : viejas).add(f.elemento_id + ':' + c);
  return (eId, cab, d) => { const k = eId + ':' + cab; if (marcado.has(k)) return marcado.get(k); if (viejas.has(k)) return true; if (conLado.has(k)) return false; return d > ENCIMA; };
}
// Lados del cable en una caja. Si la caja está cerca de una punta del cable, el cable termina (o empieza) ahí, salvo que otra caja
// esté todavía más cerca de esa punta: entonces la punta es de esa otra caja (ej. la OLT) y por esta el cable pasa.
function ladosDe(c, e, cajas) {
  const { pos, d } = posYdist(c.puntos, [e.lat, e.lng]), m = c.metros || largo(c.puntos);
  if (!cajas) cajas = db.prepare('SELECT * FROM fibra_elementos').all().filter((x) => ES_CAJA.includes(x.tipo));
  const otras = () => cajas.filter((x) => x.id !== e.id).map((x) => posYdist(c.puntos, [x.lat, x.lng])).filter((x) => x.d <= CAJA_CERCA);
  let ini = true, fin = true;
  if (pos < LADO_CERCA && !otras().some((x) => x.pos < pos)) ini = false;
  if (m - pos < LADO_CERCA && !otras().some((x) => x.pos > pos)) fin = false;
  const lados = ini && fin ? ['ini', 'fin'] : ini ? ['ini'] : fin ? ['fin'] : [pos < m / 2 ? 'fin' : 'ini'];
  return { pos, d, lados };
}
// La luz sale de la OLT y viaja por los hilos. En cada caja donde el hilo tiene una fusión con lado, se corta ahí y sigue solo
// por las fusiones (y los splitters de la caja). Las fusiones viejas, sin lado, no cortan: el hilo sigue derecho como antes.
function oltNombre(id) { try { const o = db.prepare('SELECT nombre FROM olts WHERE id = ?').get(id); return o ? o.nombre : null; } catch { return null; } }
function potencias(elementos, cables, fusiones, tipos, splitters = [], pasan = []) {
  const E = new Map(elementos.map((e) => [e.id, e])), C = new Map(cables.map((c) => [c.id, c])), T = new Map(tipos.map((t) => [t.id, t]));
  const S = new Map(splitters.map((x) => [x.id, x]));
  const aten = (c) => { const t = T.get(c.tipo_fibra_id); return t ? t.atenuacion : 0.35; };
  const posC = new Map(), pos = (c, e) => { const k = c.id + '/' + e.id; if (!posC.has(k)) posC.set(k, posEnCable(c.puntos, [e.lat, e.lng])); return posC.get(k); };
  const r2 = (x) => Math.round(x * 100) / 100;
  const hilos = {}, naps = {}, enElemento = {}, puntas = {}, mejor = {}, llegan = {}, entran = {};
  const entra = (eId, k) => ((entran[eId] = entran[eId] || {})[k] = 1); // por esta punta la luz llega a la caja (no sale)
  // cajas a menos de 30 m de cada cable (por ahí el hilo pasa derecho si no tiene fusión)
  const cajasT = elementos.filter((e) => ES_CAJA.includes(e.tipo)), cercaC = new Map();
  const cerca = (c) => { if (!cercaC.has(c.id)) cercaC.set(c.id, cajasT.map((e) => { const d = posYdist(c.puntos, [e.lat, e.lng]).d; distC.set(e.id + ':' + c.id, d); return d <= CAJA_CERCA ? e.id : null; }).filter((x) => x != null)); return cercaC.get(c.id); };
  // fusiones por elemento y por punta, y elementos con fusiones en cada hilo
  // Un cable que pasa por una caja entra en ella: sus hilos solo siguen si se fusionan. Siguen derecho si se marcó
  // "pasa de largo" o si la caja tiene fusiones de antes (sin lado) de ese cable, para no cortar lo que ya estaba.
  const porPunta = new Map(), enHilo = new Map(), pasa = reglaPasa(fusiones, pasan), distC = new Map();
  for (const f of fusiones) {
    const e = E.get(f.elemento_id); if (!e) continue;
    for (const s of ['a', 'b']) {
      const p = punta(f, s, e), kk = e.id + '|' + (p.t === 'c' ? 'c:' + p.cable + ':' + p.hilo : p.k);
      if (!porPunta.has(kk)) porPunta.set(kk, []); porPunta.get(kk).push({ f, s, p });
      if (p.t === 'c') { const kh = p.cable + ':' + p.hilo; if (!enHilo.has(kh)) enHilo.set(kh, new Set()); enHilo.get(kh).add(e.id); }
    }
  }
  const marcar = (eId, k, dbm) => { const m = (puntas[eId] = puntas[eId] || {}); if (m[k] == null || m[k] < dbm) m[k] = r2(dbm); };
  let pasos = 0;
  // La luz está en una punta de la caja (ya pasó la fusión) y sigue hacia afuera de esa punta
  function entrar(e, p, dbm, origen) {
    if (++pasos > 50000) return;
    marcar(e.id, p.t === 'c' ? 'c:' + p.cable + ':' + p.hilo + ':' + (p.lado || 'x') : p.k, dbm);
    if (p.t === 'c') return salir(p.cable, p.hilo, e, p.lado === 'fin' ? 1 : p.lado === 'ini' ? -1 : 0, dbm, origen);
    if (p.t === 'nap') { if (e.tipo === 'nap') { const sal = dbm - perdidaSplitter(splitterNap(e)); if (!naps[e.id] || naps[e.id].entrada < dbm) naps[e.id] = { entrada: r2(dbm + PERDIDA.fusion), salida: r2(sal), origen }; } return; }
    if (p.t === 's' && odfDe((S.get(p.id) || {}).tipo)) { // ODF: del frente pasa atrás (y al revés) con la pérdida del conector
      const otro = p.puerto > 1000 ? p.puerto - 1000 : p.puerto + 1000, q = { t: 's', id: p.id, puerto: otro, k: 's:' + p.id + ':' + otro }, v = dbm - PERDIDA_ODF;
      marcar(e.id, q.k, v); cruzar(e, q, v, origen, null); return;
    }
    if (p.t === 's' && p.puerto === 0) {
      const sp = S.get(p.id); if (!sp) return;
      for (let k = 1; k <= salidasSplitter(sp.tipo); k++) { const v = dbm - perdidaSalida(sp.tipo, k); marcar(e.id, 's:' + sp.id + ':' + k, v); cruzar(e, { t: 's', id: sp.id, puerto: k, k: 's:' + sp.id + ':' + k }, v, origen, null); }
    }
  }
  // La luz llega a una punta y pasa por sus fusiones a la otra punta
  function cruzar(e, p, dbm, origen, ladoLlega, viaF) {
    const kk = e.id + '|' + (p.t === 'c' ? 'c:' + p.cable + ':' + p.hilo : p.k);
    let corta = false;
    for (const { f, s, p: q } of porPunta.get(kk) || []) {
      if (f === viaF) continue;
      if (p.t === 'c' && q.lado && ladoLlega && q.lado !== ladoLlega) continue;
      if (p.t === 'c' && q.lado) corta = true;
      const otra = punta(f, s === 'a' ? 'b' : 'a', e);
      entrar(e, otra, dbm - PERDIDA.fusion - perdidaSplitter(f.splitter), origen, f);
    }
    return corta;
  }
  // La luz sale de la caja e0 por un hilo: dir 1 hacia el final del cable, -1 hacia el comienzo, 0 = fusión vieja (a los dos lados)
  function salir(cab, h, e0, dir, dbm, origen) {
    const c = C.get(cab); if (!c) return;
    const k = cab + ':' + h + ':' + e0.id + ':' + dir;
    if (mejor[k] != null && mejor[k] >= dbm - 0.01) return; mejor[k] = dbm;
    const p0 = pos(c, e0), m = c.metros || largo(c.puntos), a = aten(c);
    const ids = new Set([...(enHilo.get(cab + ':' + h) || []), ...cerca(c)]); ids.delete(e0.id);
    const cajas = [...ids].map((id) => E.get(id)).map((e) => ({ e, p: pos(c, e) }));
    let fin = { 1: m, '-1': 0 };
    for (const d of dir ? [dir] : [1, -1]) {
      const l = cajas.filter((x) => (d > 0 ? x.p >= p0 : x.p <= p0)).sort((x, y) => d * (x.p - y.p));
      for (const { e, p } of l) {
        const aqui = dbm - a * Math.abs(p - p0) / 1000, llega = d > 0 ? 'ini' : 'fin';
        const aquiF = porPunta.get(e.id + '|c:' + cab + ':' + h) || [];
        const ll = (llegan[e.id] = llegan[e.id] || {}); if (!ll[cab]) ll[cab] = llega;
        entra(e.id, 'c:' + cab + ':' + h + ':' + llega);
        if (!aquiF.length) {
          // el cable entra a esta caja: el hilo sin fusión se queda en el lado que entra
          if (!pasa(e.id, cab, distC.get(e.id + ':' + cab) ?? 0)) { marcar(e.id, 'c:' + cab + ':' + h + ':' + llega, aqui); fin[d] = p; break; }
          marcar(e.id, 'c:' + cab + ':' + h + ':ini', aqui); marcar(e.id, 'c:' + cab + ':' + h + ':fin', aqui); continue; // pasa derecho
        }
        if (!aquiF.some((x) => !x.p.lado || x.p.lado === llega) && !aquiF.some((x) => x.p.lado)) continue;
        (enElemento[e.id] = enElemento[e.id] || []).push({ cable: cab, hilo: h, lado: llega, dbm: r2(aqui) });
        marcar(e.id, 'c:' + cab + ':' + h + ':' + llega, aqui);
        cruzar(e, { t: 'c', cable: cab, hilo: h }, aqui, origen, llega);
        if (aquiF.some((x) => x.p.lado)) { fin[d] = p; break; } // el hilo está cortado en esta caja
      }
    }
    const lejos = dir ? fin[dir] : (Math.abs(m - p0) >= p0 ? fin[1] : fin[-1]);
    const ant = hilos[cab + ':' + h];
    if (!ant || ant.entrada < dbm) hilos[cab + ':' + h] = { entrada: r2(dbm), salida: r2(dbm - a * Math.abs(lejos - p0) / 1000), elemento: e0.id, origen };
  }
  // salidas de cada OLT
  for (const f of fusiones) {
    const e = E.get(f.elemento_id); if (!e || e.tipo !== 'olt') continue;
    for (const s of ['a', 'b']) {
      const p = punta(f, s, e); if (p.t !== 'pon') continue;
      const { slot, n } = ponDe(p.n), o = oltsDe(e).find((x) => x.slot === slot); if (!o) continue;
      const base = num((o.potencias || [])[n - 1]) ?? num(o.potencia) ?? 5;
      marcar(e.id, p.k, base);
      const nomO = o.nombre || (o.olt_id && oltNombre(o.olt_id)) || 'OLT ' + (slot + 1);
      entrar(e, punta(f, s === 'a' ? 'b' : 'a', e), base - PERDIDA.fusion - perdidaSplitter(f.splitter), `${e.nombre || 'Central'} · ${nomO} · PON ${n}`, f);
    }
  }
  return { hilos, naps, enElemento, puntas, llegan, entran };
}
// Cables que pasan por (o cerca de) cada caja, con sus lados y hacia qué elemento va cada lado
const ES_CAJA = ['olt', 'nap', 'mufa', 'splitter', 'otro'];
const nombreCaja = (e) => e.nombre || TIPOS[e.tipo] + ' #' + e.id;
function cajasDe(elementos, cables, fusiones, pasan = []) {
  const pasa = reglaPasa(fusiones, pasan);
  const out = {}, cajas = elementos.filter((e) => ES_CAJA.includes(e.tipo));
  const fusionados = new Set(); for (const f of fusiones) { if (f.cable_a > 0) fusionados.add(f.elemento_id + ':' + f.cable_a); if (f.cable_b > 0) fusionados.add(f.elemento_id + ':' + f.cable_b); }
  for (const c of cables) {
    const en = cajas.map((e) => ({ e, ...ladosDe(c, e, cajas) })).filter((x) => x.d <= CAJA_CERCA || fusionados.has(x.e.id + ':' + c.id));
    for (const x of en) {
      const hacia = {};
      // la caja siguiente es una donde el cable entra (no una por donde solo pasa de largo)
      const entra = (y) => y !== x && y.d <= CAJA_CERCA && !(y.lados.length === 2 && pasa(y.e.id, c.id, y.d));
      const antes = en.filter((y) => entra(y) && y.pos < x.pos).sort((p, q) => q.pos - p.pos)[0];
      const despues = en.filter((y) => entra(y) && y.pos > x.pos).sort((p, q) => p.pos - q.pos)[0];
      if (x.lados.includes('ini')) hacia.ini = antes ? nombreCaja(antes.e) : null;
      if (x.lados.includes('fin')) hacia.fin = despues ? nombreCaja(despues.e) : null;
      (out[x.e.id] = out[x.e.id] || []).push({ cable: c.id, pos: Math.round(x.pos), d: Math.round(x.d), lados: x.lados, hacia, pasa: x.lados.length === 2 && pasa(x.e.id, c.id, x.d) });
    }
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => a.d - b.d);
  return out;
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
  if (id && v.tipo !== 'olt') { const a = db.prepare('SELECT tipo FROM fibra_elementos WHERE id = ?').get(Number(id)); if (a && a.tipo === 'olt') db.prepare('DELETE FROM fibra_fusiones WHERE elemento_id = ? AND cable_a = 0').run(Number(id)); }
  const tipo = TIPOS[v.tipo] ? v.tipo : 'otro';
  const lat = num(v.lat), lng = num(v.lng);
  if (lat == null || lng == null) throw new Error('Falta la ubicación');
  const d = {};
  if (tipo === 'olt') {
    let lista = v.olts; if (typeof lista === 'string') { try { lista = JSON.parse(lista); } catch { lista = null; } }
    if (!Array.isArray(lista)) lista = [{ slot: 0, olt_id: v.olt_id, puertos: v.puertos, potencia: v.potencia, potencias: v.potencias }];
    const antes = id ? db.prepare('SELECT * FROM fibra_elementos WHERE id = ?').get(Number(id)) : null;
    const viejas = antes && antes.tipo === 'olt' ? oltsDe(antes) : [];
    let sig = Math.max(-1, ...viejas.map((o) => o.slot), ...lista.map((o) => (Number.isInteger(o.slot) ? o.slot : -1))) + 1;
    const usados = new Set();
    d.olts = lista.slice(0, 16).map((o) => {
      const slot = Number.isInteger(o.slot) && o.slot >= 0 ? o.slot : sig++;
      const puertos = Math.max(1, Math.min(128, Math.round(num(o.puertos) || 8))), potencia = num(o.potencia) ?? 5;
      let ps = o.potencias; if (typeof ps === 'string') ps = ps.split(',');
      const oid = num(o.olt_id) || null;
      if (oid && usados.has(oid)) throw new Error('Pusiste la misma OLT dos veces');
      if (oid) usados.add(oid);
      return { slot, olt_id: oid, nombre: txt(o.nombre, 40), puertos, potencia, potencias: Array.from({ length: puertos }, (_, i) => { const x = Array.isArray(ps) ? num(ps[i]) : null; return x == null || x === potencia ? null : x; }) };
    });
    if (!d.olts.length) throw new Error('La central necesita al menos una OLT');
    // Una OLT del sistema está en una sola central
    for (const oid of usados) {
      const otra = db.prepare("SELECT id, nombre, datos FROM fibra_elementos WHERE tipo = 'olt' AND id != ?").all(Number(id) || 0).find((x) => oltsDe(x).some((o) => o.olt_id === oid));
      if (otra) throw new Error('Esa OLT ya está en la central ' + (otra.nombre || '#' + otra.id));
    }
    // Las OLT que se quitaron (o los PON que sobran) sueltan sus conexiones
    if (antes) for (const f of db.prepare('SELECT * FROM fibra_fusiones WHERE elemento_id = ? AND cable_a = 0').all(antes.id)) if (!ponValido({ datos: d }, f.hilo_a)) db.prepare('DELETE FROM fibra_fusiones WHERE id = ?').run(f.id);
  }
  if (tipo === 'nap') { d.puertos = Math.max(1, Math.min(64, Math.round(num(v.puertos) || 8))); d.splitter = txt(v.splitter, 20) || '1x' + d.puertos; } // la NAP ya trae su splitter según los puertos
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
  db.prepare('DELETE FROM fibra_splitters WHERE elemento_id = ?').run(Number(id));
  db.prepare('DELETE FROM fibra_pasan WHERE elemento_id = ?').run(Number(id));
  db.prepare('UPDATE clientes SET nap_id = NULL, nap_puerto = NULL WHERE nap_id = ?').run(Number(id));
  db.prepare('DELETE FROM fibra_elementos WHERE id = ?').run(Number(id));
}

// OLT del sistema que ya están dentro de una central (en el mapa salen solo como la central)
function oltsEnCentral() {
  const r = new Map();
  for (const e of db.prepare("SELECT * FROM fibra_elementos WHERE tipo = 'olt'").all()) for (const o of oltsDe(e)) if (o.olt_id) r.set(o.olt_id, e);
  return r;
}
// Si hay una sola OLT en el sistema y una sola central sin OLT unida, se unen solas (una vez)
function unirOltUnica() {
  let olts = []; try { olts = db.prepare('SELECT id FROM olts').all(); } catch { return; }
  const cs = db.prepare("SELECT * FROM fibra_elementos WHERE tipo = 'olt'").all();
  if (olts.length !== 1 || cs.length !== 1) return;
  const c = cs[0], l = oltsDe(c);
  if (l.some((o) => o.olt_id) || l.length !== 1) return;
  l[0].olt_id = olts[0].id;
  const d = JSON.parse(c.datos || '{}'); delete d.olt_id; delete d.puertos; delete d.potencia; delete d.potencias; d.olts = l;
  db.prepare('UPDATE fibra_elementos SET datos = ? WHERE id = ?').run(JSON.stringify(d), c.id);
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
  db.prepare('DELETE FROM fibra_pasan WHERE cable_id = ?').run(Number(id));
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
    if (e.tipo !== 'olt') throw new Error('Los puertos PON son de la central');
    const p = Math.round(num(v.puerto)), cb = db.prepare('SELECT * FROM fibra_cables WHERE id = ?').get(Number(v.cable_b)), hb = Math.round(num(v.hilo_b));
    if (!ponValido(e, p)) throw new Error('Ese puerto PON no existe');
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
// ---------- caja gráfica: conectar dos puntas, parear en lote, splitters de caja ----------
function leerPunta(e, x) {
  x = x || {};
  if (x.t === 'pon') { const n = Math.round(num(x.n)); if (e.tipo !== 'olt' || !ponValido(e, n)) throw new Error('Ese puerto PON no existe'); return { cable: 0, hilo: n, lado: null, t: 'pon' }; }
  if (x.t === 'nap') { if (e.tipo !== 'nap') throw new Error('Solo la NAP tiene splitter de puertos'); return { cable: 0, hilo: 1, lado: null, t: 'nap' }; }
  if (x.t === 's') {
    const sp = db.prepare('SELECT * FROM fibra_splitters WHERE id = ? AND elemento_id = ?').get(Number(x.id), e.id); if (!sp) throw new Error('Ese splitter no está en esta caja');
    const p = Math.round(num(x.puerto)), no = odfDe(sp.tipo);
    if (no ? !((p >= 1 && p <= no) || (p >= 1001 && p <= 1000 + no)) : !(p >= 0 && p <= salidasSplitter(sp.tipo))) throw new Error(no ? 'Ese puerto del ODF no existe' : 'Ese puerto del splitter no existe');
    return { cable: -sp.id, hilo: p, lado: null, t: 's' };
  }
  const c = db.prepare('SELECT * FROM fibra_cables WHERE id = ?').get(Number(x.cable)); if (!c) throw new Error('Cable no encontrado');
  const h = Math.round(num(x.hilo)); if (!(h >= 1 && h <= c.hilos)) throw new Error('Ese hilo no existe en el cable');
  const { lados } = ladosDe({ ...c, puntos: JSON.parse(c.puntos) }, e);
  const lado = lados.includes(x.lado) ? x.lado : lados.length === 1 ? lados[0] : null;
  if (!lado) throw new Error('Di por qué lado del cable');
  return { cable: c.id, hilo: h, lado, t: 'c' };
}
function puntaOcupada(e, p) {
  const fs = db.prepare('SELECT * FROM fibra_fusiones WHERE elemento_id = ? AND ((cable_a = ? AND hilo_a = ?) OR (cable_b = ? AND hilo_b = ?))').all(e.id, p.cable, p.hilo, p.cable, p.hilo);
  if (p.t !== 'c') return fs.length > 0;
  return fs.some((f) => { const l = f.cable_a === p.cable && f.hilo_a === p.hilo ? f.lado_a : f.lado_b; return !l || l === p.lado; });
}
function conectar(v) {
  const e = db.prepare('SELECT * FROM fibra_elementos WHERE id = ?').get(Number(v.elemento_id)); if (!e) throw new Error('Caja no encontrada');
  let a = leerPunta(e, v.a), b = leerPunta(e, v.b);
  if (a.cable === b.cable && a.hilo === b.hilo && a.lado === b.lado) throw new Error('Es la misma punta');
  if (a.cable < 0 && a.cable === b.cable) throw new Error('No se conecta un splitter consigo mismo');
  for (const p of [a, b]) if (puntaOcupada(e, p)) throw new Error(p.t === 'c' ? 'Ese hilo ya está conectado en esta caja por ese lado' : p.t === 'nap' ? 'El splitter de la NAP ya tiene entrada' : p.t === 'pon' ? 'Ese PON ya está conectado' : 'Ese puerto del splitter ya está conectado');
  if (b.t === 'pon' || a.t === 'nap') [a, b] = [b, a]; // el PON siempre del lado a y la NAP del lado b (como las fusiones de antes)
  return Number(db.prepare('INSERT INTO fibra_fusiones (elemento_id, cable_a, hilo_a, lado_a, cable_b, hilo_b, lado_b, nota) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(e.id, a.cable, a.hilo, a.lado, b.cable, b.hilo, b.lado, txt(v.nota, 120)).lastInsertRowid);
}
// Lado de un pareo: hilos de un cable, PON de una OLT de la central, o frente/atrás de un ODF
function grupoPunta(X, n) {
  if (X.t === 'pon') return { t: 'pon', n: (Math.round(num(X.slot)) || 0) * 1000 + n };
  if (X.t === 'odf') return { t: 's', id: Number(X.id), puerto: (X.cara === 'b' ? 1000 : 0) + n };
  return { t: 'c', cable: X.cable, lado: X.lado, hilo: n };
}
const grupoNombre = (X, n) => (X.t === 'pon' ? 'PON ' + n : X.t === 'odf' ? 'ODF ' + n : 'Hilo ' + n);
function parear(v) {
  const n = Math.round(num(v.cantidad)), A = v.a || {}, B = v.b || {};
  if (!(n >= 1 && n <= 288)) throw new Error('¿Cuántos hilos?');
  const da = Math.round(num(A.desde)) || 1, dbb = Math.round(num(B.desde)) || 1;
  db.exec('BEGIN');
  try {
    for (let i = 0; i < n; i++) {
      try { conectar({ elemento_id: v.elemento_id, a: grupoPunta(A, da + i), b: grupoPunta(B, dbb + i) }); }
      catch (err) { throw new Error(`${grupoNombre(A, da + i)} con ${grupoNombre(B, dbb + i)}: ${err.message}`); }
    }
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  return n;
}
function guardarSplitterCaja(v) {
  const e = db.prepare('SELECT * FROM fibra_elementos WHERE id = ?').get(Number(v.elemento_id)); if (!e) throw new Error('Caja no encontrada');
  const no = odfDe(v.tipo) || (String(v.tipo || '').toLowerCase() === 'odf' ? Math.round(num(v.puertos) || 24) : 0);
  if (no) { if (!(no >= 1 && no <= 144)) throw new Error('El ODF tiene de 1 a 144 puertos'); return Number(db.prepare('INSERT INTO fibra_splitters (elemento_id, tipo, nombre) VALUES (?, ?, ?)').run(e.id, 'ODF ' + no, txt(v.nombre, 40)).lastInsertRowid); }
  const x = splitterDe(v.tipo); if (!x || x.error) throw new Error((x && x.error) || 'Elige el splitter');
  return Number(db.prepare('INSERT INTO fibra_splitters (elemento_id, tipo, nombre) VALUES (?, ?, ?)').run(e.id, x.familia, txt(v.nombre, 40)).lastInsertRowid);
}
function pasaDeLargo(v) {
  const e = Number(v.elemento_id), c = Number(v.cable);
  if (!db.prepare('SELECT 1 FROM fibra_elementos WHERE id = ?').get(e) || !db.prepare('SELECT 1 FROM fibra_cables WHERE id = ?').get(c)) throw new Error('No encontré la caja o el cable');
  db.prepare('INSERT OR REPLACE INTO fibra_pasan (elemento_id, cable_id, pasa) VALUES (?, ?, ?)').run(e, c, v.pasa ? 1 : 0);
}
// Subir (-1) o bajar (1) un splitter u ODF dentro de la caja
function moverSplitterCaja(id, dir) {
  const sp = db.prepare('SELECT * FROM fibra_splitters WHERE id = ?').get(Number(id)); if (!sp) throw new Error('No encontré ese componente');
  const l = db.prepare('SELECT id FROM fibra_splitters WHERE elemento_id = ? ORDER BY COALESCE(orden, id), id').all(sp.elemento_id).map((x) => x.id);
  const i = l.indexOf(sp.id), j = i + (Number(dir) < 0 ? -1 : 1);
  if (j < 0 || j >= l.length) return;
  [l[i], l[j]] = [l[j], l[i]];
  const up = db.prepare('UPDATE fibra_splitters SET orden = ? WHERE id = ?'); l.forEach((x, k) => up.run(k + 1, x));
}
function borrarSplitterCaja(id) {
  db.prepare('DELETE FROM fibra_fusiones WHERE cable_a = ? OR cable_b = ?').run(-Number(id), -Number(id));
  db.prepare('DELETE FROM fibra_splitters WHERE id = ?').run(Number(id));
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

module.exports = { moverSplitterCaja, unirOltUnica, oltsDe, odfDe, ponDe, oltsEnCentral, tiposFibra, pasaDeLargo, conectar, parear, guardarSplitterCaja, borrarSplitterCaja, potencias, cajasDe, guardarTipo, borrarTipo, perdidaSplitter, TIPOS, CABLES, USOS, COLORES, colorHilo, datos, guardarProyecto, borrarProyecto, guardarElemento, borrarElemento, guardarCable, borrarCable, fusionar, borrarFusion, ponerEnPuerto };
