// Conexiones adicionales de un cliente: segunda casa, negocio u otro equipo.
// Cada una tiene su router, plan, IP/MAC o PPPoE y su código propio (C0010-2, C0010-3…) en el MikroTik.
// Se facturan en la misma factura del cliente (una línea por conexión) y se cortan junto con él.
const { db, registrar } = require('./db');
const mk = require('./mikrotik');
const ips = require('./ips');

db.exec(`CREATE TABLE IF NOT EXISTS cliente_conexiones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  numero INTEGER NOT NULL,
  nombre TEXT NOT NULL,
  router_id INTEGER REFERENCES routers(id),
  plan_id INTEGER REFERENCES planes(id),
  conexion TEXT,
  ip TEXT, mac TEXT, amarre TEXT NOT NULL DEFAULT 'router',
  pppoe_usuario TEXT, pppoe_password TEXT,
  equipo_tipo TEXT, equipo_nombre TEXT,
  direccion TEXT, sector TEXT,
  gratis INTEGER NOT NULL DEFAULT 0,
  estado TEXT NOT NULL DEFAULT 'activo',     -- activo | suspendido | retirado
  corte TEXT,                                -- por qué está suspendida: cliente (deuda / con el cliente) | manual
  notas TEXT,
  creado TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE (cliente_id, numero)
)`);

