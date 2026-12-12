// Empresas: cada una con su propia base de datos (clientes, facturas, routers, antenas, tickets, planes, zonas…).
// La empresa principal (auranet.db) puede crear empresas y entrar a ellas; una empresa nunca ve datos de otra.
const fs = require('fs');
const path = require('path');
const { db, dbPrincipal, empresas, baseDe, conEmpresa, sincronizarEsquema, archivoEmpresa, registrar, DATA_DIR } = require('./db');

// Lo que una empresa nueva recibe de la principal para arrancar ("los datos predeterminados que tenemos")
const COPIAR = ['config', 'roles', 'planes', 'plan_precios', 'zonas', 'metodos_facturacion'];
// Configuración que no se copia: es propia de la principal (copias de seguridad, Drive, arreglos ya hechos)
const CONFIG_NO = /^(respaldo_|drive_|arreglo_|migr_)/;

const cols = (b, t) => b.prepare(`PRAGMA table_info("${t}")`).all().map((c) => c.name);
const existe = (b, t) => !!b.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);

// Copia filas de la principal a la base de la empresa, con los mismos id (así plan_id, zona_id… siguen valiendo)
function copiarFilas(dst, tabla, where = '', params = []) {
  if (!existe(dbPrincipal, tabla) || !existe(dst, tabla)) return 0;
  const c = cols(dbPrincipal, tabla).filter((x) => cols(dst, tabla).includes(x));
  const filas = dbPrincipal.prepare(`SELECT ${c.map((x) => `"${x}"`).join(',')} FROM "${tabla}" ${where}`).all(...params);
  if (!filas.length) return 0;
  const ins = dst.prepare(`INSERT OR REPLACE INTO "${tabla}" (${c.map((x) => `"${x}"`).join(',')}) VALUES (${c.map(() => '?').join(',')})`);
  for (const f of filas) ins.run(...c.map((x) => f[x]));
  return filas.length;
}

function crear({ nombre }) {
  nombre = String(nombre || '').trim();
  if (nombre.length < 2) throw new Error('Pon el nombre de la empresa');
  if (empresas().some((e) => e.nombre.toLowerCase() === nombre.toLowerCase())) throw new Error('Ya hay una empresa con ese nombre');
  const slug = nombre.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'empresa';
  let archivo = `empresa-${slug}.db`, n = 2;
  while (fs.existsSync(path.join(path.dirname(dbPrincipal.location()), archivo))) archivo = `empresa-${slug}-${n++}.db`;
  const id = Number(dbPrincipal.prepare('INSERT INTO empresas (nombre, archivo) VALUES (?, ?)').run(nombre, archivo).lastInsertRowid);
  const dst = baseDe(id); // la crea con todas las tablas
  dst.exec('PRAGMA foreign_keys = OFF');
  try {
    dst.exec('BEGIN');
    for (const t of COPIAR) copiarFilas(dst, t);
    for (const k of dst.prepare('SELECT clave FROM config').all().map((x) => x.clave)) if (CONFIG_NO.test(k)) dst.prepare('DELETE FROM config WHERE clave = ?').run(k);
    dst.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('nombre_empresa', ?)").run(nombre);
    for (const k of ['fac_razon_social', 'fac_rnc', 'fac_telefono', 'fac_email', 'fac_web', 'fac_oficina']) dst.prepare("UPDATE config SET valor = '' WHERE clave = ?").run(k);
    dst.prepare("UPDATE config SET valor = ? WHERE clave = 'fac_razon_social'").run(nombre);
    dst.exec('COMMIT');
  } catch (e) { try { dst.exec('ROLLBACK'); } catch { /* nada */ } throw e; } finally { dst.exec('PRAGMA foreign_keys = ON'); }
  registrar('Empresa creada', { detalle: nombre });
  return id;
}

// Usuario espejo del administrador principal dentro de una empresa (para entrar sin otra contraseña)
function espejo(empresaId, admin) {
  const b = baseDe(empresaId);
  let u = b.prepare('SELECT * FROM usuarios WHERE espejo_de = ?').get(admin.id);
  const rol = b.prepare('SELECT id FROM roles WHERE sistema = 1 ORDER BY id LIMIT 1').get();
  if (!rol) throw new Error('La empresa no tiene el rol de administrador');
  if (!u) {
    const crypto = require('crypto');
    const id = Number(b.prepare('INSERT INTO usuarios (nombre, usuario, password_hash, rol_id, activo, espejo_de) VALUES (?, ?, ?, ?, 1, ?)')
      .run(admin.nombre, `__principal_${admin.id}_${crypto.randomBytes(4).toString('hex')}`, '!' + crypto.randomBytes(24).toString('hex'), rol.id, admin.id).lastInsertRowid);
    u = b.prepare('SELECT * FROM usuarios WHERE id = ?').get(id);
  } else b.prepare('UPDATE usuarios SET nombre = ?, rol_id = ?, activo = 1 WHERE id = ?').run(admin.nombre, rol.id, u.id);
  return u;
}

