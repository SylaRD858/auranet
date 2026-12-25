// Fotos de perfil: clientes (tipo 'c') y miembros del equipo (tipo 'u').
// Se guardan en la base de cada empresa (así entran en las copias de seguridad), ya recortadas y pequeñas.
const { db } = require('./db');

const TIPOS = ['c', 'u'];
const COLORES = ['#2563eb', '#0891b2', '#059669', '#65a30d', '#d97706', '#dc2626', '#db2777', '#7c3aed', '#475569'];

// Cada empresa tiene su base: la tabla se crea la primera vez que se usa en cada una
function asegurar() {
  db.exec(`CREATE TABLE IF NOT EXISTS fotos (tipo TEXT NOT NULL, ref INTEGER NOT NULL, img BLOB, color TEXT,
    v INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tipo, ref))`);
}

const tipoOk = (t) => { if (!TIPOS.includes(t)) throw new Error('Tipo de foto no válido'); return t; };

// Lo que hace falta para dibujar el círculo: versión de la foto (para el enlace) y color de la inicial
function datos(tipo, ref) {
  try {
    asegurar();
    const r = db.prepare('SELECT img IS NOT NULL foto, color, v FROM fotos WHERE tipo = ? AND ref = ?').get(tipoOk(tipo), Number(ref));
    return r ? { foto: !!r.foto, color: r.color || null, v: r.v } : { foto: false, color: null, v: 0 };
  } catch { return { foto: false, color: null, v: 0 }; }
}
// Varios de una vez (listas del equipo)
function datosDe(tipo, refs) {
  const m = new Map();
  if (!refs.length) return m;
  try {
    asegurar();
    const ids = refs.map(Number).filter(Number.isFinite);
    db.prepare(`SELECT ref, img IS NOT NULL foto, color, v FROM fotos WHERE tipo = ? AND ref IN (${ids.map(() => '?').join(',')})`).all(tipoOk(tipo), ...ids)
      .forEach((r) => m.set(r.ref, { foto: !!r.foto, color: r.color || null, v: r.v }));
  } catch { /* sin fotos */ }
  return m;
}

function imagen(tipo, ref) {
  asegurar();
  const r = db.prepare('SELECT img FROM fotos WHERE tipo = ? AND ref = ?').get(tipoOk(tipo), Number(ref));
  return r && r.img ? Buffer.from(r.img) : null;
}

// imagen: data URL JPEG/PNG/WebP que manda la página (ya recortada a cuadro). color: uno de COLORES.
function guardar(tipo, ref, { imagen: dataUrl, color, quitar } = {}) {
  asegurar();
  tipoOk(tipo); ref = Number(ref);
  const antes = db.prepare('SELECT img, color FROM fotos WHERE tipo = ? AND ref = ?').get(tipo, ref) || {};
  let img = antes.img || null, col = antes.color || null;
  if (quitar) img = null;
  if (dataUrl) {
    const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
    if (!m) throw new Error('La imagen no se pudo leer');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 400 * 1024) throw new Error('La foto es muy grande');
    img = buf;
  }
  if (color !== undefined) col = COLORES.includes(color) ? color : null;
  db.prepare(`INSERT INTO fotos (tipo, ref, img, color, v) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(tipo, ref) DO UPDATE SET img = excluded.img, color = excluded.color, v = excluded.v`).run(tipo, ref, img, col, Date.now());
  return datos(tipo, ref);
}

function borrar(tipo, ref) {
  try { asegurar(); db.prepare('DELETE FROM fotos WHERE tipo = ? AND ref = ?').run(tipoOk(tipo), Number(ref)); } catch { /* nada */ }
}

module.exports = { TIPOS, COLORES, datos, datosDe, imagen, guardar, borrar };
