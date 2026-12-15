// Empresas: cada una con su propia base de datos (clientes, facturas, routers, antenas, tickets, planes, zonas…).
// La empresa principal (auranet.db) puede crear empresas y entrar a ellas; una empresa nunca ve datos de otra.
const fs = require('fs');
const path = require('path');
const { db, dbPrincipal, empresas, baseDe, conEmpresa, sincronizarEsquema, archivoEmpresa, registrar, DATA_DIR } = require('./db');

// Lo que una empresa nueva recibe de la principal para arrancar: configuración (diseño de factura, avisos…), roles y
// métodos de facturación. Zonas y planes no: son de cada empresa (al pasarle un router llegan los que usan sus clientes).
const COPIAR = ['config', 'roles', 'metodos_facturacion'];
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

function crear({ nombre, dueno, telefono, correo, ubicacion, clientes_aprox, origen } = {}) {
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
    datosPropios(dst, nombre); dst.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('migr_propios_1', '1')").run();
    for (const k of ['fac_razon_social', 'fac_rnc', 'fac_telefono', 'fac_email', 'fac_web', 'fac_oficina']) dst.prepare("UPDATE config SET valor = '' WHERE clave = ?").run(k);
    dst.prepare("UPDATE config SET valor = ? WHERE clave = 'fac_razon_social'").run(nombre);
    // Empresa nueva: no necesita la limpieza única de zonas y planes de las primeras empresas
    for (const k of ['zonas_limpias', 'planes_limpios']) dst.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES (?, '1')").run(k);
    dst.exec('COMMIT');
  } catch (e) { try { dst.exec('ROLLBACK'); } catch { /* nada */ } throw e; } finally { dst.exec('PRAGMA foreign_keys = ON'); }
  const t = (x, n) => String(x || '').trim().slice(0, n) || null;
  dbPrincipal.prepare('UPDATE empresas SET dueno = ?, telefono = ?, correo = ?, ubicacion = ?, clientes_aprox = ?, origen = ? WHERE id = ?')
    .run(t(dueno, 80), t(telefono, 30), t(correo, 120), t(ubicacion, 80), t(clientes_aprox, 20), ['web', 'whatsapp'].includes(origen) ? origen : 'manual', id);
  // Plan de las empresas nuevas (el que elijas en Empresas): si es gratis queda gratis; si no, de prueba unos días
  try {
    const sus = require('./suscripcion'), c = sus.ajustesNuevas(), pl = c.plan;
    if (pl) {
      const gratis = pl.tipo === 'fijo' && !(pl.precio > 0);
      const hasta = new Date(Date.now() + c.dias * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
      sus.guardarAjustes(id, { plan_id: String(pl.id), modo: gratis ? 'gratis' : (c.dias > 0 ? 'prueba' : 'cobro'), cobro_gratis_hasta: hasta, cobro_dia: 1, cobro_plazo: 5, cobro_gracia: 5 });
    }
  } catch (e) { console.error('Plan de empresa nueva:', e.message); }
  registrar('Empresa creada', { detalle: nombre + (origen === 'web' ? ' (registro web)' : origen === 'whatsapp' ? ' (por WhatsApp)' : '') });
  try { aplicarLogosGuardados(); } catch { /* sin logo guardado */ }
  return id;
}

