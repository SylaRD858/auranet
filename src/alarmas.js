// Alarma de emergencia: cuando se cae un servidor (o un AP/enlace, si el usuario lo quiere) suena una sirena en la
// pantalla y el celular recibe un aviso que no se quita solo y se repite cada tantos minutos hasta que alguien toque "Lo vi".
// Cada usuario elige qué le suena, el sonido y cada cuánto se repite (Mis alarmas).
const { db } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS alarmas (caida_id INTEGER NOT NULL, usuario_id INTEGER NOT NULL, titulo TEXT, texto TEXT, url TEXT,
  creada INTEGER NOT NULL, ultimo_envio INTEGER, envios INTEGER NOT NULL DEFAULT 0, vista INTEGER, PRIMARY KEY (caida_id, usuario_id))`);

const DEF = { routers: true, antenas: false, sonido: 'sirena', repetir: 5, vibrar: true };
const SONIDOS = { sirena: 'Sirena', pitido: 'Pitido de alarma', campana: 'Campana', ninguno: 'Sin sonido (solo vibra)' };
const REPETIR = [0, 2, 5, 10, 15, 30];
const ahora = () => Math.floor(Date.now() / 1000);

function prefs(usuarioId) {
  try { const f = db.prepare("SELECT valor FROM usuario_prefs WHERE usuario_id = ? AND clave = 'alarma'").get(usuarioId); return { ...DEF, ...(f ? JSON.parse(f.valor) : {}) }; }
  catch { return { ...DEF }; }
}
function guardarPrefs(usuarioId, b) {
  const p = {
    routers: !!b.routers && b.routers !== '0', antenas: !!b.antenas && b.antenas !== '0',
    sonido: SONIDOS[b.sonido] ? b.sonido : DEF.sonido,
    repetir: REPETIR.includes(Number(b.repetir)) ? Number(b.repetir) : DEF.repetir,
    vibrar: !!b.vibrar && b.vibrar !== '0',
  };
  db.prepare("INSERT OR REPLACE INTO usuario_prefs (usuario_id, clave, valor) VALUES (?, 'alarma', ?)").run(usuarioId, JSON.stringify(p));
  return p;
}
const quiere = (p, tipo) => (tipo === 'router' ? p.routers : p.antenas);

// Caída nueva: a quien tiene la alarma prendida para ese tipo le suena; a los demás les llega el aviso urgente de siempre.
function alarmar(usuarioIds, { caidaId, tipo, ticketId, titulo, texto, url }) {
  const tk = require('./tickets'), t = ahora(), normales = [], conAlarma = [];
  for (const uid of new Set(usuarioIds)) {
    const p = prefs(uid);
    if (!quiere(p, tipo)) { normales.push(uid); continue; }
    conAlarma.push(uid);
    db.prepare('INSERT OR IGNORE INTO alarmas (caida_id, usuario_id, titulo, texto, url, creada, ultimo_envio, envios) VALUES (?, ?, ?, ?, ?, ?, ?, 1)').run(caidaId, uid, titulo, texto || null, url || null, t, t);
    db.prepare('INSERT INTO avisos (usuario_id, ticket_id, titulo, texto, url, fecha) VALUES (?, ?, ?, ?, ?, ?)').run(uid, ticketId || null, titulo, texto || null, url || null, t);
    tk.enviarPush(uid, datosPush(caidaId, titulo, texto, url, p)).catch(() => {});
  }
  if (normales.length) tk.avisar(normales, { ticketId, titulo, texto, url, urgente: true });
  if (conAlarma.length) { try { require('./correo').personal(conAlarma, titulo, texto, url); } catch { /* sin correo */ } }
}
const datosPush = (caidaId, titulo, texto, url, p) => ({ titulo, texto, url, urgente: true, alarma: true, vibrar: p.vibrar, tag: 'alarma-' + caidaId });

// Cada minuto: a quien no ha tocado "Lo vi", se le vuelve a mandar al celular cada `repetir` minutos mientras siga caído.
function repetir() {
  const t = ahora();
  const l = db.prepare(`SELECT a.*, c.fin FROM alarmas a JOIN vig_caidas c ON c.id = a.caida_id WHERE a.vista IS NULL AND c.fin IS NULL AND c.silenciada = 0`).all();
  for (const a of l) {
    const p = prefs(a.usuario_id); if (!p.repetir) continue;
    if (t - (a.ultimo_envio || a.creada) < p.repetir * 60 - 5) continue;
    const min = Math.round((t - a.creada) / 60);
    require('./tickets').enviarPush(a.usuario_id, datosPush(a.caida_id, a.titulo, `Sigue caído (${min} min). ${a.texto || ''}`.trim(), a.url, p)).catch(() => {});
    db.prepare('UPDATE alarmas SET ultimo_envio = ?, envios = envios + 1 WHERE caida_id = ? AND usuario_id = ?').run(t, a.caida_id, a.usuario_id);
  }
}
// Las que siguen sonando para este usuario (el equipo sigue caído y no ha tocado "Lo vi")
function activas(usuarioId) {
  try {
    return db.prepare(`SELECT a.caida_id, a.titulo, a.texto, a.url, a.creada FROM alarmas a JOIN vig_caidas c ON c.id = a.caida_id
      WHERE a.usuario_id = ? AND a.vista IS NULL AND c.fin IS NULL AND c.silenciada = 0 ORDER BY a.creada`).all(usuarioId);
  } catch { return []; }
}
function vista(caidaId, usuarioId) { db.prepare('UPDATE alarmas SET vista = ? WHERE caida_id = ? AND usuario_id = ?').run(ahora(), Number(caidaId), usuarioId); }
// Prueba: suena como una de verdad, sin caída (para oírla y ver que el celular la recibe)
function probar(usuarioId) {
  const p = prefs(usuarioId);
  return require('./tickets').enviarPush(usuarioId, datosPush('prueba-' + Date.now(), '🔴 Prueba de alarma', 'Así te va a llegar cuando se caiga un servidor.', '/mis-alarmas', p));
}

module.exports = { DEF, SONIDOS, REPETIR, prefs, guardarPrefs, alarmar, repetir, activas, vista, probar };
