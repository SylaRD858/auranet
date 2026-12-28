const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const { TODOS } = require('./permisos');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
// ---------- Empresas ----------
// Cada empresa tiene su propia base de datos (un archivo). La principal es auranet.db.
// "db" es un representante: cada petición (y cada tarea automática) trabaja con la base de la empresa
// que le toca, sin que el resto del código tenga que saberlo. Así una empresa nunca ve datos de otra.
const { AsyncLocalStorage } = require('async_hooks');
const contexto = new AsyncLocalStorage();
const dbPrincipal = new DatabaseSync(process.env.DB_PATH || path.join(DATA_DIR, 'auranet.db'));
dbPrincipal.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
const baseActual = () => (contexto.getStore() || { db: dbPrincipal }).db;
const db = new Proxy({}, {
  get(_, k) { const real = baseActual(); const v = real[k]; return typeof v === 'function' ? v.bind(real) : v; },
});

db.exec(`
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL UNIQUE,
  permisos TEXT NOT NULL DEFAULT '[]',
  sistema INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,
  usuario TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  rol_id INTEGER NOT NULL REFERENCES roles(id),
  activo INTEGER NOT NULL DEFAULT 1,
  creado TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS routers (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,
  host TEXT NOT NULL,
  puerto INTEGER NOT NULL DEFAULT 8728,
  usuario TEXT NOT NULL,
  password TEXT NOT NULL DEFAULT '',
  metodo_corte TEXT NOT NULL DEFAULT 'address_list',  -- address_list | deshabilitar | perfil
  lista_corte TEXT NOT NULL DEFAULT 'morosos',
  perfil_corte TEXT NOT NULL DEFAULT 'CORTE',
  simulacion INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS planes (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,
  bajada TEXT NOT NULL,
  subida TEXT NOT NULL,
  precio REAL NOT NULL,
  perfil_pppoe TEXT NOT NULL,
  activo INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS plan_precios (
  plan_id INTEGER NOT NULL REFERENCES planes(id),
  zona_id INTEGER NOT NULL,
  precio REAL NOT NULL,
  PRIMARY KEY (plan_id, zona_id)
);
CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY,
  codigo TEXT NOT NULL UNIQUE,
  nombre TEXT NOT NULL,
  cedula TEXT,
  telefono TEXT,
  direccion TEXT,
  zona TEXT,
  plan_id INTEGER REFERENCES planes(id),
  router_id INTEGER REFERENCES routers(id),
  pppoe_usuario TEXT UNIQUE,
  pppoe_password TEXT,
  ip TEXT,
  estado TEXT NOT NULL DEFAULT 'activo',   -- activo | suspendido | retirado
  dia_pago INTEGER NOT NULL DEFAULT 1,
  pagado_hasta TEXT,
  portal_password_hash TEXT,
  notas TEXT,
  creado TEXT NOT NULL DEFAULT (date('now','localtime'))
);
CREATE TABLE IF NOT EXISTS pagos (
  id INTEGER PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  monto REAL NOT NULL,
  meses INTEGER NOT NULL DEFAULT 1,
  metodo TEXT NOT NULL DEFAULT 'efectivo',
  referencia TEXT,
  nota TEXT,
  usuario_id INTEGER REFERENCES usuarios(id),
  anulado INTEGER NOT NULL DEFAULT 0,
  fecha TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS historial (
  id INTEGER PRIMARY KEY,
  cliente_id INTEGER REFERENCES clientes(id),
  usuario_id INTEGER REFERENCES usuarios(id),
  accion TEXT NOT NULL,
  detalle TEXT,
  fecha TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS config (clave TEXT PRIMARY KEY, valor TEXT);
CREATE TABLE IF NOT EXISTS sesiones (sid TEXT PRIMARY KEY, datos TEXT NOT NULL, expira INTEGER NOT NULL);
`);