for (const col of ['wifi_nombre', 'wifi_clave']) if (!db.prepare('PRAGMA table_info(cliente_conexiones)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE cliente_conexiones ADD COLUMN ${col} TEXT`);
for (const col of ['lat', 'lng']) if (!db.prepare('PRAGMA table_info(cliente_conexiones)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE cliente_conexiones ADD COLUMN ${col} REAL`);

const codigo = (cl, cx) => `${cl.codigo}-${cx.numero}`;
// Lo que el MikroTik necesita, con la forma de un cliente.
function comoCliente(cl, cx) {
  return { ...cl, id: cl.id, codigo: codigo(cl, cx), nombre: `${cl.nombre} (${cx.nombre})`, ip: cx.ip, mac: cx.mac, amarre: cx.amarre,
    pppoe_usuario: cx.pppoe_usuario, pppoe_password: cx.pppoe_password, conexion: cx.conexion, estado: cx.estado, plan_id: cx.plan_id, router_id: cx.router_id };
}
function datos(id) {
  const cx = db.prepare('SELECT * FROM cliente_conexiones WHERE id = ?').get(id);
  if (!cx) throw new Error('Conexión no encontrada');
  const cl = db.prepare('SELECT * FROM clientes WHERE id = ?').get(cx.cliente_id);
  const router = cx.router_id ? db.prepare('SELECT * FROM routers WHERE id = ?').get(cx.router_id) : null;
  const plan = cx.plan_id ? db.prepare('SELECT * FROM planes WHERE id = ?').get(cx.plan_id) : null;
  return { cx, cl, router, plan, como: comoCliente(cl, cx) };
}
function deCliente(clienteId, { conRetiradas = false } = {}) {
  return db.prepare(`SELECT x.*, r.nombre router, p.nombre plan, p.bajada, p.subida FROM cliente_conexiones x LEFT JOIN routers r ON r.id = x.router_id
    LEFT JOIN planes p ON p.id = x.plan_id WHERE x.cliente_id = ? ${conRetiradas ? '' : "AND x.estado != 'retirado'"} ORDER BY x.numero`).all(clienteId)
    .map((x) => ({ ...x, codigo: `${db.prepare('SELECT codigo FROM clientes WHERE id = ?').get(clienteId).codigo}-${x.numero}` }));
}

function leer(b) {
  const mac = (() => { const h = String(b.mac || '').replace(/[^0-9a-f]/gi, '').toUpperCase(); return h ? (h.length === 12 ? h.match(/../g).join(':') : '!' + String(b.mac).trim()) : null; })();
  return {
    nombre: String(b.nombre || '').trim().slice(0, 40),
    router_id: Number(b.router_id) || null, plan_id: Number(b.plan_id) || null,
    conexion: b.conexion === 'cola' ? 'cola' : b.conexion === 'pppoe' ? 'pppoe' : null,
    ip: String(b.ip || '').trim() || null, mac,
    amarre: b.amarre === 'router' || b.amarre == null ? 'router' : b.amarre === 'ninguno' ? 'ninguno' : mk.amarreLimpio(b.amarre),
    pppoe_usuario: String(b.pppoe_usuario || '').trim() || null, pppoe_password: String(b.pppoe_password || '').trim() || (String(b.pppoe_usuario || '').trim() ? require('./db').config().pppoe_clave_defecto || null : null),
    equipo_tipo: ['antena', 'router', 'onu'].includes(b.equipo_tipo) ? b.equipo_tipo : null,
    equipo_nombre: String(b.equipo_nombre || '').trim().slice(0, 80) || null,
    direccion: String(b.direccion || '').trim() || null, sector: String(b.sector || '').trim() || null,
    wifi_nombre: String(b.wifi_nombre || '').trim().slice(0, 32) || null, wifi_clave: String(b.wifi_clave || '').trim().slice(0, 63) || null,
    gratis: b.gratis ? 1 : 0, notas: String(b.notas || '').trim() || null,
    ...(() => { const lat = Number(b.lat), lng = Number(b.lng);
      return b.lat !== '' && b.lat != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)
        ? { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 } : { lat: null, lng: null }; })(),
  };
}

// ¿Quién usa ya esta IP / MAC / usuario PPPoE? (clientes y otras conexiones)
function quienUsa(campo, valor, { clienteId = 0, conexionId = 0 } = {}) {
  if (!valor) return null;
  const c = db.prepare(`SELECT codigo, nombre FROM clientes WHERE ${campo} = ? AND estado != 'retirado' AND id != ?`).get(valor, clienteId);
  if (c) return `${c.nombre} (${c.codigo})`;
  const x = db.prepare(`SELECT x.numero, c.codigo, c.nombre, x.nombre cx FROM cliente_conexiones x JOIN clientes c ON c.id = x.cliente_id WHERE x.${campo} = ? AND x.estado != 'retirado' AND x.id != ?`).get(valor, conexionId);
  return x ? `${x.nombre} · ${x.cx} (${x.codigo}-${x.numero})` : null;
}

function validar(d, conexionId = 0, { usuarioExistente = null } = {}) {
  if (!d.nombre) return 'Ponle un nombre a la conexión (ej.: Negocio, Casa de la playa)';
  if (!d.router_id) return 'Elige el router de la conexión';
  if (d.wifi_clave && d.wifi_clave.length < 8) return 'La clave del WiFi debe tener al menos 8 caracteres';
  const r = db.prepare('SELECT servicio, amarre FROM routers WHERE id = ?').get(d.router_id);
  if (!r) return 'Ese router no existe';
  if (r.servicio !== 'mixto') d.conexion = r.servicio;
  if (!d.conexion) d.conexion = d.pppoe_usuario ? 'pppoe' : 'cola';
  if (d.conexion === 'cola') { d.pppoe_usuario = null; d.pppoe_password = null; }
  if (!d.plan_id) return 'Elige el plan de la conexión';
  const pl = db.prepare('SELECT nombre, tipo FROM planes WHERE id = ?').get(d.plan_id);
  if (pl && (pl.tipo === 'cola_simple') !== (d.conexion === 'cola')) return `El plan "${pl.nombre}" es de ${pl.tipo === 'cola_simple' ? 'cola simple' : 'PPPoE'} y esta conexión va por ${d.conexion === 'cola' ? 'IP fija' : 'PPPoE'}`;
  if (d.ip && !ips.esIp(d.ip)) return `"${d.ip}" no es una IP válida`;
  if (d.conexion === 'cola' && !d.ip) return 'Esta conexión va por IP fija (cola simple): ponle la IP';
  if (d.conexion === 'pppoe' && !d.pppoe_usuario) return 'Esta conexión va por PPPoE: ponle usuario y contraseña';
  const yaEnRouter = usuarioExistente && d.pppoe_usuario === usuarioExistente && /^[\w.@-]{1,64}$/.test(d.pppoe_usuario);
  if (d.pppoe_usuario && !yaEnRouter && !/^[a-z0-9]{2,32}$/.test(d.pppoe_usuario)) return 'El usuario PPPoE solo puede tener letras minúsculas y números';
  if (d.mac && d.mac.startsWith('!')) return `"${d.mac.slice(1)}" no es una MAC válida`;
  d.amarre = 'router'; // el amarre lo manda el router
  const amarre = d.conexion === 'cola' ? r.amarre || 'ninguno' : 'ninguno';
  if (amarre !== 'ninguno' && !d.mac) return 'El router amarra los equipos: pon la MAC del equipo de esta conexión';
  for (const [campo, txt] of [['ip', 'La IP'], ['mac', 'La MAC'], ['pppoe_usuario', 'El usuario PPPoE']]) {
    const q = quienUsa(campo, d[campo], { conexionId }); if (q) return `${txt} ${d[campo]} ya la tiene ${q}`;
  }
  return null;
}

async function sincronizar(id, usuarioId) {
  const { cx, cl, router, plan, como } = datos(id);
  if (!router || !plan) return null;
  let r;
  if (mk.esColaC(como, plan)) r = await mk.sincronizarCola(router, como, plan);
  else { const p = await mk.aplicarPerfil(router, plan); r = await mk.sincronizarSecret(router, como, plan); r.pasos = [...p.pasos, ...r.pasos]; }
  registrar('Conexión sincronizada', { cliente_id: cl.id, usuario_id: usuarioId, detalle: `${codigo(cl, cx)} ${cx.nombre}: ${r.pasos.join('. ')}` });
  return r;
}
async function suspender(id, usuarioId, motivo = 'manual') {
  const { cx, cl, router, plan, como } = datos(id);
  const r = router ? await mk.suspender(router, como, plan) : { pasos: ['Sin router'] };
  db.prepare("UPDATE cliente_conexiones SET estado = 'suspendido', corte = ? WHERE id = ?").run(motivo === 'manual' ? 'manual' : 'cliente', id);
  registrar('Conexión suspendida', { cliente_id: cl.id, usuario_id: usuarioId, detalle: `${codigo(cl, cx)} ${cx.nombre} · ${motivo}. ${r.pasos.join('. ')}` });
  return r;
}
async function activar(id, usuarioId, motivo = 'manual') {
  const { cx, cl, router, plan, como } = datos(id);
  const r = router ? await mk.activar(router, como, plan) : { pasos: ['Sin router'] };
  db.prepare("UPDATE cliente_conexiones SET estado = 'activo', corte = NULL WHERE id = ?").run(id);
  registrar('Conexión activada', { cliente_id: cl.id, usuario_id: usuarioId, detalle: `${codigo(cl, cx)} ${cx.nombre} · ${motivo}. ${r.pasos.join('. ')}` });
  return r;
}
// Retirar: se corta en el router y deja de facturarse.
async function retirar(id, usuarioId) {
  const { cx, cl } = datos(id);
  let r = { pasos: [] };
  if (cx.estado !== 'suspendido') r = await suspender(id, usuarioId, 'retiro').catch((e) => ({ pasos: ['No se pudo cortar en el router: ' + e.message] }));
  db.prepare("UPDATE cliente_conexiones SET estado = 'retirado' WHERE id = ?").run(id);
  registrar('Conexión retirada', { cliente_id: cl.id, usuario_id: usuarioId, detalle: `${codigo(cl, cx)} ${cx.nombre}` });
  return r;
}

// Cuando se suspende o activa el cliente, se hace lo mismo con sus conexiones (las cortadas a mano se respetan al activar).
async function conCliente(clienteId, accion, usuarioId, motivo) {
  const lista = db.prepare("SELECT id FROM cliente_conexiones WHERE cliente_id = ? AND estado != 'retirado'").all(clienteId);
  const out = [];
  for (const { id } of lista) {
    const cx = db.prepare('SELECT * FROM cliente_conexiones WHERE id = ?').get(id);
    try {
      if (accion === 'suspender' && cx.estado === 'activo') { await suspender(id, usuarioId, 'con el cliente' + (motivo && motivo !== 'manual' ? ': ' + motivo : '')); out.push(`conexión ${cx.nombre} suspendida`); }
      if (accion === 'activar' && cx.estado === 'suspendido' && cx.corte !== 'manual') { await activar(id, usuarioId, 'con el cliente' + (motivo && motivo !== 'manual' ? ': ' + motivo : '')); out.push(`conexión ${cx.nombre} activada`); }
    } catch (e) { out.push(`conexión ${cx.nombre}: ${e.message}`); }
  }
  return out;
}

function crear(clienteId, d) {
  const n = (db.prepare('SELECT MAX(numero) n FROM cliente_conexiones WHERE cliente_id = ?').get(clienteId).n || 1) + 1;
  const info = db.prepare(`INSERT INTO cliente_conexiones (cliente_id, numero, nombre, router_id, plan_id, conexion, ip, mac, amarre, pppoe_usuario, pppoe_password, equipo_tipo, equipo_nombre, direccion, sector, gratis, notas, lat, lng, wifi_nombre, wifi_clave)
    VALUES (@cliente_id, @numero, @nombre, @router_id, @plan_id, @conexion, @ip, @mac, @amarre, @pppoe_usuario, @pppoe_password, @equipo_tipo, @equipo_nombre, @direccion, @sector, @gratis, @notas, @lat, @lng, @wifi_nombre, @wifi_clave)`)
    .run({ ...d, cliente_id: clienteId, numero: n });
  return Number(info.lastInsertRowid);
}
function actualizar(id, d) {
  db.prepare(`UPDATE cliente_conexiones SET nombre=@nombre, router_id=@router_id, plan_id=@plan_id, conexion=@conexion, ip=@ip, mac=@mac, amarre=@amarre, pppoe_usuario=@pppoe_usuario,
    pppoe_password=@pppoe_password, equipo_tipo=@equipo_tipo, equipo_nombre=@equipo_nombre, direccion=@direccion, sector=@sector, gratis=@gratis, notas=@notas, lat=@lat, lng=@lng, wifi_nombre=@wifi_nombre, wifi_clave=@wifi_clave WHERE id=@id`).run({ ...d, id });
}

module.exports = { codigo, comoCliente, datos, deCliente, leer, validar, quienUsa, sincronizar, suspender, activar, retirar, conCliente, crear, actualizar };
