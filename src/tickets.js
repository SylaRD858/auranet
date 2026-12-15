// Tickets de soporte (averías): creación, seguimiento, asignación y avisos a los técnicos.
const webpush = require('web-push');
const { db, registrar } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY,
  numero TEXT UNIQUE,
  cliente_id INTEGER REFERENCES clientes(id),
  categoria TEXT NOT NULL,
  prioridad TEXT NOT NULL DEFAULT 'normal',
  estado TEXT NOT NULL DEFAULT 'abierto',
  descripcion TEXT,
  lugar TEXT,
  asignado_id INTEGER REFERENCES usuarios(id),
  creado_por INTEGER REFERENCES usuarios(id),
  creado INTEGER NOT NULL,
  actualizado INTEGER NOT NULL,
  resuelto INTEGER,
  solucion TEXT
);
CREATE INDEX IF NOT EXISTS tickets_estado ON tickets (estado, creado);
CREATE INDEX IF NOT EXISTS tickets_cliente ON tickets (cliente_id, creado);
CREATE TABLE IF NOT EXISTS ticket_eventos (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  tipo TEXT NOT NULL,            -- creado | estado | asignado | nota | prioridad
  texto TEXT,
  fecha INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ticket_eventos_t ON ticket_eventos (ticket_id, fecha);
CREATE TABLE IF NOT EXISTS avisos (
  id INTEGER PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  ticket_id INTEGER REFERENCES tickets(id),
  titulo TEXT NOT NULL,
  texto TEXT,
  url TEXT,
  leido INTEGER NOT NULL DEFAULT 0,
  fecha INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS avisos_u ON avisos (usuario_id, leido, fecha);
CREATE TABLE IF NOT EXISTS push_suscripciones (
  id INTEGER PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  equipo TEXT,
  creado INTEGER NOT NULL
);
`);

{
  const ct = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
  for (const c of ['zona_id INTEGER', 'antena_id INTEGER', 'router_id INTEGER', 'reporta_nombre TEXT', 'reporta_relacion TEXT', 'reporta_telefono TEXT', 'contacto_id INTEGER']) if (!ct.includes(c.split(' ')[0])) db.exec(`ALTER TABLE tickets ADD COLUMN ${c}`);
}

// Clientes afectados por una avería general (zona, torre/AP o router). Sirve para avisarles más adelante (bot de WhatsApp).
function afectados({ zona_id, antena_id, router_id }) {
  const cond = [], args = [];
  if (zona_id) { cond.push('c.zona_id = ?'); args.push(zona_id); }
  if (router_id) { cond.push('c.router_id = ?'); args.push(router_id); }
  if (antena_id) {
    // El AP y lo que cuelga de él: los equipos conectados a ese AP y a los AP que enlazan con él.
    const ids = [Number(antena_id), ...db.prepare('SELECT id FROM antenas WHERE enlace_id = ?').all(antena_id).map((x) => x.id)];
    cond.push(`c.id IN (SELECT cliente_id FROM estaciones WHERE cliente_id IS NOT NULL AND antena_id IN (${ids.join(',')}) UNION SELECT cliente_id FROM antenas WHERE cliente_id IS NOT NULL AND id IN (${ids.join(',')}))`);
  }
  if (!cond.length) return [];
  return db.prepare(`SELECT c.id, c.codigo, c.nombre, c.telefono, c.estado FROM clientes c WHERE c.estado != 'retirado' AND ${cond.join(' AND ')} ORDER BY c.nombre`).all(...args);
}

const CATEGORIAS = {
  sin_internet: 'Sin internet',
  lento: 'Internet lento',
  intermitente: 'Se cae / intermitente',
  equipo: 'Antena, router o equipo dañado',
  cableado: 'Cable o fibra dañada',
  traslado: 'Traslado / cambio de ubicación',
  instalacion: 'Instalación nueva',
  wifi: 'Cambio de clave o nombre del WiFi',
  torre: 'Avería en torre o enlace',
  senal: 'Mala señal',
  lan: 'Puerto LAN (10 Mbps o desconectado)',
  otro: 'Otro',
};
const PRIORIDADES = { baja: 'Baja', normal: 'Normal', alta: 'Alta', urgente: 'Urgente' };
const ESTADOS = { abierto: 'Abierto', en_proceso: 'En proceso', en_espera: 'Esperando al cliente', resuelto: 'Resuelto', cancelado: 'Cancelado' };
const ABIERTOS = ['abierto', 'en_proceso', 'en_espera'];

const ahora = () => Math.floor(Date.now() / 1000);

// ---------- notificaciones push (gratis, sin servicios de terceros de pago) ----------
// Lo que pasó con el último aviso a cada equipo (llegó o el error), para mostrarlo en Alarmas y notificaciones
if (!db.prepare('PRAGMA table_info(push_suscripciones)').all().some((c) => c.name === 'ultimo')) db.exec('ALTER TABLE push_suscripciones ADD COLUMN ultimo TEXT');
function claves() {
  const leer = (k) => (db.prepare('SELECT valor FROM config WHERE clave = ?').get(k) || {}).valor;
  let pub = leer('vapid_publica'), priv = leer('vapid_privada');
  if (!pub || !priv) {
    const k = webpush.generateVAPIDKeys();
    pub = k.publicKey; priv = k.privateKey;
    db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run('vapid_publica', pub);
    db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run('vapid_privada', priv);
  }
  return { pub, priv };
}
let configurado = false;
// El contacto de los avisos tiene que ser real: Apple (iPhone) rechaza un correo inventado como "@algo.local".
// Se usa la dirección pública del sistema (https://…) o el Gmail de la empresa.
function contactoPush() {
  if (process.env.PUSH_CONTACTO) return process.env.PUSH_CONTACTO;
  const leer = (k) => { try { return (db.prepare('SELECT valor FROM config WHERE clave = ?').get(k) || {}).valor; } catch { return null; } };
  const url = leer('url_publica'); if (url && /^https:\/\/[^/]+\.[a-z]{2,}/i.test(url) && !/\.local\b/.test(url)) return url.replace(/\/+$/, '');
  const correo = leer('correo_usuario'); if (correo && /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(correo)) return 'mailto:' + correo.trim();
  return 'https://github.com';
}
function prepararPush() {
  const k = claves();
  webpush.setVapidDetails(contactoPush(), k.pub, k.priv);
  configurado = true;
}
const clavePublica = () => claves().pub;

function suscribir(usuarioId, sus, equipo) {
  if (!sus || !sus.endpoint || !sus.keys || !sus.keys.p256dh || !sus.keys.auth) throw new Error('Suscripción incompleta');
  if (!/^https:\/\//.test(sus.endpoint)) throw new Error('Suscripción no válida');
  db.prepare(`INSERT INTO push_suscripciones (usuario_id, endpoint, p256dh, auth, equipo, creado) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET usuario_id = excluded.usuario_id, p256dh = excluded.p256dh, auth = excluded.auth, equipo = excluded.equipo`)
    .run(usuarioId, sus.endpoint, sus.keys.p256dh, sus.keys.auth, String(equipo || '').slice(0, 120), ahora());
}
function desuscribir(usuarioId, endpoint) {
  db.prepare('DELETE FROM push_suscripciones WHERE usuario_id = ? AND endpoint = ?').run(usuarioId, endpoint);
}

// Manda a todos los equipos del usuario. Devuelve lo que pasó en cada uno y lo deja anotado (para ver por qué no llega).
async function enviarPush(usuarioId, datos) {
  prepararPush();
  const subs = db.prepare('SELECT * FROM push_suscripciones WHERE usuario_id = ?').all(usuarioId), res = [];
  for (const s of subs) {
    const r = { id: s.id, equipo: nombreEquipo(s.equipo, s.endpoint) };
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(datos), { TTL: 6 * 3600, urgency: datos.urgente || datos.alarma ? 'high' : 'normal' });
      r.ok = true;
    } catch (e) {
      r.ok = false; r.status = e.statusCode || null; r.error = String((e.body || e.message || 'Error')).slice(0, 200);
      // 404/410: el teléfono quitó el permiso o se reinstaló el navegador.
      if (e.statusCode === 404 || e.statusCode === 410) { db.prepare('DELETE FROM push_suscripciones WHERE id = ?').run(s.id); r.borrado = true; }
      else console.error('Aviso al celular no llegó (' + r.equipo + '):', r.status, r.error);
    }
    try { db.prepare('UPDATE push_suscripciones SET ultimo = ? WHERE id = ?').run(JSON.stringify({ ok: r.ok, status: r.status || null, error: r.error || null, ts: ahora() }), s.id); } catch { /* fila borrada */ }
    res.push(r);
  }
  return res;
}
// "iPhone", "Android · Chrome"… para que el usuario reconozca cada equipo
function nombreEquipo(ua, endpoint) {
  ua = String(ua || '');
  const que = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Equipo';
  const nav = /web\.push\.apple\.com/.test(endpoint || '') ? 'Safari' : /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return que + (nav ? ' · ' + nav : '');
}

// Aviso dentro del sistema + notificación al teléfono.
function avisar(usuarioIds, { ticketId, titulo, texto, url, urgente }) {
  const t = ahora();
  for (const uid of new Set(usuarioIds)) {
    db.prepare('INSERT INTO avisos (usuario_id, ticket_id, titulo, texto, url, fecha) VALUES (?, ?, ?, ?, ?, ?)').run(uid, ticketId || null, titulo, texto || null, url || null, t);
    enviarPush(uid, { titulo, texto, url, urgente, tag: ticketId ? `ticket-${ticketId}` : undefined }).catch(() => {});
  }
  try { require('./correo').personal([...new Set(usuarioIds)], titulo, texto, url); } catch (e) { console.error('Correo al personal:', e.message); } // también por correo
}

// Técnicos que deben enterarse de un ticket: el asignado; si no hay, todos los que atienden tickets en esa zona.
function destinatarios(ticket, excepto) {
  if (ticket.asignado_id) return ticket.asignado_id === excepto ? [] : [ticket.asignado_id];
  const zona = ticket.cliente_id ? (db.prepare('SELECT zona_id FROM clientes WHERE id = ?').get(ticket.cliente_id) || {}).zona_id : ticket.zona_id || null;
  const { permisosDeRol } = require('./db');
  return db.prepare('SELECT u.*, r.permisos rol_permisos, r.sistema FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1').all()
    .filter((u) => {
      if (u.id === excepto) return false;
      let p = permisosDeRol({ permisos: u.rol_permisos, sistema: u.sistema });
      if (!u.sistema && u.permisos_propios) { try { p = JSON.parse(u.permisos_propios); } catch { /* rol */ } }
      if (!u.sistema && !p.includes('tickets.atender')) return false;
      if (u.sistema) return true;
      let zs = null; try { zs = u.zonas ? JSON.parse(u.zonas) : null; } catch { /* todas */ }
      return !zs || !zs.length || !zona || zs.map(Number).includes(zona);
    }).map((u) => u.id);
}

// ---------- tickets ----------
function evento(ticketId, usuarioId, tipo, texto) {
  db.prepare('INSERT INTO ticket_eventos (ticket_id, usuario_id, tipo, texto, fecha) VALUES (?, ?, ?, ?, ?)').run(ticketId, usuarioId || null, tipo, texto || null, ahora());
  db.prepare('UPDATE tickets SET actualizado = ? WHERE id = ?').run(ahora(), ticketId);
}
const obtener = (id) => db.prepare(`SELECT t.*, (SELECT nombre FROM zonas WHERE id = t.zona_id) zona_afectada, (SELECT nombre FROM antenas WHERE id = t.antena_id) antena_afectada,
  (SELECT nombre FROM routers WHERE id = t.router_id) router_afectado, c.nombre cliente, c.codigo, c.telefono, c.direccion, c.ip, c.zona_id, c.lat, c.lng, c.estado cliente_estado,
  a.nombre asignado, cr.nombre creador FROM tickets t LEFT JOIN clientes c ON c.id = t.cliente_id
  LEFT JOIN usuarios a ON a.id = t.asignado_id LEFT JOIN usuarios cr ON cr.id = t.creado_por WHERE t.id = ?`).get(id);
const titulo = (t) => `${t.numero} · ${CATEGORIAS[t.categoria] || t.categoria}${t.cliente ? ' · ' + t.cliente : ''}`;

function crear(d, usuarioId) {
  if (!CATEGORIAS[d.categoria]) throw new Error('Elige qué tipo de avería es');
  if (!d.cliente_id && !String(d.lugar || '').trim() && !d.zona_id && !d.antena_id && !d.router_id) throw new Error('Elige el cliente, o la zona, torre o router afectado si es una avería general');
  const t = ahora();
  const general = !d.cliente_id;
  const id = Number(db.prepare(`INSERT INTO tickets (cliente_id, categoria, prioridad, estado, descripcion, lugar, asignado_id, creado_por, creado, actualizado, zona_id, antena_id, router_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(d.cliente_id || null, d.categoria, PRIORIDADES[d.prioridad] ? d.prioridad : 'normal',
    d.asignado_id ? 'en_proceso' : 'abierto', String(d.descripcion || '').trim() || null, String(d.lugar || '').trim() || null,
    d.asignado_id || null, usuarioId, t, t, general ? d.zona_id || null : null, general ? d.antena_id || null : null, general ? d.router_id || null : null).lastInsertRowid);
  db.prepare('UPDATE tickets SET numero = ?, reporta_nombre = ?, reporta_relacion = ?, reporta_telefono = ?, contacto_id = ? WHERE id = ?')
    .run(`T-${String(id).padStart(5, '0')}`, d.reporta_nombre || null, d.reporta_relacion || null, d.reporta_telefono || null, d.contacto_id || null, id);
  evento(id, usuarioId, 'creado', d.asignado_id ? 'Creado y asignado' : 'Creado');
  const tk = obtener(id);
  registrar('Ticket creado', { usuario_id: usuarioId, cliente_id: tk.cliente_id, detalle: titulo(tk) });
  if (!d.silencioso) avisar(destinatarios(tk, usuarioId), { ticketId: id, titulo: `${tk.prioridad === 'urgente' ? '🔴 URGENTE · ' : ''}Ticket nuevo ${tk.numero}`,
    texto: `${CATEGORIAS[tk.categoria]}${tk.cliente ? ' · ' + tk.cliente : ' · ' + [tk.zona_afectada && 'zona ' + tk.zona_afectada, tk.antena_afectada, tk.router_afectado, tk.lugar].filter(Boolean).join(' · ')}${tk.descripcion ? ' — ' + tk.descripcion.slice(0, 90) : ''}`,
    url: `/tickets/${id}`, urgente: ['alta', 'urgente'].includes(tk.prioridad) });
  return tk;
}

function asignar(id, asignadoId, usuarioId) {
  const t = obtener(id);
  if (!t) throw new Error('Ticket no encontrado');
  const a = asignadoId ? db.prepare('SELECT id, nombre FROM usuarios WHERE id = ? AND activo = 1').get(asignadoId) : null;
  if (asignadoId && !a) throw new Error('Ese miembro del equipo no existe o está inactivo');
  db.prepare("UPDATE tickets SET asignado_id = ?, estado = CASE WHEN ? IS NOT NULL AND estado = 'abierto' THEN 'en_proceso' ELSE estado END WHERE id = ?").run(a ? a.id : null, a ? a.id : null, id);
  evento(id, usuarioId, 'asignado', a ? (a.id === usuarioId ? `${a.nombre} lo tomó` : `Asignado a ${a.nombre}`) : 'Sin asignar');
  if (a && a.id !== usuarioId) {
    const tk = obtener(id);
    avisar([a.id], { ticketId: id, titulo: `Te asignaron ${tk.numero}`, texto: `${CATEGORIAS[tk.categoria]}${tk.cliente ? ' · ' + tk.cliente : ''}`, url: `/tickets/${id}`,
      urgente: ['alta', 'urgente'].includes(tk.prioridad) });
  }
}

function cambiarEstado(id, estado, usuarioId, solucion) {
  const t = obtener(id);
  if (!t) throw new Error('Ticket no encontrado');
  if (!ESTADOS[estado]) throw new Error('Estado no válido');
  if (estado === 'resuelto' && !String(solucion || '').trim()) throw new Error('Escribe qué se hizo para resolverlo');
  const cerrado = ['resuelto', 'cancelado'].includes(estado);
  db.prepare('UPDATE tickets SET estado = ?, resuelto = ?, solucion = COALESCE(?, solucion) WHERE id = ?')
    .run(estado, cerrado ? ahora() : null, estado === 'resuelto' ? String(solucion).trim() : null, id);
  evento(id, usuarioId, 'estado', `${ESTADOS[estado]}${estado === 'resuelto' ? ': ' + String(solucion).trim() : solucion ? ': ' + String(solucion).trim() : ''}`);
  registrar(`Ticket ${ESTADOS[estado].toLowerCase()}`, { usuario_id: usuarioId, cliente_id: t.cliente_id, detalle: titulo(t) });
  if (cerrado) { try { require('./caidas').alCerrarTicket(id); } catch { /* sin vigilancia */ } }
  // Si lo resuelve otro, se le avisa a quien lo creó (para que llame al cliente si hace falta).
  if (cerrado && t.creado_por && t.creado_por !== usuarioId) {
    avisar([t.creado_por], { ticketId: id, titulo: `${t.numero} ${ESTADOS[estado].toLowerCase()}`, texto: `${CATEGORIAS[t.categoria]}${t.cliente ? ' · ' + t.cliente : ''}`, url: `/tickets/${id}` });
  }
}

function nota(id, texto, usuarioId) {
  const t = obtener(id);
  if (!t) throw new Error('Ticket no encontrado');
  texto = String(texto || '').trim();
  if (!texto) throw new Error('Escribe la nota');
  evento(id, usuarioId, 'nota', texto.slice(0, 2000));
  const otros = [t.asignado_id, t.creado_por].filter((x) => x && x !== usuarioId);
  if (otros.length) avisar(otros, { ticketId: id, titulo: `Nota en ${t.numero}`, texto: texto.slice(0, 120), url: `/tickets/${id}` });
}

function cambiarPrioridad(id, prioridad, usuarioId) {
  if (!PRIORIDADES[prioridad]) throw new Error('Prioridad no válida');
  db.prepare('UPDATE tickets SET prioridad = ? WHERE id = ?').run(prioridad, id);
  evento(id, usuarioId, 'prioridad', `Prioridad: ${PRIORIDADES[prioridad]}`);
}

// Estadísticas para el inicio y la lista.
function estadisticas(filtroSql = '', dias = 30) {
  const t = ahora(), hoy0 = Math.floor(new Date(new Date().toDateString()).getTime() / 1000);
  const base = `FROM tickets t LEFT JOIN clientes c ON c.id = t.cliente_id WHERE 1 ${filtroSql}`;
  const r = db.prepare(`SELECT SUM(t.estado = 'abierto') abiertos, SUM(t.estado = 'en_proceso') en_proceso, SUM(t.estado = 'en_espera') en_espera,
    SUM(t.estado IN ('abierto','en_proceso','en_espera') AND t.prioridad IN ('urgente','alta')) urgentes,
    SUM(t.estado IN ('abierto','en_proceso','en_espera') AND t.asignado_id IS NULL) sin_asignar,
    SUM(t.estado = 'resuelto' AND t.resuelto >= ?) resueltos_hoy,
    SUM(t.estado = 'resuelto' AND t.resuelto >= ?) resueltos_7d,
    AVG(CASE WHEN t.estado = 'resuelto' AND t.resuelto >= ? THEN t.resuelto - t.creado END) prom_seg,
    SUM(t.creado >= ?) creados_30d ${base}`).get(hoy0, t - 7 * 86400, t - dias * 86400, t - dias * 86400);
  // Serie diaria: creados vs resueltos
  const desde = hoy0 - (dias - 1) * 86400;
  const ts = Array.from({ length: dias }, (_, i) => desde + i * 86400);
  const creados = ts.map(() => 0), resueltos = ts.map(() => 0);
  for (const x of db.prepare(`SELECT t.creado, t.resuelto, t.estado ${base} AND (t.creado >= ? OR t.resuelto >= ?)`).all(desde, desde)) {
    const i = Math.floor((x.creado - desde) / 86400); if (i >= 0 && i < dias) creados[i]++;
    if (x.estado === 'resuelto' && x.resuelto) { const j = Math.floor((x.resuelto - desde) / 86400); if (j >= 0 && j < dias) resueltos[j]++; }
  }
  const porCategoria = db.prepare(`SELECT t.categoria, COUNT(*) n ${base} AND t.creado >= ? GROUP BY t.categoria ORDER BY n DESC`).all(t - dias * 86400)
    .map((x) => ({ ...x, nombre: CATEGORIAS[x.categoria] || x.categoria }));
  return { ...r, serie: { ts, creados, resueltos }, porCategoria };
}

module.exports = { nombreEquipo, afectados, CATEGORIAS, PRIORIDADES, ESTADOS, ABIERTOS, crear, asignar, cambiarEstado, nota, cambiarPrioridad, obtener, estadisticas,
  avisar, suscribir, desuscribir, clavePublica, enviarPush, titulo };