const CONFIG_INICIAL = {
  nombre_empresa: 'Mi ISP',
  moneda: 'RD$',
  corte_automatico: '0',
  dias_gracia: '5',
  reconectar_al_pagar: '1',
  facturacion_automatica: '1',
  facturacion_hora: '0',
  fac_dias_uso: '1',
  fac_dias_uso_desde: '10',
  fac_razon_social: '',
  fac_lema: '',
  fac_rnc: '',
  fac_telefono: '',
  fac_email: '',
  // Correos con el Gmail de la empresa (contraseña de aplicación). Cada aviso se puede apagar.
  correo_activo: '0', correo_usuario: '', correo_clave: '', correo_nombre: '', correo_error: '', url_publica: '',
  correo_factura: '1', correo_recibo: '1', correo_recordatorio: '1', correo_dias: '3', correo_vencida: '1', correo_corte: '1', correo_personal: '1',
  fac_web: '',
  fac_cobertura: '',
  fac_formas_pago: '',
  fac_oficina: '',
  fac_notas: '',
  fac_concepto: 'Renta y mantenimiento de la red',
  fac_gracias: '¡Muchas gracias por preferir nuestros servicios!',
  fac_titulo_pagos: 'FORMAS DE PAGO',
  fac_mostrar_impuestos: '1',
  fac_mostrar_atendido: '1',
  fac_color: '#1f6feb',
  sus_titulo: 'Tu servicio de internet está suspendido',
  sus_mensaje: 'Tienes facturas pendientes de pago. Realiza tu pago y tu servicio se reconecta automáticamente.',
  sus_whatsapp: '',
  sus_consulta: '1',
  cpe_usuario: 'ubnt',
  cpe_clave_m: '',
  pppoe_clave_defecto: '', // clave PPPoE que se pone sola a los clientes nuevos
  wifi_auto: '1', // a cada cliente nuevo se le arma un WiFi (nombre + clave)
  wifi_prefijo: 'AuraNet Home',
  wifi_clave_defecto: '', // vacía = una clave al azar por cliente
  cpe_clave_ac: '',
};
for (const c of ['wifi_nombre', 'wifi_clave']) if (!db.prepare('PRAGMA table_info(clientes)').all().some((x) => x.name === c)) db.exec(`ALTER TABLE clientes ADD COLUMN ${c} TEXT`); // WiFi del cliente
const insConf = db.prepare('INSERT OR IGNORE INTO config (clave, valor) VALUES (?, ?)');
for (const [k, v] of Object.entries(CONFIG_INICIAL)) insConf.run(k, v);

// Precio de un plan para un cliente: el de su zona si el plan tiene uno, si no el general.
// Uso en SQL: ${PRECIO('p', 'c')} con p = planes y c = clientes.
const PRECIO = (p = 'p', c = 'c') => `CASE WHEN ${c}.gratis = 1 THEN 0 ELSE COALESCE((SELECT pp.precio FROM plan_precios pp WHERE pp.plan_id = ${p}.id AND pp.zona_id = ${c}.zona_id), ${p}.precio) END`;
function precioPlan(plan, zonaId) {
  if (!plan) return 0;
  const x = zonaId ? db.prepare('SELECT precio FROM plan_precios WHERE plan_id = ? AND zona_id = ?').get(plan.id, zonaId) : null;
  return x ? x.precio : plan.precio;
}

function config() {
  return Object.fromEntries(db.prepare('SELECT clave, valor FROM config').all().map((r) => [r.clave, r.valor]));
}

// Roles iniciales. El de Administrador es "de sistema": siempre tiene todo y no se puede quitar.
if (!db.prepare('SELECT COUNT(*) n FROM roles').get().n) {
  const ins = db.prepare('INSERT INTO roles (nombre, permisos, sistema) VALUES (?, ?, ?)');
  ins.run('Administrador', JSON.stringify(TODOS), 1);
  ins.run('Finanzas', JSON.stringify(['dashboard.ver', 'pagos.ver', 'pagos.registrar', 'cobros.oficina', 'instalaciones.vender', 'finanzas.reportes', 'clientes.ver', 'facturas.ver']), 0);
  ins.run('Técnico', JSON.stringify(['dashboard.ver', 'clientes.ver', 'clientes.activar', 'clientes.suspender', 'clientes.ver_pppoe', 'mapa.ver', 'mapa.ubicar', 'tickets.ver', 'tickets.crear', 'tickets.atender', 'instalaciones.instalar', 'planes.ver', 'planes.probar', 'routers.ver', 'routers.reiniciar', 'trafico.ver', 'antenas.ver', 'antenas.gestionar', 'antenas.reiniciar', 'olt.ver', 'olt.gestionar']), 0);
  ins.run('Secretaria', JSON.stringify(['dashboard.ver', 'cobros.oficina', 'clientes.ver', 'clientes.crear', 'clientes.editar', 'clientes.editar_servicio', 'tickets.crear', 'tickets.ver', 'pagos.ver', 'pagos.registrar', 'facturas.ver']), 0);
}
// No hay usuario inicial: el administrador se crea en /instalar la primera vez.
const hayUsuarios = () => dbPrincipal.prepare('SELECT COUNT(*) n FROM usuarios').get().n > 0;