// ---------- Mover un router (con todo lo suyo) de la principal a una empresa ----------
// Qué se mueve: el router, sus antenas y OLT, los clientes que están en él con sus facturas, pagos, tickets,
// conexiones adicionales, contactos, cargos, historial y gráficas. Planes y zonas quedan copiados en la empresa.
function conjunto(routerId) {
  const ids = (sql, ...p) => dbPrincipal.prepare(sql).all(...p).map((x) => x.id);
  const r = dbPrincipal.prepare('SELECT * FROM routers WHERE id = ?').get(routerId);
  if (!r) throw new Error('Router no encontrado');
  const C = ids('SELECT id FROM clientes WHERE router_id = ?', routerId);
  const lista = (a) => (a.length ? a.join(',') : '-1');
  const A = ids(`SELECT id FROM antenas WHERE router_id = ? OR cliente_id IN (${lista(C)})`, routerId);
  const O = existe(dbPrincipal, 'olts') ? ids('SELECT id FROM olts WHERE router_id = ?', routerId) : [];
  const U = existe(dbPrincipal, 'onus') ? ids(`SELECT id FROM onus WHERE olt_id IN (${lista(O)}) OR cliente_id IN (${lista(C)})`) : [];
  const F = ids(`SELECT id FROM facturas WHERE cliente_id IN (${lista(C)})`);
  const P = ids(`SELECT id FROM pagos WHERE cliente_id IN (${lista(C)})`);
  const T = ids(`SELECT id FROM tickets WHERE cliente_id IN (${lista(C)}) OR router_id = ? OR antena_id IN (${lista(A)})`, routerId);
  const X = existe(dbPrincipal, 'cliente_conexiones') ? ids(`SELECT id FROM cliente_conexiones WHERE cliente_id IN (${lista(C)})`) : [];
  return { r, C, A, O, U, F, P, T, X, lista };
}
// Condición (por tabla) de qué filas son de ese router
function reglas(s) {
  const { lista: L, r, C, A, O, U, F, P, T, X } = s;
  const macsEst = `(SELECT mac FROM estaciones WHERE antena_id IN (${L(A)}))`;
  const series = [...C.map((i) => `c:${i}`), ...X.map((i) => `x:${i}`), `red:${r.id}`].map((x) => `'${x}'`).join(',');
  return {
    routers: `id = ${r.id}`,
    clientes: `id IN (${L(C)})`,
    antenas: `id IN (${L(A)})`,
    olts: `id IN (${L(O)})`,
    onus: `id IN (${L(U)})`,
    onu_lecturas: `onu_id IN (${L(U)})`,
    facturas: `id IN (${L(F)})`,
    factura_lineas: `factura_id IN (${L(F)})`,
    pagos: `id IN (${L(P)})`,
    pago_factura: `pago_id IN (${L(P)}) OR factura_id IN (${L(F)})`,
    tickets: `id IN (${L(T)})`,
    ticket_eventos: `ticket_id IN (${L(T)})`,
    cliente_conexiones: `id IN (${L(X)})`,
    contactos_cliente: `cliente_id IN (${L(C)})`,
    cargos: `cliente_id IN (${L(C)})`,
    historial: `cliente_id IN (${L(C)})`,
    pruebas_plan: `cliente_id IN (${L(C)})`,
    conexiones: `cliente_id IN (${L(C)}) OR router_id = ${r.id}`,
    apagados: `cliente_id IN (${L(C)}) OR antena_id IN (${L(A)})`,
    alertas_calidad: `cliente_id IN (${L(C)}) OR antena_id IN (${L(A)})`,
    antena_lecturas: `antena_id IN (${L(A)})`,
    ap_carga: `antena_id IN (${L(A)})`,
    cambios_canal: `antena_id IN (${L(A)})`,
    estaciones: `antena_id IN (${L(A)})`,
    estacion_lecturas: `mac IN ${macsEst}`,
    equipos_red: `router_id = ${r.id}`,
    router_salud: `router_id = ${r.id}`,
    router_ultima_lectura: `router_id = ${r.id}`,
    vig_caidas: `(tipo = 'router' AND equipo_id = ${r.id}) OR (tipo = 'antena' AND equipo_id IN (${L(A)})) OR (tipo = 'olt' AND equipo_id IN (${L(O)}))`,
    vig_estado: `(tipo = 'router' AND equipo_id = ${r.id}) OR (tipo = 'antena' AND equipo_id IN (${L(A)})) OR (tipo = 'olt' AND equipo_id IN (${L(O)}))`,
    trafico: `serie IN (${series}) OR serie LIKE 'i:${r.id}:%'`,
  };
}
// Lo que se movería (para mostrarlo antes de confirmar)
function vistaPrevia(routerId) {
  const s = conjunto(routerId);
  const nombresAnt = s.A.length ? dbPrincipal.prepare(`SELECT nombre, tipo FROM antenas WHERE id IN (${s.lista(s.A)}) ORDER BY tipo, nombre`).all() : [];
  return { nombresAnt, router: s.r.nombre, clientes: s.C.length, antenas: s.A.length, olts: s.O.length, onus: s.U.length, facturas: s.F.length, pagos: s.P.length, tickets: s.T.length, conexiones: s.X.length,
    activos: s.C.length ? dbPrincipal.prepare(`SELECT COUNT(*) n FROM clientes WHERE id IN (${s.lista(s.C)}) AND estado = 'activo'`).get().n : 0 };
}
function moverRouter(routerId, empresaId) {
  const e = dbPrincipal.prepare('SELECT * FROM empresas WHERE id = ?').get(empresaId);
  if (!e) throw new Error('Esa empresa no existe');
  const s = conjunto(routerId), R = reglas(s), dst = baseDe(empresaId);
  // Copia de seguridad antes de mover, por si hay que volver atrás
  const dir = path.join(DATA_DIR, 'respaldos'); fs.mkdirSync(dir, { recursive: true });
  const sello = new Date().toISOString().replace(/[:.]/g, '-');
  dbPrincipal.exec(`VACUUM INTO '${path.join(dir, `antes-de-mover-${sello}.db`).replace(/'/g, "''")}'`);
  // Si en la empresa ya hay algo con el mismo número (se creó ahí), no se puede mover con los mismos id
  for (const [t, cond] of Object.entries(R)) {
    if (!existe(dbPrincipal, t) || !existe(dst, t) || !cols(dst, t).includes('id')) continue;
    const ids = dbPrincipal.prepare(`SELECT id FROM "${t}" WHERE ${cond}`).all().map((x) => x.id);
    if (ids.length && dst.prepare(`SELECT COUNT(*) n FROM "${t}" WHERE id IN (${ids.join(',')})`).get().n)
      throw new Error(`En ${e.nombre} ya hay registros con los mismos números (${t}). Mueve el router antes de crear cosas en la empresa.`);
  }
  const movidos = {};
  dst.exec('PRAGMA foreign_keys = OFF'); dbPrincipal.exec('PRAGMA foreign_keys = OFF');
  try {
    dst.exec('BEGIN'); dbPrincipal.exec('BEGIN');
    for (const [t, cond] of Object.entries(R)) movidos[t] = copiarFilas(dst, t, `WHERE ${cond}`);
    // Los planes y zonas nuevos de la principal que la empresa todavía no tenga
    for (const t of ['planes', 'plan_precios', 'zonas', 'metodos_facturacion']) {
      if (!existe(dst, t)) continue;
      const tiene = new Set(cols(dst, t).includes('id') ? dst.prepare(`SELECT id FROM "${t}"`).all().map((x) => x.id) : []);
      if (cols(dbPrincipal, t).includes('id')) for (const f of dbPrincipal.prepare(`SELECT id FROM "${t}"`).all()) if (!tiene.has(f.id)) copiarFilas(dst, t, 'WHERE id = ?', [f.id]);
    }
    // Se borra de la principal en orden inverso (primero lo que depende)
    for (const [t, cond] of Object.entries(R).reverse()) if (existe(dbPrincipal, t)) dbPrincipal.prepare(`DELETE FROM "${t}" WHERE ${cond}`).run();
    dst.exec('COMMIT'); dbPrincipal.exec('COMMIT');
  } catch (err) {
    try { dst.exec('ROLLBACK'); } catch { /* nada */ }
    try { dbPrincipal.exec('ROLLBACK'); } catch { /* nada */ }
    throw err;
  } finally { dst.exec('PRAGMA foreign_keys = ON'); dbPrincipal.exec('PRAGMA foreign_keys = ON'); }
  registrar('Router movido a otra empresa', { detalle: `${s.r.nombre} → ${e.nombre}: ${s.C.length} clientes, ${s.A.length} antenas, ${s.F.length} facturas` });
  conEmpresa(empresaId, () => registrar('Router recibido de la empresa principal', { detalle: `${s.r.nombre}: ${s.C.length} clientes, ${s.A.length} antenas, ${s.F.length} facturas` }));
  return { router: s.r.nombre, movidos };
}

// Logo propio de cada empresa (si no tiene, se usa el de la principal)
const archivoLogo = (empresaId, tipo) => path.join(DATA_DIR, `logo-empresa${empresaId}-${tipo}.png`);
function guardarLogo(empresaId, dataUrl) {
  const m = String(dataUrl || '').match(/^data:image\/(png|jpeg|webp);base64,(.+)$/);
  if (!m) throw new Error('Sube una imagen PNG, JPG o WEBP');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 3 * 1024 * 1024) throw new Error('La imagen pesa más de 3 MB');
  fs.writeFileSync(archivoLogo(empresaId, 'logo'), buf);
  fs.writeFileSync(archivoLogo(empresaId, 'menu'), buf);
}

module.exports = { crear, espejo, vistaPrevia, moverRouter, archivoLogo, guardarLogo };