// ¿Ese usuario ya existe en alguna base? (el inicio de sesión los busca en todas)
function usuarioExiste(usuario) {
  const u = String(usuario || '').trim();
  if (dbPrincipal.prepare('SELECT 1 FROM usuarios WHERE usuario = ?').get(u)) return true;
  return empresas().some((e) => { try { return !!baseDe(e.id).prepare('SELECT 1 FROM usuarios WHERE usuario = ?').get(u); } catch { return false; } });
}
// Registro de una empresa nueva con su administrador (formulario web o, más adelante, la IA de WhatsApp)
function registrarEmpresa(v, origen = 'web') {
  const t = (x) => String(x || '').trim();
  const nombre = t(v.empresa), dueno = t(v.dueno), usuario = t(v.usuario).toLowerCase(), clave = String(v.clave || '');
  if (nombre.length < 2) throw new Error('Escribe el nombre de tu empresa');
  if (dueno.length < 3) throw new Error('Escribe tu nombre');
  if (t(v.telefono).replace(/\D/g, '').length < 10) throw new Error('Escribe tu WhatsApp con el código de área (10 dígitos)');
  if (!/^[a-z0-9._-]{3,30}$/.test(usuario)) throw new Error('El usuario debe tener de 3 a 30 letras o números, sin espacios');
  if (clave.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres');
  if (v.clave2 !== undefined && clave !== v.clave2) throw new Error('Las contraseñas no coinciden');
  if (usuarioExiste(usuario)) throw new Error('Ese usuario ya existe: elige otro');
  const id = crear({ nombre, dueno, telefono: t(v.telefono), correo: t(v.correo), ubicacion: t(v.ubicacion), clientes_aprox: t(v.clientes_aprox), origen });
  const b = baseDe(id), rol = b.prepare('SELECT id FROM roles WHERE sistema = 1 ORDER BY id LIMIT 1').get();
  const uid = Number(b.prepare('INSERT INTO usuarios (nombre, usuario, password_hash, rol_id, activo) VALUES (?, ?, ?, ?, 1)').run(dueno, usuario, require('bcryptjs').hashSync(clave, 10), rol.id).lastInsertRowid);
  conEmpresa(id, () => registrar('Cuenta creada por el dueño', { usuario_id: uid, detalle: origen === 'web' ? 'Formulario de registro' : 'WhatsApp' }));
  // Aviso al administrador principal
  try {
    const admins = dbPrincipal.prepare('SELECT u.id FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1 AND r.sistema = 1 AND u.espejo_de IS NULL').all().map((u) => u.id);
    conEmpresa(null, () => require('./tickets').avisar(admins, { titulo: `🆕 Empresa nueva: ${nombre}`, texto: `${dueno} · ${t(v.telefono)}${v.ubicacion ? ' · ' + t(v.ubicacion) : ''}${v.clientes_aprox ? ' · ~' + t(v.clientes_aprox) + ' clientes' : ''}. Se registró por ${origen === 'web' ? 'la página web' : 'WhatsApp'}.`, url: `/empresas#e${id}` }));
  } catch { /* sin aviso */ }
  return { id, usuario };
}

// Actividad: lo último que hizo alguien de la empresa (sin contar tus entradas como administrador principal)
const DIAS_INACTIVA = 15;
function actividad(e) {
  let ultima = null, usuarios = 0;
  try {
    const b = baseDe(e.id);
    usuarios = b.prepare('SELECT COUNT(*) n FROM usuarios WHERE activo = 1 AND espejo_de IS NULL').get().n;
    ultima = (b.prepare('SELECT MAX(h.fecha) f FROM historial h JOIN usuarios u ON u.id = h.usuario_id WHERE u.espejo_de IS NULL').get() || {}).f || null;
  } catch { /* base no disponible */ }
  const desde = ultima || e.creada;
  const dias = Math.floor((Date.now() - new Date(String(desde).replace(' ', 'T')).getTime()) / 864e5);
  return { ultima, usuarios, dias, inactiva: dias >= DIAS_INACTIVA || (!usuarios && dias >= 3) };
}

// Quitar una empresa: su base se guarda en "empresas-borradas" por si acaso, y los de tu equipo que habías pasado vuelven a tu empresa
function eliminar(empresaId, confirmacion) {
  const e = dbPrincipal.prepare('SELECT * FROM empresas WHERE id = ?').get(Number(empresaId));
  if (!e) throw new Error('Esa empresa no existe');
  if (String(confirmacion || '').trim().toLowerCase() !== e.nombre.trim().toLowerCase()) throw new Error(`Para eliminarla escribe su nombre exacto: ${e.nombre}`);
  let pasados = [];
  try { pasados = baseDe(e.id).prepare('SELECT id FROM usuarios WHERE espejo_de IS NULL').all().map((x) => x.id); } catch { /* nada */ }
  require('./db').cerrarBase(e.id);
  const origen = archivoEmpresa(e), dir = path.join(DATA_DIR, 'empresas-borradas');
  fs.mkdirSync(dir, { recursive: true });
  const sello = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  for (const suf of ['', '-wal', '-shm']) if (fs.existsSync(origen + suf)) fs.renameSync(origen + suf, path.join(dir, `${path.basename(origen, '.db')}-${sello}.db${suf}`));
  for (const tipo of ['logo', 'menu']) { const f = archivoLogo(e.id, tipo); if (fs.existsSync(f)) fs.unlinkSync(f); }
  // Los de tu equipo que habías pasado: vuelven activos a tu empresa
  const vueltos = [];
  for (const u of dbPrincipal.prepare('SELECT * FROM usuarios WHERE activo = 0 AND usuario LIKE ?').all(`%·en ${e.nombre}`)) {
    if (!pasados.includes(u.id)) continue;
    const orig = u.usuario.split('·en ')[0];
    if (dbPrincipal.prepare('SELECT 1 FROM usuarios WHERE usuario = ? AND id != ?').get(orig, u.id)) continue;
    dbPrincipal.prepare('UPDATE usuarios SET activo = 1, usuario = ? WHERE id = ?').run(orig, u.id); vueltos.push(u.nombre);
  }
  dbPrincipal.prepare('UPDATE acs_equipos SET empresa_id = NULL, cliente_id = NULL, conexion_id = NULL WHERE empresa_id = ?').run(e.id);
  dbPrincipal.prepare('DELETE FROM empresas WHERE id = ?').run(e.id);
  registrar('Empresa eliminada', { detalle: `${e.nombre}${vueltos.length ? ' · vuelven a tu equipo: ' + vueltos.join(', ') : ''}` });
  return { nombre: e.nombre, vueltos };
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
  // Zonas, planes y métodos que necesita lo que se mueve
  const L = s.lista, necesarios = { planes: [], zonas: [], metodos: [] };
  const juntar = (sql) => dbPrincipal.prepare(sql).all().map((x) => x.v).filter((v) => v != null);
  necesarios.planes = [...new Set([...juntar(`SELECT plan_id v FROM clientes WHERE id IN (${L(s.C)})`), ...(existe(dbPrincipal, 'cliente_conexiones') ? juntar(`SELECT plan_id v FROM cliente_conexiones WHERE id IN (${L(s.X)})`) : []),
    ...(existe(dbPrincipal, 'pruebas_plan') ? juntar(`SELECT plan_id v FROM pruebas_plan WHERE cliente_id IN (${L(s.C)}) UNION SELECT plan_original_id FROM pruebas_plan WHERE cliente_id IN (${L(s.C)})`) : [])])];
  necesarios.zonas = [...new Set([...juntar(`SELECT zona_id v FROM clientes WHERE id IN (${L(s.C)})`), ...juntar(`SELECT zona_id v FROM antenas WHERE id IN (${L(s.A)})`),
    ...juntar(`SELECT zona_id v FROM tickets WHERE id IN (${L(s.T)})`), ...juntar(`SELECT id v FROM zonas WHERE router_id = ${s.r.id}`)])];
  necesarios.metodos = [...new Set([...juntar(`SELECT metodo_id v FROM clientes WHERE id IN (${L(s.C)})`), ...(necesarios.zonas.length ? juntar(`SELECT metodo_id v FROM zonas WHERE id IN (${necesarios.zonas.join(',')})`) : [])])];
  // Un plan o zona con el mismo número pero otro nombre (creado en la empresa) no se puede pisar
  for (const [t, ids] of [['planes', necesarios.planes], ['zonas', necesarios.zonas]]) for (const id of ids) {
    const ya = dst.prepare(`SELECT nombre FROM "${t}" WHERE id = ?`).get(id), mio = dbPrincipal.prepare(`SELECT nombre FROM "${t}" WHERE id = ?`).get(id);
    if (ya && mio && ya.nombre !== mio.nombre) throw new Error(`En ${e.nombre} ya hay ${t === 'planes' ? 'un plan' : 'una zona'} "${ya.nombre}" con el mismo número que tu "${mio.nombre}". Mueve el router antes de crear ${t} en la empresa.`);
  }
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
    // Solo las zonas y planes que usa lo que se mueve (lo que la empresa ya tenga no se toca)
    for (const [t, ids] of [['planes', necesarios.planes], ['zonas', necesarios.zonas], ['metodos_facturacion', necesarios.metodos]]) {
      if (!existe(dst, t)) continue;
      for (const id of ids) {
        const ya = dst.prepare(`SELECT * FROM "${t}" WHERE id = ?`).get(id);
        if (!ya) copiarFilas(dst, t, 'WHERE id = ?', [id]);
      }
    }
    if (existe(dst, 'plan_precios') && necesarios.planes.length && necesarios.zonas.length)
      copiarFilas(dst, 'plan_precios', `WHERE plan_id IN (${necesarios.planes.join(',')}) AND zona_id IN (${necesarios.zonas.join(',')})`);
    // Se borra de la principal en orden inverso (primero lo que depende)
    for (const [t, cond] of Object.entries(R).reverse()) if (existe(dbPrincipal, t)) dbPrincipal.prepare(`DELETE FROM "${t}" WHERE ${cond}`).run();
    dst.exec('COMMIT'); dbPrincipal.exec('COMMIT');
  } catch (err) {
    try { dst.exec('ROLLBACK'); } catch { /* nada */ }
    try { dbPrincipal.exec('ROLLBACK'); } catch { /* nada */ }
    throw err;
  } finally { dst.exec('PRAGMA foreign_keys = ON'); dbPrincipal.exec('PRAGMA foreign_keys = ON'); }
  // Cada uno con sus zonas
  try {
    // En la principal: fuera las zonas del router que se fue (si nadie las usa).
    movidos.zonasQuitadas = limpiarZonasPrincipal();
    // Empresas creadas antes de este cambio traían copia de todas tus zonas y planes: se limpian una sola vez
    const hecho = (k) => (dst.prepare('SELECT valor FROM config WHERE clave = ?').get(k) || {}).valor === '1';
    if (!hecho('zonas_limpias')) { limpiarZonasEmpresa(empresaId); dst.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('zonas_limpias', '1')").run(); }
    if (!hecho('planes_limpios')) { limpiarPlanesEmpresa(empresaId); dst.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('planes_limpios', '1')").run(); }
  } catch (er) { console.error('Zonas al mover:', er.message); }
  registrar('Router movido a otra empresa', { detalle: `${s.r.nombre} → ${e.nombre}: ${s.C.length} clientes, ${s.A.length} antenas, ${s.F.length} facturas` });
  conEmpresa(empresaId, () => registrar('Router recibido de la empresa principal', { detalle: `${s.r.nombre}: ${s.C.length} clientes, ${s.A.length} antenas, ${s.F.length} facturas` }));
  return { router: s.r.nombre, movidos };
}

// ---------- Zonas: cada empresa solo con las suyas ----------
// Una zona se queda si es de un router de esa base o si algo la usa (clientes, antenas, tickets, apagados, usuarios).
function zonasEnUso(b) {
  const usadas = new Set();
  for (const t of ['clientes', 'antenas', 'tickets', 'apagados']) if (existe(b, t)) for (const x of b.prepare(`SELECT DISTINCT zona_id z FROM "${t}" WHERE zona_id IS NOT NULL`).all()) usadas.add(x.z);
  for (const u of b.prepare('SELECT zonas FROM usuarios WHERE zonas IS NOT NULL').all()) { try { for (const z of JSON.parse(u.zonas)) usadas.add(Number(z)); } catch { /* nada */ } }
  if (existe(b, 'antenas') && cols(b, 'antenas').includes('zonas_extra')) for (const a of b.prepare('SELECT zonas_extra FROM antenas WHERE zonas_extra IS NOT NULL').all()) { try { for (const z of JSON.parse(a.zonas_extra)) usadas.add(Number(z)); } catch { /* nada */ } }
  return usadas;
}
function quitarZonas(b, ids) {
  if (!ids.length) return 0;
  const l = ids.join(',');
  if (existe(b, 'plan_precios')) b.prepare(`DELETE FROM plan_precios WHERE zona_id IN (${l})`).run();
  return b.prepare(`DELETE FROM zonas WHERE id IN (${l})`).run().changes;
}
// En la empresa: fuera las zonas copiadas que no son de su router ni las usa nadie
function limpiarZonasEmpresa(empresaId) {
  const b = baseDe(empresaId), usadas = zonasEnUso(b);
  const routers = new Set(b.prepare('SELECT id FROM routers').all().map((r) => r.id));
  const fuera = b.prepare('SELECT id, router_id FROM zonas').all().filter((z) => !usadas.has(z.id) && !(z.router_id && routers.has(z.router_id))).map((z) => z.id);
  return quitarZonas(b, fuera);
}
// En la principal: fuera las zonas de un router que ya no está aquí, si nadie las usa
function limpiarZonasPrincipal() {
  const usadas = zonasEnUso(dbPrincipal);
  const routers = new Set(dbPrincipal.prepare('SELECT id FROM routers').all().map((r) => r.id));
  const fuera = dbPrincipal.prepare('SELECT id, router_id FROM zonas WHERE router_id IS NOT NULL').all().filter((z) => !routers.has(z.router_id) && !usadas.has(z.id)).map((z) => z.id);
  return quitarZonas(dbPrincipal, fuera);
}
// Planes: en la empresa solo los que usan sus clientes (los demás eran copias de la principal).
// En la principal no se quita ninguno: un plan sin clientes puede ser uno que todavía vendes.
function limpiarPlanesEmpresa(empresaId) {
  const b = baseDe(empresaId), usados = new Set();
  for (const [t, cs] of [['clientes', ['plan_id']], ['cliente_conexiones', ['plan_id']], ['pruebas_plan', ['plan_id', 'plan_original_id']]])
    if (existe(b, t)) for (const c of cs) if (cols(b, t).includes(c)) for (const x of b.prepare(`SELECT DISTINCT "${c}" p FROM "${t}" WHERE "${c}" IS NOT NULL`).all()) usados.add(x.p);
  const fuera = b.prepare('SELECT id FROM planes').all().map((p) => p.id).filter((id) => !usados.has(id));
  if (!fuera.length) return 0;
  if (existe(b, 'plan_precios')) b.prepare(`DELETE FROM plan_precios WHERE plan_id IN (${fuera.join(',')})`).run();
  return b.prepare(`DELETE FROM planes WHERE id IN (${fuera.join(',')})`).run().changes;
}
// Una sola vez por empresa (las que se crearon antes de esto traían todas las zonas y planes)
function revisarZonas() {
  for (const e of empresas()) {
    const b = baseDe(e.id);
    if (!b.prepare('SELECT COUNT(*) n FROM routers').get().n) continue; // todavía no tiene router: se limpia al moverlo
    const hecho = (k) => (b.prepare('SELECT valor FROM config WHERE clave = ?').get(k) || {}).valor === '1';
    const marcar = (k) => b.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES (?, '1')").run(k);
    try { if (!hecho('zonas_limpias')) { limpiarZonasEmpresa(e.id); marcar('zonas_limpias'); } } catch (er) { console.error('Zonas', e.nombre, er.message); }
    try { if (!hecho('planes_limpios')) { limpiarPlanesEmpresa(e.id); marcar('planes_limpios'); } } catch (er) { console.error('Planes', e.nombre, er.message); }
  }
  try { limpiarZonasPrincipal(); } catch (er) { console.error('Zonas principal', er.message); }
}

// ---------- Lo que es tuyo no pasa a las empresas ----------
// Claves de tus equipos, tus cuentas de banco, tu WhatsApp… Cada empresa arranca con lo suyo: clave PPPoE al azar,
// WiFi con su nombre, y lo demás vacío para que lo llene.
const PRIVADOS = ['cpe_usuario', 'cpe_clave_m', 'cpe_clave_ac', 'fac_formas_pago', 'fac_cobertura', 'fac_oficina', 'fac_lema', 'fac_notas',
  'sus_whatsapp', 'sus_consulta', 'sus_titulo', 'sus_mensaje', 'ticket_encabezado', 'wifi_clave_defecto', 'correo_activo', 'correo_usuario', 'correo_clave', 'correo_nombre', 'correo_error', 'wa_activo', 'wa_phone_id', 'wa_token', 'wa_app_secret', 'wa_verify', 'wa_gemini_clave', 'wa_gemini_modelo', 'wa_horario', 'wa_info', 'wa_error'];
const SOLO_PRINCIPAL = /^(saas_|vapid_)/;
const claveAzar = () => String(100000 + require('crypto').randomInt(900000));
const prefijoWifi = (nombre) => String(nombre || 'Mi WiFi').replace(/\s+(SRL|S\.R\.L\.?|EIRL|SAS|Solutions?|Comunicaciones|Networks?)$/i, '').trim().slice(0, 20) || 'Mi WiFi';
function datosPropios(dst, nombre, soloSiIgual = null) {
  const get = (b, k) => { const r = b.prepare('SELECT valor FROM config WHERE clave = ?').get(k); return r ? r.valor : null; };
  const set = (k, v) => dst.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run(k, v);
  const igual = (k) => !soloSiIgual || (get(dst, k) || '') === (get(soloSiIgual, k) || '');
  for (const k of PRIVADOS) if (igual(k)) dst.prepare('DELETE FROM config WHERE clave = ?').run(k);
  for (const k of dst.prepare('SELECT clave FROM config').all().map((x) => x.clave)) if (SOLO_PRINCIPAL.test(k)) dst.prepare('DELETE FROM config WHERE clave = ?').run(k);
  if (igual('pppoe_clave_defecto') && get(dst, 'pppoe_clave_defecto')) set('pppoe_clave_defecto', claveAzar());
  if (!soloSiIgual || igual('wifi_prefijo') || ['', 'AuraNet Home'].includes(get(dst, 'wifi_prefijo') || '')) set('wifi_prefijo', prefijoWifi(nombre));
}
// Empresas ya creadas: lo que todavía es igual a lo tuyo se cambia por lo suyo (una sola vez)
function revisarPropios() {
  for (const e of empresas()) {
    try {
      const b = baseDe(e.id);
      if ((b.prepare("SELECT valor FROM config WHERE clave = 'migr_propios_1'").get() || {}).valor === '1') continue;
      datosPropios(b, e.nombre, dbPrincipal);
      b.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('migr_propios_1', '1')").run();
    } catch (er) { console.error('Datos propios', e.nombre, er.message); }
  }
}

// Logo propio de cada empresa (si no tiene, se usa el de la principal)
const archivoLogo = (empresaId, tipo) => path.join(DATA_DIR, empresaId ? `logo-empresa${empresaId}-${tipo}.png` : `logo-principal-${tipo}.png`);
function quitarLogo(empresaId) { for (const t of ['logo', 'menu']) { const f = archivoLogo(empresaId, t); if (fs.existsSync(f)) fs.unlinkSync(f); } }
function guardarLogo(empresaId, dataUrl, dataUrlMenu) {
  const leer = (d) => {
    const m = String(d || '').match(/^data:image\/(png|jpeg|webp);base64,(.+)$/);
    if (!m) throw new Error('Sube una imagen PNG, JPG o WEBP');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 4 * 1024 * 1024) throw new Error('La imagen pesa más de 4 MB');
    return buf;
  };
  fs.writeFileSync(archivoLogo(empresaId, 'logo'), leer(dataUrl));
  fs.writeFileSync(archivoLogo(empresaId, 'menu'), dataUrlMenu ? leer(dataUrlMenu) : leer(dataUrl));
}

// ---------- Pasar miembros del equipo a una empresa ----------
// Entran con el mismo usuario y contraseña, su rol y permisos. En la principal quedan desactivados (su historial se conserva).
const REF_USUARIO = { pagos: ['usuario_id'], historial: ['usuario_id'], pruebas_plan: ['usuario_id'], tickets: ['asignado_id', 'creado_por'], ticket_eventos: ['usuario_id'],
  equipos_red: ['creado_por'], contactos_cliente: ['creado_por'], cargos: ['creado_por'], cambios_canal: ['usuario_id'] };
function moverUsuarios(ids, empresaId, quienId, { adminId = null } = {}) {
  const e = dbPrincipal.prepare('SELECT * FROM empresas WHERE id = ?').get(empresaId);
  if (!e) throw new Error('Esa empresa no existe');
  const dst = baseDe(empresaId), hechos = [];
  for (const id of ids) {
    const u = dbPrincipal.prepare('SELECT * FROM usuarios WHERE id = ?').get(id);
    if (!u || u.espejo_de) continue;
    if (u.id === quienId) throw new Error('No puedes pasarte a ti mismo');
    const rolP = dbPrincipal.prepare('SELECT * FROM roles WHERE id = ?').get(u.rol_id);
    if (rolP && rolP.sistema && dbPrincipal.prepare('SELECT COUNT(*) n FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE r.sistema = 1 AND u.activo = 1 AND u.espejo_de IS NULL AND u.id != ?').get(u.id).n === 0)
      throw new Error(`${u.nombre} es el único administrador de tu empresa: no se puede pasar`);
    // El rol: el mismo (se copió al crear la empresa); si no existe allá, se copia
    let rolId = u.rol_id;
    const rolAdmin = dst.prepare('SELECT id FROM roles WHERE sistema = 1 ORDER BY id LIMIT 1').get();
    if (adminId === u.id && rolAdmin) rolId = rolAdmin.id; // administrador de esa empresa: ve y maneja todo allá
    else if (!dst.prepare('SELECT id FROM roles WHERE id = ?').get(rolId)) {
      const r2 = dst.prepare('SELECT id FROM roles WHERE nombre = ?').get(rolP ? rolP.nombre : '');
      rolId = r2 ? r2.id : Number(dst.prepare('INSERT INTO roles (nombre, permisos, sistema) VALUES (?, ?, ?)').run(rolP.nombre, rolP.permisos, rolP.sistema).lastInsertRowid);
    }
    const c = cols(dst, 'usuarios').filter((x) => x !== 'id' && cols(dbPrincipal, 'usuarios').includes(x));
    // Se intenta conservar el mismo número (así su nombre sale en los pagos y tickets que ya se movieron)
    const libre = !dst.prepare('SELECT id FROM usuarios WHERE id = ?').get(u.id);
    const vals = c.map((x) => (x === 'rol_id' ? rolId : x === 'activo' ? 1 : u[x]));
    const nuevo = libre
      ? (dst.prepare(`INSERT INTO usuarios (id, ${c.map((x) => `"${x}"`).join(',')}) VALUES (?, ${c.map(() => '?').join(',')})`).run(u.id, ...vals), u.id)
      : Number(dst.prepare(`INSERT INTO usuarios (${c.map((x) => `"${x}"`).join(',')}) VALUES (${c.map(() => '?').join(',')})`).run(...vals).lastInsertRowid);
    if (nuevo !== u.id) for (const [t, cs] of Object.entries(REF_USUARIO)) if (existe(dst, t)) for (const col of cs) if (cols(dst, t).includes(col)) dst.prepare(`UPDATE "${t}" SET "${col}" = ? WHERE "${col}" = ?`).run(nuevo, u.id);
    // En la principal: desactivado y con el nombre de usuario liberado (para que entre directo a su empresa)
    dbPrincipal.prepare('UPDATE usuarios SET activo = 0, usuario = ? WHERE id = ?').run(`${u.usuario}·en ${e.nombre}`.slice(0, 60), u.id);
    require('./db').cerrarSesionesDe(u.id, null);
    hechos.push(u.nombre + (adminId === u.id ? ' (administrador)' : ''));
  }
  if (hechos.length) {
    registrar('Usuarios pasados a otra empresa', { usuario_id: quienId, detalle: `${hechos.join(', ')} → ${e.nombre}` });
    conEmpresa(empresaId, () => registrar('Usuarios recibidos de la empresa principal', { detalle: hechos.join(', ') }));
  }
  return hechos;
}

// Logos que vienen con el sistema (public/marcas/<nombre>.png y <nombre>-menu.png): se ponen solos a la empresa
// de ese nombre si todavía no tiene logo propio. Así no hay que subirlo desde el teléfono.
const slugNombre = (n) => String(n || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');
function aplicarLogosGuardados() {
  const dir = path.join(__dirname, '..', 'public', 'marcas');
  if (!fs.existsSync(dir)) return;
  for (const e of empresas()) {
    if (fs.existsSync(archivoLogo(e.id, 'logo'))) continue;
    const base = path.join(dir, `${slugNombre(e.nombre)}.png`);
    if (!fs.existsSync(base)) continue;
    const menu = path.join(dir, `${slugNombre(e.nombre)}-menu.png`);
    fs.copyFileSync(base, archivoLogo(e.id, 'logo'));
    fs.copyFileSync(fs.existsSync(menu) ? menu : base, archivoLogo(e.id, 'menu'));
  }
}

module.exports = { quitarLogo, datosPropios, revisarPropios, registrarEmpresa, usuarioExiste, actividad, eliminar, DIAS_INACTIVA, aplicarLogosGuardados, limpiarPlanesEmpresa, revisarZonas, limpiarZonasEmpresa, moverUsuarios, crear, espejo, vistaPrevia, moverRouter, archivoLogo, guardarLogo };