// Permisos divididos (una sola vez): quien tenía el permiso viejo recibe también el nuevo, para que nadie pierda nada.
function migrarPermisos(clave, pares) {
  if (db.prepare('SELECT 1 FROM config WHERE clave = ?').get(clave)) return;
  const sumar = (lista) => { const s = new Set(lista); for (const [viejo, nuevo] of pares) if (s.has(viejo)) s.add(nuevo); return [...s]; };
  for (const r of db.prepare('SELECT id, permisos FROM roles WHERE sistema = 0').all()) {
    try { db.prepare('UPDATE roles SET permisos = ? WHERE id = ?').run(JSON.stringify(sumar(JSON.parse(r.permisos))), r.id); } catch { /* rol dañado */ }
  }
  const cols = db.prepare('PRAGMA table_info(usuarios)').all().map((c) => c.name);
  if (cols.includes('permisos_propios')) for (const u of db.prepare('SELECT id, permisos_propios FROM usuarios WHERE permisos_propios IS NOT NULL').all()) {
    try { db.prepare('UPDATE usuarios SET permisos_propios = ? WHERE id = ?').run(JSON.stringify(sumar(JSON.parse(u.permisos_propios))), u.id); } catch { /* nada */ }
  }
  db.prepare('INSERT INTO config (clave, valor) VALUES (?, ?)').run(clave, '1');
}

