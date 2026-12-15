// Torres: un punto en el mapa que agrupa los AP y enlaces que están montados en ella.
const { db, registrar } = require('./db');
require('./antenas'); // tabla antenas con lat/lng

db.exec(`CREATE TABLE IF NOT EXISTS torres (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, lat REAL, lng REAL, notas TEXT,
  creada TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);
if (!db.prepare('PRAGMA table_info(antenas)').all().some((c) => c.name === 'torre_id')) db.exec('ALTER TABLE antenas ADD COLUMN torre_id INTEGER');

const EN_TORRE = ['ap', 'ptp']; // las de cliente (cpe) no van en torres
const num = (x) => { const n = Number(String(x ?? '').replace(',', '.')); return x === '' || x == null || !Number.isFinite(n) ? null : n; };
const txt = (x, n) => String(x ?? '').trim().slice(0, n) || null;

function lista() {
  return db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM antenas a WHERE a.torre_id = t.id) equipos,
    (SELECT COUNT(*) FROM estaciones s JOIN antenas a ON a.id = s.antena_id WHERE a.torre_id = t.id AND s.conectada = 1) conectados FROM torres t ORDER BY t.nombre`).all();
}
function guardar(id, v, quien) {
  const nombre = txt(v.nombre, 60), lat = num(v.lat), lng = num(v.lng);
  if (id) {
    const t = db.prepare('SELECT * FROM torres WHERE id = ?').get(Number(id)); if (!t) throw new Error('Torre no encontrada');
    db.prepare('UPDATE torres SET nombre = ?, notas = ? WHERE id = ?').run(nombre || t.nombre, 'notas' in v ? txt(v.notas, 300) : t.notas, t.id);
    return t.id;
  }
  if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Error('Toca en el mapa dónde está la torre');
  const n = db.prepare('SELECT COUNT(*) n FROM torres').get().n + 1;
  const tid = Number(db.prepare('INSERT INTO torres (nombre, lat, lng, notas) VALUES (?, ?, ?, ?)').run(nombre || 'Torre ' + n, lat, lng, txt(v.notas, 300)).lastInsertRowid);
  registrar('Torre creada', { usuario_id: quien, detalle: nombre || 'Torre ' + n });
  return tid;
}
// Al mover la torre, sus equipos van con ella (así "Buscar torre" y el resto siguen apuntando bien)
function mover(id, lat, lng) {
  db.prepare('UPDATE torres SET lat = ?, lng = ? WHERE id = ?').run(lat, lng, Number(id));
  db.prepare('UPDATE antenas SET lat = ?, lng = ? WHERE torre_id = ?').run(lat, lng, Number(id));
}
function borrar(id, quien) {
  const t = db.prepare('SELECT * FROM torres WHERE id = ?').get(Number(id)); if (!t) throw new Error('Torre no encontrada');
  db.prepare('UPDATE antenas SET torre_id = NULL WHERE torre_id = ?').run(t.id); // sus AP se quedan donde estaban, sueltos
  db.prepare('DELETE FROM torres WHERE id = ?').run(t.id);
  registrar('Torre borrada', { usuario_id: quien, detalle: t.nombre });
}
// Poner un AP o enlace en la torre (toma su ubicación) o sacarlo (torreId vacío)
function ponerEquipo(antenaId, torreId) {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(Number(antenaId)); if (!a) throw new Error('Equipo no encontrado');
  if (!torreId) { db.prepare('UPDATE antenas SET torre_id = NULL WHERE id = ?').run(a.id); return; }
  if (!EN_TORRE.includes(a.tipo)) throw new Error('En la torre van los AP y los enlaces, no la antena del cliente');
  const t = db.prepare('SELECT * FROM torres WHERE id = ?').get(Number(torreId)); if (!t) throw new Error('Torre no encontrada');
  db.prepare('UPDATE antenas SET torre_id = ?, lat = ?, lng = ? WHERE id = ?').run(t.id, t.lat, t.lng, a.id);
}
const metros = (a, b) => { const R = 6371000, r = Math.PI / 180, dLa = (b[0] - a[0]) * r, dLo = (b[1] - a[1]) * r;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
// AP y enlaces sin torre a menos de `dist` m entre ellos: cada grupo de 2 o más se vuelve una torre (o entra a una torre que ya esté ahí)
function agrupar(dist = 30, quien) {
  const sueltos = db.prepare(`SELECT id, nombre, tipo, lat, lng FROM antenas WHERE torre_id IS NULL AND lat IS NOT NULL AND tipo IN (${EN_TORRE.map(() => '?').join(',')})`).all(...EN_TORRE);
  const torres = db.prepare('SELECT * FROM torres WHERE lat IS NOT NULL').all();
  let nuevas = 0, puestos = 0;
  // primero a una torre que ya esté cerca
  for (const a of sueltos) { const t = torres.find((x) => metros([x.lat, x.lng], [a.lat, a.lng]) <= dist); if (t) { ponerEquipo(a.id, t.id); a.listo = true; puestos++; } }
  const quedan = sueltos.filter((a) => !a.listo), usado = new Set();
  for (const a of quedan) {
    if (usado.has(a.id)) continue;
    const grupo = [a]; usado.add(a.id);
    for (let i = 0; i < grupo.length; i++) for (const b of quedan) if (!usado.has(b.id) && metros([grupo[i].lat, grupo[i].lng], [b.lat, b.lng]) <= dist) { grupo.push(b); usado.add(b.id); }
    if (grupo.length < 2) continue;
    const lat = grupo.reduce((s, x) => s + x.lat, 0) / grupo.length, lng = grupo.reduce((s, x) => s + x.lng, 0) / grupo.length;
    const ap = grupo.find((x) => x.tipo === 'ap') || grupo[0];
    const tid = guardar(null, { nombre: 'Torre ' + ap.nombre, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 }, quien);
    for (const x of grupo) ponerEquipo(x.id, tid);
    nuevas++; puestos += grupo.length;
  }
  if (nuevas || puestos) registrar('AP agrupados en torres', { usuario_id: quien, detalle: `${nuevas} torre(s) nueva(s), ${puestos} equipo(s)` });
  return { nuevas, puestos };
}

module.exports = { EN_TORRE, lista, guardar, mover, borrar, ponerEquipo, agrupar };
