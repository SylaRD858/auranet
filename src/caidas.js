// Vigilancia de equipos de red (routers y antenas AP/enlace): registra cuándo se cae y cuándo vuelve cada uno,
// avisa al equipo (campanita + push) y abre un ticket urgente. Se puede dejar de vigilar un equipo (lo moviste,
// lo retiraste o está en mantenimiento) y la alerta se cierra aunque no vuelva.
const { db, permisosDeRol, registrar } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS vig_estado (
  tipo TEXT NOT NULL,                     -- router | antena
  equipo_id INTEGER NOT NULL,
  fallos INTEGER NOT NULL DEFAULT 0,      -- lecturas seguidas con error
  primer_fallo INTEGER,
  ultimo_ok INTEGER,                      -- último contacto bueno
  caida_id INTEGER,                       -- caída abierta
  PRIMARY KEY (tipo, equipo_id)
);
CREATE TABLE IF NOT EXISTS vig_caidas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL,
  equipo_id INTEGER NOT NULL,
  inicio INTEGER NOT NULL,                -- primera lectura fallida
  ultimo_ok INTEGER,
  fin INTEGER,                            -- cuando volvió o se cerró a mano (NULL = sigue caído)
  error TEXT,
  ticket_id INTEGER,
  silenciada INTEGER NOT NULL DEFAULT 0,  -- ticket cerrado a mano o caída por su router: sin alerta
  cierre TEXT                             -- motivo si se cerró sin que volviera
);
CREATE INDEX IF NOT EXISTS ix_vig_caidas ON vig_caidas (tipo, equipo_id, inicio);
`);
// Columnas "vigilar" en routers y antenas (antenas se crea en otro módulo: se asegura al usarse).
let columnasListas = false;
function asegurar() {
  if (columnasListas) return;
  let ok = true;
  for (const t of ['routers', 'antenas']) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    if (!cols.length) { ok = false; continue; }
    if (!cols.includes('vigilar')) db.exec(`ALTER TABLE ${t} ADD COLUMN vigilar INTEGER NOT NULL DEFAULT 1`);
    if (!cols.includes('vigilar_motivo')) db.exec(`ALTER TABLE ${t} ADD COLUMN vigilar_motivo TEXT`);
  }
  columnasListas = ok;
}
try { asegurar(); } catch (e) { console.error('Vigilancia:', e.message); }
// Datos de la primera versión (solo routers)
try {
  const hay = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'router_caidas'").get();
  if (hay && !db.prepare("SELECT 1 FROM vig_caidas WHERE tipo = 'router' LIMIT 1").get()) {
    db.exec(`INSERT INTO vig_caidas (tipo, equipo_id, inicio, ultimo_ok, fin, error, ticket_id) SELECT 'router', router_id, inicio, ultimo_ok, fin, error, ticket_id FROM router_caidas;
      INSERT OR IGNORE INTO vig_estado (tipo, equipo_id, fallos, primer_fallo, ultimo_ok, caida_id)
        SELECT 'router', e.router_id, e.fallos, e.primer_fallo, e.ultimo_ok, (SELECT v.id FROM vig_caidas v WHERE v.tipo = 'router' AND v.equipo_id = e.router_id AND v.fin IS NULL ORDER BY v.id DESC LIMIT 1) FROM router_estado e;`);
  }
} catch (e) { console.error('Migración de caídas:', e.message); }

const FALLOS_PARA_CAIDA = { router: 2, antena: 2 };   // lecturas seguidas (router ~2 min, antena ~4 min)
const AUTO_RESOLVER_SEG = 10 * 60;
const ahora = () => Math.floor(Date.now() / 1000);
const TABLA = { router: 'routers', antena: 'antenas' };
const NOMBRE = { router: 'Router', antena: 'Antena' };
const url = (tipo, id) => (tipo === 'router' ? `/routers/${id}/ver` : `/antenas/${id}`);

function duracion(seg) {
  seg = Math.max(0, Math.round(seg));
  if (seg < 60) return `${seg} s`;
  const d = Math.floor(seg / 86400), h = Math.floor((seg % 86400) / 3600), m = Math.floor((seg % 3600) / 60);
  return [d && `${d} d`, h && `${h} h`, (m || (!d && !h)) && `${m} min`].filter(Boolean).join(' ');
}
// "el 10 de dic, a las 8:49 a. m."
function hora(ts) {
  const f = new Date(ts * 1000), zona = { timeZone: 'America/Santo_Domingo' };
  const dia = f.toLocaleDateString('es-DO', { ...zona, day: 'numeric' });
  const mes = f.toLocaleDateString('es-DO', { ...zona, month: 'short' }).replace('.', '');
  const h = f.toLocaleTimeString('es-DO', { ...zona, hour: 'numeric', minute: '2-digit' });
  return `el ${dia} de ${mes}, a las ${h}`;
}
const equipo = (tipo, id) => db.prepare(`SELECT * FROM ${TABLA[tipo]} WHERE id = ?`).get(id);
const routerDe = (tipo, eq) => (tipo === 'router' ? eq.id : eq.router_id);

// Quién debe enterarse: admin y el equipo activo que vea ese router (routers.ver, antenas.ver o tickets.atender).
function interesados(routerId) {
  return db.prepare('SELECT u.*, r.permisos rol_permisos, r.sistema FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1').all()
    .filter((u) => {
      if (u.sistema) return true;
      let p = permisosDeRol({ permisos: u.rol_permisos, sistema: u.sistema });
      if (u.permisos_propios) { try { p = JSON.parse(u.permisos_propios); } catch { /* rol */ } }
      if (!['routers.ver', 'antenas.ver', 'tickets.atender'].some((x) => p.includes(x))) return false;
      if (!routerId) return true;
      let rs = null; try { rs = u.routers ? JSON.parse(u.routers) : null; } catch { /* todos */ }
      return !rs || !rs.length || rs.map(Number).includes(Number(routerId));
    }).map((u) => u.id);
}

const estado = (tipo, id) => db.prepare('SELECT * FROM vig_estado WHERE tipo = ? AND equipo_id = ?').get(tipo, id) || { tipo, equipo_id: id, fallos: 0 };
function guardar(e) {
  db.prepare('INSERT OR REPLACE INTO vig_estado (tipo, equipo_id, fallos, primer_fallo, ultimo_ok, caida_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(e.tipo, e.equipo_id, e.fallos || 0, e.primer_fallo || null, e.ultimo_ok || null, e.caida_id || null);
}
const abierta = (tipo, id) => { const e = estado(tipo, id); return e.caida_id ? db.prepare('SELECT * FROM vig_caidas WHERE id = ? AND fin IS NULL').get(e.caida_id) || null : null; };

function lecturaOk(tipo, eq) {
  asegurar();
  const tk = require('./tickets');
  const e = estado(tipo, eq.id), t = ahora();
  const c = e.caida_id ? db.prepare('SELECT * FROM vig_caidas WHERE id = ? AND fin IS NULL').get(e.caida_id) : null;
  if (c) {
    db.prepare('UPDATE vig_caidas SET fin = ? WHERE id = ?').run(t, c.id);
    const dur = duracion(t - c.inicio);
    registrar(`${NOMBRE[tipo]} restablecido`, { detalle: `${eq.nombre}: volvió tras ${dur}` });
    if (c.ticket_id) {
      const tik = tk.obtener(c.ticket_id);
      if (tik && tk.ABIERTOS.includes(tik.estado)) {
        try {
          if (!tik.asignado_id && t - c.inicio < AUTO_RESOLVER_SEG) tk.cambiarEstado(c.ticket_id, 'resuelto', null, `Volvió solo ${hora(t)} (caído ${dur}).`);
          else tk.nota(c.ticket_id, `🟢 Volvió a responder ${hora(t)} (estuvo caído ${dur}). Anota la causa antes de cerrar el ticket.`, null);
        } catch { /* sigue */ }
      }
    }
    if (!c.silenciada) tk.avisar(interesados(routerDe(tipo, eq)), { ticketId: c.ticket_id, titulo: `🟢 ${eq.nombre} volvió`, texto: `Estuvo caído ${dur} (desde ${hora(c.inicio)}).`, url: url(tipo, eq.id) });
  }
  guardar({ tipo, equipo_id: eq.id, fallos: 0, primer_fallo: null, ultimo_ok: t, caida_id: null });
}

function lecturaFallida(tipo, eq, error) {
  asegurar();
  if (eq.vigilar === 0) return;                        // lo dejaron de vigilar (movido, retirado, mantenimiento)
  const tk = require('./tickets');
  const e = estado(tipo, eq.id), t = ahora();
  e.fallos = (e.fallos || 0) + 1;
  if (!e.ultimo_ok) {
    try {
      const s = tipo === 'router' ? db.prepare('SELECT MAX(ts) ts FROM router_salud WHERE router_id = ?').get(eq.id) : db.prepare('SELECT MAX(ts) ts FROM antena_lecturas WHERE antena_id = ?').get(eq.id);
      if (s && s.ts) e.ultimo_ok = s.ts;
    } catch { /* sin historial */ }
  }
  if (!e.primer_fallo) e.primer_fallo = e.ultimo_ok ? Math.min(t, e.ultimo_ok + (tipo === 'router' ? 60 : 120)) : t;
  // Un equipo que nunca respondió (recién agregado y mal configurado) no está "caído": no abre ticket ni alerta.
  if (!e.caida_id && e.fallos >= FALLOS_PARA_CAIDA[tipo] && e.ultimo_ok) {
    const msg = String(error || 'No responde').slice(0, 300);
    // Una antena detrás de un router caído no es una avería aparte: se anota sin alerta.
    const rCaido = tipo === 'antena' && eq.router_id ? abierta('router', eq.router_id) : null;
    const caidaId = Number(db.prepare('INSERT INTO vig_caidas (tipo, equipo_id, inicio, ultimo_ok, error, silenciada) VALUES (?, ?, ?, ?, ?, ?)')
      .run(tipo, eq.id, e.primer_fallo, e.ultimo_ok || null, rCaido ? `Su router está caído · ${msg}` : msg, rCaido ? 1 : 0).lastInsertRowid);
    e.caida_id = caidaId;
    registrar(`${NOMBRE[tipo]} caído`, { detalle: `${eq.nombre}: ${msg}` });
    if (!rCaido) {
      let ticketId = null;
      try {
        const campo = tipo === 'router' ? 'router_id' : 'antena_id';
        const ya = db.prepare(`SELECT id FROM tickets WHERE ${campo} = ? AND cliente_id IS NULL AND estado IN ('abierto','en_proceso','en_espera') ORDER BY id DESC LIMIT 1`).get(eq.id);
        if (ya) { ticketId = ya.id; tk.nota(ticketId, `🔴 Volvió a caerse ${hora(e.primer_fallo)}: ${msg}`, null); }
        else {
          const afect = tipo === 'router'
            ? db.prepare("SELECT COUNT(*) n FROM clientes WHERE router_id = ? AND estado = 'activo'").get(eq.id).n
            : db.prepare('SELECT COUNT(DISTINCT cliente_id) n FROM estaciones WHERE antena_id = ? AND cliente_id IS NOT NULL').get(eq.id).n;
          ticketId = tk.crear({
            categoria: 'sin_internet', prioridad: 'urgente', [campo]: eq.id, silencioso: true,
            descripcion: `${NOMBRE[tipo]} ${eq.nombre} caído desde ${hora(e.primer_fallo)}${e.ultimo_ok ? ' (último contacto ' + hora(e.ultimo_ok) + ')' : ''}. ${afect} cliente(s) afectados. Error: ${msg}`,
          }, null).id;
        }
        db.prepare('UPDATE vig_caidas SET ticket_id = ? WHERE id = ?').run(ticketId, caidaId);
      } catch (er) { console.error('Ticket de caída:', er.message); }
      // Alarma de emergencia a quien la tiene prendida para este tipo de equipo; a los demás, el aviso urgente de siempre
      require('./alarmas').alarmar(interesados(routerDe(tipo, eq)), { caidaId, tipo, ticketId, titulo: `🔴 URGENTE · ${eq.nombre} está caído`, texto: `Sin respuesta desde ${hora(e.primer_fallo)}. ${msg}`, url: url(tipo, eq.id) });
    }
  }
  guardar(e);
}

// Dejar de vigilar: cierra la alerta y el ticket aunque el equipo no vuelva; no avisa más hasta reactivarlo.
function dejarDeVigilar(tipo, id, motivo, usuarioId) {
  asegurar();
  const eq = equipo(tipo, id);
  if (!eq) throw new Error('Equipo no encontrado');
  motivo = String(motivo || '').trim() || 'Sin motivo';
  const t = ahora();
  db.prepare(`UPDATE ${TABLA[tipo]} SET vigilar = 0, vigilar_motivo = ? WHERE id = ?`).run(motivo, id);
  const c = abierta(tipo, id);
  if (c) {
    db.prepare('UPDATE vig_caidas SET fin = ?, cierre = ? WHERE id = ?').run(t, `Se dejó de vigilar: ${motivo}`, c.id);
    if (c.ticket_id) {
      const tk = require('./tickets'), tik = tk.obtener(c.ticket_id);
      if (tik && tk.ABIERTOS.includes(tik.estado)) { try { tk.cambiarEstado(c.ticket_id, 'resuelto', usuarioId, `Se dejó de vigilar el equipo: ${motivo}`); } catch { /* sigue */ } }
    }
  }
  guardar({ tipo, equipo_id: id, fallos: 0, primer_fallo: null, ultimo_ok: estado(tipo, id).ultimo_ok, caida_id: null });
  registrar('Equipo sin vigilancia', { usuario_id: usuarioId, detalle: `${eq.nombre}: ${motivo}` });
}
function volverAVigilar(tipo, id, usuarioId) {
  asegurar();
  const eq = equipo(tipo, id);
  if (!eq) throw new Error('Equipo no encontrado');
  db.prepare(`UPDATE ${TABLA[tipo]} SET vigilar = 1, vigilar_motivo = NULL WHERE id = ?`).run(id);
  guardar({ tipo, equipo_id: id, fallos: 0, primer_fallo: null, ultimo_ok: estado(tipo, id).ultimo_ok, caida_id: null });
  registrar('Equipo vigilado otra vez', { usuario_id: usuarioId, detalle: eq.nombre });
}
// Si alguien cierra o cancela el ticket mientras el equipo sigue caído, la alerta se silencia.
function alCerrarTicket(ticketId) {
  db.prepare('UPDATE vig_caidas SET silenciada = 1 WHERE ticket_id = ? AND fin IS NULL').run(ticketId);
}
const caidaDeTicket = (ticketId) => db.prepare('SELECT * FROM vig_caidas WHERE ticket_id = ? AND fin IS NULL ORDER BY id DESC LIMIT 1').get(ticketId) || null;

// Para las vistas
const caidoDesde = (tipo, id) => abierta(tipo, id);
function todosCaidos() {
  asegurar();
  return db.prepare(`SELECT c.*, COALESCE(r.nombre, a.nombre) nombre, COALESCE(r.id, a.router_id) router_id
    FROM vig_caidas c
    LEFT JOIN routers r ON c.tipo = 'router' AND r.id = c.equipo_id
    LEFT JOIN antenas a ON c.tipo = 'antena' AND a.id = c.equipo_id
    WHERE c.fin IS NULL AND c.silenciada = 0 AND COALESCE(r.vigilar, a.vigilar) = 1 AND COALESCE(r.simulacion, 0) = 0 ORDER BY c.inicio`).all()
    .map((c) => ({ ...c, url: url(c.tipo, c.equipo_id), etiqueta: NOMBRE[c.tipo] }));
}
const historial = (tipo, id, n = 20) => db.prepare('SELECT * FROM vig_caidas WHERE tipo = ? AND equipo_id = ? ORDER BY inicio DESC LIMIT ?').all(tipo, id, n);
function resumen(tipo, id, dias = 30) {
  const desde = ahora() - dias * 86400, t = ahora();
  const fil = db.prepare('SELECT inicio, COALESCE(fin, ?) fin FROM vig_caidas WHERE tipo = ? AND equipo_id = ? AND COALESCE(fin, ?) > ? AND cierre IS NULL').all(t, tipo, id, t, desde);
  const caido = fil.reduce((a, c) => a + (c.fin - Math.max(c.inicio, desde)), 0);
  return { caidas: fil.length, caido, disponibilidad: Math.max(0, 100 - (caido / (dias * 86400)) * 100) };
}

module.exports = { lecturaOk, lecturaFallida, dejarDeVigilar, volverAVigilar, alCerrarTicket, caidaDeTicket, caidoDesde, todosCaidos, historial, resumen, duracion, hora };