// Forma de conexión: el router dice cómo entran sus clientes; cada cliente guarda la suya y su amarre de MAC.
{
  const cr = db.prepare('PRAGMA table_info(routers)').all().map((c) => c.name);
  if (!cr.includes('servicio')) db.exec("ALTER TABLE routers ADD COLUMN servicio TEXT NOT NULL DEFAULT 'mixto'");
  if (!cr.includes('amarre')) db.exec("ALTER TABLE routers ADD COLUMN amarre TEXT NOT NULL DEFAULT 'ninguno'");
  // Router personalizado: cada opción por separado. asignar_ip: auto (la próxima libre), manual (la escribe uno), router (AuraNet no pone IP: la da el router)
  if (!cr.includes('personalizado')) db.exec('ALTER TABLE routers ADD COLUMN personalizado INTEGER NOT NULL DEFAULT 0');
  if (!cr.includes('asignar_ip')) db.exec('ALTER TABLE routers ADD COLUMN asignar_ip TEXT');
  const cc = db.prepare('PRAGMA table_info(clientes)').all().map((c) => c.name);
  if (!cc.includes('conexion')) {
    db.exec('ALTER TABLE clientes ADD COLUMN conexion TEXT');
    db.exec("UPDATE clientes SET conexion = CASE WHEN pppoe_usuario IS NOT NULL AND pppoe_usuario != '' THEN 'pppoe' ELSE 'cola' END");
  }
  if (!cc.includes('mac')) db.exec('ALTER TABLE clientes ADD COLUMN mac TEXT');
  if (!cc.includes('amarre')) db.exec("ALTER TABLE clientes ADD COLUMN amarre TEXT NOT NULL DEFAULT 'router'");
  for (const c of ['email TEXT', 'telefono2 TEXT', 'referencia TEXT', 'sector TEXT', 'gratis INTEGER NOT NULL DEFAULT 0',
    // Equipo del cliente (antena, router por cable u ONU); la MAC está en "mac". Se enlaza con el inventario por la MAC.
    'equipo_tipo TEXT', 'equipo_nombre TEXT']) if (!cc.includes(c.split(' ')[0])) db.exec(`ALTER TABLE clientes ADD COLUMN ${c}`);
  // Familiares y personas autorizadas de cada cliente
  // Preferencias de cada usuario (orden de las tarjetas de cada página, tarjetas contraídas…)
  db.exec(`CREATE TABLE IF NOT EXISTS usuario_prefs (usuario_id INTEGER NOT NULL, clave TEXT NOT NULL, valor TEXT, PRIMARY KEY (usuario_id, clave))`);
  // Equipos que aparecen con IP en un router y que no son clientes: otros routers, receptores de otro sector, switches, cámaras…
  db.exec(`CREATE TABLE IF NOT EXISTS equipos_red (
    id INTEGER PRIMARY KEY,
    router_id INTEGER NOT NULL REFERENCES routers(id),
    mac TEXT NOT NULL, ip TEXT,
    tipo TEXT NOT NULL,            -- router | antena | cliente | otro
    ref_id INTEGER,                -- id del router, antena o cliente
    nombre TEXT, clase TEXT, nota TEXT,
    creado TEXT NOT NULL DEFAULT (datetime('now','localtime')), creado_por INTEGER,
    UNIQUE (router_id, mac)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS contactos_cliente (
    id INTEGER PRIMARY KEY,
    cliente_id INTEGER NOT NULL REFERENCES clientes(id),
    nombre TEXT NOT NULL, relacion TEXT, telefono TEXT,
    puede_reportar INTEGER NOT NULL DEFAULT 1, puede_consultar INTEGER NOT NULL DEFAULT 0,
    notas TEXT, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')), creado_por INTEGER
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS contactos_cliente_c ON contactos_cliente (cliente_id)');
  // Un familiar o autorizado puede ser también cliente: queda enlazado a su ficha.
  // Ver estado del servicio va aparte de ver facturas y pagos. Quien ya consultaba "pagos y datos" conserva ambos.
  if (!db.prepare('PRAGMA table_info(contactos_cliente)').all().some((c) => c.name === 'puede_estado')) {
    db.exec('ALTER TABLE contactos_cliente ADD COLUMN puede_estado INTEGER NOT NULL DEFAULT 1');
    db.exec('UPDATE contactos_cliente SET puede_estado = 1');
  }
  if (!db.prepare('PRAGMA table_info(contactos_cliente)').all().some((c) => c.name === 'cliente_ref')) db.exec('ALTER TABLE contactos_cliente ADD COLUMN cliente_ref INTEGER REFERENCES clientes(id)');
  // Ubicación en el mapa
  for (const t of ['clientes', 'routers']) {
    const cs = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    if (!cs.includes('lat')) db.exec(`ALTER TABLE ${t} ADD COLUMN lat REAL`);
    if (!cs.includes('lng')) db.exec(`ALTER TABLE ${t} ADD COLUMN lng REAL`);
  }
}

// Personalización por usuario: permisos propios (si no, los de su rol) y zonas (si no, todas).
{
  const cols = db.prepare('PRAGMA table_info(usuarios)').all().map((c) => c.name);
  if (!cols.includes('permisos_propios')) db.exec('ALTER TABLE usuarios ADD COLUMN permisos_propios TEXT');
  if (!cols.includes('zonas')) db.exec('ALTER TABLE usuarios ADD COLUMN zonas TEXT');
  if (!cols.includes('archivado')) db.exec('ALTER TABLE usuarios ADD COLUMN archivado TEXT'); // quitado de la lista del equipo (ya trabajó: su historial se conserva)
  if (!cols.includes('inicio')) db.exec('ALTER TABLE usuarios ADD COLUMN inicio TEXT'); // página de inicio propia (si no, la de su rol)
  if (!cols.includes('routers')) db.exec('ALTER TABLE usuarios ADD COLUMN routers TEXT');
  // Usuario "espejo": el administrador de la empresa principal cuando entra a otra empresa (no inicia sesión por sí solo)
  if (!cols.includes('espejo_de')) db.exec('ALTER TABLE usuarios ADD COLUMN espejo_de INTEGER');
}
migrarPermisos('migr_permisos_2', [['clientes.activar', 'clientes.suspender'], ['clientes.editar', 'clientes.editar_servicio'], ['antenas.gestionar', 'antenas.reiniciar']]);
migrarPermisos('migr_permisos_4', [['antenas.ver', 'tickets.atender'], ['antenas.ver', 'tickets.ver'], ['clientes.crear', 'tickets.crear'], ['clientes.crear', 'tickets.ver']]);
migrarPermisos('migr_permisos_3', [['clientes.ver', 'mapa.ver'], ['clientes.editar_servicio', 'mapa.ubicar'], ['antenas.gestionar', 'mapa.ubicar']]);

function permisosDeRol(rol) {
  if (!rol) return [];
  if (rol.sistema) return TODOS; // el admin siempre recibe permisos nuevos que se agreguen
  try { return JSON.parse(rol.permisos); } catch { return []; }
}

function registrar(accion, { cliente_id = null, usuario_id = null, detalle = null } = {}) {
  db.prepare('INSERT INTO historial (cliente_id, usuario_id, accion, detalle) VALUES (?, ?, ?, ?)')
    .run(cliente_id, usuario_id, accion, detalle);
}

// Registro de empresas (solo en la base principal)
dbPrincipal.exec(`CREATE TABLE IF NOT EXISTS empresas (
  id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, archivo TEXT NOT NULL UNIQUE, activa INTEGER NOT NULL DEFAULT 1,
  creada TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);
if (!dbPrincipal.prepare('PRAGMA table_info(empresas)').all().some((c) => c.name === 'cliente_id')) dbPrincipal.exec('ALTER TABLE empresas ADD COLUMN cliente_id INTEGER'); // su cliente mayorista en la principal
// Datos del dueño (para contactarlo) y por dónde llegó: manual, web (formulario de registro) o whatsapp
for (const c of ['dueno', 'telefono', 'correo', 'ubicacion', 'clientes_aprox', 'origen']) if (!dbPrincipal.prepare('PRAGMA table_info(empresas)').all().some((x) => x.name === c)) dbPrincipal.exec(`ALTER TABLE empresas ADD COLUMN ${c} TEXT`);
const abiertas = new Map();
// Cierra la base de una empresa (antes de quitarla)
function cerrarBase(empresaId) { const d = abiertas.get(empresaId); if (d) { try { d.close(); } catch { /* ya cerrada */ } abiertas.delete(empresaId); } }
const archivoEmpresa = (e) => path.join(path.dirname(dbPrincipal.location ? dbPrincipal.location() : path.join(DATA_DIR, 'x')), e.archivo);

// Deja la base de una empresa con las mismas tablas y columnas que la principal (incluye lo que se agregue en versiones nuevas).
function sincronizarEsquema(dst) {
  const objs = dbPrincipal.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'empresa%' AND name NOT LIKE 'acs_%' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END").all();
  const hay = new Set(dst.prepare("SELECT name FROM sqlite_master").all().map((x) => x.name));
  for (const o of objs) {
    if (!hay.has(o.name)) { try { dst.exec(o.sql); } catch (e) { console.error('Esquema empresa:', o.name, e.message); } continue; }
    if (o.type !== 'table') continue;
    const tiene = new Set(dst.prepare(`PRAGMA table_info("${o.name}")`).all().map((c) => c.name));
    for (const c of dbPrincipal.prepare(`PRAGMA table_info("${o.name}")`).all()) {
      if (tiene.has(c.name)) continue;
      const def = `"${c.name}" ${c.type || ''}${c.notnull && c.dflt_value != null ? ' NOT NULL' : ''}${c.dflt_value != null ? ' DEFAULT ' + c.dflt_value : ''}`;
      try { dst.exec(`ALTER TABLE "${o.name}" ADD COLUMN ${def}`); } catch (e) { console.error('Esquema empresa:', o.name, c.name, e.message); }
    }
  }
}
function baseDe(empresaId) {
  if (!empresaId) return dbPrincipal;
  if (abiertas.has(empresaId)) return abiertas.get(empresaId);
  const e = dbPrincipal.prepare('SELECT * FROM empresas WHERE id = ?').get(empresaId);
  if (!e) throw new Error('Esa empresa no existe');
  const d = new DatabaseSync(archivoEmpresa(e));
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  sincronizarEsquema(d);
  abiertas.set(empresaId, d);
  return d;
}
const empresas = () => dbPrincipal.prepare('SELECT * FROM empresas WHERE activa = 1 ORDER BY nombre').all();
const empresaActual = () => (contexto.getStore() || {}).empresa || null; // null = principal
// Corre fn trabajando con la base de esa empresa (null = principal)
function conEmpresa(empresaId, fn) {
  const e = empresaId ? dbPrincipal.prepare('SELECT * FROM empresas WHERE id = ?').get(empresaId) : null;
  return contexto.run({ db: baseDe(empresaId), empresa: e }, fn);
}
// Para las tareas automáticas: la principal y luego cada empresa, una tras otra
async function paraCadaEmpresa(fn) {
  for (const id of [null, ...empresas().map((e) => e.id)]) {
    try { await conEmpresa(id, fn); } catch (e) { console.error(`Tarea en empresa ${id || 'principal'}:`, e.message); }
  }
}

// Llave para memorias internas: un mismo número de router o antena puede existir en dos empresas
const llaveBase = (id) => `${baseActual().location()}#${id}`;

// Cierra las sesiones de un usuario de una empresa (null = principal) sin tocar las de otra empresa con el mismo número
function cerrarSesionesDe(usuarioId, empresaId = null) {
  for (const s of dbPrincipal.prepare('SELECT sid, datos FROM sesiones').all()) {
    try { const d = JSON.parse(s.datos); if (d.staffId === usuarioId && (d.empresaId || null) === (empresaId || null)) dbPrincipal.prepare('DELETE FROM sesiones WHERE sid = ?').run(s.sid); } catch { /* nada */ }
  }
}

module.exports = { cerrarBase, cerrarSesionesDe, llaveBase, DATA_DIR, PRECIO, precioPlan, db, dbPrincipal, config, permisosDeRol, registrar, hayUsuarios,
  empresas, empresaActual, conEmpresa, paraCadaEmpresa, baseDe, sincronizarEsquema, archivoEmpresa };
