// Notas y negocios del dueño: la IA del equipo anota cosas y va aprendiendo qué es de cada negocio
const { db } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS wa_notas (id INTEGER PRIMARY KEY, tipo TEXT NOT NULL DEFAULT 'nota', -- nota | saber
  negocio TEXT, texto TEXT NOT NULL, chat_id INTEGER, usuario_id INTEGER, hecha INTEGER NOT NULL DEFAULT 0, creado TEXT NOT NULL DEFAULT (datetime('now', '-4 hours')))`);

const limpio = (t, n = 400) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
const negocioDe = (n) => limpio(n, 60) || 'General';

function anotar({ negocio, texto, chatId = null, usuarioId = null }) {
  const t = limpio(texto); if (!t) throw new Error('La nota está vacía');
  return Number(db.prepare("INSERT INTO wa_notas (tipo, negocio, texto, chat_id, usuario_id) VALUES ('nota', ?, ?, ?, ?)").run(negocioDe(negocio), t, chatId, usuarioId).lastInsertRowid);
}
// Algo que aprende de los negocios ("impresión, manualidades y sellos son de AuraArt")
function aprender({ negocio, texto, chatId = null, usuarioId = null }) {
  const t = limpio(texto, 300); if (!t) throw new Error('No hay nada que aprender');
  if (db.prepare("SELECT 1 FROM wa_notas WHERE tipo = 'saber' AND lower(texto) = lower(?)").get(t)) return { repetido: true };
  db.prepare("INSERT INTO wa_notas (tipo, negocio, texto, chat_id, usuario_id) VALUES ('saber', ?, ?, ?, ?)").run(negocioDe(negocio), t, chatId, usuarioId);
  return { ok: true };
}
function notas({ negocio = null, buscar = null, pendientes = true, limite = 30 } = {}) {
  const w = ["tipo = 'nota'"], a = [];
  if (pendientes) w.push('hecha = 0');
  if (negocio) { w.push('lower(negocio) LIKE lower(?)'); a.push('%' + limpio(negocio, 60) + '%'); }
  if (buscar) { w.push('lower(texto) LIKE lower(?)'); a.push('%' + limpio(buscar, 60) + '%'); }
  return db.prepare(`SELECT id, negocio, texto, hecha, creado FROM wa_notas WHERE ${w.join(' AND ')} ORDER BY id DESC LIMIT ${Math.min(100, Number(limite) || 30)}`).all(...a);
}
const saber = () => db.prepare("SELECT id, negocio, texto, creado FROM wa_notas WHERE tipo = 'saber' ORDER BY negocio, id").all();
const todas = () => db.prepare("SELECT n.*, u.nombre usuario FROM wa_notas n LEFT JOIN usuarios u ON u.id = n.usuario_id ORDER BY n.tipo = 'saber' DESC, n.hecha, n.id DESC LIMIT 400").all();
function accion(id, que, texto) {
  id = Number(id);
  if (que === 'borrar') return db.prepare('DELETE FROM wa_notas WHERE id = ?').run(id);
  if (que === 'hecha') return db.prepare('UPDATE wa_notas SET hecha = 1 - hecha WHERE id = ?').run(id);
  if (que === 'editar') { const t = limpio(texto); if (!t) throw new Error('Escribe el texto'); return db.prepare('UPDATE wa_notas SET texto = ? WHERE id = ?').run(t, id); }
  throw new Error('Acción desconocida');
}
// Lo que la IA sabe de los negocios, para ponerlo en sus instrucciones
function paraIA({ conNotas = false } = {}) {
  const s = saber();
  let t = s.length ? s.map((x) => `- [${x.negocio}] ${x.texto}`).join('\n') : '(todavía no has aprendido nada de los otros negocios)';
  if (conNotas) { const n = notas({ limite: 40 }); if (n.length) t += '\nNOTAS PENDIENTES:\n' + n.map((x) => `- #${x.id} [${x.negocio}] ${x.texto} (${x.creado.slice(0, 10)})`).join('\n'); }
  return t;
}

module.exports = { anotar, aprender, notas, saber, todas, accion, paraIA };
