// Vigilancia de routers: registra cuándo se cae y cuándo vuelve cada router, avisa al equipo
// (campanita + push) y abre un ticket urgente para que alguien lo atienda.
const { db, permisosDeRol, registrar } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS router_estado (
  router_id INTEGER PRIMARY KEY,
  fallos INTEGER NOT NULL DEFAULT 0,      -- lecturas seguidas con error
  primer_fallo INTEGER,                   -- cuándo empezó a fallar
  ultimo_ok INTEGER,                      -- último contacto bueno
  caida_id INTEGER                        -- caída abierta (si está caído)
);
CREATE TABLE IF NOT EXISTS router_caidas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  router_id INTEGER NOT NULL,
  inicio INTEGER NOT NULL,                -- primera lectura fallida
  ultimo_ok INTEGER,                      -- último contacto antes de caer
  fin INTEGER,                            -- cuando volvió (NULL = sigue caído)
  error TEXT,
  ticket_id INTEGER
);
CREATE INDEX IF NOT EXISTS ix_caidas_router ON router_caidas (router_id, inicio);
`);

const FALLOS_PARA_CAIDA = 2;          // 2 lecturas seguidas (~2 min) para no avisar por un parpadeo
const AUTO_RESOLVER_SEG = 10 * 60;    // si vuelve en menos de 10 min y nadie tomó el ticket, se cierra solo
const ahora = () => Math.floor(Date.now() / 1000);

function duracion(seg) {
  seg = Math.max(0, Math.round(seg));
  if (seg < 60) return `${seg} s`;
  const d = Math.floor(seg / 86400), h = Math.floor((seg % 86400) / 3600), m = Math.floor((seg % 3600) / 60);
  return [d && `${d} d`, h && `${h} h`, (m || (!d && !h)) && `${m} min`].filter(Boolean).join(' ');
}
const hora = (ts) => new Date(ts * 1000).toLocaleString('es-DO', { timeZone: 'America/Santo_Domingo', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' });

// Quién debe enterarse: admin y todo el equipo activo que vea ese router (routers.ver o tickets.atender).
function interesados(routerId) {
  return db.prepare('SELECT u.*, r.permisos rol_permisos, r.sistema FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1').all()
    .filter((u) => {
      if (u.sistema) return true;
      let p = permisosDeRol({ permisos: u.rol_permisos, sistema: u.sistema });
      if (u.permisos_propios) { try { p = JSON.parse(u.permisos_propios); } catch { /* rol */ } }
      if (!p.includes('routers.ver') && !p.includes('tickets.atender')) return false;
      let rs = null; try { rs = u.routers ? JSON.parse(u.routers) : null; } catch { /* todos */ }
      return !rs || !rs.length || rs.map(Number).includes(Number(routerId));
    }).map((u) => u.id);
}

function estado(routerId) {
  return db.prepare('SELECT * FROM router_estado WHERE router_id = ?').get(routerId) || { router_id: routerId, fallos: 0 };
}
function guardar(e) {
  db.prepare(`INSERT OR REPLACE INTO router_estado (router_id, fallos, primer_fallo, ultimo_ok, caida_id) VALUES (?, ?, ?, ?, ?)`)
    .run(e.router_id, e.fallos || 0, e.primer_fallo || null, e.ultimo_ok || null, e.caida_id || null);
}

function lecturaOk(router) {
  const tk = require('./tickets');
  const e = estado(router.id), t = ahora();
  if (e.caida_id) {
    const c = db.prepare('SELECT * FROM router_caidas WHERE id = ?').get(e.caida_id);
    if (c && !c.fin) {
      db.prepare('UPDATE router_caidas SET fin = ? WHERE id = ?').run(t, c.id);
      const dur = duracion(t - c.inicio);
      registrar('Router restablecido', { detalle: `${router.nombre}: volvió tras ${dur}` });
      if (c.ticket_id) {
        const tik = tk.obtener(c.ticket_id);
        if (tik && tk.ABIERTOS.includes(tik.estado)) {
          try {
            if (!tik.asignado_id && t - c.inicio < AUTO_RESOLVER_SEG) tk.cambiarEstado(c.ticket_id, 'resuelto', null, `El router volvió solo a las ${hora(t)} (caído ${dur}).`);
            else tk.nota(c.ticket_id, `🟢 El router volvió a responder a las ${hora(t)} (estuvo caído ${dur}). Revisa la causa antes de cerrar el ticket.`, null);
          } catch { /* sigue */ }
        }
      }
      tk.avisar(interesados(router.id), { ticketId: c.ticket_id, titulo: `🟢 ${router.nombre} volvió`, texto: `Estuvo caído ${dur} (desde ${hora(c.inicio)}).`, url: `/routers/${router.id}/ver` });
    }
  }
  guardar({ router_id: router.id, fallos: 0, primer_fallo: null, ultimo_ok: t, caida_id: null });
}

function lecturaFallida(router, error) {
  const tk = require('./tickets');
  const e = estado(router.id), t = ahora();
  e.fallos = (e.fallos || 0) + 1;
  // Primera vez (o ya estaba caído antes de vigilarlo): el último contacto bueno sale de su historial de lecturas.
  if (!e.ultimo_ok) { const s = db.prepare('SELECT MAX(ts) ts FROM router_salud WHERE router_id = ?').get(router.id); if (s && s.ts) e.ultimo_ok = s.ts; }
  if (!e.primer_fallo) e.primer_fallo = e.ultimo_ok ? Math.min(t, e.ultimo_ok + 60) : t;
  if (!e.caida_id && e.fallos >= FALLOS_PARA_CAIDA) {
    const msg = String(error || 'No responde').slice(0, 300);
    const caidaId = Number(db.prepare('INSERT INTO router_caidas (router_id, inicio, ultimo_ok, error) VALUES (?, ?, ?, ?)').run(router.id, e.primer_fallo, e.ultimo_ok || null, msg).lastInsertRowid);
    e.caida_id = caidaId;
    registrar('Router caído', { detalle: `${router.nombre}: ${msg}` });
    // Ticket urgente (uno solo por caída; si ya hay uno abierto de este router, se reutiliza).
    let ticketId = null;
    try {
      const abierto = db.prepare(`SELECT id FROM tickets WHERE router_id = ? AND estado IN ('abierto','en_proceso','en_espera') AND categoria = 'sin_internet' ORDER BY id DESC LIMIT 1`).get(router.id);
      if (abierto) {
        ticketId = abierto.id;
        tk.nota(ticketId, `🔴 El router volvió a caerse a las ${hora(e.primer_fallo)}: ${msg}`, null);
      } else {
        const afect = db.prepare("SELECT COUNT(*) n FROM clientes WHERE router_id = ? AND estado = 'activo'").get(router.id).n;
        ticketId = tk.crear({
          categoria: 'sin_internet', prioridad: 'urgente', router_id: router.id, silencioso: true,
          descripcion: `Router ${router.nombre} caído desde las ${hora(e.primer_fallo)}${e.ultimo_ok ? ' (último contacto ' + hora(e.ultimo_ok) + ')' : ''}. ${afect} cliente(s) activo(s) afectados. Error: ${msg}`,
        }, null).id;
      }
      db.prepare('UPDATE router_caidas SET ticket_id = ? WHERE id = ?').run(ticketId, caidaId);
    } catch (er) { console.error('Ticket de caída:', er.message); }
    tk.avisar(interesados(router.id), { ticketId, titulo: `🔴 URGENTE · ${router.nombre} está caído`, texto: `Sin respuesta desde las ${hora(e.primer_fallo)}. ${msg}`, url: `/routers/${router.id}/ver`, urgente: true });
  }
  guardar(e);
}

// Para las vistas: estado actual y caídas recientes.
function caidoDesde(routerId) {
  const e = estado(routerId);
  if (!e.caida_id) return null;
  return db.prepare('SELECT * FROM router_caidas WHERE id = ? AND fin IS NULL').get(e.caida_id) || null;
}
function todosCaidos() {
  return db.prepare(`SELECT c.*, r.nombre router FROM router_estado e JOIN router_caidas c ON c.id = e.caida_id AND c.fin IS NULL
    JOIN routers r ON r.id = c.router_id WHERE r.simulacion = 0 ORDER BY c.inicio`).all();
}
function historial(routerId, n = 20) {
  return db.prepare('SELECT * FROM router_caidas WHERE router_id = ? ORDER BY inicio DESC LIMIT ?').all(routerId, n);
}
function resumen(routerId, dias = 30) {
  const desde = ahora() - dias * 86400;
  const fil = db.prepare('SELECT inicio, COALESCE(fin, ?) fin FROM router_caidas WHERE router_id = ? AND COALESCE(fin, ?) > ?').all(ahora(), routerId, ahora(), desde);
  const caido = fil.reduce((a, c) => a + (c.fin - Math.max(c.inicio, desde)), 0);
  return { caidas: fil.length, caido, disponibilidad: Math.max(0, 100 - (caido / (dias * 86400)) * 100) };
}

module.exports = { lecturaOk, lecturaFallida, caidoDesde, todosCaidos, historial, resumen, duracion, hora };
