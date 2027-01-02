const path = require('path');
const fs = require('fs');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const lucide = require('lucide-static');
const { db, dbPrincipal, config, permisosDeRol, registrar, hayUsuarios, PRECIO, precioPlan, llaveBase, empresas, empresaActual, conEmpresa, paraCadaEmpresa, baseDe } = require('./db');
const sus = require('./suscripcion');
const crypto = require('crypto');
const acs = require('./acs');
const plantillas = require('./plantillas');
const inv = require('./inventario');
const cob = require('./cobros');
const nom = require('./nomina');
const fib = require('./fibra');
const po = require('./portal');
const correo = require('./correo');
const wa = require('./whatsapp'); require('./wa_gastos'); require('./wa_equipo'); // crean sus tablas al arrancar
const waQr = require('./whatsapp_qr');
const AlmacenSesiones = require('./sesiones');
const { MODULOS, TODOS, INICIOS, menuPara, inicioPara } = require('./permisos');
// Página de inicio de cada rol (cobradores a Cobros en la calle, secretarias a Atención en oficina…)
try { if (!db.prepare('PRAGMA table_info(roles)').all().some((c) => c.name === 'inicio')) db.exec('ALTER TABLE roles ADD COLUMN inicio TEXT'); } catch { /* aún sin tablas */ }
const sv = require('./servicios');
const mk = require('./mikrotik');
const tr = require('./trafico');
const vpn = require('./vpn');
const cxs = require('./conexiones');
const fac = require('./facturacion');
const pl = require('./planes');
const ips = require('./ips');
const ant = require('./antenas');
const olt = require('./olt');
const tk = require('./tickets');

// Versión desplegada (commit), visible al pie de página.
let VERSION = '';
try { VERSION = require('child_process').execFileSync('git', ['log', '-1', '--format=%h · %cd', '--date=format:%d/%m %H:%M'], { cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 3000 }).trim(); } catch { /* sin git */ }
const caidas = require('./caidas');
const respaldos = require('./respaldos');
const calidad = require('./calidad');
const canal = require('./canal');
const app = express();
if (process.env.TRUST_PROXY) app.set('trust proxy', 1);
app.disable('x-powered-by');
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.use(express.urlencoded({ extended: true }));
// Las contraseñas ya guardadas se muestran como ******** : si llegan así, es que no se cambiaron (se quitan y queda la que estaba)
const OCULTA = '********';
app.use((req, res, next) => { if (req.body && typeof req.body === 'object') for (const k of Object.keys(req.body)) if (req.body[k] === OCULTA) delete req.body[k]; res.locals.OCULTA = OCULTA; next(); });
app.use('/static', express.static(path.join(__dirname, '..', 'public')));
app.use('/static/vendor/html5-qrcode.min.js', (req, res) => res.sendFile(path.join(__dirname, '..', 'node_modules', 'html5-qrcode', 'html5-qrcode.min.js')));
// Leer facturas en el celular: OCR (tesseract.js con español) y texto de PDF (pdf.js)
app.use('/static/vendor/tesseract', express.static(path.join(__dirname, '..', 'node_modules', 'tesseract.js', 'dist')));
app.use('/static/vendor/tesseract-core', express.static(path.join(__dirname, '..', 'node_modules', 'tesseract.js-core')));
app.use('/static/vendor/tessdata', express.static(path.join(__dirname, '..', 'node_modules', '@tesseract.js-data', 'spa', '4.0.0')));
app.use('/static/vendor/html2canvas', express.static(path.join(__dirname, '..', 'node_modules', 'html2canvas', 'dist')));
app.use('/static/vendor/jspdf', express.static(path.join(__dirname, '..', 'node_modules', 'jspdf', 'dist')));
app.use('/static/vendor/pdfjs', express.static(path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'build')));
app.use('/static/leaflet', express.static(path.join(__dirname, '..', 'node_modules', 'leaflet', 'dist')));
app.get('/api/salud', (req, res) => res.json({ ok: true }));
app.use(session({
  store: new AlmacenSesiones(),
  name: 'auranet.sid',
  secret: process.env.SESSION_SECRET || 'cambia-esta-clave-en-produccion',
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: { httpOnly: true, sameSite: 'lax', secure: 'auto', maxAge: 1000 * 60 * 60 * 24 * 7 }, // 7 días desde el último uso
}));

// Empresa de esta petición: todo lo que sigue (consultas, configuración, usuario) es de esa empresa.
app.use((req, res, next) => {
  let emp = (req.session && req.session.empresaId) || null;
  if (emp && !empresas().some((e) => e.id === emp)) { emp = null; delete req.session.empresaId; delete req.session.staffId; delete req.session.clienteId; }
  conEmpresa(emp, next);
});

// Primera vez: no hay usuarios, se crea el administrador en /instalar.
app.use((req, res, next) => {
  if (req.path === '/instalar' || hayUsuarios()) return next();
  res.redirect('/instalar');
});

// ---------- utilidades para las vistas ----------
const iconos = {};
function icono(nombre, clase = 'ic') {
  if (!iconos[nombre]) iconos[nombre] = String(lucide[nombre] || lucide.Circle).replace(/\s+/g, ' ').replace(/width="24" height="24"/, '');
  return iconos[nombre].replace('class="', `class="${clase} `);
}
const velocidad = (v) => { // "10M" -> 10000000
  const m = String(v || '').trim().match(/^([\d.]+)\s*([kKmMgG]?)/);
  return m ? Number(m[1]) * ({ k: 1e3, m: 1e6, g: 1e9 }[m[2].toLowerCase()] || 1) : 0;
};
// Planes en orden de velocidad (de menor a mayor), aunque se hayan creado en otro orden
const ordenPlanes = (lista) => lista.sort((a, b) => velocidad(a.bajada) - velocidad(b.bajada) || velocidad(a.subida) - velocidad(b.subida) || (a.precio || 0) - (b.precio || 0) || a.id - b.id);
const fmtFecha = (f) => (f ? f.slice(0, 10).split('-').reverse().join('/') : '—');

app.use((req, res, next) => {
  const cfg = config();
  res.locals.cfg = cfg;
  res.locals.icono = icono;
  res.locals.amarreTexto = mk.amarreTexto;
  res.locals.version = VERSION;
  res.locals.verQ = encodeURIComponent(VERSION.split(' ')[0] || ''); // para que el navegador baje los .js nuevos tras cada actualización
  // Se calcula al dibujar la página (ya con el usuario identificado).
  res.locals.caidosAhora = () => {
    try {
      if (!req.usuario || !(tiene(req, 'routers.ver') || tiene(req, 'antenas.ver'))) return [];
      const propios = caidas.todosCaidos().filter((c) => !c.router_id || routerOk(req, c.router_id));
      // En la empresa principal, el administrador ve también las caídas graves de las otras empresas (router o torre), sin sus clientes
      if (empresaActual()) {
        // Dentro de una empresa: también las caídas de los enlaces de la principal que le dan servicio
        const yo = empresaActual().id;
        for (const a of antenasCompartidasCon(yo)) if (a.caida) propios.push({ tipo: 'antena', equipo_id: a.id, inicio: a.caida.inicio, nombre: a.nombre, etiqueta: 'Enlace', url: '/antenas#compartidas', ticket_id: null });
        return propios;
      }
      if (!req.usuario.sistema) return propios;
      const otras = [];
      for (const e of empresas()) {
        try {
          conEmpresa(e.id, () => { for (const c of caidas.todosCaidos()) {
            const grave = c.tipo === 'router' || (c.tipo === 'antena' && (db.prepare('SELECT tipo FROM antenas WHERE id = ?').get(c.equipo_id) || {}).tipo !== 'cpe');
            if (grave) otras.push({ ...c, etiqueta: `${e.nombre} · ${c.etiqueta}`, url: '/empresas', ticket_id: null });
          } });
        } catch { /* esa empresa no se pudo leer */ }
      }
      return [...propios, ...otras];
    } catch { return []; }
  };
  // Empresa actual y, para el administrador principal, la lista para cambiar
  res.locals.empresaActual = empresaActual();
  res.locals.empresasMenu = [];
  res.locals.durTxt = caidas.duracion;
  res.locals.horaTxt = caidas.hora;
  res.locals.fecha = fmtFecha;
  res.locals.sinVel = require('./pdf').sinVel;
  res.locals.dinero = (n) => `${cfg.moneda} ${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  res.locals.ruta = req.originalUrl;
  res.locals.bytes = (n) => { let i = 0; n = Number(n) || 0; const u = ['B', 'KB', 'MB', 'GB', 'TB']; while (n >= 1000 && i < 4) { n /= 1000; i++; } return `${n.toFixed(i ? (n < 10 ? 2 : 1) : 0)} ${u[i]}`; };
  res.locals.bps = (n) => { let i = 0; n = Number(n) || 0; const u = ['bps', 'Kbps', 'Mbps', 'Gbps']; while (n >= 1000 && i < 3) { n /= 1000; i++; } return `${n.toFixed(i ? (n < 10 ? 2 : 1) : 0)} ${u[i]}`; };
  res.locals.json = (x) => JSON.stringify(x).replace(/</g, '\\u003c');
  res.locals.registroAbierto = () => { try { return registroAbierto(); } catch { return false; } };
  // Logo: una empresa sin logo propio muestra su nombre (no el logo de la principal)
  res.locals.marca = (empresaId) => {
    const e = empresaId ? empresas().find((x) => x.id === Number(empresaId)) : empresaActual();
    if (!e) return { logo: true };
    return { logo: fs.existsSync(emp.archivoLogo(e.id, 'logo')), nombre: e.nombre };
  };
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  res.locals.usuario = null;
  res.locals.cliente = null;
  res.locals.permisos = [];
  res.locals.puede = () => false;
  res.locals.menu = [];
  res.locals.zonasUsuario = null;
  res.locals.routersUsuario = null;

  if (req.session.staffId) {
    const SQL_U = `SELECT u.*, r.nombre rol, r.permisos rol_permisos, r.sistema, r.inicio rol_inicio FROM usuarios u
      JOIN roles r ON r.id = u.rol_id WHERE u.id = ?`;
    let u = db.prepare(SQL_U + ' AND u.activo = 1').get(req.session.staffId);
    // al administrador que entró a otra empresa no se le compara: su usuario allá es otro
    const claveCambio = u && req.session.claveH && !req.session.principalId && req.session.claveH !== huellaClave(u.password_hash);
    if (!u || claveCambio) { req.session.destroy(() => {}); return res.redirect('/login'); }
    // "Ver como": quien gestiona el equipo mira el sistema con los permisos, zonas y menú de otra persona (solo mirar)
    req.usuarioReal = null;
    if (req.session.verComo) {
      const permReal = permisosDeRol({ permisos: u.rol_permisos, sistema: u.sistema });
      const v = (u.sistema || permReal.includes('staff.gestionar')) && Number(req.session.verComo) !== u.id ? db.prepare(SQL_U).get(Number(req.session.verComo)) : null;
      if (v) { req.usuarioReal = u; u = v; } else delete req.session.verComo;
    }
    res.locals.usuarioReal = req.usuarioReal;
    let permisos = permisosDeRol({ permisos: u.rol_permisos, sistema: u.sistema });
    if (!u.sistema && u.permisos_propios) { try { permisos = JSON.parse(u.permisos_propios).filter((p) => TODOS.includes(p)); } catch { /* usa el rol */ } }
    const set = new Set(permisos);
    req.usuario = u;
    req.permisos = set;
    req.zonas = null;
    if (!u.sistema && u.zonas) { try { const z = JSON.parse(u.zonas).map(Number).filter(Boolean); if (z.length) req.zonas = z; } catch { /* todas */ } }
    res.locals.zonasUsuario = req.zonas;
    // Routers que puede ver: los de sus zonas más los que se le asignen a mano. null = todos.
    req.routersOk = null;
    let extra = [];
    if (!u.sistema && u.routers) { try { extra = JSON.parse(u.routers).map(Number).filter(Boolean); } catch { /* nada */ } }
    if (req.zonas || extra.length) {
      const deZonas = req.zonas ? db.prepare(`SELECT DISTINCT router_id FROM zonas WHERE router_id IS NOT NULL AND id IN (${req.zonas.join(',')})`).all().map((x) => x.router_id) : [];
      req.routersOk = [...new Set([...deZonas, ...extra])];
    }
    res.locals.routersUsuario = req.routersOk;
    res.locals.usuario = u;
    res.locals.fotoDe = (tipo, id) => require('./fotos').datos(tipo, id);
    res.locals.fiscalActivo = (() => { try { return require('./fiscal').activo(); } catch { return false; } })();
    res.locals.nominaLegal = (() => { try { return require('./nomina_legal').ajustes().activo; } catch { return false; } })();
    res.locals.carnetListas = { SANGRE: require('./carnets').SANGRE, ARS: require('./carnets').ARS };
    res.locals.permisos = permisos;
    res.locals.puede = (p) => set.has(p);
    res.locals.menu = menuPara(permisos);
    res.locals.rutasBloqueadas = () => rutasBloqueadas(req);
    req.esAdminPrincipal = !!req.session.principalId || (!empresaActual() && !!u.sistema);
    res.locals.esAdminPrincipal = req.esAdminPrincipal;
    if (req.esAdminPrincipal) res.locals.empresasMenu = empresas();
    guardarUrlPublica(req);
  } else if (req.session.clienteId) {
    req.cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(req.session.clienteId);
    res.locals.cliente = req.cliente;
  }
  next();
});

// Mientras se mira "como" otra persona no se guarda nada (solo se puede salir de ese modo o cerrar sesión)
app.use((req, res, next) => {
  if (!req.usuarioReal || req.method === 'GET' || req.method === 'HEAD' || ['/ver-como/salir', '/salir'].includes(req.path)) return next();
  const txt = `Estás mirando el sistema como ${req.usuario.nombre}: en este modo no se guarda nada. Toca "Volver a mi usuario" para trabajar.`;
  if (req.xhr || /json/.test(req.get('accept') || '') || req.get('x-requested-with')) return res.status(403).json({ error: txt });
  flash(req, 'error', txt);
  res.redirect(req.get('referer') || '/');
});
// La dirección con la que se entra a AuraNet (para los enlaces de los correos al portal)
const urlsVistas = new Map();
function guardarUrlPublica(req) {
  const host = req.get('host') || ''; if (!host || /^(localhost|127\.|\[::1\])/.test(host)) return;
  const url = (req.get('x-forwarded-proto') || req.protocol) + '://' + host, k = String((empresaActual() || {}).id || 0);
  if (urlsVistas.get(k) === url) return; urlsVistas.set(k, url);
  try { db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('url_publica', ?)").run(url); } catch { /* nada */ }
}

// Mensualidad de la empresa: aviso si debe; pasados los días de gracia su equipo no entra (sus clientes siguen navegando).
// Un aviso queda visto al abrir la página a la que lleva (desde la campanita, la notificación del celular o a mano)
app.use((req, res, next) => {
  if (req.method === 'GET' && req.usuario && !/^\/(static|avisos|push|sw\.js|fibra\/datos|mapa\/datos)/.test(req.path)) {
    try {
      const sinBarra = req.path.replace(/\/+$/, '') || '/';
      db.prepare('UPDATE avisos SET leido = 1 WHERE usuario_id = ? AND leido = 0 AND (url = ? OR url = ? OR url LIKE ? OR url LIKE ?)')
        .run(req.usuario.id, sinBarra, req.originalUrl, sinBarra + '#%', sinBarra + '?%');
    } catch { /* sin avisos */ }
  }
  next();
});
app.use((req, res, next) => {
  res.locals.cuentaEmpresa = null;
  const e = empresaActual();
  if (!e || !req.usuario) return next();
  let c = null;
  try { c = sus.cuenta(e.id); } catch (er) { console.error('Mensualidad:', er.message); }
  if (!c || !c.vieja || c.gratis) return next(); // gratis: ni aviso ni bloqueo
  c.instrucciones = sus.instrucciones();
  res.locals.cuentaEmpresa = c;
  if (c.suspendida && !req.session.principalId && !/^\/(salir|marca\/|static\/|mi-suscripcion)/.test(req.path)) return res.status(402).render('suspendido', { c });
  next();
});

const flash = (req, tipo, texto) => { req.session.flash = { tipo, texto }; };

// ---------- Mi suscripción: lo que la empresa (revendedor WISP/ISP) le paga a AuraNet por usar el sistema ----------
// Va aparte de la facturación de los clientes de internet.
const puedeSuscripcion = (req) => !!(empresaActual() && req.usuario && (req.usuario.sistema || tiene(req, 'config.gestionar') || req.session.principalId));
const vendedor = () => { const c = Object.fromEntries(dbPrincipal.prepare('SELECT clave, valor FROM config').all().map((r) => [r.clave, r.valor]));
  return { nombre: c.fac_razon_social || c.nombre_empresa || 'Mi empresa', rnc: c.fac_rnc || '', telefono: c.fac_telefono || '', correo: c.fac_correo || '', web: c.fac_web || '', direccion: c.fac_direccion || '' }; };
const numFactura = (f) => `AN-${String(f.empresa_id).padStart(3, '0')}-${String(f.id).padStart(5, '0')}`;
app.get('/mi-suscripcion', (req, res) => {
  if (!puedeSuscripcion(req)) return res.status(403).render('403');
  try { sus.subirPlan(empresaActual().id); } catch { /* se revisa luego */ }
  const c = sus.cuenta(empresaActual().id);
  res.render('mi_suscripcion', { titulo: 'Mi suscripción', c, v: vendedor(), instrucciones: sus.instrucciones(), numFactura, nombreMes: sus.nombreMes, hoy: sus.hoy(), anual: c.modo === 'gratis' ? null : sus.cotizarAnual(c.empresa.id) });
});
app.post('/mi-suscripcion/anual', (req, res) => {
  if (!puedeSuscripcion(req)) return res.status(403).render('403');
  try {
    const e = empresaActual(), r = sus.facturarAnual(e.id);
    const admins = dbPrincipal.prepare('SELECT u.id FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1 AND r.sistema = 1 AND u.espejo_de IS NULL').all().map((u) => u.id);
    conEmpresa(null, () => tk.avisar(admins, { titulo: `📅 ${e.nombre} quiere pagar un año`, texto: `Se le hizo la factura anual de RD$ ${r.monto.toLocaleString('en-US')} (${r.pct}% de descuento), de ${sus.nombreMes(r.desde)} a ${sus.nombreMes(r.hasta)}. Registra el pago cuando llegue.`, url: `/empresas/${e.id}/mensualidad` }));
    flash(req, 'ok', 'Listo: se hizo tu factura del año. Cuando pagues, avisa con el comprobante.');
    return res.redirect(`/mi-suscripcion/factura/${r.id}`);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/mi-suscripcion');
});
app.get('/mi-suscripcion/factura/:id', (req, res) => {
  if (!puedeSuscripcion(req)) return res.status(403).render('403');
  const c = sus.cuenta(empresaActual().id), f = c && c.facturas.find((x) => x.id === Number(req.params.id));
  if (!f) return res.status(404).render('403', { mensaje: 'Factura no encontrada' });
  res.render('mi_suscripcion_factura', { c, f, v: vendedor(), instrucciones: sus.instrucciones(), numFactura, cfg: config() });
});
const volver = (req, res, def = '/') => res.redirect(req.get('Referer') || def);

function staff(req, res, next) {
  if (!req.usuario) return res.redirect('/login');
  next();
}
// Si no tiene el permiso, ni la página ni la acción existen para él.
const permiso = (...ps) => Object.assign((req, res, next) => {
  if (!req.usuario) return res.redirect(req.cliente ? '/mi-cuenta' : '/login');
  if (!ps.some((p) => req.permisos.has(p))) return res.status(403).render('403');
  next();
}, { perms: ps }); // las rutas guardan su permiso: así la pantalla quita enlaces y botones a lo que la persona no puede usar
// Rutas con su permiso (se arma al arrancar, cuando ya están todas)
let RUTAS_PERM = null;
function rutasConPermiso() {
  if (RUTAS_PERM) return RUTAS_PERM;
  RUTAS_PERM = [];
  for (const l of (app.router && app.router.stack) || []) {
    if (!l.route || typeof l.route.path !== 'string' || !/^[\w\-/:.]+$/.test(l.route.path)) continue;
    const h = l.route.stack.find((s) => s.handle && s.handle.perms);
    if (!h) continue;
    const re = '^' + l.route.path.replace(/[.]/g, '\\.').replace(/:[A-Za-z_]+/g, '[^/]+') + '/?$';
    for (const m of Object.keys(l.route.methods)) if (m === 'get' || m === 'post') RUTAS_PERM.push({ m, re, p: h.handle.perms });
  }
  return RUTAS_PERM;
}
// Las rutas que esta persona NO puede usar (para quitarlas de la pantalla). El administrador puede todo: lista vacía.
function rutasBloqueadas(req) {
  if (!req.usuario || req.usuario.sistema || !req.permisos) return [];
  return rutasConPermiso().filter((r) => !r.p.some((p) => req.permisos.has(p))).map((r) => [r.m, r.re]);
}
const tiene = (req, p) => req.permisos && req.permisos.has(p);
// Zonas: un miembro del equipo limitado a ciertas zonas solo ve y toca clientes de esas zonas.
const routerOk = (req, id) => !req.routersOk || req.routersOk.includes(Number(id));
const zonaSql = (req, col = 'c.zona_id') => (req.zonas ? ` AND ${col} IN (${req.zonas.join(',')})` : '');
const zonaOk = (req, clienteId) => {
  if (!req.zonas || !clienteId) return true;
  const c = db.prepare('SELECT zona_id FROM clientes WHERE id = ?').get(clienteId);
  return !c || req.zonas.includes(c.zona_id);
};
// Orden de las tarjetas de la página, guardado por usuario (lo aplica public/ordenar.js)
const paginaClave = (p) => 'orden:' + String(p || '/').replace(/\/\d+/g, '/:id').replace(/\/$/, '') ;
app.use((req, res, next) => {
  if (req.usuario && req.method === 'GET') {
    const f = db.prepare('SELECT valor FROM usuario_prefs WHERE usuario_id = ? AND clave = ?').get(req.usuario.id, paginaClave(req.path));
    res.locals.ordenPagina = { clave: paginaClave(req.path), datos: f ? JSON.parse(f.valor) : null };
  }
  next();
});
app.post('/prefs/orden', express.json({ limit: '50kb' }), (req, res) => {
  if (!req.usuario) return res.status(401).json({ error: 'Inicia sesión' });
  const clave = String(req.body.clave || '');
  if (!/^orden:\/[\w\/:-]*$/.test(clave)) return res.status(400).json({ error: 'Página inválida' });
  if (req.body.borrar) db.prepare('DELETE FROM usuario_prefs WHERE usuario_id = ? AND clave = ?').run(req.usuario.id, clave);
  else {
    const d = req.body.datos || {};
    const limpio = { grupos: {}, cerradas: [] };
    for (const [g, l] of Object.entries(d.grupos || {}).slice(0, 20)) if (Array.isArray(l)) limpio.grupos[String(g).slice(0, 40)] = l.slice(0, 60).map((x) => String(x).slice(0, 60));
    if (Array.isArray(d.cerradas)) limpio.cerradas = d.cerradas.slice(0, 60).map((x) => String(x).slice(0, 60));
    db.prepare('INSERT INTO usuario_prefs (usuario_id, clave, valor) VALUES (?, ?, ?) ON CONFLICT(usuario_id, clave) DO UPDATE SET valor = excluded.valor').run(req.usuario.id, clave, JSON.stringify(limpio));
  }
  res.json({ ok: true });
});
app.use((req, res, next) => {
  if (!req.usuario || !req.routersOk) return next();
  let m;
  if ((m = req.path.match(/^\/routers\/(\d+)/)) && !routerOk(req, m[1])) return res.status(403).render('403', { mensaje: 'No tienes acceso a ese router' });
  if ((m = req.path.match(/^\/olt\/(\d+)/))) { const o = db.prepare('SELECT router_id FROM olts WHERE id = ?').get(m[1]); if (o && o.router_id && !routerOk(req, o.router_id)) return res.status(403).render('403', { mensaje: 'No tienes acceso a esa OLT' }); }
  next();
});
app.use((req, res, next) => {
  if (!req.usuario || !req.zonas) return next();
  let cid = null, m;
  if ((m = req.path.match(/^\/antenas\/(\d+)/))) {
    const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(m[1]);
    if (a && !ant.visible(a, req.zonas)) return res.status(403).render('403', { mensaje: 'Esa antena es de una zona que no tienes asignada' });
  }
  if ((m = req.path.match(/^\/(?:clientes|trafico\/cliente)\/(\d+)/))) cid = Number(m[1]);
  else if ((m = req.path.match(/^\/pagos\/(\d+)\//))) cid = (db.prepare('SELECT cliente_id FROM pagos WHERE id = ?').get(m[1]) || {}).cliente_id;
  else if ((m = req.path.match(/^\/facturas\/(\d+)\//))) cid = (db.prepare('SELECT cliente_id FROM facturas WHERE id = ?').get(m[1]) || {}).cliente_id;
  else if (req.path === '/pagos/nuevo' && req.query.cliente) cid = Number(req.query.cliente);
  else if (req.path === '/pagos' && req.method === 'POST' && req.body && req.body.cliente_id) cid = Number(req.body.cliente_id);
  if (cid && !zonaOk(req, cid)) return res.status(403).render('403', { mensaje: 'Ese cliente es de una zona que no tienes asignada' });
  next();
});
const conTimeout = (p, ms) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error('El router no respondió a tiempo')), ms))]);

// ---------- acceso (un solo login para equipo y clientes) ----------
app.get('/', (req, res) => {
  if (req.usuario) return res.redirect(inicioPara(res.locals.permisos, req.usuario.inicio || req.usuario.rol_inicio));
  if (req.cliente) return res.redirect('/mi-cuenta');
  res.redirect('/login');
});

// ---------- página para clientes suspendidos (pública) ----------
const consultasAviso = new Map(); // ip -> { n, desde }
function datosAviso() {
  const cfg = config();
  const tel = String(cfg.sus_whatsapp || cfg.fac_telefono || '').replace(/\D/g, '');
  const wa = tel ? (tel.length === 10 ? '1' + tel : tel) : '';
  return { cfg, wa, formas: String(cfg.fac_formas_pago || '').split('\n').map((x) => x.trim()).filter(Boolean) };
}
// La página de aviso es pública: la empresa viene en el enlace (?e=) que el router le da al cliente cortado
// Sin ?e=, si quien la abre está trabajando en una empresa (su vista previa desde Configuración), se muestra la de esa empresa
const empresaAviso = (req) => { const e = Number((req.query && req.query.e) || (req.body && req.body.e)) || (req.session && req.session.empresaId) || null; return e && empresas().some((x) => x.id === e) ? e : null; };
app.get(['/aviso', '/suspendido'], (req, res) => conEmpresa(empresaAviso(req), () => res.render('aviso', { ...datosAviso(), consulta: null, buscado: '', empresaAviso: empresaAviso(req), staff: !!req.usuario })));
app.post('/aviso', (req, res) => conEmpresa(empresaAviso(req), () => avisoConsulta(req, res)));
// ---------- páginas legales públicas (las pide Meta para la app de WhatsApp) ----------
// Sin ?e= salen con los datos de la empresa principal (dueña de la app de Meta)
app.get(['/privacidad', '/condiciones', '/eliminar-datos'], (req, res) => conEmpresa(empresaAviso(req), () => res.render('legal', { cfg: config(), pagina: req.path.slice(1), hoy: fmtFecha('2026-12-17') })));
function avisoConsulta(req, res) {
  const d = datosAviso();
  if (d.cfg.sus_consulta !== '1') return res.redirect('/aviso');
  const ip = req.ip, ahora = Date.now(), r = consultasAviso.get(ip) || { n: 0, desde: ahora };
  if (ahora - r.desde > 10 * 60000) { r.n = 0; r.desde = ahora; }
  r.n++; consultasAviso.set(ip, r);
  const q = String(req.body.dato || '').trim();
  let consulta;
  if (r.n > 15) consulta = { error: 'Demasiadas consultas. Espera unos minutos o llámanos.' };
  else if (q.length < 3) consulta = { error: 'Escribe tu cédula, tu código de cliente o tu usuario.' };
  else {
    const dig = q.replace(/\D/g, '');
    const c = db.prepare(`SELECT * FROM clientes WHERE estado != 'retirado' AND (lower(codigo) = lower(?) OR lower(pppoe_usuario) = lower(?)
      OR (length(?) >= 9 AND replace(replace(cedula, '-', ''), ' ', '') = ?)) LIMIT 1`).get(q, q, dig, dig);
    // Sin empresa en el enlace (router configurado antes): si no es de la principal, se busca por cédula o usuario en las otras
    if (!c && !empresaAviso(req) && (dig.length >= 9 || /[a-z]/i.test(q))) {
      for (const e of empresas()) {
        let hallado = null;
        conEmpresa(e.id, () => { hallado = db.prepare(`SELECT id FROM clientes WHERE estado != 'retirado' AND (lower(pppoe_usuario) = lower(?) OR (length(?) >= 9 AND replace(replace(cedula, '-', ''), ' ', '') = ?)) LIMIT 1`).get(q, dig, dig); });
        if (hallado) return conEmpresa(e.id, () => { req.body.e = e.id; avisoConsulta(req, res); });
      }
    }
    if (!c) consulta = { error: 'No encontramos ningún cliente con ese dato. Revisa que esté bien escrito o llámanos.' };
    else {
      const f = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(monto - pagado), 0) total, MIN(vence) vence FROM facturas WHERE cliente_id = ? AND estado = 'pendiente'").get(c.id);
      consulta = { nombre: String(c.nombre).split(/\s+/)[0], codigo: c.codigo, estado: c.estado, facturas: f.n, total: f.total, vence: f.vence };
    }
  }
  res.render('aviso', { ...d, consulta, buscado: q, empresaAviso: empresaAviso(req), staff: !!req.usuario });
}

const intentos = new Map(); // ip -> { n, desde }
function bloqueado(ip) {
  const x = intentos.get(ip);
  if (!x) return false;
  if (Date.now() - x.desde > 15 * 60 * 1000) { intentos.delete(ip); return false; }
  return x.n >= 10;
}
function fallo(ip) {
  const x = intentos.get(ip) || { n: 0, desde: Date.now() };
  x.n++;
  intentos.set(ip, x);
}

app.get('/instalar', (req, res) => {
  if (hayUsuarios()) return res.redirect('/login');
  res.render('instalar', { error: null, pideCodigo: !!process.env.SETUP_CODE, v: {} });
});
app.post('/instalar', (req, res) => {
  if (hayUsuarios()) return res.redirect('/login');
  const b = req.body;
  const v = { nombre: String(b.nombre || '').trim(), usuario: String(b.usuario || '').trim(), empresa: String(b.empresa || '').trim() };
  let error = null;
  const limpio = (x) => String(x || '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  if (process.env.SETUP_CODE && limpio(b.codigo) !== limpio(process.env.SETUP_CODE)) error = 'El código de instalación no es correcto';
  else if (!v.nombre || !v.usuario) error = 'Completa nombre y usuario';
  else if (String(b.clave || '').length < 8) error = 'La contraseña debe tener al menos 8 caracteres';
  else if (b.clave !== b.clave2) error = 'Las contraseñas no coinciden';
  if (error) return res.status(400).render('instalar', { error, pideCodigo: !!process.env.SETUP_CODE, v });
  const rol = db.prepare('SELECT id FROM roles WHERE sistema = 1').get().id;
  const id = db.prepare('INSERT INTO usuarios (nombre, usuario, password_hash, rol_id) VALUES (?, ?, ?, ?)')
    .run(v.nombre, v.usuario, bcrypt.hashSync(b.clave, 10), rol).lastInsertRowid;
  if (v.empresa) db.prepare("UPDATE config SET valor = ? WHERE clave = 'nombre_empresa'").run(v.empresa);
  registrar('Sistema instalado', { usuario_id: Number(id) });
  req.session.regenerate(() => { req.session.staffId = Number(id); res.redirect('/'); });
});

app.get('/login', (req, res) => {
  // Si ya tiene la sesión abierta (por ejemplo, abrió un enlace viejo a esta página), entra directo
  if (req.usuario) return res.redirect('/');
  if (req.cliente) return res.redirect('/mi-cuenta');
  res.render('login', { error: null, usuarioIngresado: '' });
});

// ---------- Registro web de empresas (WISP/ISP que quieren probar el sistema) ----------
const registroAbierto = () => (dbPrincipal.prepare("SELECT valor FROM config WHERE clave = 'saas_registro'").get() || {}).valor === '1';
const registrosIp = new Map();
// ---------- Manual y tutoriales ----------
const ayuda = require('./ayuda');
const quienAyuda = (req) => (req.usuario ? { permisos: req.permisos } : req.cliente ? { cliente: true } : null);
const videoDe = (a) => (a && a.video && fs.existsSync(path.join(__dirname, '..', 'public', 'ayuda', 'videos', a.video + '.mp4')) ? `/static/ayuda/videos/${a.video}.mp4` : null);
app.get('/ayuda', (req, res) => {
  const q = quienAyuda(req); if (!q) return res.redirect('/login');
  const busca = String(req.query.q || '').slice(0, 80), para = ayuda.PARA[req.query.para] ? req.query.para : '';
  let arts = ayuda.buscar(q, busca); if (para) arts = arts.filter((a) => a.para.includes(para));
  res.render('ayuda', { titulo: 'Ayuda', arts, busca, para, PARA: ayuda.PARA, GRUPOS: ayuda.GRUPOS, esCliente: !!q.cliente, recorridos: ayuda.recorridos(), conVideo: Object.fromEntries(arts.map((a) => [a.slug, !!videoDe(a)])) });
});
app.get('/ayuda/pantalla', (req, res) => {
  const q = quienAyuda(req); if (!q) return res.status(401).json({});
  const a = ayuda.deRuta(q, String(req.query.ruta || '/'));
  res.json(a ? { slug: a.slug, titulo: a.titulo, html: a.html, recorrido: a.recorrido && ayuda.recorridos()[a.recorrido] ? a.recorrido : null, video: videoDe(a) } : { ninguno: true });
});
app.get('/ayuda/recorridos.json', (req, res) => { if (!quienAyuda(req)) return res.status(401).json({}); res.json(ayuda.recorridos()); });
app.get('/ayuda/:slug', (req, res) => {
  const q = quienAyuda(req); if (!q) return res.redirect('/login');
  const a = ayuda.articulo(q, req.params.slug); if (!a) return res.redirect('/ayuda');
  const vecinos = ayuda.visibles(q).filter((x) => x.grupo === a.grupo);
  res.render('ayuda_articulo', { titulo: 'Ayuda · ' + a.titulo, a, vecinos, esCliente: !!q.cliente, video: videoDe(a), recorrido: a.recorrido && ayuda.recorridos()[a.recorrido] ? a.recorrido : null, PARA: ayuda.PARA });
});

app.get('/registro', (req, res) => {
  if (!registroAbierto()) return res.status(404).render('registro', { cerrado: true, error: null, v: {}, listo: null, cfgP: {} });
  res.render('registro', { cerrado: false, error: null, v: {}, listo: null, nuevas: sus.ajustesNuevas() });
});
app.post('/registro', (req, res) => {
  if (!registroAbierto()) return res.redirect('/registro');
  const v = req.body || {};
  if (v.sitio) return res.redirect('/registro'); // campo trampa para robots
  const ip = req.ip, r = registrosIp.get(ip) || { n: 0, desde: Date.now() };
  if (Date.now() - r.desde > 3600e3) { r.n = 0; r.desde = Date.now(); }
  if (r.n >= 3) return res.status(429).render('registro', { cerrado: false, error: 'Ya se crearon varias cuentas desde aquí. Escríbenos por WhatsApp.', v, listo: null, nuevas: sus.ajustesNuevas() });
  try {
    const x = emp.registrarEmpresa(v, 'web'); r.n++; registrosIp.set(ip, r);
    res.render('registro', { cerrado: false, error: null, v: {}, listo: { empresa: String(v.empresa).trim(), usuario: x.usuario }, nuevas: sus.ajustesNuevas() });
  } catch (e) { res.status(400).render('registro', { cerrado: false, error: e.message, v, listo: null, nuevas: sus.ajustesNuevas() }); }
});

// «Mantener la sesión en este equipo»: 60 días desde el último uso (si no se marca, 7 días).
// Se guarda una huella de la contraseña: si se la cambian al usuario, esas sesiones se cierran solas.
const huellaClave = (h) => crypto.createHash('sha256').update(String(h || '')).digest('hex').slice(0, 16);
function recordar(req, hash) {
  if (!req.body || !req.body.recordar) return;
  req.session.cookie.maxAge = 60 * 24 * 3600 * 1000;
  if (hash) req.session.claveH = huellaClave(hash);
}
app.post('/login', (req, res) => {
  if (bloqueado(req.ip)) return res.status(429).render('login', { error: 'Demasiados intentos. Espera 15 minutos.', usuarioIngresado: '' });
  const usuario = String(req.body.usuario || '').trim();
  const clave = String(req.body.clave || '');
  // Se busca en la empresa principal y en cada empresa: el usuario entra directo a la suya
  const bases = [{ id: null, b: dbPrincipal }, ...empresas().map((e) => ({ id: e.id, b: baseDe(e.id) }))];
  for (const { id, b } of bases) {
    const u = b.prepare('SELECT * FROM usuarios WHERE usuario = ? AND activo = 1 AND espejo_de IS NULL').get(usuario);
    if (u && bcrypt.compareSync(clave, u.password_hash)) {
      req.session.regenerate(() => {
        recordar(req, u.password_hash);
        req.session.staffId = u.id;
        if (id) req.session.empresaId = id;
        conEmpresa(id, () => registrar('Inicio de sesión', { usuario_id: u.id }));
        res.redirect('/');
      });
      return;
    }
  }
  for (const { id, b } of bases) {
    const c = po.buscarAcceso(b, usuario, clave); // teléfono, código, usuario PPPoE o cédula + PIN o su contraseña
    if (c) {
      req.session.regenerate(() => {
        recordar(req);
        req.session.clienteId = c.id;
        if (id) req.session.empresaId = id;
        res.redirect('/mi-cuenta');
      });
      return;
    }
  }
  fallo(req.ip);
  if (req.body.portal) return res.status(401).render('portal_entrar', { error: 'Ese teléfono o código y PIN no coinciden. Revisa el mensaje que te enviamos o escríbenos.', dato: usuario });
  res.status(401).render('login', { error: 'Usuario o contraseña incorrectos', usuarioIngresado: usuario });
});

app.post('/salir', (req, res) => req.session.destroy(() => res.redirect('/login')));

app.get('/sin-acceso', staff, (req, res) => res.status(403).render('403'));

// ---------- portal del cliente ----------
app.get('/portal', (req, res) => { if (req.cliente) return res.redirect('/mi-cuenta'); res.render('portal_entrar', { error: null, dato: '' }); });
app.get('/mi-cuenta', (req, res) => {
  if (!req.cliente) return res.redirect('/portal');
  const c = req.cliente;
  const plan = c.plan_id ? db.prepare('SELECT * FROM planes WHERE id = ?').get(c.plan_id) : null;
  const pagos = db.prepare('SELECT * FROM pagos WHERE cliente_id = ? AND anulado = 0 ORDER BY fecha DESC LIMIT 24').all(c.id);
  const d = new Date();
  const consumoMes = tr.totales(`c:${c.id}`, Math.floor(new Date(d.getFullYear(), d.getMonth(), 1).getTime() / 1000));
  const facturas = db.prepare("SELECT * FROM facturas WHERE cliente_id = ? AND estado != 'anulada' ORDER BY periodo DESC LIMIT 12").all(c.id);
  const cfgP = config(), tel = String(cfgP.sus_whatsapp || cfgP.fac_telefono || '').replace(/\D/g, '');
  res.render('portal', { c, plan, pagos, consumoMes, facturas, deuda: fac.deuda(c.id), hoy: sv.hoy(), reportes: po.misReportes(c.id), averias: po.misAverias(c.id),
    AVERIAS: po.AVERIAS, ESTADOS_T: require('./tickets').ESTADOS || {}, formasPago: String(cfgP.fac_formas_pago || '').split('\n').map((x) => x.trim()).filter(Boolean),
    waEmpresa: tel ? (tel.length === 10 ? '1' + tel : tel) : '', telEmpresa: cfgP.fac_telefono || '', wifiRemoto: !!acs.equipoDeCliente(empresaIdActual(), c.id) });
});
// El cliente cambia su WiFi: se manda la orden a su ONU (si se reporta a AuraNet)
const cambiosWifiPortal = new Map();
app.post('/mi-cuenta/wifi', async (req, res) => {
  if (!req.cliente) return res.redirect('/portal');
  const c = req.cliente, k = (empresaIdActual() || 0) + ':' + c.id, hoyK = new Date().toLocaleDateString('en-CA');
  try {
    const r = cambiosWifiPortal.get(k) || { d: hoyK, n: 0 }; if (r.d !== hoyK) { r.d = hoyK; r.n = 0; }
    if (r.n >= 5) throw new Error('Ya cambiaste el WiFi varias veces hoy. Intenta mañana o escríbenos.');
    const e = acs.equipoDeCliente(empresaIdActual(), c.id);
    if (!e) throw new Error('Tu equipo no se puede cambiar desde aquí. Escríbenos y te lo cambiamos.');
    const ssid = String(req.body.ssid || '').trim(), clave = String(req.body.clave || '').trim();
    if (!ssid && !clave) throw new Error('Escribe el nombre nuevo o la clave nueva');
    if (/[^\x20-\x7E]/.test(ssid + clave)) throw new Error('Usa solo letras sin acentos, números y signos comunes (sin ñ ni tildes), para que todos los equipos lo acepten');
    acs.tareaWifi(e, { b24: { ssid: ssid || undefined, clave: clave || undefined }, b5: { ssid: ssid ? (ssid.slice(0, 29) + '-5G') : undefined, clave: clave || undefined } }, 'Cliente (portal)');
    r.n++; cambiosWifiPortal.set(k, r);
    registrar('WiFi cambiado por el cliente (portal)', { cliente_id: c.id, detalle: [ssid && 'nombre ' + ssid, clave && 'clave nueva'].filter(Boolean).join(', ') });
    const ya = await acs.pedirConexion(e).catch(() => false);
    flash(req, 'ok', `Listo. ${ya ? 'Tu equipo lo está aplicando ahora' : 'Tu equipo lo aplica en menos de un minuto'}: los teléfonos y computadoras se desconectan y tienes que volver a conectarlos con ${clave ? 'la clave nueva' : 'el nombre nuevo'}.`);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/mi-cuenta#wifi');
});
app.post('/mi-cuenta/pago', express.json({ limit: '9mb' }), (req, res) => {
  if (!req.cliente) return res.status(401).json({ error: 'Vuelve a entrar' });
  try { po.reportarPago(req.cliente, req.body); res.json({ ok: true }); } catch (e) { res.json({ error: e.message }); }
});
app.post('/mi-cuenta/averia', (req, res) => {
  if (!req.cliente) return res.redirect('/portal');
  try { const t = po.reportarAveria(req.cliente, req.body); flash(req, 'ok', `Recibimos tu reporte (${t.numero}). Te avisamos cuando lo atendamos.`); } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/mi-cuenta#averias');
});

app.post('/mi-cuenta/clave', (req, res) => {
  if (!req.cliente) return res.redirect('/login');
  const { actual, nueva } = req.body;
  if (!bcrypt.compareSync(actual || '', req.cliente.portal_password_hash)) flash(req, 'error', 'La contraseña actual no es correcta');
  else if (!nueva || nueva.length < 6) flash(req, 'error', 'La nueva contraseña debe tener al menos 6 caracteres');
  else {
    po.contrasenaPropia(req.cliente.id, nueva);
    flash(req, 'ok', 'Contraseña cambiada. Desde ahora entra con ella en vez del PIN.');
  }
  res.redirect('/mi-cuenta');
});

// ---------- panel de inicio ----------
app.get('/panel', permiso('dashboard.ver'), (req, res) => {
  const d = {};
  if (tiene(req, 'clientes.ver')) {
    d.clientes = db.prepare(`SELECT
      SUM(estado != 'retirado') total, SUM(estado = 'activo') activos, SUM(estado = 'suspendido') suspendidos
      FROM clientes c WHERE 1 ${zonaSql(req)}`).get();
    d.morosos = sv.morososParaCorte().filter((m) => !req.zonas || req.zonas.includes(m.zona_id)).length;
    d.porVencer = db.prepare(`SELECT c.*, p.nombre plan FROM clientes c LEFT JOIN planes p ON p.id = c.plan_id
      WHERE c.estado = 'activo' AND c.pagado_hasta BETWEEN date('now','localtime') AND date('now','localtime','+5 days') ${zonaSql(req)}
      ORDER BY c.pagado_hasta LIMIT 8`).all();
  }
  if (tiene(req, 'finanzas.reportes')) {
    d.ingresos = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN date(fecha) = date('now','localtime') THEN monto END),0) hoy,
      COALESCE(SUM(CASE WHEN strftime('%Y-%m', fecha) = strftime('%Y-%m','now','localtime') THEN monto END),0) mes
      FROM pagos WHERE anulado = 0`).get();
    d.porCobrar = db.prepare("SELECT COALESCE(SUM(monto - pagado),0) t FROM facturas WHERE estado = 'pendiente'").get().t;
  }
  if (tiene(req, 'facturas.ver')) {
    const w = `f.estado = 'pendiente' ${zonaSql(req)}`;
    d.facPend = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(f.monto - f.pagado),0) t,
      COALESCE(SUM(f.vence <= date('now','localtime')),0) vencidas FROM facturas f JOIN clientes c ON c.id = f.cliente_id WHERE ${w}`).get();
    d.facPendLista = db.prepare(`SELECT f.id, f.numero, f.monto, f.pagado, f.vence, c.id cliente_id, c.nombre, c.codigo FROM facturas f
      JOIN clientes c ON c.id = f.cliente_id WHERE ${w} ORDER BY f.emision DESC, f.id DESC LIMIT 8`).all();
  }
  if (tiene(req, 'pagos.ver')) {
    d.ultimosPagos = db.prepare(`SELECT pg.*, c.nombre, c.codigo FROM pagos pg JOIN clientes c ON c.id = pg.cliente_id
      WHERE pg.anulado = 0 ${zonaSql(req)} ORDER BY pg.fecha DESC LIMIT 8`).all();
  }
  if (tiene(req, 'routers.ver')) d.routers = db.prepare('SELECT * FROM routers').all().filter((r) => routerOk(req, r.id));
  if (tiene(req, 'tickets.ver') || tiene(req, 'tickets.atender') || tiene(req, 'tickets.crear')) {
    d.tickets = tk.estadisticas(ticketsSql(req));
    d.ticketsAbiertos = db.prepare(`SELECT t.*, c.nombre cliente, a.nombre asignado FROM tickets t LEFT JOIN clientes c ON c.id = t.cliente_id LEFT JOIN usuarios a ON a.id = t.asignado_id
      WHERE t.estado IN ('abierto','en_proceso','en_espera') ${ticketsSql(req)}
      ORDER BY CASE t.prioridad WHEN 'urgente' THEN 0 WHEN 'alta' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.creado LIMIT 8`).all();
    d.misTickets = db.prepare("SELECT COUNT(*) n FROM tickets WHERE asignado_id = ? AND estado IN ('abierto','en_proceso','en_espera')").get(req.usuario.id).n;
  }
  if (tiene(req, 'trafico.ver')) {
    d.trafico = tr.serieTiempo('red:%', '24h');
    d.conectados = tr.conectadosAhora();
    d.desconectados = tr.desconectadosAhora();
    d.sinDatos = tr.sinDatosAhora();
  }
  const lugaresGasto = tiene(req, 'inventario.gestionar') ? db.prepare("SELECT lugar FROM inv_compras WHERE tipo = 'gasto' AND lugar IS NOT NULL GROUP BY lugar ORDER BY MAX(id) DESC LIMIT 30").all().map((x) => x.lugar) : [];
  const miEsq = nom.esquema(req.usuario.id), miPago = miEsq && miEsq.activo ? nom.calcular(req.usuario.id).total : null;
  res.render('panel', { d, TK: tk, categoriasGasto: inv.CATEGORIAS, lugaresGasto, miPago });
});

// ---------- clientes ----------
function listaClientes(q, filtro, req) {
  const cond = ["c.estado != 'retirado'"], args = [];
  if (req && req.zonas) cond.push(`c.zona_id IN (${req.zonas.join(',')})`);
  if (filtro === 'activos') cond.push("c.estado = 'activo'");
  if (filtro === 'suspendidos') cond.push("c.estado = 'suspendido'");
  if (filtro === 'retirados') cond[0] = "c.estado = 'retirado'";
  if (filtro === 'morosos') {
    const ids = fac.paraCorte().map((c) => c.id);
    cond.push(`c.id IN (${ids.length ? ids.join(',') : 0})`);
  }
  if (filtro === 'desconectados') cond.push(`c.id IN (${tr.sqlDesconectados()})`);
  if (filtro === 'conectados') cond.push(`c.id IN (${tr.sqlConectados()})`);
  if (filtro === 'sindatos') cond.push(`c.id IN (${tr.sqlSinDatos()})`);
  if (filtro === 'deudores') cond.push("c.id IN (SELECT cliente_id FROM facturas WHERE estado = 'pendiente' AND vence <= date('now','localtime'))");
  if (q) {
    cond.push(`(c.nombre LIKE ? OR c.codigo LIKE ? OR c.cedula LIKE ? OR c.telefono LIKE ? OR c.pppoe_usuario LIKE ? OR c.ip LIKE ? OR z.nombre LIKE ?
      OR c.telefono2 LIKE ? OR c.email LIKE ? OR c.sector LIKE ? OR c.direccion LIKE ? OR c.id IN (SELECT cliente_id FROM contactos_cliente WHERE nombre LIKE ? OR telefono LIKE ?))`);
    args.push(...Array(13).fill(`%${q}%`));
  }
  return db.prepare(`SELECT c.*, p.nombre plan, ${PRECIO()} precio, r.nombre router, z.nombre zona_nombre,
    (SELECT COALESCE(SUM(monto - pagado),0) FROM facturas f WHERE f.cliente_id = c.id AND f.estado = 'pendiente') deuda,
    (SELECT COUNT(*) FROM facturas f WHERE f.cliente_id = c.id AND f.estado = 'pendiente' AND f.vence <= date('now','localtime')) vencidas,
    (SELECT p2.nombre FROM pruebas_plan pr JOIN planes p2 ON p2.id = pr.plan_id WHERE pr.cliente_id = c.id AND pr.estado = 'activa') en_prueba
    FROM clientes c LEFT JOIN planes p ON p.id = c.plan_id LEFT JOIN routers r ON r.id = c.router_id LEFT JOIN zonas z ON z.id = c.zona_id
    WHERE ${cond.join(' AND ')} ORDER BY c.nombre LIMIT 500`).all(...args);
}

app.get('/clientes', permiso('clientes.ver'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const filtro = req.query.filtro || 'todos';
  let lista = listaClientes(q, filtro, req), routerF = null;
  if (Number(req.query.router)) {
    routerF = db.prepare('SELECT id, nombre FROM routers WHERE id = ?').get(Number(req.query.router));
    if (routerF) { const ids = new Set(db.prepare('SELECT id FROM clientes WHERE router_id = ?').all(routerF.id).map((x) => x.id)); lista = lista.filter((c) => ids.has(c.id)); }
  }
  if (filtro === 'sindatos') for (const c of lista) c.porque = tr.porQueSinDatos(c);
  res.render('clientes', { lista, q, filtro, routerF, hoy: sv.hoy(), routersImportar: db.prepare('SELECT id FROM routers WHERE COALESCE(simulacion, 0) = 0').all().filter((x) => routerOk(req, x.id)) });
});

function opcionesForm() {
  return {
    sectores: db.prepare("SELECT sector, zona_id, COUNT(*) n FROM clientes WHERE sector IS NOT NULL AND sector != '' GROUP BY sector, zona_id ORDER BY sector").all(),
    planes: ordenPlanes(db.prepare('SELECT * FROM planes WHERE activo = 1').all())
      .map((p) => ({ ...p, precios: Object.fromEntries(db.prepare('SELECT zona_id, precio FROM plan_precios WHERE plan_id = ?').all(p.id).map((x) => [x.zona_id, x.precio])) })),
    routers: db.prepare('SELECT * FROM routers ORDER BY nombre').all(),
    equipoNomina: db.prepare('SELECT id, nombre FROM usuarios WHERE activo = 1 AND espejo_de IS NULL ORDER BY nombre').all(),
    zonas: db.prepare(`SELECT z.*, r.nombre router, m.nombre metodo FROM zonas z LEFT JOIN routers r ON r.id = z.router_id
      LEFT JOIN metodos_facturacion m ON m.id = z.metodo_id ORDER BY z.nombre`).all(),
    metodos: db.prepare('SELECT * FROM metodos_facturacion WHERE activo = 1 ORDER BY id').all(),
    estaciones: db.prepare(`SELECT e.id, e.mac, e.nombre, e.ip, e.senal, e.cliente_id, e.conectada, a.nombre antena, a.router_id FROM estaciones e
      JOIN antenas a ON a.id = e.antena_id ORDER BY a.nombre, e.conectada DESC, e.nombre`).all()
      .filter((e) => { const r = antenasRegistradas(); return e.cliente_id || (!r.es(e.ip, e.mac) && !ant.rolDeEquipo(e.ip, [e.mac])); }),
  };
}
// Guarda el equipo de antena elegido en el formulario del cliente.
function guardarEstacionCliente(req, clienteId) {
  if (!req.body.estacion_campo || !tiene(req, 'antenas.ver')) return;
  const eid = Number(req.body.estacion_id) || null;
  if (eid) ant.vincular(eid, clienteId);
  else db.prepare('UPDATE estaciones SET cliente_id = NULL WHERE cliente_id = ?').run(clienteId);
}

// Usuario PPPoE sugerido: inicial del nombre + primer apellido, solo minúsculas y números (jperez, jperez2…)
const limpiarUsuario = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
function sugerirUsuario(nombre, excluirId = 0) {
  const p = String(nombre || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').trim().split(/\s+/)
    .filter((w) => w && !['de', 'del', 'la', 'las', 'los', 'y', 'e', 'el', 'san'].includes(w));
  if (!p.length) return '';
  // "Juan Pérez" -> jperez · "José Ramón Peña Díaz" -> jpena (nombre, segundo nombre, apellido, apellido)
  const apellido = p.length >= 4 ? p[2] : p.length > 1 ? p[p.length - 1] : '';
  const base = limpiarUsuario((apellido ? p[0][0] + apellido : p[0])).slice(0, 24) || 'cliente';
  const usado = db.prepare('SELECT 1 FROM clientes WHERE pppoe_usuario = ? AND id != ?');
  if (!usado.get(base, excluirId)) return base;
  for (let i = 2; i < 1000; i++) if (!usado.get(base + i, excluirId)) return base + i;
  return base + Date.now() % 10000;
}
app.get('/clientes/sugerir-usuario', permiso('clientes.crear', 'clientes.editar_servicio'), (req, res) => {
  const pedido = limpiarUsuario(req.query.usuario);
  const libre = pedido && !db.prepare('SELECT 1 FROM clientes WHERE pppoe_usuario = ? AND id != ?').get(pedido, Number(req.query.cliente) || 0);
  res.json({ sugerido: sugerirUsuario(req.query.nombre, Number(req.query.cliente) || 0), pedido, libre: !!libre });
});

// IP y MAC de las antenas registradas (AP, enlaces y CPE), para no ofrecerlas como equipo de cliente.
const ipNorm = (ip) => String(ip || '').trim().split('.').map((x) => String(Number(x))).join('.');
function antenasRegistradas() {
  const ipsA = new Set(), macsA = new Set();
  for (const a of db.prepare('SELECT ip, ultima FROM antenas').all()) {
    if (a.ip) ipsA.add(ipNorm(a.ip));
    try { for (const m of (JSON.parse(a.ultima || '{}').macs || [])) macsA.add(String(m).toUpperCase()); } catch { /* sin lectura */ }
  }
  return { ipsA, macsA, es: (ip, mac) => ipsA.has(ipNorm(ip)) || macsA.has(String(mac || '').toUpperCase()) };
}
// Equipos del router que todavía no son de ningún cliente (primero los que no tienen amarre).
app.get('/clientes/equipos-router', permiso('clientes.crear', 'clientes.editar_servicio'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(Number(req.query.router) || 0);
  if (!r || !routerOk(req, r.id)) return res.json({ error: 'Router no encontrado' });
  if (r.simulacion) return res.json({ error: `${r.nombre} está en modo simulación: no se pueden leer sus equipos` });
  try {
    const [lista, ses] = await Promise.all([conTimeout(mk.equiposEnRouter(r), 30000), conTimeout(mk.sesionesRouter(r), 12000).catch(() => ({ colas: [] }))]);
    // Nombre de cada equipo: el comentario del lease/ARP, o el de su cola simple, o el que da el propio equipo
    const colaDe = new Map(ses.colas.filter((q) => q.ip).map((q) => [ipNorm(q.ip), q]));
    for (const e of lista) {
      const q = colaDe.get(ipNorm(e.ip));
      if (q) e.cola = q.comentario && !/^AuraNet /.test(q.comentario) ? q.comentario : q.nombre;
      e.titulo = e.comentario || e.cola || e.host || '';
      e.de = e.comentario ? 'comentario' : e.cola ? 'cola simple' : e.host ? 'nombre del equipo' : '';
    }
    const yo = Number(req.query.cliente) || 0;
    const usados = db.prepare("SELECT id, codigo, nombre, ip, UPPER(mac) mac FROM clientes WHERE router_id = ? AND estado != 'retirado' AND id != ?").all(r.id, yo);
    const macs = new Set(usados.map((c) => c.mac).filter(Boolean)), ipsUsadas = new Set(usados.map((c) => c.ip).filter(Boolean));
    // Las conexiones adicionales de los clientes también cuentan como usadas (menos la que se está editando)
    for (const x of db.prepare("SELECT ip, UPPER(mac) mac FROM cliente_conexiones WHERE estado != 'retirado' AND id != ?").all(Number(req.query.conexion) || 0)) { if (x.mac) macs.add(x.mac); if (x.ip) ipsUsadas.add(x.ip); }
    const ant = antenasRegistradas();
    const enRango = (ip) => !r.rango_ip || !ips.valido(r.rango_ip) || ips.contiene(r.rango_ip, ip);
    const num = (ip) => String(ip).split('.').reduce((a, x) => a * 256 + Number(x), 0);
    // No se filtra por el rango: el equipo puede tener todavía una IP del DHCP fuera del rango de IP fijas.
    const yaRed = new Set(db.prepare('SELECT mac FROM equipos_red WHERE router_id = ?').all(r.id).map((x) => x.mac));
    const libres = lista.filter((e) => !macs.has(e.mac) && !ipsUsadas.has(e.ip) && !ant.es(e.ip, e.mac) && !yaRed.has(e.mac))
      .map((e) => ({ ...e, activo: !!e.activo, amarrado: e.amarres.length > 0, fueraRango: !enRango(e.ip) }))
      .sort((a, b) => (b.activo - a.activo) || (a.amarrado - b.amarrado) || ((a.vistoHace ?? 9e9) - (b.vistoHace ?? 9e9)) || num(a.ip) - num(b.ip));
    res.json({ equipos: libres, ocultos: lista.length - libres.length });
  } catch (e) { res.json({ error: e.message || 'No se pudo leer el router' }); }
});

// MAC que el router ve para la IP del equipo elegido (para el amarre).
app.get('/clientes/mac-del-equipo', permiso('clientes.crear', 'clientes.editar_servicio'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(Number(req.query.router) || 0);
  if (!r || !routerOk(req, r.id)) return res.json({});
  try { res.json((await conTimeout(mk.macPorIp(r, String(req.query.ip || '').trim()), 8000)) || {}); } catch { res.json({}); }
});
// WiFi que se le arma a un cliente nuevo: "AuraNet Home" + iniciales + fecha (ej. AuraNet Home EA121226)
// El nombre lleva la fecha de HOY (el día que se le arma el WiFi), no la del día en que se registró el cliente.
function wifiNuevo(nombre) {
  const cfg = config(), fecha = null;
  const pal = String(nombre || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().split(/\s+/).filter((x) => /^[A-Z]/.test(x));
  const ini = (pal[0] || 'X')[0] + (pal[1] ? pal[1][0] : '');
  const h = fecha ? new Date(String(fecha).slice(0, 10) + 'T12:00:00') : new Date(), f = `${String(h.getDate()).padStart(2, '0')}${String(h.getMonth() + 1).padStart(2, '0')}${String(h.getFullYear()).slice(2)}`;
  let base = `${(cfg.wifi_prefijo || cfg.nombre_empresa || 'Mi WiFi').trim()} ${ini}${f}`.slice(0, 32), n = base, i = 1;
  while (db.prepare('SELECT 1 FROM clientes WHERE wifi_nombre = ? UNION SELECT 1 FROM cliente_conexiones WHERE wifi_nombre = ?').get(n, n)) n = `${base.slice(0, 30)}-${++i}`; // si se repite el mismo día
  const clave = (cfg.wifi_clave_defecto || '').trim() || Array.from(crypto.randomBytes(10), (b) => b % 10).join('');
  return { wifi_nombre: n, wifi_clave: clave };
}
// Arma el WiFi (nombre y clave con el formato de Configuración) a los servicios que no lo tienen.
// Si su ONU ya se reporta a AuraNet, se toma el WiFi que tiene la ONU, para no cambiarle la red al cliente;
// si de la ONU no se sabe la clave, se deja quieto.
function sinWifi() {
  const cl = db.prepare("SELECT id, NULL AS cx, nombre, creado, wifi_nombre, wifi_clave FROM clientes WHERE (COALESCE(wifi_nombre, '') = '' OR COALESCE(wifi_clave, '') = '') AND COALESCE(estado, '') != 'retirado'").all();
  let cx = []; try { cx = db.prepare("SELECT x.id AS cx, x.cliente_id AS id, c.nombre, x.creado, x.wifi_nombre, x.wifi_clave FROM cliente_conexiones x JOIN clientes c ON c.id = x.cliente_id WHERE (COALESCE(x.wifi_nombre, '') = '' OR COALESCE(x.wifi_clave, '') = '') AND COALESCE(c.estado, '') != 'retirado'").all(); } catch { /* sin servicios extra */ }
  return cl.concat(cx);
}
function rellenarWifi() {
  const emp = empresaIdActual(); let armados = 0, deOnu = 0, quietos = 0;
  for (const s of sinWifi()) {
    let w = null;
    const e = acs.equipoDeCliente(emp, s.id, s.cx);
    if (e) {
      const k = acs.wifiConocido(e), nom = s.wifi_nombre || k.ssid24 || k.ssid5, cla = s.wifi_clave || k.clave24 || k.clave5;
      if (!nom || !cla) { quietos++; continue; }
      w = { wifi_nombre: nom, wifi_clave: cla }; deOnu++;
    } else {
      const n = wifiNuevo(s.nombre);
      w = { wifi_nombre: s.wifi_nombre || n.wifi_nombre, wifi_clave: s.wifi_clave || n.wifi_clave }; armados++;
    }
    db.prepare(`UPDATE ${s.cx ? 'cliente_conexiones' : 'clientes'} SET wifi_nombre = ?, wifi_clave = ? WHERE id = ?`).run(w.wifi_nombre, w.wifi_clave, s.cx || s.id);
  }
  return { armados, deOnu, quietos };
}
app.post('/configuracion/wifi-rellenar', permiso('config.gestionar'), (req, res) => {
  const r = rellenarWifi();
  registrar('WiFi armado a los clientes que no tenían', { usuario_id: req.usuario.id, detalle: `${r.armados} nuevos, ${r.deOnu} tomados de su ONU, ${r.quietos} sin tocar` });
  flash(req, 'ok', `Listo: ${r.armados} con WiFi nuevo` + (r.deOnu ? `, ${r.deOnu} con el WiFi que ya tiene su ONU` : '') + (r.quietos ? `. ${r.quietos} no se tocaron: su ONU está en el sistema pero no deja leer la clave` : '') + '.');
  res.redirect('/configuracion#wifi');
});
app.get('/clientes/nuevo', permiso('clientes.crear'), async (req, res) => {
  const q = req.query, pre = {};
  if (q.router) pre.router_id = Number(q.router) || null;
  if (q.ip && /^[\d.]+$/.test(q.ip)) pre.ip = q.ip;
  if (q.mac && /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(q.mac)) pre.mac = q.mac.toUpperCase();
  if (['antena', 'router', 'onu'].includes(q.equipo)) pre.equipo_tipo = q.equipo;
  if (q.nombre_equipo) pre.equipo_nombre = String(q.nombre_equipo).slice(0, 80);
  if (q.nombre) pre.nombre = String(q.nombre).trim().slice(0, 80);
  // Desde un usuario PPPoE que ya existe en el router: se copian usuario, contraseña, plan (por el perfil) e IP fija.
  if (q.secreto && pre.router_id) {
    const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(pre.router_id);
    if (r && routerOk(req, r.id) && !r.simulacion) {
      try {
        const s = (await conTimeout(mk.usuariosPppoe(r, { conClave: true, usuario: String(q.secreto) }), 10000)).find((x) => x.usuario === String(q.secreto));
        if (s) {
          Object.assign(pre, { conexion: 'pppoe', pppoe_usuario: s.usuario, pppoe_password: s.clave, pppoe_existente: s.usuario });
          if (s.ipFija) pre.ip = s.ipFija;
          const pl = planPorPerfil(s.perfil); if (pl) pre.plan_id = pl.id;
          if (!pre.nombre && s.comentario) pre.nombre = s.comentario.slice(0, 80);
          const o = s.conectado ? onuDeMac(onusDeRouter(r.id).filter((x) => !x.cliente_id), s.mac) : null;
          if (o) Object.assign(pre, { onu_id: o.id, onu_txt: `PON ${o.pon} / ONU ${o.onu} · ${o.mac}${o.rx != null && o.estado === 'en_linea' ? ' · ' + o.rx + ' dBm' : ''}`, equipo_tipo: 'onu', mac: o.mac, equipo_nombre: `ONU PON ${o.pon}/${o.onu}` });
        }
      } catch { /* se llena a mano */ }
    }
  }
  if (q.instalacion) { const x = require('./instalaciones').prellenado(q.instalacion); if (x) { for (const [k, v] of Object.entries(x)) if (v != null && pre[k] == null) pre[k] = v; pre.instalacion = Number(q.instalacion); } }
  if (!pre.pppoe_password && config().pppoe_clave_defecto) pre.pppoe_password = config().pppoe_clave_defecto; // clave de siempre
  res.render('cliente_form', { c: pre, ...opcionesForm(), error: null });
});
// ONU elegida en el formulario del cliente: se vincula si sigue sin cliente
function vincularOnu(onuId, clienteId, usuarioId) {
  const u = db.prepare('SELECT * FROM onus WHERE id = ?').get(onuId);
  if (!u || (u.cliente_id && u.cliente_id !== clienteId)) return false;
  db.prepare('UPDATE onus SET cliente_id = ? WHERE id = ?').run(clienteId, u.id);
  registrar('ONU vinculada', { usuario_id: usuarioId, cliente_id: clienteId, detalle: `${u.nombre || u.mac} (PON ${u.pon} / ONU ${u.onu})` });
  return true;
}
const planPorPerfil = (perfil) => perfil ? db.prepare("SELECT * FROM planes WHERE activo = 1 AND tipo != 'cola_simple' AND perfil_pppoe = ? ORDER BY id LIMIT 1").get(perfil) : null;

function leerCliente(b) {
  return {
    nombre: String(b.nombre || '').trim(),
    cedula: (b.cedula || '').trim() || null,
    telefono: (b.telefono || '').trim() || null,
    telefono2: (b.telefono2 || '').trim() || null,
    email: (b.email || '').trim().toLowerCase() || null,
    referencia: (b.referencia || '').trim() || null,
    sector: String(b.sector || '').trim().replace(/\s+/g, ' ') || null,
    equipo_tipo: ['antena', 'router', 'onu'].includes(b.equipo_tipo) ? b.equipo_tipo : null,
    equipo_nombre: String(b.equipo_nombre || '').trim().slice(0, 80) || null,
    gratis: b.gratis ? 1 : 0,
    direccion: (b.direccion || '').trim() || null,
    zona_id: b.zona_id ? Number(b.zona_id) : null,
    metodo_id: b.metodo_id ? Number(b.metodo_id) : null,
    plan_id: b.plan_id ? Number(b.plan_id) : null,
    router_id: b.router_id ? Number(b.router_id) : null,
    pppoe_usuario: (b.pppoe_usuario || '').trim() || null,
    pppoe_password: (b.pppoe_password || '').trim() || (b.pppoe_usuario ? config().pppoe_clave_defecto || null : null),
    wifi_nombre: String(b.wifi_nombre || '').trim().slice(0, 32) || null,
    wifi_clave: String(b.wifi_clave || '').trim().slice(0, 63) || null,
    vendedor_id: Number(b.vendedor_id) || null, instalador_id: Number(b.instalador_id) || null,
    ip: (b.ip || '').trim() || null,
    pagado_hasta: (b.pagado_hasta || '').trim() || null,
    notas: (b.notas || '').trim() || null,
    conexion: b.conexion === 'cola' ? 'cola' : b.conexion === 'pppoe' ? 'pppoe' : null,
    mac: (() => { const h = String(b.mac || '').replace(/[^0-9a-f]/gi, '').toUpperCase(); return h ? (h.length === 12 ? h.match(/../g).join(':') : '!' + String(b.mac).trim()) : null; })(),
    amarre: b.amarre === 'router' || b.amarre == null ? 'router' : b.amarre === 'ninguno' ? 'ninguno' : mk.amarreLimpio(b.amarre),
    ...coords(b),
  };
}
// Coordenadas del formulario (lat/lng); vacías = sin ubicación.
function coords(b) {
  const lat = Number(b.lat), lng = Number(b.lng);
  return b.lat !== '' && b.lat != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)
    ? { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 } : { lat: null, lng: null };
}
// La forma de conexión la manda el router; en routers "mixto" se elige por cliente.
function ajustarConexion(d) {
  const r = d.router_id ? db.prepare('SELECT servicio, amarre FROM routers WHERE id = ?').get(d.router_id) : null;
  if (r && r.servicio !== 'mixto') d.conexion = r.servicio;
  if (!d.conexion) d.conexion = d.pppoe_usuario ? 'pppoe' : 'cola';
  if (d.conexion === 'cola') { d.pppoe_usuario = null; d.pppoe_password = null; }
  return r;
}

// IP del cliente: válida, no repetida, y obligatoria en planes de cola simple.
function validarIp(d, id, antes = null, { usuarioExistente = null } = {}) {
  const r = ajustarConexion(d);
  if (d.email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(d.email)) return `"${d.email}" no parece un correo válido`;
  if (!d.plan_id) return d.gratis ? 'Elige un plan: el cliente gratis no paga, pero el plan le da la velocidad' : 'Elige el plan del cliente (si no paga, marca "Cliente gratis")';
  const pl = db.prepare('SELECT nombre, tipo FROM planes WHERE id = ?').get(d.plan_id);
  const cambiaServicio = !antes || antes.plan_id != d.plan_id || antes.router_id != d.router_id || (antes.conexion || '') !== (d.conexion || '');
  if (pl && d.router_id && cambiaServicio && (pl.tipo === 'cola_simple') !== (d.conexion === 'cola'))
    return `El plan "${pl.nombre}" es de ${pl.tipo === 'cola_simple' ? 'cola simple' : 'PPPoE'} y este cliente va por ${d.conexion === 'cola' ? 'IP fija con cola simple' : 'PPPoE'}: elige un plan de ese tipo`;
  // Usuarios viejos (por ejemplo traídos de WispHub) se respetan si no se cambian.
  const cambio = !antes || antes.pppoe_usuario !== d.pppoe_usuario;
  const yaEnRouter = usuarioExistente && d.pppoe_usuario === usuarioExistente && /^[\w.@-]{1,64}$/.test(d.pppoe_usuario);
  if (cambio && !yaEnRouter && d.pppoe_usuario && !/^[a-z0-9]{2,32}$/.test(d.pppoe_usuario)) return 'El usuario PPPoE solo puede tener letras minúsculas y números, sin espacios, guiones ni puntos (ej.: jperez)';
  if (d.ip && !ips.esIp(d.ip)) return `"${d.ip}" no es una IP válida`;
  if (d.ip) {
    const otro = cxs.quienUsa('ip', d.ip, { clienteId: id || 0 });
    if (otro) return `La IP ${d.ip} ya la tiene ${otro}`;
  }
  if (d.conexion === 'cola' && !d.ip) return 'Este cliente va por IP fija (cola simple): ponle la IP';
  if (d.conexion === 'pppoe' && d.router_id && !d.pppoe_usuario) return 'Este cliente va por PPPoE: ponle usuario y contraseña';
  if (d.mac && d.mac.startsWith('!')) return `"${d.mac.slice(1)}" no es una MAC válida (ej.: 24:5A:4C:0F:F1:0F)`;
  d.amarre = 'router'; // el amarre lo manda el router
  const amarre = d.conexion === 'cola' && r ? r.amarre || 'ninguno' : 'ninguno';
  if (amarre !== 'ninguno' && !d.mac) return `El router amarra los equipos (${mk.amarreTexto ? mk.amarreTexto(amarre) : amarre}): pon la MAC del equipo del cliente`;
  if (d.mac) {
    const otro = cxs.quienUsa('mac', d.mac, { clienteId: id || 0 });
    if (otro) return `La MAC ${d.mac} ya la tiene ${otro}`;
  }
  if (d.pppoe_usuario) { const otro = db.prepare("SELECT x.numero, c.codigo FROM cliente_conexiones x JOIN clientes c ON c.id = x.cliente_id WHERE x.pppoe_usuario = ? AND x.estado != 'retirado'").get(d.pppoe_usuario); if (otro) return `El usuario PPPoE ${d.pppoe_usuario} ya lo usa la conexión ${otro.codigo}-${otro.numero}`; }
  return null;
}
function avisoRango(d) {
  if (!d.ip || !d.router_id) return '';
  const r = db.prepare('SELECT nombre, rango_ip FROM routers WHERE id = ?').get(d.router_id);
  return r && r.rango_ip && !ips.contiene(r.rango_ip, d.ip) ? `. Ojo: la IP ${d.ip} no está en el rango de ${r.nombre} (${r.rango_ip})` : '';
}

// Un cliente de fibra no se guarda sin su ONU (si hay OLT en el sistema). La ONU sale en la OLT apenas se conecta
// a la fibra, aunque todavía no tenga el PPPoE puesto: se conecta, se elige aquí, se guarda y luego se le pone el PPPoE.
function faltaOnu(d, clienteId, onuElegida) {
  if (d.equipo_tipo !== 'onu' || onuElegida) return null;
  if (!db.prepare('SELECT 1 FROM olts LIMIT 1').get()) return null;
  if (clienteId && db.prepare("SELECT 1 FROM onus WHERE cliente_id = ? AND estado != 'eliminada'").get(clienteId)) return null;
  return 'Falta su ONU: conéctala a la fibra (sale en la OLT aunque todavía no tenga el PPPoE puesto), toca "Buscar la ONU en la OLT", elígela y guarda. Después le pones el PPPoE a la ONU.';
}
app.post('/clientes', permiso('clientes.crear'), async (req, res) => {
  const d = leerCliente(req.body);
  if (!d.nombre) return res.render('cliente_form', { c: d, ...opcionesForm(), error: 'El nombre es obligatorio' });
  const usuarioExistente = String(req.body.pppoe_existente || '') || null;
  const onuElegida = Number(req.body.onu_id) || null;
  const errIp = validarIp(d, null, null, { usuarioExistente }) || (req.zonas && !req.zonas.includes(d.zona_id) ? 'Elige una de tus zonas' : null);
  if (errIp) return res.render('cliente_form', { c: { ...d, pppoe_existente: usuarioExistente }, ...opcionesForm(), error: errIp });
  const errOnu = faltaOnu(d, null, onuElegida);
  if (errOnu) return res.render('cliente_form', { c: { ...d, pppoe_existente: usuarioExistente }, ...opcionesForm(), error: errOnu });
  if (!d.router_id && d.zona_id) d.router_id = (db.prepare('SELECT router_id FROM zonas WHERE id = ?').get(d.zona_id) || {}).router_id || null;
  const sig = (db.prepare('SELECT MAX(id) m FROM clientes').get().m || 0) + 1;
  d.codigo = `C${String(sig).padStart(4, '0')}`;
  const clavePortal = (req.body.clave_portal || '').trim(); let pinNuevo = null;
  if (clavePortal) d.portal_password_hash = bcrypt.hashSync(clavePortal, 10); else { const x = po.hashPin(); pinNuevo = x.pin; d.portal_password_hash = x.hash; } // sin clave escrita: PIN de 6 números
  if (config().wifi_auto === '1') { const w = wifiNuevo(d.nombre); d.wifi_nombre = d.wifi_nombre || w.wifi_nombre; d.wifi_clave = d.wifi_clave || w.wifi_clave; } // su WiFi desde el principio
  try {
    const info = db.prepare(`INSERT INTO clientes (codigo, nombre, cedula, telefono, telefono2, email, referencia, sector, gratis, equipo_tipo, equipo_nombre, direccion, zona_id, zona, metodo_id, plan_id, router_id,
      pppoe_usuario, pppoe_password, ip, pagado_hasta, notas, portal_password_hash, conexion, mac, amarre, lat, lng, wifi_nombre, wifi_clave, vendedor_id, instalador_id)
      VALUES (@codigo, @nombre, @cedula, @telefono, @telefono2, @email, @referencia, @sector, @gratis, @equipo_tipo, @equipo_nombre, @direccion, @zona_id, (SELECT nombre FROM zonas WHERE id = @zona_id), @metodo_id, @plan_id, @router_id,
      @pppoe_usuario, @pppoe_password, @ip, @pagado_hasta, @notas, @portal_password_hash, @conexion, @mac, @amarre, @lat, @lng, @wifi_nombre, @wifi_clave, @vendedor_id, @instalador_id)`).run(d);
    const id = info.lastInsertRowid;
    if (pinNuevo) db.prepare('UPDATE clientes SET portal_pin = ? WHERE id = ?').run(pinNuevo, id);
    registrar('Cliente creado', { cliente_id: id, usuario_id: req.usuario.id });
    if (onuElegida) vincularOnu(onuElegida, Number(id), req.usuario.id);
    guardarEstacionCliente(req, Number(id));
    let extra = '';
    if (req.body.crear_en_router && d.router_id && (d.pppoe_usuario || d.ip)) {
      try { const sr = await sv.sincronizarCliente(id, req.usuario.id); extra = sr ? ` y creado en el MikroTik (${sr.pasos.join(' · ')})` : '. No se creó en el MikroTik: ponle un plan'; }
      catch (e) { extra = `. Ojo: no se pudo crear en el MikroTik (${e.message})`; }
    }
    const insId = Number(req.body.instalacion) || null;
    if (insId) { try { require('./instalaciones').vincular(insId, Number(id), req.usuario.id); } catch (e) { extra += `. Ojo: no se pudo poner en la instalación (${e.message})`; } }
    flash(req, 'ok', `Cliente ${d.codigo} creado${extra}. Clave del portal: ${clavePortal}${avisoRango(d)}`);
    res.redirect(insId ? `/instalaciones/${insId}#cerrar` : `/clientes/${id}`);
  } catch (e) {
    const msg = /UNIQUE.*pppoe/.test(e.message) ? 'Ese usuario PPPoE ya está asignado a otro cliente' : e.message;
    res.render('cliente_form', { c: d, ...opcionesForm(), error: msg });
  }
});

// ---------- Conexiones adicionales del cliente ----------
function formConexion(res, cl, cx, error) {
  const o = opcionesForm();
  res.render('conexion_form', { titulo: cx.id ? `Conexión ${cl.codigo}-${cx.numero}` : `Nueva conexión · ${cl.codigo}`, cl, cx, error, planes: o.planes, routers: o.routers, sectores: o.sectores });
}
app.get('/clientes/:id/conexiones/nueva', permiso('clientes.editar_servicio'), (req, res) => {
  const cl = db.prepare('SELECT * FROM clientes WHERE id = ?').get(req.params.id);
  if (!cl) return res.status(404).render('403', { mensaje: 'Cliente no encontrado' });
  formConexion(res, cl, { router_id: cl.router_id, amarre: 'router', sector: cl.sector }, null);
});
app.post('/clientes/:id/conexiones', permiso('clientes.editar_servicio'), async (req, res) => {
  const cl = db.prepare('SELECT * FROM clientes WHERE id = ?').get(req.params.id);
  if (!cl) return res.status(404).render('403', { mensaje: 'Cliente no encontrado' });
  const usuarioExistente = String(req.body.pppoe_existente || '') || null;
  const d = cxs.leer(req.body), err = cxs.validar(d, 0, { usuarioExistente }) || (d.router_id && !routerOk(req, d.router_id) ? 'No tienes acceso a ese router' : null);
  if (err) return formConexion(res, cl, { ...d, pppoe_existente: usuarioExistente }, err);
  try {
    const id = cxs.crear(cl.id, d), cx = db.prepare('SELECT * FROM cliente_conexiones WHERE id = ?').get(id);
    registrar('Conexión agregada', { cliente_id: cl.id, usuario_id: req.usuario.id, detalle: `${cl.codigo}-${cx.numero} ${cx.nombre}` });
    if (Number(req.body.onu_id)) vincularOnu(Number(req.body.onu_id), cl.id, req.usuario.id);
    let extra = '';
    if (req.body.crear_en_router) {
      try { const r = await cxs.sincronizar(id, req.usuario.id); extra = r ? ` y creada en el MikroTik (${r.pasos.join(' · ')})` : ''; }
      catch (e) { extra = `. Ojo: no se pudo crear en el MikroTik (${e.message})`; }
      if (cl.estado === 'suspendido') { try { await cxs.suspender(id, req.usuario.id, 'el cliente está suspendido'); extra += '. Quedó suspendida porque el cliente está suspendido'; } catch (e) { /* nada */ } }
    }
    flash(req, 'ok', `Conexión ${cl.codigo}-${cx.numero} (${cx.nombre}) agregada${extra}`);
    res.redirect(`/clientes/${cl.id}#conexiones`);
  } catch (e) { formConexion(res, cl, d, e.message); }
});
app.get('/conexiones/:id/editar', permiso('clientes.editar_servicio'), (req, res) => {
  const cx = db.prepare('SELECT * FROM cliente_conexiones WHERE id = ?').get(req.params.id);
  if (!cx) return res.status(404).render('403', { mensaje: 'Conexión no encontrada' });
  formConexion(res, db.prepare('SELECT * FROM clientes WHERE id = ?').get(cx.cliente_id), cx, null);
});
app.post('/conexiones/:id', permiso('clientes.editar_servicio'), async (req, res) => {
  const antes = db.prepare('SELECT * FROM cliente_conexiones WHERE id = ?').get(req.params.id);
  if (!antes) return res.status(404).render('403', { mensaje: 'Conexión no encontrada' });
  const cl = db.prepare('SELECT * FROM clientes WHERE id = ?').get(antes.cliente_id);
  const usuarioExistente = String(req.body.pppoe_existente || '') || (antes.pppoe_usuario || null);
  const d = cxs.leer(req.body), err = cxs.validar(d, antes.id, { usuarioExistente });
  if (err) return formConexion(res, cl, { ...d, id: antes.id, numero: antes.numero }, err);
  cxs.actualizar(antes.id, d);
  if (Number(req.body.onu_id)) vincularOnu(Number(req.body.onu_id), cl.id, req.usuario.id);
  let extra = '';
  if (req.body.crear_en_router && antes.estado !== 'retirado') {
    try { const r = await cxs.sincronizar(antes.id, req.usuario.id); extra = r ? ` y actualizada en el MikroTik (${r.pasos.join(' · ')})` : ''; }
    catch (e) { extra = `. Ojo: no se pudo actualizar en el MikroTik (${e.message})`; }
  }
  registrar('Conexión editada', { cliente_id: cl.id, usuario_id: req.usuario.id, detalle: `${cl.codigo}-${antes.numero} ${d.nombre}` });
  flash(req, 'ok', `Conexión ${cl.codigo}-${antes.numero} guardada${extra}`);
  res.redirect(`/clientes/${cl.id}#conexiones`);
});
for (const [accion, perm, fn, txt] of [['suspender', 'clientes.suspender', 'suspender', 'suspendida'], ['activar', 'clientes.activar', 'activar', 'activada'], ['retirar', 'clientes.retirar', 'retirar', 'retirada'], ['sincronizar', 'clientes.editar_servicio', 'sincronizar', 'sincronizada con el MikroTik']]) {
  app.post(`/conexiones/:id/${accion}`, permiso(perm), async (req, res) => {
    const cx = db.prepare('SELECT * FROM cliente_conexiones WHERE id = ?').get(req.params.id);
    if (!cx) return res.status(404).render('403', { mensaje: 'Conexión no encontrada' });
    try {
      const r = await cxs[fn](cx.id, req.usuario.id, 'manual');
      flash(req, 'ok', `Conexión ${cx.nombre} ${txt}${r && r.pasos && r.pasos.length ? ': ' + r.pasos.join(' · ') : ''}`);
    } catch (e) { flash(req, 'error', `No se pudo: ${e.message}`); }
    res.redirect(`/clientes/${cx.cliente_id}#conexiones`);
  });
}

app.get('/clientes/:id', permiso('clientes.ver'), async (req, res) => {
  const c = db.prepare(`SELECT c.*, p.nombre plan, ${PRECIO()} precio, p.bajada, p.subida, p.perfil_pppoe, r.nombre router, z.nombre zona_nombre
    FROM clientes c LEFT JOIN planes p ON p.id = c.plan_id LEFT JOIN routers r ON r.id = c.router_id LEFT JOIN zonas z ON z.id = c.zona_id
    WHERE c.id = ?`).get(req.params.id);
  if (!c) return res.status(404).render('403', { mensaje: 'Cliente no encontrado' });
  const pagos = tiene(req, 'pagos.ver') ? db.prepare(`SELECT pg.*, u.nombre cobrador FROM pagos pg LEFT JOIN usuarios u ON u.id = pg.usuario_id
    WHERE pg.cliente_id = ? ORDER BY pg.fecha DESC LIMIT 50`).all(c.id) : [];
  const historial = db.prepare(`SELECT h.*, u.nombre quien FROM historial h LEFT JOIN usuarios u ON u.id = h.usuario_id
    WHERE h.cliente_id = ? ORDER BY h.id DESC LIMIT 30`).all(c.id);
  let enRouter = null, errorRouter = null;
  const router = c.router_id ? db.prepare('SELECT * FROM routers WHERE id = ?').get(c.router_id) : null;
  if (router && (c.pppoe_usuario || c.ip) && (tiene(req, 'clientes.activar') || tiene(req, 'routers.ver'))) {
    try { enRouter = await conTimeout(mk.estadoEnRouter(router, c), 5000); } catch (e) { errorRouter = e.message; }
  }
  let consumo = null;
  if (tiene(req, 'trafico.ver')) {
    const t = tr.ahora();
    const hoyIni = tr.inicioDia(t);
    const d = new Date(); const mesIni = Math.floor(new Date(d.getFullYear(), d.getMonth(), 1).getTime() / 1000);
    consumo = {
      hoy: tr.totales(`c:${c.id}`, hoyIni),
      mes: tr.totales(`c:${c.id}`, mesIni),
      dia: tr.totales(`c:${c.id}`, t - 86400),
      sesiones: tr.sesiones(c.id, 15),
      caidas: tr.caidas(c.id, 7),
      plan_bps: velocidad(c.bajada),
    };
  }
  const metodo = fac.metodoDe(c);
  const facturas = tiene(req, 'facturas.ver') || tiene(req, 'pagos.ver')
    ? db.prepare('SELECT * FROM facturas WHERE cliente_id = ? ORDER BY periodo DESC, id DESC LIMIT 24').all(c.id) : [];
  const prueba = pl.pruebaActiva(c.id), pruebaProg = pl.pruebaProgramada(c.id);
  const antenas = tiene(req, 'antenas.ver') ? db.prepare('SELECT * FROM antenas WHERE cliente_id = ?').all(c.id).map((a) => ({ ...a, d: a.ultima ? JSON.parse(a.ultima) : null, cal: ant.calificar(a.ultima ? JSON.parse(a.ultima).senal : null) })) : [];
  const tipoActual = (c.plan_id && db.prepare('SELECT tipo FROM planes WHERE id = ?').get(c.plan_id) || {}).tipo || 'pppoe';
  const planesPrueba = ordenPlanes(db.prepare('SELECT * FROM planes WHERE activo = 1 AND id != ? AND tipo = ?').all(c.plan_id || 0, tipoActual));
  // Se sugiere el plan que le sigue al suyo (el primero más rápido)
  const planActual = c.plan_id ? db.prepare('SELECT * FROM planes WHERE id = ?').get(c.plan_id) : null;
  const planSugerido = planActual ? planesPrueba.find((p) => velocidad(p.bajada) > velocidad(planActual.bajada) || (velocidad(p.bajada) === velocidad(planActual.bajada) && velocidad(p.subida) > velocidad(planActual.subida))) || null : null;
  // descuento fijo (cada mes, hasta quitarlo) para mostrar cuánto paga de verdad
  const descFijo = -(db.prepare("SELECT COALESCE(SUM(monto), 0) t FROM cargos WHERE cliente_id = ? AND activo = 1 AND tipo = 'mensual' AND monto < 0").get(c.id).t || 0);
  const estCliente = tiene(req, 'antenas.ver') ? db.prepare(`SELECT e.*, a.nombre antena FROM estaciones e JOIN antenas a ON a.id = e.antena_id WHERE e.cliente_id = ?`).all(c.id)
    .map((e) => ({ ...e, historial: ant.historialConexiones({ mac: e.mac }, 12), caidas: ant.caidas24h(e.mac) })) : [];
  const onus = tiene(req, 'olt.ver') ? db.prepare('SELECT u.*, o.nombre olt FROM onus u JOIN olts o ON o.id = u.olt_id WHERE u.cliente_id = ? AND u.estado != \'eliminada\'').all(c.id)
    .map((u) => ({ ...u, hist: olt.historial(u.id, 24) })) : [];
  // A qué servicio (y usuario PPPoE) es cada ONU: lo marcado a mano, o lo que se deduce de su ONU remota
  try {
    const servs = [{ id: 0, nombre: cxs.deCliente(c.id).length ? 'Servicio principal' : 'Su servicio', pppoe: c.pppoe_usuario }, ...cxs.deCliente(c.id).map((x) => ({ id: x.id, nombre: x.nombre || 'Conexión ' + x.numero, pppoe: x.pppoe_usuario }))];
    const deduc = onuServicioDeducido(c.id, onus);
    for (const u of onus) {
      const sid = u.conexion_id != null ? u.conexion_id : deduc[u.id];
      u.servicio = sid != null ? servs.find((x) => x.id === sid) || null : null;
      u.servicioAuto = u.conexion_id == null && sid != null;
    }
    res.locals.serviciosOnu = servs;
  } catch (e) { console.error('Servicio de la ONU:', e.message); }
  // ONU sin cliente, para vincular desde la ficha
  const onusLibres = tiene(req, 'olt.gestionar') ? db.prepare(`SELECT u.id, u.pon, u.onu, u.mac, u.nombre, u.rx, u.estado, u.distancia, o.nombre olt FROM onus u JOIN olts o ON o.id = u.olt_id
    WHERE u.cliente_id IS NULL AND u.estado NOT IN ('no_registrada', 'eliminada') ORDER BY o.nombre, u.pon, u.onu`).all() : [];
  const conexiones = cxs.deCliente(c.id).map((x) => { const p = x.plan_id && db.prepare('SELECT * FROM planes WHERE id = ?').get(x.plan_id); return { ...x, precio: x.gratis || !p ? 0 : precioPlan(p, c.zona_id) }; });
  // Estado de cada conexión adicional en su router (en paralelo, sin demorar la ficha)
  if (tiene(req, 'clientes.activar') || tiene(req, 'routers.ver')) {
    await Promise.all(conexiones.map(async (x) => {
      if (!x.router_id || (!x.ip && !x.pppoe_usuario)) return;
      const { router: rx, como } = cxs.datos(x.id);
      if (rx.simulacion) { x.enRouter = { simulacion: true }; return; }
      try { x.enRouter = await conTimeout(mk.estadoEnRouter(rx, como), 5000); } catch (e) { x.errorRouter = e.message; }
    }));
  }
  // Consumo de cada servicio (principal y conexiones) para cambiar de una a otra en la gráfica
  const consumoServicios = consumo ? [{ id: 0, nombre: 'Principal', detalle: [c.plan, c.conexion === 'cola' || !c.pppoe_usuario ? c.ip : c.pppoe_usuario].filter(Boolean).join(' · '), hoy: consumo.hoy, mes: consumo.mes, dia: consumo.dia, plan_bps: consumo.plan_bps },
    ...conexiones.map((x) => {
      const t = tr.ahora(), d = new Date(), mesIni = Math.floor(new Date(d.getFullYear(), d.getMonth(), 1).getTime() / 1000);
      return { id: x.id, nombre: x.nombre, detalle: [x.codigo, x.plan, x.conexion === 'cola' ? x.ip : x.pppoe_usuario].filter(Boolean).join(' · '),
        hoy: tr.totales(`x:${x.id}`, tr.inicioDia(t)), mes: tr.totales(`x:${x.id}`, mesIni), dia: tr.totales(`x:${x.id}`, t - 86400), plan_bps: velocidad(x.bajada) };
    })] : [];
  const cargos = db.prepare('SELECT * FROM cargos WHERE cliente_id = ? AND activo = 1 ORDER BY id').all(c.id);
  // Orden de secciones propio por tipo de servicio: los de fibra (PPPoE) no tienen las mismas secciones que los de cola simple
  {
    const ppp = c.conexion ? c.conexion === 'pppoe' : !!c.pppoe_usuario, tipoServ = ppp && router && (router.red === 'antena' || (router.red === 'mixta' && c.equipo_tipo === 'antena')) ? 'pppoe_antena' : ppp ? 'pppoe' : 'cola';
    const claveO = `orden:/clientes/:id:${tipoServ}`;
    const f = db.prepare('SELECT valor FROM usuario_prefs WHERE usuario_id = ? AND clave = ?').get(req.usuario.id, claveO)
      || db.prepare('SELECT valor FROM usuario_prefs WHERE usuario_id = ? AND clave = ?').get(req.usuario.id, 'orden:/clientes/:id');
    res.locals.ordenPagina = { clave: claveO, datos: f ? JSON.parse(f.valor) : null, nombre: tipoServ === 'pppoe' ? 'todas las fichas de clientes de fibra (PPPoE)' : tipoServ === 'pppoe_antena' ? 'todas las fichas de clientes PPPoE por antena' : 'todas las fichas de clientes de cola simple (antena o router por cable)' };
  }
  // Cliente mayorista: otra empresa a la que este cliente le da servicio (solo el estado de su servidor)
  res.locals.empresaMayorista = !empresaActual() && req.usuario.sistema ? (() => { const e = empresas().find((x) => x.cliente_id === c.id); return e ? { ...e, routers: routersDeEmpresa(e.id) } : null; })() : null;
  // Su ONU por TR-069 (si ya se reporta a AuraNet)
  // Con conexiones adicionales (otra casa) se elige de cuál servicio se ve la ONU
  const srv = conexiones.find((x) => x.id === Number(req.query.srv)) || null;
  const eqRemoto = tiene(req, 'olt.ver') ? acs.equipoDeCliente((empresaActual() || {}).id || null, c.id, srv && srv.id) : null;
  const cs = srv ? { ...c, conexion_id: srv.id, codigo: srv.codigo, pppoe_usuario: srv.pppoe_usuario, pppoe_password: srv.pppoe_password, wifi_nombre: srv.wifi_nombre, wifi_clave: srv.wifi_clave, conexion: srv.conexion } : c;
  const remoto = eqRemoto ? { e: eqRemoto, r: acs.resumen(eqRemoto), pend: acs.pendienteWifi(eqRemoto), tareas: acs.tareas(eqRemoto.id, 5), deseado: (() => { try { return JSON.parse(eqRemoto.wifi_deseado || '{}'); } catch { return {}; } })() } : null;
  const archivosOnu = tiene(req, 'clientes.editar_servicio') ? plantillas.lista() : [];
  c.vencidas = fac.vencidas(c.id).length;
  res.render('cliente', { waListo: require('./whatsapp').listo() && (res.locals.puede('facturas.ver') || res.locals.puede('pagos.registrar')), descFijo, pruebaProg,  wifiHoy: (() => { try { return wifiNuevo(c.nombre).wifi_nombre; } catch { return ''; } })(), finSolicitudes: fac.solicitudesDe(c.id), finTabla: fac.tablaRecargos(), remoto, archivosOnu, srv, cs, consumoServicios, cargos, conexiones, c, pagos, historial, router, enRouter, errorRouter, consumo, metodo, facturas, deuda: fac.deuda(c.id), promesa: cob.promesaActiva(c.id), reconexion: fac.reconexionPendiente(c.id), prueba, planesPrueba, planActual, planSugerido, antenas, estCliente, antLan: ant.leerLan, onus, TK: tk,
    contactos: db.prepare(`SELECT k.*, r.codigo ref_codigo, r.estado ref_estado, rk.id rec_id, rk.relacion rec_relacion, rk.puede_reportar rec_reportar, rk.puede_estado rec_estado, rk.puede_consultar rec_consultar
      FROM contactos_cliente k LEFT JOIN clientes r ON r.id = k.cliente_ref LEFT JOIN contactos_cliente rk ON rk.cliente_id = k.cliente_ref AND rk.cliente_ref = k.cliente_id
      WHERE k.cliente_id = ? ORDER BY k.nombre`).all(c.id),
    esContactoDe: db.prepare(`SELECT k.id kid, k.relacion, k.puede_reportar, k.puede_estado, k.puede_consultar, t.id, t.codigo, t.nombre, t.estado,
      (SELECT id FROM contactos_cliente WHERE cliente_id = k.cliente_ref AND cliente_ref = k.cliente_id) vuelta
      FROM contactos_cliente k JOIN clientes t ON t.id = k.cliente_id WHERE k.cliente_ref = ? AND t.estado != 'retirado' ORDER BY t.nombre`).all(c.id),
    ticketsCli: tiene(req, 'tickets.ver') || tiene(req, 'tickets.atender') || tiene(req, 'tickets.crear') ? db.prepare('SELECT * FROM tickets WHERE cliente_id = ? ORDER BY creado DESC LIMIT 10').all(c.id) : null, calOnu: olt.calificar, onusLibres,
    metodoPropio: !!c.metodo_id, hoy: sv.hoy() });
});

// ---------- familiares y personas autorizadas ----------
const telLimpio = (t) => String(t || '').replace(/[^\d+]/g, '');
function permisosTexto(k) {
  const l = [k.puede_reportar && 'reportar averías', k.puede_estado && 'ver el estado del servicio', k.puede_consultar && 'ver facturas y pagos'].filter(Boolean);
  return l.length ? l.slice(0, -1).join(', ') + (l.length > 1 ? ' y ' : '') + l[l.length - 1] : 'nada (sin permisos)';
}
function guardarContacto(clienteId, b, usuarioId, id = null) {
  const d = { nombre: String(b.c_nombre || '').trim(), relacion: String(b.c_relacion || '').trim() || null, telefono: String(b.c_telefono || '').trim() || null,
    puede_reportar: b.c_reportar ? 1 : 0, puede_estado: b.c_estado ? 1 : 0, puede_consultar: b.c_consultar ? 1 : 0, notas: String(b.c_notas || '').trim() || null, cliente_ref: Number(b.c_ref) || null };
  if (d.cliente_ref) {
    const ref = db.prepare("SELECT id, nombre, telefono FROM clientes WHERE id = ? AND estado != 'retirado'").get(d.cliente_ref);
    if (!ref) d.cliente_ref = null;
    else if (ref.id === Number(clienteId)) throw new Error('Un cliente no puede ser familiar de sí mismo');
    else {
      if (!d.nombre) d.nombre = ref.nombre;
      if (!d.telefono) d.telefono = ref.telefono || null;
      const ya = db.prepare('SELECT id FROM contactos_cliente WHERE cliente_id = ? AND cliente_ref = ? AND id != ?').get(clienteId, ref.id, id || 0);
      if (ya) throw new Error(`${ref.nombre} ya está en los familiares y autorizados de este cliente`);
    }
  }
  if (!d.nombre) throw new Error('Pon el nombre del contacto');
  if (d.telefono && telLimpio(d.telefono).length < 7) throw new Error('Ese teléfono parece incompleto');
  if (id) db.prepare('UPDATE contactos_cliente SET nombre=@nombre, relacion=@relacion, telefono=@telefono, puede_reportar=@puede_reportar, puede_estado=@puede_estado, puede_consultar=@puede_consultar, notas=@notas, cliente_ref=@cliente_ref WHERE id=@id AND cliente_id=@cliente_id')
    .run({ ...d, id, cliente_id: clienteId });
  else id = Number(db.prepare('INSERT INTO contactos_cliente (cliente_id, nombre, relacion, telefono, puede_reportar, puede_estado, puede_consultar, notas, creado_por, cliente_ref) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(clienteId, d.nombre, d.relacion, d.telefono, d.puede_reportar, d.puede_estado, d.puede_consultar, d.notas, usuarioId, d.cliente_ref).lastInsertRowid);
  // ¿El titular también queda autorizado en la cuenta del familiar? (se pregunta en el formulario)
  if (d.cliente_ref && b.c_rec_form) {
    const tit = db.prepare('SELECT id, nombre, telefono FROM clientes WHERE id = ?').get(clienteId);
    const ya = db.prepare('SELECT * FROM contactos_cliente WHERE cliente_id = ? AND cliente_ref = ?').get(d.cliente_ref, clienteId);
    const r = { relacion: String(b.c_rec_relacion || '').trim() || null, puede_reportar: b.c_rec_reportar ? 1 : 0, puede_estado: b.c_rec_estado ? 1 : 0, puede_consultar: b.c_rec_consultar ? 1 : 0 };
    if (b.c_reciproco) {
      if (ya) db.prepare('UPDATE contactos_cliente SET relacion=?, puede_reportar=?, puede_estado=?, puede_consultar=? WHERE id=?').run(r.relacion, r.puede_reportar, r.puede_estado, r.puede_consultar, ya.id);
      else db.prepare('INSERT INTO contactos_cliente (cliente_id, nombre, relacion, telefono, puede_reportar, puede_estado, puede_consultar, creado_por, cliente_ref) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(d.cliente_ref, tit.nombre, r.relacion, tit.telefono || null, r.puede_reportar, r.puede_estado, r.puede_consultar, usuarioId, clienteId);
      if (!ya || ya.relacion !== r.relacion || ya.puede_reportar !== r.puede_reportar || ya.puede_estado !== r.puede_estado || ya.puede_consultar !== r.puede_consultar)
        registrar(ya ? 'Contacto autorizado editado' : 'Contacto autorizado agregado', { cliente_id: d.cliente_ref, usuario_id: usuarioId,
          detalle: `${tit.nombre}${r.relacion ? ' (' + r.relacion + ')' : ''} · también es cliente · autorizado desde su propia ficha` });
    } else if (ya) {
      db.prepare('UPDATE tickets SET contacto_id = NULL WHERE contacto_id = ?').run(ya.id);
      db.prepare('DELETE FROM contactos_cliente WHERE id = ?').run(ya.id);
      registrar('Contacto autorizado quitado', { cliente_id: d.cliente_ref, usuario_id: usuarioId, detalle: `${tit.nombre} ya no está autorizado en esta cuenta` });
    }
  }
  const permisosTxt = permisosTexto(d);
  registrar(b.cid || b.editar ? 'Contacto autorizado editado' : 'Contacto autorizado agregado', { cliente_id: clienteId, usuario_id: usuarioId,
    detalle: `${d.nombre}${d.relacion ? ' (' + d.relacion + ')' : ''}${d.telefono ? ' · ' + d.telefono : ''}${d.cliente_ref ? ' · también es cliente' : ''} · puede ${permisosTxt}` });
  return id;
}
app.get('/contactos/buscar-cliente', permiso('clientes.editar', 'tickets.crear'), (req, res) => {
  const q = String(req.query.q || '').trim(), yo = Number(req.query.de) || 0;
  if (q.length < 2) return res.json([]);
  res.json(listaClientes(q, 'todos', req).filter((c) => c.id !== yo && c.estado !== 'retirado').slice(0, 8)
    .map((c) => ({ id: c.id, codigo: c.codigo, nombre: c.nombre, telefono: c.telefono || '', direccion: [c.direccion, c.sector].filter(Boolean).join(', '), estado: c.estado })));
});
app.post('/clientes/:id/contactos', permiso('clientes.editar', 'tickets.crear'), (req, res) => {
  const id = Number(req.params.id);
  try { guardarContacto(id, req.body, req.usuario.id, Number(req.body.cid) || null); flash(req, 'ok', 'Contacto guardado'); } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/clientes/${id}#contactos`);
});
app.post('/clientes/:id/autorizado-en/:kid', permiso('clientes.editar'), (req, res) => {
  const yo = Number(req.params.id), b = req.body;
  const k = db.prepare('SELECT k.*, t.nombre titular FROM contactos_cliente k JOIN clientes t ON t.id = k.cliente_id WHERE k.id = ? AND k.cliente_ref = ?').get(req.params.kid, yo);
  if (!k) { flash(req, 'error', 'Esa autorización ya no existe'); return res.redirect(`/clientes/${yo}#contactos`); }
  if (b.quitar) {
    db.prepare('UPDATE tickets SET contacto_id = NULL WHERE contacto_id = ?').run(k.id);
    db.prepare('DELETE FROM contactos_cliente WHERE id = ?').run(k.id);
    registrar('Contacto autorizado quitado', { cliente_id: k.cliente_id, usuario_id: req.usuario.id, detalle: `${k.nombre}${k.relacion ? ' (' + k.relacion + ')' : ''} · quitado desde su propia ficha` });
    flash(req, 'ok', `${k.nombre} ya no está autorizado en la cuenta de ${k.titular}`);
  } else {
    const d = { relacion: String(b.relacion || '').trim() || null, puede_reportar: b.reportar ? 1 : 0, puede_estado: b.estado ? 1 : 0, puede_consultar: b.consultar ? 1 : 0 };
    db.prepare('UPDATE contactos_cliente SET relacion=?, puede_reportar=?, puede_estado=?, puede_consultar=? WHERE id=?').run(d.relacion, d.puede_reportar, d.puede_estado, d.puede_consultar, k.id);
    registrar('Contacto autorizado editado', { cliente_id: k.cliente_id, usuario_id: req.usuario.id,
      detalle: `${k.nombre}${d.relacion ? ' (' + d.relacion + ')' : ''} · editado desde su propia ficha · puede ${permisosTexto(d)}` });
    flash(req, 'ok', 'Autorización guardada');
  }
  res.redirect(`/clientes/${yo}#contactos`);
});
app.post('/clientes/:id/contactos/:cid/quitar', permiso('clientes.editar'), (req, res) => {
  const id = Number(req.params.id);
  const k = db.prepare('SELECT * FROM contactos_cliente WHERE id = ? AND cliente_id = ?').get(req.params.cid, id);
  if (k) {
    db.prepare('UPDATE tickets SET contacto_id = NULL WHERE contacto_id = ?').run(k.id);
    db.prepare('DELETE FROM contactos_cliente WHERE id = ?').run(k.id);
    registrar('Contacto autorizado quitado', { cliente_id: id, usuario_id: req.usuario.id, detalle: `${k.nombre}${k.relacion ? ' (' + k.relacion + ')' : ''}` });
    flash(req, 'ok', `${k.nombre} ya no es contacto autorizado`);
  }
  res.redirect(`/clientes/${id}#contactos`);
});

app.get('/clientes/:id/editar', permiso('clientes.editar', 'clientes.editar_servicio'), (req, res) => {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(req.params.id);
  if (!c) return res.redirect('/clientes');
  res.render('cliente_form', { c, ...opcionesForm(), error: null });
});

app.post('/clientes/:id', permiso('clientes.editar', 'clientes.editar_servicio'), async (req, res) => {
  const id = Number(req.params.id);
  const d = leerCliente(req.body);
  const antes = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
  if (!antes) return res.redirect('/clientes');
  // Cada parte del cliente solo la cambia quien tiene su permiso; lo que no vino en el formulario se conserva.
  const PERSONALES = ['nombre', 'cedula', 'telefono', 'telefono2', 'email', 'referencia', 'sector', 'direccion'];
  const SERVICIO = ['equipo_tipo', 'equipo_nombre', 'gratis', 'zona_id', 'metodo_id', 'plan_id', 'router_id', 'pppoe_usuario', 'pppoe_password', 'ip', 'pagado_hasta', 'notas', 'conexion', 'mac', 'amarre', 'lat', 'lng', 'wifi_nombre', 'wifi_clave', 'vendedor_id', 'instalador_id'];
  for (const k of PERSONALES) if (!tiene(req, 'clientes.editar') || !(k in req.body)) d[k] = antes[k];
  for (const k of SERVICIO) if (!tiene(req, 'clientes.editar_servicio') || (!(k in req.body) && !(['gratis', 'equipo_tipo', 'equipo_nombre'].includes(k) && 'plan_id' in req.body))) d[k] = antes[k];
  if (!tiene(req, 'clientes.editar_servicio')) { delete req.body.crear_en_router; delete req.body.estacion_campo; }
  // Quien no puede ver la clave PPPoE tampoco la borra al guardar.
  if (!tiene(req, 'clientes.ver_pppoe') && !d.pppoe_password) d.pppoe_password = antes.pppoe_password;
  if (!tiene(req, 'clientes.ver_pppoe') && !d.wifi_clave) d.wifi_clave = antes.wifi_clave;
  if (!d.nombre) return res.render('cliente_form', { c: { ...d, id }, ...opcionesForm(), error: 'El nombre es obligatorio' });
  const errIp = validarIp(d, id, antes) || (req.zonas && !req.zonas.includes(d.zona_id) ? 'Elige una de tus zonas' : null)
    || (tiene(req, 'clientes.editar_servicio') && 'plan_id' in req.body ? faltaOnu(d, id, Number(req.body.onu_id) || null) : null);
  if (errIp) return res.render('cliente_form', { c: { ...d, id }, ...opcionesForm(), error: errIp });
  try {
    db.prepare(`UPDATE clientes SET nombre=@nombre, cedula=@cedula, telefono=@telefono, telefono2=@telefono2, email=@email, referencia=@referencia, sector=@sector, gratis=@gratis, equipo_tipo=@equipo_tipo, equipo_nombre=@equipo_nombre, direccion=@direccion,
      zona_id=@zona_id, zona=(SELECT nombre FROM zonas WHERE id = @zona_id), metodo_id=@metodo_id,
      plan_id=@plan_id, router_id=@router_id, pppoe_usuario=@pppoe_usuario, pppoe_password=@pppoe_password, ip=@ip,
      pagado_hasta=COALESCE(@pagado_hasta, pagado_hasta), notas=@notas, conexion=@conexion, mac=@mac, amarre=@amarre, lat=@lat, lng=@lng, wifi_nombre=@wifi_nombre, wifi_clave=@wifi_clave, vendedor_id=@vendedor_id, instalador_id=@instalador_id WHERE id=@id`).run({ ...d, id });
  } catch (e) {
    const msg = /UNIQUE.*pppoe/.test(e.message) ? 'Ese usuario PPPoE ya está asignado a otro cliente' : e.message;
    return res.render('cliente_form', { c: { ...d, id }, ...opcionesForm(), error: msg });
  }
  registrar('Cliente editado', { cliente_id: id, usuario_id: req.usuario.id });
  if (Number(req.body.onu_id) && tiene(req, 'olt.gestionar')) vincularOnu(Number(req.body.onu_id), Number(id), req.usuario.id);
  guardarEstacionCliente(req, id);
  // Pasó de antena a fibra: la antena vieja ya no es suya (si no, sigue saliendo en su ficha y avisando que está caída)
  if (d.equipo_tipo === 'onu' && antes.equipo_tipo !== 'onu') {
    const viejas = db.prepare('SELECT id, nombre, mac FROM estaciones WHERE cliente_id = ?').all(id);
    if (viejas.length) {
      db.prepare('UPDATE estaciones SET cliente_id = NULL WHERE cliente_id = ?').run(id);
      registrar('Equipo de antena desvinculado', { usuario_id: req.usuario.id, cliente_id: id, detalle: `Pasó a fibra: ${viejas.map((e) => e.nombre || e.mac).join(', ')}` });
    }
  }
  let extra = '';
  if (req.body.crear_en_router) {
    try { const sr = await sv.sincronizarCliente(id, req.usuario.id); extra = sr ? ` y sincronizado con el MikroTik (${sr.pasos.join(' · ')})` : '. No se tocó el MikroTik: falta plan, IP o router'; }
    catch (e) { extra = `. Ojo: no se pudo sincronizar con el MikroTik (${e.message})`; }
  }
  flash(req, 'ok', `Cliente guardado${extra}${avisoRango(d)}`);
  res.redirect(`/clientes/${id}`);
});

async function accionServicio(req, res, fn, okTxt) {
  try {
    const r = await conTimeout(fn(Number(req.params.id), req.usuario.id), 15000);
    flash(req, 'ok', `${okTxt}${r.simulado ? ' (modo simulación, no se tocó el router)' : ''}: ${r.pasos.join(' · ')}`);
  } catch (e) {
    flash(req, 'error', `No se pudo completar: ${e.message}`);
  }
  volver(req, res, `/clientes/${req.params.id}`);
}
app.post('/clientes/:id/sincronizar', permiso('clientes.editar_servicio'), async (req, res) => {
  try {
    const r = await sv.sincronizarCliente(Number(req.params.id), req.usuario.id);
    flash(req, 'ok', r ? `Sincronizado con el MikroTik: ${r.pasos.join(' · ')}` : 'No hay nada que sincronizar: le falta router, plan o IP/usuario');
  } catch (e) { flash(req, 'error', `No se pudo sincronizar: ${e.message}`); }
  res.redirect(`/clientes/${req.params.id}`);
});
app.post('/clientes/:id/activar', permiso('clientes.activar'), (req, res) => accionServicio(req, res, sv.activarCliente, 'Servicio activado'));
app.post('/clientes/:id/suspender', permiso('clientes.suspender'), (req, res) => accionServicio(req, res, sv.suspenderCliente, 'Servicio suspendido'));

app.post('/clientes/:id/retirar', permiso('clientes.retirar'), async (req, res) => {
  const id = Number(req.params.id);
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
  if (c && c.estado === 'activo') {
    try { await conTimeout(sv.suspenderCliente(id, req.usuario.id, 'Retiro'), 15000); } catch (e) { /* se retira igual */ }
  }
  db.prepare("UPDATE clientes SET estado = 'retirado' WHERE id = ?").run(id);
  registrar('Cliente retirado', { cliente_id: id, usuario_id: req.usuario.id });
  flash(req, 'ok', 'Cliente retirado');
  res.redirect('/clientes');
});

app.get('/pagos/reportados', permiso('pagos.registrar'), (req, res) => {
  const v = ['pendiente', 'confirmado', 'rechazado', 'todos'].includes(req.query.v) ? req.query.v : 'pendiente';
  res.render('pagos_reportados', { titulo: 'Pagos reportados', v, lista: po.reportados(v), pendientes: po.reportados('pendiente').length });
});
app.get('/pagos/reportados/:id/foto', permiso('pagos.registrar'), (req, res) => { const f = po.fotoDe(req.params.id); if (!f || !fs.existsSync(f)) return res.status(404).end(); res.sendFile(f); });
app.post('/pagos/reportados/:id/confirmar', permiso('pagos.registrar'), async (req, res) => {
  try { const r = await po.confirmar(req.params.id, req.body, req.usuario.id); flash(req, r.reconexion && r.reconexion.error ? 'error' : 'ok', 'Pago confirmado y registrado.' + (r.deuda && r.deuda.n ? ' Todavía debe ' + res.locals.dinero(r.deuda.t) + '.' : ' Quedó al día.') + (r.reconexion ? (r.reconexion.error ? ' No se pudo reconectar: ' + r.reconexion.error : ' Servicio reconectado.') : '')); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect('/pagos/reportados');
});
app.post('/pagos/reportados/:id/rechazar', permiso('pagos.registrar'), (req, res) => {
  try { po.rechazar(req.params.id, req.body.motivo, req.usuario.id); flash(req, 'ok', 'Pago rechazado.'); } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/pagos/reportados');
});
const urlPortal = (req) => (req.get('x-forwarded-proto') || req.protocol) + '://' + req.get('host') + '/portal';
// Abre WhatsApp con el acceso al portal listo para enviar (si no tiene PIN, se le crea)
app.post('/clientes/:id/acceso-wa', permiso('clientes.editar'), (req, res) => {
  const id = Number(req.params.id);
  let c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
  if (!c) return res.redirect('/clientes');
  if (!c.portal_pin) { po.nuevoPin(id); c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id); registrar('PIN del portal creado', { cliente_id: id, usuario_id: req.usuario.id }); }
  const tel = String(c.telefono || '').replace(/\D/g, ''), wa = tel ? (tel.length === 10 ? '1' + tel : tel) : '';
  const txt = encodeURIComponent(po.mensajeAcceso(c, config(), urlPortal(req)));
  res.redirect(wa ? `https://wa.me/${wa}?text=${txt}` : `https://wa.me/?text=${txt}`);
});
app.post('/clientes/:id/pin-nuevo', permiso('clientes.editar'), (req, res) => {
  const pin = po.nuevoPin(req.params.id);
  registrar('PIN del portal cambiado', { cliente_id: Number(req.params.id), usuario_id: req.usuario.id });
  flash(req, 'ok', `PIN nuevo del portal: ${pin}`);
  volver(req, res, `/clientes/${req.params.id}`);
});
function guardarCorreo(b) {
  const up = db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)');
  up.run('correo_activo', b.correo_activo ? '1' : '0'); up.run('correo_usuario', String(b.correo_usuario || '').trim().slice(0, 120)); up.run('correo_nombre', String(b.correo_nombre || '').trim().slice(0, 60));
  if (String(b.correo_clave || '').trim()) up.run('correo_clave', String(b.correo_clave).replace(/\s+/g, '').slice(0, 40)); // vacío = no se cambia
  for (const k of ['correo_factura', 'correo_recibo', 'correo_recordatorio', 'correo_vencida', 'correo_corte', 'correo_personal', 'correo_pdf']) up.run(k, b[k] ? '1' : '0');
  up.run('correo_dias', String(Math.max(1, Math.min(15, Number(b.correo_dias) || 3))));
}
app.post('/configuracion/correo-prueba', permiso('config.gestionar'), async (req, res) => {
  if ('correo_usuario' in req.body) guardarCorreo(req.body); // guarda lo escrito antes de probar
  const para = (req.usuario.email || config().correo_usuario || '').trim();
  try { await correo.probar(para); flash(req, 'ok', `Correo de prueba enviado a ${para}. Revisa la bandeja (y la de spam).`); }
  catch (e) { flash(req, 'error', 'No se pudo enviar: ' + e.message + (/535|534|auth|credentials/i.test(e.message) ? '. Revisa el Gmail y que la contraseña sea una "contraseña de aplicación" (no la normal).' : '')); }
  res.redirect('/configuracion#correo');
});
app.get('/correos/plantillas', permiso('config.gestionar'), (req, res) => {
  const k = correo.PLANTILLAS[req.query.p] ? req.query.p : 'factura';
  res.render('correo_plantillas', { titulo: 'Plantillas de correo', k, lista: Object.keys(correo.PLANTILLAS).map((x) => ({ k: x, ...correo.tpl(x) })), t: correo.tpl(k), vista: correo.vistaPrevia(k) });
});
app.post('/correos/plantillas/:k/vista', permiso('config.gestionar'), express.json(), (req, res) => { try { res.json(correo.vistaPrevia(req.params.k, req.body)); } catch (e) { res.json({ error: e.message }); } });
app.post('/correos/plantillas/:k', permiso('config.gestionar'), (req, res) => {
  try {
    if (req.body.restaurar) { correo.restaurarPlantilla(req.params.k); flash(req, 'ok', 'Plantilla restaurada a la original.'); }
    else { correo.guardarPlantilla(req.params.k, req.body); flash(req, 'ok', 'Plantilla guardada.'); }
    registrar('Plantilla de correo cambiada', { usuario_id: req.usuario.id, detalle: req.params.k });
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/correos/plantillas?p=' + encodeURIComponent(req.params.k));
});
app.post('/clientes/:id/acceso-correo', permiso('clientes.editar'), (req, res) => {
  const id = Number(req.params.id);
  try {
    let c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
    if (!c.portal_pin) { po.nuevoPin(id); c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id); }
    correo.acceso(c, urlPortal(req));
    registrar('Acceso al portal enviado por correo', { cliente_id: id, usuario_id: req.usuario.id, detalle: c.email });
    flash(req, 'ok', `Acceso enviado a ${c.email}.`);
  } catch (e) { flash(req, 'error', e.message); }
  volver(req, res, `/clientes/${id}`);
});
// ---------- WhatsApp con IA ----------
// Webhook de Meta, uno por empresa: /whatsapp/webhook/0 (principal) o /whatsapp/webhook/<id de la empresa>
const empDeWebhook = (req) => { const n = Number(req.params.emp) || null; if (n && !empresas().some((e) => e.id === n)) throw new Error('Empresa no encontrada'); return n; };
// Webhook único de la app de Meta de AuraNet (coexistencia): cada cambio va a la empresa dueña de ese número
const verifWa = (req) => { const q = req.query, h = q.hub || {}; return (k) => q['hub.' + k] ?? h[k]; };
app.get('/whatsapp/webhook', (req, res) => {
  const v = verifWa(req);
  if (v('mode') === 'subscribe' && v('verify_token') === conEmpresa(null, () => wa.appMeta().verify)) return res.type('text').send(String(v('challenge') || ''));
  res.sendStatus(403);
});
app.post('/whatsapp/webhook', express.raw({ type: '*/*', limit: '3mb' }), (req, res) => {
  const a = conEmpresa(null, () => wa.appMeta());
  if (!wa.firmaValida(req.body, req.get('x-hub-signature-256'), a.secreto)) return res.sendStatus(401);
  let body; try { body = JSON.parse(Buffer.from(req.body || '').toString('utf8') || '{}'); } catch { return res.sendStatus(400); }
  res.sendStatus(200);
  const dueno = new Map(); // phone_number_id → empresa
  for (const id of [null, ...empresas().map((e) => e.id)]) { const pid = conEmpresa(id, () => config().wa_phone_id); if (pid) dueno.set(String(pid), id); }
  for (const e of body.entry || []) for (const ch of e.changes || []) {
    const pid = String(((ch.value || {}).metadata || {}).phone_number_id || '');
    if (!dueno.has(pid)) continue;
    const emp = dueno.get(pid);
    conEmpresa(emp, () => wa.recibir({ entry: [{ id: e.id, changes: [ch] }] })).catch((err) => console.error('WhatsApp webhook:', err.message));
  }
});
app.post('/whatsapp/meta/conectar', permiso('config.gestionar'), express.json(), async (req, res) => {
  try { const r = await wa.conectarCoexistencia(req.body); registrar('WhatsApp Business conectado (coexistencia)', { usuario_id: req.usuario.id, detalle: r.numero || r.phoneId }); res.json({ ok: true, ...r }); }
  catch (e) { res.json({ error: e.message }); }
});
app.post('/whatsapp/meta/app', permiso('config.gestionar'), (req, res) => {
  if (empresaActual()) return res.status(403).render('403');
  const up = dbPrincipal.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)'), b = req.body;
  up.run('saas_meta_app_id', String(b.app_id || '').trim().slice(0, 40)); up.run('saas_meta_config_id', String(b.config_id || '').trim().slice(0, 40));
  if (String(b.app_secret || '').trim()) up.run('saas_meta_app_secret', String(b.app_secret).trim().slice(0, 80));
  registrar('App de Meta del sistema configurada', { usuario_id: req.usuario.id });
  flash(req, 'ok', 'Datos de la app de Meta guardados.'); res.redirect('/whatsapp/configuracion#app-meta');
});
app.get('/whatsapp/webhook/:emp', (req, res) => {
  let emp; try { emp = empDeWebhook(req); } catch { return res.sendStatus(404); }
  conEmpresa(emp, () => {
    const q = req.query, h = q.hub || {}, v = (k) => q['hub.' + k] ?? h[k]; // según cómo se lean los parámetros
    if (v('mode') === 'subscribe' && v('verify_token') === wa.tokenVerificacion()) return res.type('text').send(String(v('challenge') || ''));
    res.sendStatus(403);
  });
});
app.post('/whatsapp/webhook/:emp', express.raw({ type: '*/*', limit: '3mb' }), (req, res) => {
  let emp; try { emp = empDeWebhook(req); } catch { return res.sendStatus(404); }
  conEmpresa(emp, () => {
    if (!wa.firmaValida(req.body, req.get('x-hub-signature-256'))) return res.sendStatus(401);
    let body; try { body = JSON.parse(Buffer.from(req.body || '').toString('utf8') || '{}'); } catch { return res.sendStatus(400); }
    res.sendStatus(200); // Meta quiere la respuesta rápido; se procesa después
    if (!wa.listo()) return;
    conEmpresa(emp, () => wa.recibir(body)).catch((e) => console.error('WhatsApp webhook:', e.message));
  });
});
app.get('/whatsapp', permiso('whatsapp.atender'), (req, res) => res.render('whatsapp', { usuariosEquipo: db.prepare('SELECT id, nombre, usuario FROM usuarios WHERE activo = 1 ORDER BY nombre').all(), titulo: 'WhatsApp', listo: wa.listo() && (wa.modo() !== 'qr' || waQr.estadoDe((empresaActual() || {}).id || 0).estado === 'conectado'), chatInicial: Number(req.query.chat) || null, categoriasGasto: Object.entries(require('./inventario').CATEGORIAS) }));
app.post('/whatsapp/preguntar', permiso('whatsapp.atender'), express.json(), async (req, res) => {
  try { res.json({ texto: await wa.preguntar(req.body.pregunta, req.body.previas, { admin: req.permisos.has('config.gestionar') }) }); }
  catch (e) { res.json({ error: e.message }); }
});
app.get('/whatsapp/chats.json', permiso('whatsapp.atender'), (req, res) => res.json({ chats: wa.chats(req.permisos.has('config.gestionar')), pendientes: wa.pendientes() }));
app.get('/whatsapp/chats/:id.json', permiso('whatsapp.atender'), (req, res) => { const d = wa.abrir(req.params.id, req.permisos.has('config.gestionar')); if (!d) return res.status(404).json({ error: 'No existe' }); res.json(d); });
app.post('/whatsapp/chats/:id/enviar', permiso('whatsapp.atender'), express.json(), async (req, res) => {
  try { await wa.contestar(req.params.id, req.body.texto, req.usuario.id); res.json({ ok: true }); } catch (e) { res.json({ error: e.message }); }
});
app.post('/whatsapp/chats/:id/tomar', permiso('whatsapp.atender'), (req, res) => { wa.tomar(req.params.id, req.usuario.id); res.json({ ok: true }); });
app.post('/whatsapp/chats/:id/ia', permiso('whatsapp.atender'), (req, res) => { wa.devolverIA(req.params.id); res.json({ ok: true }); });
app.post('/whatsapp/mensajes/:id/escuchar', permiso('whatsapp.atender'), async (req, res) => {
  try { res.json({ ok: true, texto: await wa.escucharMensaje(req.params.id) }); } catch (e) { res.json({ error: e.message }); }
});
app.post('/whatsapp/chats/:id/nombre', permiso('whatsapp.atender'), express.json(), (req, res) => {
  const n = String(req.body.nombre || '').trim().slice(0, 80);
  db.prepare('UPDATE wa_chats SET nombre = ? WHERE id = ?').run(n || null, Number(req.params.id)); res.json({ ok: true });
});
app.post('/whatsapp/chats/:id/tipo', permiso('whatsapp.atender'), express.json(), (req, res) => {
  try {
    if (req.body.tipo === 'equipo') { if (!req.body.usuario_id) return res.json({ ok: true, falta: true }); require('./wa_equipo').marcar(req.params.id, req.body.usuario_id); }
    else require('./wa_gastos').marcar(req.params.id, req.body.tipo);
    res.json({ ok: true });
  } catch (e) { res.json({ error: e.message }); }
});
app.post('/whatsapp/gastos/:id/:accion', permiso('inventario.gestionar'), express.json(), (req, res) => {
  const wg = require('./wa_gastos');
  try {
    if (req.params.accion === 'registrar') { const id = wg.registrar(req.params.id, req.body, req.usuario); registrar('Gasto registrado desde WhatsApp', { usuario_id: req.usuario.id, detalle: `RD$ ${req.body.monto} · ${req.body.lugar}` }); return res.json({ ok: true, id }); }
    if (req.params.accion === 'descartar') { wg.descartar(req.params.id); return res.json({ ok: true }); }
    res.status(404).json({ error: 'No existe' });
  } catch (e) { res.json({ error: e.message }); }
});
app.get('/whatsapp/media/:archivo', permiso('whatsapp.atender'), (req, res) => { const f = wa.rutaMedia(req.params.archivo); if (!fs.existsSync(f)) return res.sendStatus(404); res.sendFile(f); });
app.get('/whatsapp/configuracion', permiso('config.gestionar'), (req, res) => {
  const e = empresaActual(), n = db.prepare("SELECT COUNT(*) n FROM clientes WHERE estado != 'retirado'").get().n;
  const base = (req.get('x-forwarded-proto') || req.protocol) + '://' + req.get('host');
  res.render('whatsapp_config', { titulo: 'WhatsApp con IA', modoWa: wa.modo(), qr: waQr.estadoDe(empWa()), appMeta: conEmpresa(null, () => wa.appMeta()), esDueno: !e, webhookGlobal: base + '/whatsapp/webhook', dominio: base, T: wa.TARIFAS, uso: wa.usoMes(), clientes: n, est: [100, 300, 500, 1000, n].map((x) => ({ x, ...wa.estimado(x) })),
    webhook: (req.get('x-forwarded-proto') || req.protocol) + '://' + req.get('host') + '/whatsapp/webhook/' + (e ? e.id : 0), verify: wa.tokenVerificacion(), modelo: wa.MODELO, lecciones: wa.lecciones() });
});
app.get('/whatsapp/notas', permiso('config.gestionar'), (req, res) => res.render('whatsapp_notas', { titulo: 'Notas y negocios', filas: require('./wa_notas').todas() }));
app.post('/whatsapp/notas/:id/:accion', permiso('config.gestionar'), (req, res) => {
  const n = require('./wa_notas');
  try {
    if (req.params.id === 'nueva') { (req.body.tipo === 'saber' ? n.aprender : n.anotar)({ negocio: req.body.negocio, texto: req.body.texto, usuarioId: req.usuario.id }); flash(req, 'ok', 'Guardado.'); }
    else { n.accion(req.params.id, req.params.accion, req.body.texto); }
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/whatsapp/notas' + (req.body.tipo === 'saber' || req.query.s ? '#saber' : ''));
});
app.post('/whatsapp/lecciones/:id/:accion', permiso('config.gestionar'), (req, res) => {
  const acc = req.params.id === 'nueva' ? 'nueva' : req.params.accion;
  try { wa.leccion(req.params.id, acc, req.body.texto); registrar('IA de WhatsApp: lección ' + acc, { usuario_id: req.usuario.id }); flash(req, 'ok', acc === 'aprobar' ? 'Aprobada: la IA ya la usa.' : acc === 'borrar' ? 'Borrada.' : 'Guardado.'); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect('/whatsapp/configuracion#lecciones');
});
const empWa = () => (empresaActual() || {}).id || 0;
app.get('/whatsapp/qr.json', permiso('config.gestionar'), (req, res) => res.json(waQr.estadoDe(empWa())));
app.post('/whatsapp/qr/conectar', permiso('config.gestionar'), async (req, res) => {
  const up = db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)'); up.run('wa_modo', 'qr'); up.run('wa_activo', '1');
  try { res.json(await waQr.conectar(empWa())); } catch (e) { res.json({ estado: 'error', error: e.message }); }
});
app.post('/whatsapp/qr/pausar', permiso('config.gestionar'), async (req, res) => {
  db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('wa_activo', '0')").run();
  await waQr.desconectar(empWa()); registrar('WhatsApp pausado', { usuario_id: req.usuario.id }); res.json(waQr.estadoDe(empWa()));
});
app.post('/whatsapp/qr/contactos', permiso('config.gestionar'), async (req, res) => {
  try { await waQr.actualizarContactos(empWa()); res.json({ ok: true }); } catch (e) { res.json({ error: e.message }); }
});
app.post('/whatsapp/qr/desvincular', permiso('config.gestionar'), async (req, res) => {
  db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('wa_activo', '0')").run();
  await waQr.desconectar(empWa(), { cerrarSesion: true }); registrar('WhatsApp desvinculado', { usuario_id: req.usuario.id }); res.json(waQr.estadoDe(empWa()));
});
app.post('/whatsapp/configuracion', permiso('config.gestionar'), async (req, res) => {
  const b = req.body, up = db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)');
  if (b.wa_modo) up.run('wa_modo', b.wa_modo === 'meta' ? 'meta' : 'qr');
  up.run('wa_activo', b.wa_activo ? '1' : '0'); up.run('wa_ia', b.wa_ia ? '1' : '0');
  if (b.wa_modo === 'meta' || !b.wa_activo) waQr.desconectar(empWa()).catch(() => {}); // al pasar a Meta o apagar, se suelta el QR
  up.run('wa_phone_id', String(b.wa_phone_id || '').trim().slice(0, 40)); up.run('wa_gemini_modelo', String(b.wa_gemini_modelo || '').trim().slice(0, 60));
  up.run('wa_horario', String(b.wa_horario || '').trim().slice(0, 120));
  for (const k of ['wa_hora_inicio', 'wa_hora_fin']) if (/^\d{1,2}:\d{2}$/.test(String(b[k] || ''))) up.run(k, String(b[k])); up.run('wa_domingo', b.wa_domingo ? '1' : '0'); up.run('wa_info', String(b.wa_info || '').trim().slice(0, 1000));
  for (const k of ['wa_token', 'wa_app_secret', 'wa_gemini_clave']) if (String(b[k] || '').trim()) up.run(k, String(b[k]).trim().slice(0, 600)); // vacío = no se cambia
  registrar('WhatsApp con IA configurado', { usuario_id: req.usuario.id, detalle: b.wa_activo ? 'encendido' : 'apagado' });
  if (b.probar) {
    try { const t = await wa.probarIA(); flash(req, 'ok', 'Gemini contestó: ' + t.slice(0, 200)); } catch (e) { flash(req, 'error', 'Gemini no contestó: ' + e.message); }
  } else flash(req, 'ok', 'Guardado.');
  res.redirect('/whatsapp/configuracion');
});
app.post('/configuracion/portal-pines', permiso('config.gestionar'), (req, res) => {
  const n = po.pinsFaltantes();
  registrar('PIN del portal creado a los clientes que no tenían', { usuario_id: req.usuario.id, detalle: `${n} clientes` });
  flash(req, 'ok', `Listo: ${n} cliente${n === 1 ? '' : 's'} con PIN. Envíaselo desde su ficha con "Enviar acceso por WhatsApp".`);
  res.redirect('/configuracion#portal');
});
app.post('/clientes/:id/clave-portal', permiso('clientes.editar'), (req, res) => {
  const nueva = String(req.body.clave || '').trim();
  if (nueva.length < 4) { flash(req, 'error', 'La clave debe tener al menos 4 caracteres'); return volver(req, res); }
  db.prepare('UPDATE clientes SET portal_password_hash = ? WHERE id = ?').run(bcrypt.hashSync(nueva, 10), req.params.id);
  registrar('Clave del portal cambiada', { cliente_id: Number(req.params.id), usuario_id: req.usuario.id });
  flash(req, 'ok', `Nueva clave del portal: ${nueva}`);
  volver(req, res);
});

// ---------- pagos ----------
app.get('/pagos', permiso('pagos.ver'), (req, res) => {
  const desde = req.query.desde || sv.hoy().slice(0, 8) + '01';
  const hasta = req.query.hasta || sv.hoy();
  const q = String(req.query.q || '').trim();
  const pagos = db.prepare(`SELECT pg.*, c.nombre, c.codigo, u.nombre cobrador FROM pagos pg
    JOIN clientes c ON c.id = pg.cliente_id LEFT JOIN usuarios u ON u.id = pg.usuario_id
    WHERE date(pg.fecha) BETWEEN ? AND ? ${zonaSql(req)} ${q ? 'AND (c.nombre LIKE ? OR c.codigo LIKE ?)' : ''}
    ORDER BY pg.fecha DESC LIMIT 1000`).all(desde, hasta, ...(q ? [`%${q}%`, `%${q}%`] : []));
  const total = pagos.filter((p) => !p.anulado).reduce((s, p) => s + p.monto, 0);
  res.render('pagos', { pagos, total, desde, hasta, q });
});

app.get('/pagos/nuevo', permiso('pagos.registrar'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const c = req.query.cliente ? db.prepare(`SELECT c.*, p.nombre plan, ${PRECIO()} precio FROM clientes c
    LEFT JOIN planes p ON p.id = c.plan_id WHERE c.id = ?`).get(req.query.cliente) : null;
  const resultados = !c && q ? listaClientes(q, 'todos', req).slice(0, 20) : [];
  const pendientes = c ? db.prepare("SELECT * FROM facturas WHERE cliente_id = ? AND estado = 'pendiente' ORDER BY vence").all(c.id) : [];
  const repetido = c && req.query.repetido ? db.prepare(`SELECT pg.*, u.nombre cobrador FROM pagos pg LEFT JOIN usuarios u ON u.id = pg.usuario_id
    WHERE pg.id = ? AND pg.cliente_id = ?`).get(Number(req.query.repetido), c.id) : null;
  const hoyPagos = c ? db.prepare(`SELECT pg.*, u.nombre cobrador FROM pagos pg LEFT JOIN usuarios u ON u.id = pg.usuario_id
    WHERE pg.cliente_id = ? AND pg.anulado = 0 AND date(pg.fecha) = date('now', 'localtime') ORDER BY pg.id DESC`).all(c.id) : [];
  const facturaSel = c && req.query.factura ? pendientes.find((x) => x.id === Number(req.query.factura)) || null : null;
  res.render('pago_form', { c, q, resultados, pendientes, repetido, hoyPagos, facturaSel, pre: { monto: req.query.monto || '', metodo: req.query.metodo || '', referencia: req.query.referencia || '', saldoOk: req.query.saldo_ok === '1' } });
});

// Si ya se cobró lo mismo a ese cliente hace poco, se pregunta antes de registrarlo otra vez
// Antes de cobrar: si ya se cobró lo mismo hace poco, o si el cliente no debe nada y tiene saldo a favor, se pregunta primero
// Quien debe más de una factura no puede pagar menos de lo que debe (sí puede pagar de más: queda a favor).
// Si no puede pagarlo todo, se le financia la deuda.
function frenarMenos(req, res, clienteId, monto, ir) {
  const d = fac.deuda(clienteId), m = Number(String(monto || '').replace(/,/g, ''));
  if (d.n <= 1 || !(m < d.t - 0.009)) return false;
  flash(req, 'error', `Este cliente debe ${d.n} facturas (${dinero(d.t)}): no se le puede recibir menos de eso. Puede pagar de más (lo que sobre queda adelantado para su próxima factura). Si no puede pagarlo todo, usa Financiar.`);
  res.redirect(ir);
  return true;
}
const dinero = (n) => `${config().moneda || 'RD$'} ${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
function frenarRepetido(req, res, clienteId, monto) {
  const m = String(monto || '').replace(/,/g, '');
  const ir = (extra) => { res.redirect(`/pagos/nuevo?${new URLSearchParams({ cliente: clienteId, monto: m, metodo: req.body.metodo || '', referencia: req.body.referencia || '', ...(req.body.factura_id ? { factura: req.body.factura_id } : {}), ...extra })}`); return true; };
  if (req.body.confirmar_repetido !== '1') {
    const rep = sv.pagoRepetido(clienteId, m);
    if (rep) return ir({ repetido: rep.id, ...(req.body.confirmar_saldo === '1' ? { saldo_ok: '1' } : {}) });
  }
  if (req.body.confirmar_saldo !== '1') {
    const c = db.prepare('SELECT saldo_favor FROM clientes WHERE id = ?').get(clienteId);
    if (c && c.saldo_favor > 0.009 && !fac.deuda(clienteId).n) return ir({ saldo: '1' });
  }
  return false;
}
app.post('/pagos', permiso('pagos.registrar'), async (req, res) => {
  const { cliente_id, monto } = req.body;
  if (!cliente_id || !(Number(monto) > 0)) { flash(req, 'error', 'Indica el cliente y un monto válido'); return volver(req, res, '/pagos/nuevo'); }
  if (frenarMenos(req, res, Number(cliente_id), monto, `/pagos/nuevo?cliente=${Number(cliente_id)}`)) return;
  if (frenarRepetido(req, res, Number(cliente_id), monto)) return;
  try {
    const r = await sv.registrarPago(Number(cliente_id), req.body, req.usuario.id);
    let txt = 'Pago registrado.';
    if (r.aplicadas.length) txt += ' ' + fac.textoAplicado(r.aplicadas, dinero);
    if (r.saldo) txt += ` Le queda ${dinero(r.saldo)} adelantado para su próxima factura.`;
    txt += r.deuda.n ? ` Todavía debe ${r.deuda.t.toFixed(2)} (${r.deuda.n} factura/s).` : ' Queda al día.';
    if (r.reconexion) txt += r.reconexion.error ? ` No se pudo reconectar: ${r.reconexion.error}` : ' Servicio reconectado.';
    flash(req, r.reconexion && r.reconexion.error ? 'error' : 'ok', txt);
    res.redirect(`/pagos/${r.pago_id}/recibo?nuevo=1`);
  } catch (e) {
    flash(req, 'error', e.message);
    volver(req, res, '/pagos');
  }
});

// Recibo de pago en hoja carta (imprimir o PDF), con el mismo diseño de la factura
app.get('/pagos/:id/hoja', permiso('pagos.ver'), (req, res) => {
  const p = db.prepare(`SELECT pg.*, c.nombre, c.codigo, c.cedula, c.telefono, c.pagado_hasta,
      TRIM(COALESCE(c.direccion,'') || CASE WHEN c.sector IS NOT NULL AND c.sector != '' THEN CASE WHEN c.direccion IS NOT NULL AND c.direccion != '' THEN ', ' ELSE '' END || c.sector ELSE '' END) direccion,
      pl.nombre plan, u.nombre cobrador FROM pagos pg JOIN clientes c ON c.id = pg.cliente_id LEFT JOIN planes pl ON pl.id = c.plan_id
    LEFT JOIN usuarios u ON u.id = pg.usuario_id WHERE pg.id = ?`).get(req.params.id);
  if (!p) return res.redirect('/pagos');
  if (!zonaOk(req, p.cliente_id)) return res.status(403).render('403');
  const aplicadas = db.prepare('SELECT f.id, f.numero, f.descripcion, f.monto total, pf.monto FROM pago_factura pf JOIN facturas f ON f.id = pf.factura_id WHERE pf.pago_id = ?').all(p.id);
  res.render('recibo_hoja', { p, aplicadas, deuda: fac.deuda(p.cliente_id), imprimir: !!req.query.imprimir });
});
app.get('/pagos/:id/recibo', permiso('pagos.ver'), (req, res) => {
  const p = db.prepare(`SELECT pg.*, c.nombre, c.codigo, c.cedula, c.pagado_hasta, pl.nombre plan, u.nombre cobrador FROM pagos pg
    JOIN clientes c ON c.id = pg.cliente_id LEFT JOIN planes pl ON pl.id = c.plan_id
    LEFT JOIN usuarios u ON u.id = pg.usuario_id WHERE pg.id = ?`).get(req.params.id);
  if (!p) return res.redirect('/pagos');
  // completa: este pago terminó de pagar esa factura (lo que había pagado antes + este = el total)
  const aplicadas = db.prepare(`SELECT f.id, f.numero, f.descripcion, pf.monto,
    (SELECT COALESCE(SUM(x.monto), 0) FROM pago_factura x JOIN pagos y ON y.id = x.pago_id WHERE x.factura_id = f.id AND x.pago_id <= pf.pago_id AND COALESCE(y.anulado, 0) = 0) >= f.monto - 0.001 completa
    FROM pago_factura pf JOIN facturas f ON f.id = pf.factura_id WHERE pf.pago_id = ?`).all(p.id);
  const saldo = (db.prepare('SELECT saldo_favor FROM clientes WHERE id = ?').get(p.cliente_id) || {}).saldo_favor || 0;
  res.render('recibo', { textoAplicado: fac.textoAplicado, p, aplicadas, saldo, deuda: fac.deuda(p.cliente_id), nuevo: !!req.query.nuevo && !p.anulado, imprimir: !!req.query.imprimir });
});

// Ticket para impresora térmica (58 u 80 mm): texto de ancho fijo que sirve para imprimir directo por Bluetooth (ESC/POS) o desde el navegador
// Lo que sale en el recibo térmico (se elige en Plantilla de factura)
const TICKET_VER = { rnc: ['RNC de la empresa', 1], telefono: ['Teléfono de la empresa', 1], direccion: ['Dirección de la empresa', 1], fecha: ['Fecha y hora', 1],
  cedula: ['Cédula del cliente', 0], tel_cliente: ['Teléfono del cliente', 0], plan: ['Plan', 1], detalle: ['Qué se pagó (facturas)', 1], metodo: ['Método de pago', 1],
  referencia: ['Referencia', 1], balance: ['Balance pendiente', 1], proximo: ['Próximo pago', 0], cobrador: ['Cobrado por', 1] };
function ajustesTicket(prueba) {
  const cfg = config(); let ver = {}; try { ver = JSON.parse(cfg.ticket_ver || '{}'); } catch { /* nada */ }
  const a = { ancho: cfg.ticket_ancho === '80' ? '80' : '58', titulo: cfg.ticket_titulo || 'RECIBO DE PAGO', encabezado: cfg.ticket_encabezado || '', pie: cfg.ticket_pie || 'Gracias por su pago', logo: cfg.ticket_logo === '1',
    ver: Object.fromEntries(Object.entries(TICKET_VER).map(([k, [, def]]) => [k, k in ver ? !!ver[k] : !!def])) };
  if (prueba) { // vista previa mientras se edita, sin guardar
    if (prueba.ancho) a.ancho = prueba.ancho === '80' ? '80' : '58';
    for (const k of ['titulo', 'encabezado', 'pie']) if (k in prueba) a[k] = String(prueba[k] || '').slice(0, 200);
    if ('logo' in prueba) a.logo = !!prueba.logo;
    if (prueba.ver) for (const k of Object.keys(TICKET_VER)) a.ver[k] = !!prueba.ver[k];
  }
  return a;
}
function ticketDe(pagoId, prueba) {
  const p = db.prepare(`SELECT pg.*, c.nombre, c.codigo, c.cedula, c.telefono, c.pagado_hasta, pl.nombre plan, u.nombre cobrador FROM pagos pg
    JOIN clientes c ON c.id = pg.cliente_id LEFT JOIN planes pl ON pl.id = c.plan_id LEFT JOIN usuarios u ON u.id = pg.usuario_id WHERE pg.id = ?`).get(pagoId);
  if (!p) return null;
  const cfg = config(), T = ajustesTicket(prueba), V = T.ver, ancho = T.ancho === '80' ? 48 : 32;
  const aplicadas = db.prepare('SELECT f.numero, f.descripcion, f.periodo, pf.monto FROM pago_factura pf JOIN facturas f ON f.id = pf.factura_id WHERE pf.pago_id = ?').all(p.id);
  const d = fac.deuda(p.cliente_id), m = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const corta = (t, n) => (String(t).length > n ? String(t).slice(0, n) : String(t));
  const fila = (a, b) => { b = String(b); a = corta(a, Math.max(4, ancho - b.length - 1)); return a + ' '.repeat(Math.max(1, ancho - a.length - b.length)) + b; };
  const partir = (t) => { const out = []; let l = ''; for (const w of String(t).split(/\s+/)) { if ((l + ' ' + w).trim().length > ancho) { if (l) out.push(l); l = w; } else l = (l + ' ' + w).trim(); } if (l) out.push(l); return out; };
  const raya = '-'.repeat(ancho);
  // Cada línea: [texto, estilo] — c: centrado, g: grande, n: negrita
  const L = [];
  L.push([cfg.fac_razon_social || cfg.nombre_empresa || 'Mi empresa', 'cg']);
  if (V.rnc && cfg.fac_rnc) L.push([`RNC ${cfg.fac_rnc}`, 'c']);
  if (V.telefono && cfg.fac_telefono) L.push([`Tel. ${cfg.fac_telefono}`, 'c']);
  if (V.direccion && cfg.fac_direccion) for (const x of partir(cfg.fac_direccion)) L.push([x, 'c']);
  for (const lin of String(T.encabezado || '').split(/\r?\n/).filter((x) => x.trim())) for (const x of partir(lin)) L.push([x, 'c']);
  L.push([raya, '']);
  L.push([`${(T.titulo || 'RECIBO DE PAGO').toUpperCase()} #${p.id}`, 'cn']);
  if (V.fecha) L.push([new Date(p.fecha.replace(' ', 'T')).toLocaleString('es-DO', { dateStyle: 'short', timeStyle: 'short' }), 'c']);
  L.push([raya, '']);
  for (const x of partir(`Cliente: ${p.nombre}`)) L.push([x, '']);
  L.push([fila('Codigo', p.codigo), '']);
  if (V.cedula && p.cedula) L.push([fila('Cedula', p.cedula), '']);
  if (V.tel_cliente && p.telefono) L.push([fila('Tel.', p.telefono), '']);
  if (V.plan && p.plan) L.push([fila('Plan', p.plan), '']);
  L.push([raya, '']);
  if (V.detalle) for (const a of aplicadas) L.push([fila(String(a.descripcion || a.numero).replace(/^Internet /, ''), m(a.monto)), '']);
  const resto = p.monto - aplicadas.reduce((t, a) => t + a.monto, 0);
  if (V.detalle && resto > 0.009 && !p.anulado) L.push([fila('Adelanto prox. factura', m(resto)), '']);
  if (V.metodo) L.push([fila('Metodo', p.metodo), '']);
  if (V.referencia && p.referencia) L.push([fila('Ref.', p.referencia), '']);
  if (V.detalle || V.metodo || (V.referencia && p.referencia)) L.push([raya, '']);
  L.push([fila('TOTAL', 'RD$ ' + m(p.monto)), 'n']);
  L.push([raya, '']);
  if (V.balance) L.push([fila('Balance pendiente', d.n ? 'RD$ ' + m(d.t) : 'Al dia'), '']);
  if (V.proximo && p.pagado_hasta) L.push([fila('Proximo pago', p.pagado_hasta.split('-').reverse().join('/')), '']);
  if (V.cobrador && p.cobrador) L.push([fila('Cobrado por', p.cobrador), '']);
  if (p.anulado) L.push(['*** ANULADO ***', 'cn']);
  L.push(['', '']);
  for (const lin of String(T.pie || '').split(/\r?\n/).filter((x) => x.trim())) for (const x of partir(lin)) L.push([x, 'c']);
  const logo = T.logo && res_marcaLogo();
  return { p, lineas: L, ancho, mm: ancho === 48 ? 80 : 58, logo };
}
// ¿La empresa tiene logo propio? (la principal usa el de AuraNet)
const res_marcaLogo = () => { const e = empresaActual(); return !e || fs.existsSync(emp.archivoLogo(e.id, 'logo')); };
// Cada empresa sube su logo desde su Plantilla de factura (la principal también)
app.post('/facturacion/logo', permiso('facturacion.gestionar'), express.json({ limit: '6mb' }), (req, res) => {
  try { const e = empresaActual(); if (req.body.quitar) emp.quitarLogo(e ? e.id : 0); else emp.guardarLogo(e ? e.id : 0, req.body.imagen, req.body.menu); registrar(req.body.quitar ? 'Logo quitado' : 'Logo cambiado', { usuario_id: req.usuario.id }); res.json({ ok: true }); } catch (er) { res.json({ error: er.message }); }
});
app.get('/pagos/:id/ticket', permiso('pagos.ver'), (req, res) => {
  let prueba = null; if (req.query.vista && req.query.prueba && tiene(req, 'config.gestionar')) { try { prueba = JSON.parse(req.query.prueba); } catch { /* nada */ } }
  const t = ticketDe(Number(req.params.id), prueba);
  if (!t) return res.redirect('/pagos');
  res.render('ticket_termico', { ...t, vista: !!req.query.vista, volver: req.query.volver === 'cobros' ? '/cobros' : req.query.volver === 'oficina' ? '/oficina' : `/pagos/${t.p.id}/recibo` });
});
app.post('/cobros/ticket', permiso('config.gestionar'), (req, res) => {
  const set = db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)');
  set.run('ticket_ancho', req.body.ancho === '80' ? '80' : '58');
  set.run('ticket_pie', String(req.body.pie || '').trim().slice(0, 200));
  if ('titulo' in req.body) {
    set.run('ticket_titulo', String(req.body.titulo || '').trim().slice(0, 30) || 'RECIBO DE PAGO');
    set.run('ticket_encabezado', String(req.body.encabezado || '').trim().slice(0, 200));
    set.run('ticket_logo', req.body.logo ? '1' : '0');
    set.run('ticket_ver', JSON.stringify(Object.fromEntries(Object.keys(TICKET_VER).map((k) => [k, req.body['ver_' + k] ? 1 : 0]))));
  }
  flash(req, 'ok', 'Recibo térmico guardado.'); res.redirect(req.body.volver === 'diseno' ? '/facturacion/diseno#ticket' : '/cobros?v=promesas#ticket');
});
app.post('/pagos/:id/anular', permiso('pagos.anular'), (req, res) => {
  try {
    const p = sv.anularPago(Number(req.params.id), req.usuario.id, req.body.motivo);
    const c = db.prepare('SELECT saldo_favor FROM clientes WHERE id = ?').get(p.cliente_id);
    flash(req, 'ok', `Pago #${p.id} de ${res.locals.dinero(p.monto)} anulado.${c && c.saldo_favor > 0 ? ` Adelanto ahora: ${res.locals.dinero(c.saldo_favor)}.` : ''}`);
  } catch (e) { flash(req, 'error', e.message); }
  volver(req, res, '/pagos');
});
app.post('/pagos/:id/corregir', permiso('pagos.anular'), (req, res) => {
  const p = db.prepare('SELECT * FROM pagos WHERE id = ? AND anulado = 0').get(Number(req.params.id));
  if (!p) { flash(req, 'error', 'Pago no encontrado'); return volver(req, res, '/pagos'); }
  const metodo = ['efectivo', 'transferencia', 'deposito', 'tarjeta'].includes(req.body.metodo) ? req.body.metodo : p.metodo;
  db.prepare('UPDATE pagos SET metodo = ?, referencia = ?, nota = ? WHERE id = ?')
    .run(metodo, String(req.body.referencia || '').trim().slice(0, 80) || null, String(req.body.nota || '').trim().slice(0, 200) || null, p.id);
  registrar('Pago corregido', { cliente_id: p.cliente_id, usuario_id: req.usuario.id, detalle: `Pago #${p.id}: ${p.metodo} → ${metodo}${req.body.referencia ? ` · ref. ${req.body.referencia}` : ''}` });
  flash(req, 'ok', `Pago #${p.id} corregido`);
  volver(req, res, '/pagos');
});

// ---------- cobros en la calle ----------
app.get('/cobros', permiso('cobros.calle'), (req, res) => pantallaCobros(req, res, 'calle'));
// Atención en oficina: lo mismo que Cobros en la calle, pero busca cualquier cliente y no tiene llamar, WhatsApp ni ir
app.get('/oficina', permiso('cobros.oficina'), (req, res) => pantallaCobros(req, res, 'oficina'));
// Reenviar facturas (por correo o WhatsApp) desde las páginas de trabajo
app.get('/oficina/:id/facturas', permiso('facturas.ver', 'pagos.registrar'), (req, res) => {
  const id = Number(req.params.id);
  const c = db.prepare('SELECT c.id, c.nombre, c.codigo, c.email, c.telefono FROM clientes c WHERE c.id = ?' + zonaSql(req)).get(id);
  if (!c) return res.status(404).send('<div class="ayuda">Cliente no encontrado</div>');
  const facturas = db.prepare("SELECT id, numero, descripcion, periodo, monto, pagado, estado, vence FROM facturas WHERE cliente_id = ? AND estado != 'anulada' ORDER BY CASE estado WHEN 'pendiente' THEN 0 ELSE 1 END, emision DESC, id DESC LIMIT 6").all(id);
  const wa = require('./whatsapp');
  const waChat = wa.listo() && !!(wa.chatDeCliente(c) || (wa.modo() === 'qr' && c.telefono));
  res.render('partials/oficina_facturas', { layout: false, c, facturas, correoListo: require('./correo').activo(), waChat, volver: String(req.query.volver || '') });
});
// Mandar la factura en PDF por el chat de WhatsApp de la IA (queda en la conversación)
app.post('/facturas/:id/enviar-wa', permiso('facturas.ver', 'pagos.registrar'), async (req, res) => {
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(Number(req.params.id));
  const ajax = req.xhr || req.get('x-requested-with');
  try {
    if (!f || !zonaOk(req, f.cliente_id)) throw new Error('Factura no encontrada');
    const ch = await require('./whatsapp').enviarFactura(f.id, { usuarioId: req.usuario.id, de: 'humano' });
    const txt = `Factura ${f.numero} enviada por WhatsApp a ${ch.nombre || '+' + ch.telefono}.`;
    if (ajax) return res.json({ ok: true, texto: txt });
    flash(req, 'ok', txt);
  } catch (e) {
    if (ajax) return res.json({ ok: false, texto: e.message });
    flash(req, 'error', e.message);
  }
  volver(req, res, f ? `/clientes/${f.cliente_id}` : '/');
});
app.post('/facturas/:id/reenviar-correo', permiso('facturas.ver', 'pagos.registrar'), (req, res) => {
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(Number(req.params.id));
  try {
    if (!f) throw new Error('Factura no encontrada');
    const para = require('./correo').reenviarFactura(f);
    registrar('Factura reenviada por correo', { usuario_id: req.usuario.id, cliente_id: f.cliente_id, detalle: `${f.numero} → ${para}` });
    if (req.xhr || req.get('x-requested-with')) return res.json({ ok: true, texto: `Factura ${f.numero} enviada a ${para}. Sale en un momento.` });
    flash(req, 'ok', `Factura ${f.numero} enviada a ${para}`);
  } catch (e) {
    if (req.xhr || req.get('x-requested-with')) return res.json({ ok: false, texto: e.message });
    flash(req, 'error', e.message);
  }
  volver(req, res, f ? `/clientes/${f.cliente_id}` : '/');
});
// Probar otro plan desde las páginas de trabajo (el mismo formulario de la ficha)
app.get('/oficina/:id/prueba', permiso('planes.probar'), (req, res) => {
  const id = Number(req.params.id);
  const c = db.prepare('SELECT c.* FROM clientes c WHERE c.id = ?' + zonaSql(req)).get(id);
  if (!c) return res.status(404).send('<div class="ayuda">Cliente no encontrado</div>');
  const tipoActual = (c.plan_id && db.prepare('SELECT tipo FROM planes WHERE id = ?').get(c.plan_id) || {}).tipo || 'pppoe';
  const planesPrueba = ordenPlanes(db.prepare('SELECT * FROM planes WHERE activo = 1 AND id != ? AND tipo = ?').all(c.plan_id || 0, tipoActual));
  const planActual = c.plan_id ? db.prepare('SELECT * FROM planes WHERE id = ?').get(c.plan_id) : null;
  const planSugerido = planActual ? planesPrueba.find((p) => velocidad(p.bajada) > velocidad(planActual.bajada) || (velocidad(p.bajada) === velocidad(planActual.bajada) && velocidad(p.subida) > velocidad(planActual.subida))) || null : null;
  // descuento fijo (cada mes, hasta quitarlo) para mostrar cuánto paga de verdad
  const descFijo = -(db.prepare("SELECT COALESCE(SUM(monto), 0) t FROM cargos WHERE cliente_id = ? AND activo = 1 AND tipo = 'mensual' AND monto < 0").get(c.id).t || 0);
  res.render('partials/oficina_prueba', { layout: false, c, planesPrueba, planActual, planSugerido, descFijo, prueba: pl.pruebaActiva(c.id), pruebaProg: pl.pruebaProgramada(c.id), volver: String(req.query.volver || '') });
});
app.get('/oficina/:id/servicio', permiso('clientes.ver'), (req, res) => {
  const id = Number(req.params.id);
  if (!zonaOk(req, id)) return res.status(403).send('<div class="aviso error"><div>Ese cliente es de una zona que no tienes asignada</div></div>');
  const c = db.prepare(`SELECT c.*, p.nombre plan, p.bajada, p.subida, ${PRECIO()} precio, r.nombre router, r.simulacion router_sim, z.nombre zona
    FROM clientes c LEFT JOIN planes p ON p.id = c.plan_id LEFT JOIN routers r ON r.id = c.router_id LEFT JOIN zonas z ON z.id = c.zona_id WHERE c.id = ?`).get(id);
  if (!c) return res.status(404).send('<div class="vacio">No encontrado</div>');
  let enLinea = null;
  try { enLinea = !!db.prepare(`${tr.sqlConectados()} AND c.id = ?`).get(id); } catch { /* sin datos */ }
  const onus = tiene(req, 'olt.ver') ? db.prepare("SELECT o.*, t.nombre olt FROM onus o JOIN olts t ON t.id = o.olt_id WHERE o.cliente_id = ? AND o.estado != 'eliminada'").all(id) : [];
  const antenas = tiene(req, 'antenas.ver') ? db.prepare('SELECT e.*, a.nombre antena FROM estaciones e JOIN antenas a ON a.id = e.antena_id WHERE e.cliente_id = ?').all(id) : [];
  res.render('partials/oficina_servicio', { antLan: ant.leerLan,  layout: false, c, enLinea, onus, antenas, deuda: fac.deuda(id) });
});
// Trabajo técnico: sus averías, sus instalaciones y buscar cualquier cliente, todo en una página
app.get('/tecnico', permiso('tickets.atender', 'instalaciones.instalar'), (req, res) => {
  const me = req.usuario.id, q = String(req.query.q || '').trim().slice(0, 60);
  const verTk = tiene(req, 'tickets.atender') || tiene(req, 'tickets.ver');
  const averias = !verTk ? [] : db.prepare(`SELECT t.*, c.nombre cliente, c.codigo, c.telefono, c.lat, c.lng, c.direccion, c.sector, z.nombre zona, a.nombre asignado FROM tickets t
    LEFT JOIN clientes c ON c.id = t.cliente_id LEFT JOIN zonas z ON z.id = COALESCE(c.zona_id, t.zona_id) LEFT JOIN usuarios a ON a.id = t.asignado_id
    WHERE t.estado IN ('abierto','en_proceso','en_espera') AND (t.asignado_id = ? OR t.asignado_id IS NULL) ${ticketsSql(req)}
    ORDER BY CASE WHEN t.asignado_id = ? THEN 0 ELSE 1 END, CASE t.prioridad WHEN 'urgente' THEN 0 WHEN 'alta' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.creado LIMIT 100`).all(me, me);
  const instalaciones = tiene(req, 'instalaciones.instalar') || tiene(req, 'instalaciones.ver')
    ? ins.lista({ estado: 'agendada', usuarioId: me, verTodas: true }).filter((i) => i.tecnico_id === me) : [];
  const clientes = q && tiene(req, 'clientes.ver') ? cob.buscarClientes({ q, zonasSql: zonaSql(req) }) : [];
  res.render('tecnico', { titulo: 'Trabajo técnico', q, averias, instalaciones, clientes, T: tk, I: ins, hoy: sv.hoy(), me });
});
function pantallaCobros(req, res, modo) {
  try { cob.vencerPromesas(); } catch { /* nada */ }
  const v = req.query.v === 'promesas' ? 'promesas' : 'deben';
  const f = { q: String(req.query.q || '').trim(), zona: Number(req.query.zona) || null, solo: req.query.solo === '1' }; f.todas = !f.solo;
  const zonas = db.prepare(`SELECT id, nombre FROM zonas ${req.zonas ? `WHERE id IN (${req.zonas.join(',')})` : ''} ORDER BY nombre`).all();
  const base = modo === 'oficina' ? '/oficina' : '/cobros';
  const lista = v !== 'deben' ? [] : modo === 'oficina' && f.q ? cob.buscarClientes({ q: f.q, zonaId: f.zona, zonasSql: zonaSql(req) })
    : tiene(req, 'pagos.registrar') ? cob.porCobrar({ q: f.q, zonaId: f.zona, soloVencidas: !f.todas, zonasSql: zonaSql(req) }) : [];
  const promesas = cob.promesasActivas(zonaSql(req));
  const ultimo = req.session.ultimoPago ? db.prepare('SELECT pg.*, c.nombre, c.telefono FROM pagos pg JOIN clientes c ON c.id = pg.cliente_id WHERE pg.id = ?').get(req.session.ultimoPago) : null;
  if (ultimo) ultimo.facturas = db.prepare('SELECT f.id, f.numero, f.descripcion FROM pago_factura pf JOIN facturas f ON f.id = pf.factura_id WHERE pf.pago_id = ?').all(ultimo.id);
  const preguntar = ultimo && req.session.preguntarImprimir === ultimo.id; delete req.session.preguntarImprimir;
  delete req.session.ultimoPago;
  res.render('cobros', { finTabla: fac.tablaRecargos(), titulo: modo === 'oficina' ? 'Atención en oficina' : 'Cobros en la calle', modo, base, preguntar, v, f, zonas, lista, promesas, ultimo, reglas: cob.reglas(), caja: cob.cajaDe(req.usuario.id), hoy: cob.hoy() });
}
app.post('/cobros/:id/pagar', permiso('pagos.registrar'), async (req, res) => {
  const id = Number(req.params.id);
  try {
    if (!zonaOk(req, id)) throw new Error('Ese cliente no es de tus zonas');
    if (frenarMenos(req, res, id, req.body.monto, (req.body.modo === 'oficina' ? '/oficina' : '/cobros') + '#c' + id)) return;
    if (frenarRepetido(req, res, id, req.body.monto)) return;
    const r = await sv.registrarPago(id, { monto: String(req.body.monto || '').replace(/,/g, ''), metodo: req.body.metodo, referencia: req.body.referencia, nota: req.body.modo === 'oficina' ? 'Cobro en oficina' : 'Cobro en la calle' }, req.usuario.id);
    req.session.ultimoPago = r.pago_id; req.session.preguntarImprimir = r.pago_id;
    let txt = `Cobrado. ${r.deuda.n ? 'Todavía debe ' + res.locals.dinero(r.deuda.t) + '.' : 'Quedó al día.'}`;
    if (r.promesa === 'cumplida') txt += ' Su promesa de pago quedó cumplida.';
    if (r.reconexion) txt += r.reconexion.error ? ` No se pudo reconectar: ${r.reconexion.error}` : ' Servicio reconectado.';
    flash(req, r.reconexion && r.reconexion.error ? 'error' : 'ok', txt);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect((req.get('Referer') || '/cobros').split('#')[0]);
});
app.post('/clientes/:id/reconexion/exonerar', permiso('pagos.anular'), async (req, res) => {
  const id = Number(req.params.id), f = fac.reconexionPendiente(id);
  try {
    if (!f) throw new Error('No tiene una reconexión pendiente');
    fac.anularFactura(f.id);
    registrar('Reconexión exonerada', { cliente_id: id, usuario_id: req.usuario.id, detalle: `${f.numero} · ${f.monto}` });
    let txt = 'Reconexión exonerada.';
    const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
    if (c.estado === 'suspendido' && config().reconectar_al_pagar === '1' && !fac.cumpleCorte(c)) {
      try { await sv.activarCliente(id, req.usuario.id, 'Al día tras exonerar la reconexión'); txt += ' Ya estaba al día: servicio reconectado.'; } catch (e) { txt += ` No se pudo reconectar: ${e.message}`; }
    }
    flash(req, 'ok', txt);
  } catch (e) { flash(req, 'error', e.message); }
  volver(req, res, `/clientes/${id}`);
});
app.post('/clientes/:id/promesa', permiso('pagos.registrar'), async (req, res) => {
  try {
    if (!zonaOk(req, Number(req.params.id))) throw new Error('Ese cliente no es de tus zonas');
    const p = cob.crearPromesa(Number(req.params.id), req.body, req.usuario.id);
    let txt = `Promesa guardada: no se corta hasta el ${fmtFecha(p.hasta)}.`;
    if (p.cliente.estado === 'suspendido') {
      try { await sv.activarCliente(p.cliente.id, req.usuario.id, 'Promesa de pago'); txt += ' Servicio reconectado.'; }
      catch (e) { txt += ` No se pudo reconectar: ${e.message}`; }
    }
    flash(req, 'ok', txt);
  } catch (e) { flash(req, 'error', e.message); }
  volver(req, res, '/cobros');
});
app.post('/promesas/:id/anular', permiso('pagos.registrar'), (req, res) => {
  try { cob.anularPromesa(Number(req.params.id), req.usuario.id); flash(req, 'ok', 'Promesa anulada: vuelve a la regla normal de corte.'); } catch (e) { flash(req, 'error', e.message); }
  volver(req, res, '/cobros?v=promesas');
});
app.post('/cobros/reglas', permiso('config.gestionar'), (req, res) => {
  const set = db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)');
  set.run('promesa_dias_max', String(Math.min(30, Math.max(1, Math.round(Number(req.body.dias) || 7)))));
  set.run('promesa_por_mes', String(Math.min(5, Math.max(1, Math.round(Number(req.body.por_mes) || 1)))));
  flash(req, 'ok', 'Reglas de promesa guardadas.'); res.redirect('/cobros?v=promesas');
});
app.get('/cobros/caja', permiso('pagos.registrar', 'cobros.recibir'), (req, res) => {
  const recibe = tiene(req, 'cobros.recibir');
  res.render('caja', { titulo: 'Cuadre de caja', caja: tiene(req, 'pagos.registrar') ? cob.cajaDe(req.usuario.id) : null, mios: cob.cuadres({ usuarioId: req.usuario.id, limite: 20 }),
    recibe, abiertas: recibe ? cob.cajasAbiertas() : [], todos: recibe ? cob.cuadres({ limite: 80 }) : [] });
});
app.post('/cobros/caja/cerrar', permiso('pagos.registrar'), (req, res) => {
  try {
    const r = cob.cerrarCaja(req.usuario.id, req.body);
    flash(req, r.diferencia ? 'error' : 'ok', `Cuadre entregado: ${r.pagos.length} cobro(s), efectivo a entregar ${res.locals.dinero(r.aEntregar)}, entregaste ${res.locals.dinero(r.contado)}.${r.diferencia ? ` Diferencia: ${res.locals.dinero(r.diferencia)} (${r.diferencia > 0 ? 'sobra' : 'falta'}).` : ' Cuadra exacto.'}`);
    try { const ids = db.prepare("SELECT u.id FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1 AND u.id != ? AND (r.sistema = 1 OR r.permisos LIKE '%cobros.recibir%')").all(req.usuario.id).map((x) => x.id);
      tk.avisar(ids, { titulo: `💵 ${req.usuario.nombre} entregó su cuadre`, texto: `${res.locals.dinero(r.contado)} en efectivo${r.diferencia ? ` · diferencia ${res.locals.dinero(r.diferencia)}` : ''}`, url: '/cobros/caja' }); } catch { /* sin aviso */ }
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/cobros/caja');
});
app.post('/cobros/cuadres/:id/recibir', permiso('cobros.recibir'), (req, res) => {
  try { cob.recibirCuadre(Number(req.params.id), req.usuario.id, req.body.nota); flash(req, 'ok', 'Cuadre recibido.'); } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/cobros/caja');
});

// ---------- sueldos y comisiones ----------
app.get('/nomina', permiso('nomina.gestionar'), (req, res) => {
  const mes = /^\d{4}-\d{2}$/.test(req.query.mes || '') ? req.query.mes : nom.mesActual();
  res.render('nomina', { titulo: 'Sueldos y comisiones', mes, nombreMes: nom.nombreMes, lista: nom.delMes(mes), adelantos: nom.adelantos(null),
    equipo: db.prepare('SELECT id, nombre FROM usuarios WHERE activo = 1 AND espejo_de IS NULL ORDER BY nombre').all() });
});
app.post('/nomina/esquema/:uid', permiso('nomina.gestionar'), (req, res) => {
  nom.guardarEsquema(Number(req.params.uid), req.body); flash(req, 'ok', 'Pago guardado.');
  res.redirect(`/nomina?mes=${encodeURIComponent(req.body.mes || '')}#u${req.params.uid}`);
});
app.post('/nomina/pagar/:uid', permiso('nomina.gestionar'), (req, res) => {
  try { const r = nom.pagar(Number(req.params.uid), String(req.body.mes), req.body, req.usuario.nombre); flash(req, 'ok', `Pagado a ${r.nombre}: ${res.locals.dinero(r.total)}.`); return res.redirect(`/nomina/volante/${r.id}`); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/nomina?mes=${encodeURIComponent(req.body.mes || '')}`);
});
app.post('/nomina/pagos/:id/anular', permiso('nomina.gestionar'), (req, res) => {
  try { const p = nom.anularPago(Number(req.params.id)); flash(req, 'ok', `Pago de ${p.nombre} anulado: vuelve a salir para pagar.`); return res.redirect(`/nomina?mes=${p.mes}`); } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/nomina');
});
app.post('/nomina/adelantos', permiso('nomina.gestionar'), (req, res) => {
  try { const r = nom.nuevoAdelanto(req.body, req.usuario.nombre); flash(req, 'ok', `${req.body.tipo === 'prestamo' ? 'Préstamo' : 'Adelanto'} de ${res.locals.dinero(r.monto)} a ${r.nombre}${r.cuotas > 1 ? ` en ${r.cuotas} cuotas` : ''}. Se descuenta solo de sus pagos.`); } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/nomina#adelantos');
});
app.post('/nomina/adelantos/:id/anular', permiso('nomina.gestionar'), (req, res) => {
  const a = nom.adelantos(null).find((x) => x.id === Number(req.params.id));
  if (!a || a.pagado > 0) flash(req, 'error', 'Solo se puede anular si todavía no se le ha descontado nada');
  else { db.prepare('UPDATE nomina_adelantos SET anulado = 1 WHERE id = ?').run(a.id); flash(req, 'ok', 'Anulado.'); }
  res.redirect('/nomina#adelantos');
});
app.get('/nomina/volante/:id', staff, (req, res) => {
  const p = nom.pago(req.params.id);
  if (!p || (!tiene(req, 'nomina.gestionar') && p.usuario_id !== req.usuario.id)) return res.status(404).render('403', { mensaje: 'No encontrado' });
  res.render('volante', { p, d: JSON.parse(p.detalle || '{}'), nombreMes: nom.nombreMes, volver: tiene(req, 'nomina.gestionar') ? `/nomina?mes=${p.mes}` : '/mi-pago' });
});
app.get('/mi-pago', staff, (req, res) => {
  const e = nom.esquema(req.usuario.id), mes = nom.mesActual();
  res.render('mi_pago', { titulo: 'Mi pago', e, calc: e && e.activo ? nom.calcular(req.usuario.id, mes) : null, mes, nombreMes: nom.nombreMes, historial: nom.historial(req.usuario.id), adelantos: nom.adelantos(req.usuario.id, { pendientes: true }), pagado: nom.pagoDe(req.usuario.id, mes) });
});

// ---------- finanzas ----------
const fin = require('./finanzas');
app.get('/finanzas', permiso('finanzas.reportes'), (req, res) => {
  const r = fin.resumen(req.query.mes);
  res.render('finanzas', { titulo: 'Finanzas', facturasMes: fin.facturasDelMes(r.mes), categoriasGasto: inv.CATEGORIAS, r, serie: fin.serie(r.mes), cobrar: fin.porCobrar(), fijos: fin.fijos(r.mes), metodos: db.prepare("SELECT DISTINCT metodo FROM pagos WHERE COALESCE(metodo, '') != '' ORDER BY metodo").all().map((m) => m.metodo) });
});
app.get('/finanzas.csv', permiso('finanzas.reportes'), (req, res) => {
  const mes = fin.mesValido(req.query.mes);
  res.set('Content-Type', 'text/csv; charset=utf-8'); res.set('Content-Disposition', `attachment; filename="finanzas-${mes}.csv"`); res.send(fin.csv(mes));
});
const volverFin = (req) => '/finanzas?mes=' + fin.mesValido(req.body.mes || req.query.mes);
app.post('/finanzas/ingresos', permiso('finanzas.gestionar'), (req, res) => {
  try { fin.nuevoIngreso(req.body, req.usuario.nombre); registrar('Otro ingreso', { usuario_id: req.usuario.id, detalle: `${req.body.concepto} · RD$ ${req.body.monto}` }); flash(req, 'ok', 'Ingreso guardado.'); } catch (e) { flash(req, 'error', e.message); }
  res.redirect(volverFin(req) + '#otros');
});
app.post('/finanzas/ingresos/:id/borrar', permiso('finanzas.gestionar'), (req, res) => { fin.borrarIngreso(req.params.id); flash(req, 'ok', 'Ingreso borrado.'); res.redirect(volverFin(req) + '#otros'); });
app.post('/finanzas/fijos', permiso('finanzas.gestionar'), (req, res) => {
  try { fin.guardarFijo(req.body.id, req.body); flash(req, 'ok', 'Gasto fijo guardado.'); } catch (e) { flash(req, 'error', e.message); }
  res.redirect(volverFin(req) + '#fijos');
});
app.post('/finanzas/fijos/:id/borrar', permiso('finanzas.gestionar'), (req, res) => { fin.borrarFijo(req.params.id); flash(req, 'ok', 'Gasto fijo borrado (lo ya pagado sigue en los gastos).'); res.redirect(volverFin(req) + '#fijos'); });
app.post('/finanzas/fijos/:id/pagar', permiso('finanzas.gestionar'), (req, res) => {
  try { const r = fin.pagarFijo(req.params.id, req.body.mes, req.body, req.usuario.nombre); flash(req, 'ok', `${r.nombre}: pagado (RD$ ${r.monto.toLocaleString('es-DO')}).`); } catch (e) { flash(req, 'error', e.message); }
  res.redirect(volverFin(req) + '#fijos');
});
app.post('/finanzas/fijos/:id/deshacer', permiso('finanzas.gestionar'), (req, res) => { fin.deshacerFijo(req.params.id, req.body.mes); flash(req, 'ok', 'Pago deshecho.'); res.redirect(volverFin(req) + '#fijos'); });
// Cambiar el estado de una factura desde Finanzas
app.post('/finanzas/facturas/:id/estado', permiso('finanzas.reportes'), async (req, res) => {
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(Number(req.params.id)), acc = req.body.accion;
  try {
    if (!f) throw new Error('Factura no encontrada');
    if (!zonaOk(req, f.cliente_id)) throw new Error('Ese cliente no es de tus zonas');
    if (acc === 'pagar') {
      if (!tiene(req, 'pagos.registrar')) throw new Error('No tienes permiso para registrar pagos');
      if (f.estado !== 'pendiente') throw new Error('Esa factura no está pendiente');
      const monto = Number(String(req.body.monto || f.monto - f.pagado).replace(/,/g, ''));
      const r = await sv.registrarPago(f.cliente_id, { monto, metodo: req.body.metodo || 'efectivo', referencia: req.body.referencia, factura_id: f.id }, req.usuario.id);
      flash(req, 'ok', `Pago #${r.pago_id} registrado a ${f.numero}.${r.reconexion && !r.reconexion.error ? ' Servicio reconectado.' : ''}`);
    } else if (acc === 'pendiente') {
      if (!tiene(req, 'pagos.anular')) throw new Error('No tienes permiso para anular pagos');
      const ps = db.prepare('SELECT DISTINCT pg.id FROM pago_factura pf JOIN pagos pg ON pg.id = pf.pago_id WHERE pf.factura_id = ? AND pg.anulado = 0').all(f.id);
      if (!ps.length) throw new Error('Esa factura no tiene pagos que deshacer');
      for (const p of ps) sv.anularPago(p.id, req.usuario.id);
      flash(req, 'ok', `${f.numero} volvió a pendiente (${ps.length === 1 ? 'se anuló el pago #' + ps[0].id : 'se anularon ' + ps.length + ' pagos'}).`);
    } else if (acc === 'anular') {
      if (!tiene(req, 'facturas.anular')) throw new Error('No tienes permiso para anular facturas');
      fac.anularFactura(f.id);
      registrar('Factura anulada', { cliente_id: f.cliente_id, usuario_id: req.usuario.id, detalle: `${f.numero} (desde Finanzas)${f.pagado ? ' · lo pagado pasó a saldo a favor' : ''}` });
      flash(req, 'ok', `${f.numero} anulada.${f.pagado ? ' Lo que había pagado quedó adelantado para su próxima factura.' : ''}`);
    } else if (acc === 'reactivar') {
      if (!tiene(req, 'facturas.anular')) throw new Error('No tienes permiso para cambiar facturas anuladas');
      fin.reactivarFactura(f.id);
      registrar('Factura reactivada', { cliente_id: f.cliente_id, usuario_id: req.usuario.id, detalle: f.numero });
      flash(req, 'ok', `${f.numero} volvió a pendiente.`);
    } else throw new Error('Acción no válida');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/finanzas?mes=' + fin.mesValido(req.body.mes) + (req.body.est ? '&est=' + encodeURIComponent(req.body.est) : '') + '#facturas');
});
app.get('/reportes', (req, res) => res.redirect('/finanzas'));
// ---------- planes ----------
app.get('/planes', permiso('planes.ver'), (req, res) => {
  const planes = db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM clientes c WHERE c.plan_id = p.id AND c.estado != 'retirado') clientes,
    (SELECT COUNT(*) FROM pruebas_plan pr WHERE pr.plan_id = p.id AND pr.estado = 'activa') en_prueba
    FROM planes p`).all().map((p) => ({ ...p, mk: mk.limites(p),
      zonas: db.prepare('SELECT pp.zona_id, pp.precio, z.nombre FROM plan_precios pp JOIN zonas z ON z.id = pp.zona_id WHERE pp.plan_id = ? ORDER BY z.nombre').all(p.id) }));
  ordenPlanes(planes); planes.sort((a, b) => (b.activo || 0) - (a.activo || 0) || String(a.tipo).localeCompare(String(b.tipo))); // activos primero, por tipo y cada grupo por velocidad
  const zonas = db.prepare('SELECT id, nombre FROM zonas ORDER BY nombre').all();
  const editar = req.query.editar ? planes.find((p) => p.id === Number(req.query.editar)) : null;
  const pruebas = db.prepare(`SELECT pr.*, c.nombre cliente, c.codigo, p.nombre plan, o.nombre plan_original FROM pruebas_plan pr
    JOIN clientes c ON c.id = pr.cliente_id JOIN planes p ON p.id = pr.plan_id LEFT JOIN planes o ON o.id = pr.plan_original_id
    WHERE pr.estado = 'activa' ORDER BY pr.fin`).all();
  res.render('planes', { planes, editar, pruebas, zonas });
});
// Eliminar un plan que nadie usa (si lo usan o lo usaron, se desactiva para no perder el historial)
app.post('/planes/:id/eliminar', permiso('planes.gestionar'), (req, res) => {
  const id = Number(req.params.id), p = db.prepare('SELECT * FROM planes WHERE id = ?').get(id);
  try {
    if (!p) throw new Error('Ese plan no existe');
    const contar = (sql) => { try { return db.prepare(sql).get(id).n; } catch { return 0; } };
    const activos = contar("SELECT COUNT(*) n FROM clientes WHERE plan_id = ? AND estado != 'retirado'");
    const retirados = contar("SELECT COUNT(*) n FROM clientes WHERE plan_id = ? AND estado = 'retirado'");
    const cxs = contar("SELECT COUNT(*) n FROM cliente_conexiones WHERE plan_id = ? AND estado != 'retirado'");
    const prs = contar('SELECT COUNT(*) n FROM pruebas_plan WHERE plan_id = ?1 OR plan_original_id = ?1');
    const usos = [activos && `${activos} cliente(s)`, cxs && `${cxs} conexión(es) adicional(es)`, retirados && `${retirados} cliente(s) retirado(s)`, prs && `${prs} prueba(s) de plan`].filter(Boolean);
    if (usos.length) throw new Error(`El plan ${p.nombre} lo tienen ${usos.join(', ')}. Cámbialos a otro plan, o desmarca "Disponible para clientes nuevos" para que no se use más.`);
    db.prepare('DELETE FROM plan_precios WHERE plan_id = ?').run(id);
    db.prepare('DELETE FROM planes WHERE id = ?').run(id);
    registrar('Plan eliminado', { usuario_id: req.usuario.id, detalle: p.nombre });
    flash(req, 'ok', `Se eliminó el plan ${p.nombre}`);
    return res.redirect('/planes');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/planes?editar=${id}`);
});
app.post('/planes', permiso('planes.gestionar'), async (req, res) => {
  const b = req.body;
  const vel = (v) => String(v || '').trim().toUpperCase().replace(/\s+/g, '').replace(/MB$|MBPS$/, 'M').replace(/KB$|KBPS$/, 'K');
  const tipo = b.tipo === 'cola_simple' ? 'cola_simple' : 'pppoe';
  const d = {
    nombre: String(b.nombre || '').trim(), tipo, bajada: vel(b.bajada), subida: vel(b.subida), precio: Number(b.precio) || 0,
    perfil_pppoe: tipo === 'pppoe' ? String(b.perfil_pppoe || '').trim() : String(b.perfil_pppoe || '').trim(), activo: b.activo ? 1 : 0,
    rafaga: b.rafaga ? 1 : 0, rafaga_bajada: vel(b.rafaga_bajada) || null, rafaga_subida: vel(b.rafaga_subida) || null,
    rafaga_duracion: Math.min(60, Math.max(1, parseInt(b.rafaga_duracion, 10) || 5)), rafaga_umbral: Math.min(95, Math.max(10, parseInt(b.rafaga_umbral, 10) || 75)),
  };
  try {
    if (!d.nombre || !/^[\d.]+[KMG]?$/.test(d.bajada) || !/^[\d.]+[KMG]?$/.test(d.subida)) throw new Error('Revisa el nombre y las velocidades (ej.: 10M, 512K)');
    if (tipo === 'pppoe' && !d.perfil_pppoe) d.perfil_pppoe = `AuraNet-${d.bajada}-${d.subida}`;
    if (tipo === 'pppoe' && !/^[\w.\-]+$/.test(d.perfil_pppoe)) throw new Error('El perfil PPPoE solo puede tener letras, números, punto, guion y guion bajo');
    if (d.rafaga && !(mk.limites(d).burst)) throw new Error('La ráfaga de bajada tiene que ser mayor que la velocidad del plan');
    let id = b.id ? Number(b.id) : null;
    const cols = 'nombre=@nombre, tipo=@tipo, bajada=@bajada, subida=@subida, precio=@precio, perfil_pppoe=@perfil_pppoe, activo=@activo, rafaga=@rafaga, rafaga_bajada=@rafaga_bajada, rafaga_subida=@rafaga_subida, rafaga_duracion=@rafaga_duracion, rafaga_umbral=@rafaga_umbral';
    if (id) db.prepare(`UPDATE planes SET ${cols} WHERE id=@id`).run({ ...d, id });
    else id = Number(db.prepare(`INSERT INTO planes (nombre, tipo, bajada, subida, precio, perfil_pppoe, activo, rafaga, rafaga_bajada, rafaga_subida, rafaga_duracion, rafaga_umbral)
      VALUES (@nombre,@tipo,@bajada,@subida,@precio,@perfil_pppoe,@activo,@rafaga,@rafaga_bajada,@rafaga_subida,@rafaga_duracion,@rafaga_umbral)`).run(d).lastInsertRowid);
    // Precios por zona (los que no se pongan usan el precio general).
    db.prepare('DELETE FROM plan_precios WHERE plan_id = ?').run(id);
    const zs = [].concat(b.pz_zona || []), ps = [].concat(b.pz_precio || []);
    zs.forEach((z, i) => { const pr = Number(ps[i]); if (Number(z) && pr > 0) db.prepare('INSERT OR REPLACE INTO plan_precios (plan_id, zona_id, precio) VALUES (?, ?, ?)').run(id, Number(z), pr); });
    registrar(b.id ? 'Plan editado' : 'Plan creado', { usuario_id: req.usuario.id, detalle: `${d.nombre} (${tipo}) ${mk.limites(d).rateLimit}` });
    let txt = 'Plan guardado';
    if (b.aplicar) {
      const r = await conTimeout(pl.aplicarPlan(id), 60000).catch((e) => [{ ok: false, txt: e.message }]);
      if (r.length) txt += '. En los routers: ' + r.map((x) => (x.ok ? '✓ ' : '✗ ') + x.txt).join(' · ');
      return flash(req, r.some((x) => !x.ok) ? 'error' : 'ok', txt), res.redirect('/planes');
    }
    flash(req, 'ok', txt);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/planes');
});

// ---------- antenas ----------
function leerAntenaForm(b) {
  return {
    nombre: String(b.nombre || '').trim(), tipo: ['ap', 'cpe', 'ptp'].includes(b.tipo) ? b.tipo : 'cpe', ip: String(b.ip || '').trim(),
    puerto_web: parseInt(b.puerto_web, 10) || 443, protocolo: ['auto', 'https', 'http'].includes(b.protocolo) ? b.protocolo : 'auto',
    usuario: String(b.usuario || '').trim() || 'ubnt', router_id: b.router_id ? Number(b.router_id) : null,
    acceso: b.acceso === 'directa' ? 'directa' : 'nat', cliente_id: b.cliente_id ? Number(b.cliente_id) : null,
    zona_id: b.zona_id ? Number(b.zona_id) : null, notas: String(b.notas || '').trim() || null,
    altura_equipo: b.altura_equipo !== undefined && String(b.altura_equipo).trim() !== '' && isFinite(Number(b.altura_equipo)) ? Math.max(0, Math.min(200, Number(b.altura_equipo))) : null,
    zonas_extra: (() => { const z = [].concat(b.zonas_extra || []).map(Number).filter(Boolean); return z.length ? JSON.stringify(z) : null; })(),
    enlace_id: b.enlace_id ? Number(b.enlace_id) : null,
    ...coords(b),
  };
}
app.get('/antenas', permiso('antenas.ver'), (req, res) => {
  const antenas = db.prepare(`SELECT a.*, r.nombre router, c.nombre cliente, c.codigo, z.nombre zona FROM antenas a
    LEFT JOIN routers r ON r.id = a.router_id LEFT JOIN clientes c ON c.id = a.cliente_id LEFT JOIN zonas z ON z.id = a.zona_id
    ORDER BY CASE a.tipo WHEN 'ap' THEN 0 WHEN 'ptp' THEN 1 ELSE 2 END, a.nombre`).all()
    .filter((a) => ant.visible(a, req.zonas))
    .map((a) => ({ ...a, d: a.ultima ? JSON.parse(a.ultima) : null, zx: (() => { try { return JSON.parse(a.zonas_extra || '[]'); } catch { return []; } })() }));
  const editar = req.query.editar && tiene(req, 'antenas.gestionar') ? antenas.find((a) => a.id === Number(req.query.editar)) : null;
  const filtro = ['todas', 'malas', 'error', 'ap', 'cpe'].includes(req.query.filtro) ? req.query.filtro : 'todas';
  const est = {};
  for (const a of antenas) if (a.tipo === 'ap') est[a.id] = ant.estacionesDe(a.id);
  for (const a of antenas) a.caida = ['ap', 'ptp'].includes(a.tipo) ? caidas.caidoDesde('antena', a.id) : null;
  res.render('antenas', {
    antenas, editar, filtro, calificar: ant.calificar, est, abierta: Number(req.query.abrir) || null,
    compartidas: empresaActual() ? antenasCompartidasCon(empresaActual().id) : [], empresasCompartir: empresaActual() ? [] : empresas(),
    principalNombre: empresaActual() ? conEmpresa(null, () => config().nombre_empresa) : '',
    routers: db.prepare('SELECT id, nombre, conexion, simulacion FROM routers ORDER BY nombre').all(),
    zonas: db.prepare('SELECT id, nombre FROM zonas ORDER BY nombre').all(),
    webComun: db.prepare("SELECT protocolo, puerto_web, COUNT(*) n FROM antenas WHERE error IS NULL AND protocolo != 'auto' GROUP BY protocolo, puerto_web ORDER BY n DESC LIMIT 1").get() || null,
    clientes: db.prepare(`SELECT id, codigo, nombre FROM clientes c WHERE estado != 'retirado' ${zonaSql(req)} ORDER BY nombre`).all(),
    clientePre: req.query.cliente ? Number(req.query.cliente) : null,
    pre: { ip: /^[\d.]+$/.test(req.query.ip || '') ? req.query.ip : undefined, nombre: req.query.nombre ? String(req.query.nombre).slice(0, 80) : undefined,
      router_id: Number(req.query.router) || undefined, tipo: ['ap', 'cpe', 'ptp'].includes(req.query.tipo) ? req.query.tipo : undefined },
  });
});
app.post('/antenas', permiso('antenas.gestionar'), async (req, res) => {
  const b = req.body;
  const d = leerAntenaForm(b);
  try {
    if (!d.nombre) throw new Error('Ponle un nombre a la antena');
    const igual = db.prepare('SELECT id, nombre FROM antenas WHERE ip = ? AND COALESCE(router_id, 0) = COALESCE(?, 0) AND id != ?').get(d.ip, d.router_id, Number(b.id) || 0);
    if (igual) throw new Error(`Ya existe una antena con la IP ${d.ip} en ese router: "${igual.nombre}"`);
    if (!ips.esIp(d.ip)) throw new Error('Pon la IP de la antena en tu red (ej.: 192.168.1.20)');
    if (d.acceso === 'nat' && !d.router_id) throw new Error('Elige el router por el que se llega a la antena');
    let id = b.id ? Number(b.id) : null;
    const antes = id ? db.prepare('SELECT * FROM antenas WHERE id = ?').get(id) : null;
    const cols = 'nombre=@nombre, tipo=@tipo, ip=@ip, puerto_web=@puerto_web, protocolo=@protocolo, usuario=@usuario, router_id=@router_id, acceso=@acceso, cliente_id=@cliente_id, zona_id=@zona_id, notas=@notas, altura_equipo=@altura_equipo, zonas_extra=@zonas_extra, enlace_id=@enlace_id, lat=@lat, lng=@lng';
    if (id) {
      if (antes.router_id !== d.router_id || antes.acceso !== d.acceso) await ant.quitarAcceso(antes);
      db.prepare(`UPDATE antenas SET ${cols} WHERE id=@id`).run({ ...d, id });
      if (b.clave) db.prepare('UPDATE antenas SET clave = ? WHERE id = ?').run(b.clave, id);
    } else {
      id = Number(db.prepare(`INSERT INTO antenas (nombre, tipo, ip, puerto_web, protocolo, usuario, clave, router_id, acceso, cliente_id, zona_id, notas, altura_equipo, zonas_extra, enlace_id, lat, lng)
        VALUES (@nombre,@tipo,@ip,@puerto_web,@protocolo,@usuario,@clave,@router_id,@acceso,@cliente_id,@zona_id,@notas,@altura_equipo,@zonas_extra,@enlace_id,@lat,@lng)`).run({ ...d, clave: b.clave || '' }).lastInsertRowid);
    }
    registrar(b.id ? 'Antena editada' : 'Antena agregada', { usuario_id: req.usuario.id, cliente_id: d.cliente_id, detalle: `${d.nombre} (${d.ip})` });
    if (!empresaActual() && 'compartir_form' in b) {
      const ce = [].concat(b.compartir || []).map(Number).filter((x) => empresas().some((e) => e.id === x));
      db.prepare('UPDATE antenas SET compartida_con = ? WHERE id = ?').run(ce.length ? JSON.stringify(ce) : null, id);
    }
    let txt = 'Antena guardada';
    try {
      const a = await conTimeout(ant.prepararAcceso(id), 15000);
      if (d.acceso === 'nat') txt += `. ${a.pasos.join(' · ')}`;
      let l;
      try { l = await conTimeout(ant.leerAntena(id), 45000); }
      catch (e1) {
        // Regla NAT recién creada: un segundo intento casi siempre entra.
        if (e1.auth || !/rechazó|no respondió|No se llega/i.test(e1.message)) throw e1;
        await new Promise((ok) => setTimeout(ok, 2500));
        l = await conTimeout(ant.leerAntena(id), 45000);
      }
      txt += `. Conectó: ${l.modelo || 'antena'}${l.senal != null ? ', señal ' + l.senal + ' dBm' : ''}`;
      flash(req, 'ok', txt);
    } catch (e) {
      db.prepare('UPDATE antenas SET error = ?, ultima_ts = COALESCE(ultima_ts, ?) WHERE id = ?').run(e.message, Math.floor(Date.now() / 1000), id);
      flash(req, 'error', `${txt}, pero todavía no se pudo leer: ${e.message}`);
    }
    return res.redirect(`/antenas/${id}`);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(b.id ? `/antenas?editar=${b.id}` : '/antenas');
});
app.get('/antenas/:id', permiso('antenas.ver'), (req, res) => {
  const a = db.prepare(`SELECT a.*, r.nombre router, r.vpn_ip, c.nombre cliente, c.codigo, z.nombre zona FROM antenas a
    LEFT JOIN routers r ON r.id = a.router_id LEFT JOIN clientes c ON c.id = a.cliente_id LEFT JOIN zonas z ON z.id = a.zona_id WHERE a.id = ?`).get(req.params.id);
  if (!a) return res.redirect('/antenas');
  const horas = { '24h': 24, '7d': 168, '30d': 720 }[req.query.rango] || 24;
  res.render('antena', { routers: db.prepare('SELECT id, nombre FROM routers ORDER BY nombre').all(), a, d: a.ultima ? JSON.parse(a.ultima) : null, hist: ant.historial(a.id, horas), rango: req.query.rango || '24h', calificar: ant.calificar,
    estaciones: ant.estacionesDe(a.id), historial: a.tipo === 'ap' ? ant.historialConexiones({ antenaId: a.id }, 60) : [], clientes: db.prepare(`SELECT id, codigo, nombre FROM clientes c WHERE estado != 'retirado' ${zonaSql(req)} ORDER BY nombre`).all(),
    vigilada: ['ap', 'ptp'].includes(a.tipo), caida: caidas.caidoDesde('antena', a.id), historialCaidas: caidas.historial('antena', a.id, 15), disp: caidas.resumen('antena', a.id, 30) });
});
app.get('/antenas/:id/vivo', permiso('antenas.ver'), async (req, res) => {
  try { res.json(await conTimeout(ant.vivo(Number(req.params.id)), 20000)); } catch (e) { res.status(502).json({ error: e.message }); }
});
// Un equipo conectado a un AP que no es cliente: router de otro sector, receptor, etc. (o quitarle ese papel).
app.post('/estaciones/:id/rol', permiso('antenas.gestionar'), (req, res) => {
  const e = db.prepare('SELECT e.*, a.router_id, a.nombre ap FROM estaciones e JOIN antenas a ON a.id = e.antena_id WHERE e.id = ?').get(req.params.id);
  if (!e) return volver(req, res, '/antenas');
  const b = req.body;
  if (b.quitar) {
    const q = db.prepare('SELECT * FROM equipos_red WHERE id = ?').get(Number(b.asig) || 0);
    if (q) { db.prepare('DELETE FROM equipos_red WHERE id = ?').run(q.id); registrar('Equipo de la red sin asignar', { usuario_id: req.usuario.id, detalle: `${e.nombre || e.mac} (${e.ip || ''}) en ${e.ap}` }); }
    flash(req, 'ok', `${e.nombre || e.mac} ya no tiene papel asignado`);
    return volver(req, res, '/antenas');
  }
  if (!e.router_id) { flash(req, 'error', `El AP ${e.ap} no tiene router: ponle uno para poder asignar sus equipos`); return volver(req, res, '/antenas'); }
  const tipo = ['router', 'otro'].includes(b.tipo) ? b.tipo : null;
  const ref = Number(b.ref_id) || null, nombre = String(b.nombre || '').trim().slice(0, 80) || null, clase = String(b.clase || '').trim().slice(0, 40) || null, nota = String(b.nota || '').trim().slice(0, 200) || null;
  let txt = null;
  if (tipo === 'router') { const x = ref && db.prepare('SELECT nombre FROM routers WHERE id = ?').get(ref); if (x) txt = 'router ' + x.nombre; }
  if (tipo === 'otro' && (nombre || clase)) txt = [clase, nombre].filter(Boolean).join(' ');
  if (!txt) { flash(req, 'error', tipo === 'router' ? 'Elige el router' : 'Di qué es el equipo'); return volver(req, res, '/antenas'); }
  db.prepare(`INSERT INTO equipos_red (router_id, mac, ip, tipo, ref_id, nombre, clase, nota, creado_por) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(router_id, mac) DO UPDATE SET ip=excluded.ip, tipo=excluded.tipo, ref_id=excluded.ref_id, nombre=excluded.nombre, clase=excluded.clase, nota=excluded.nota`)
    .run(e.router_id, String(e.mac).toUpperCase(), e.ip || null, tipo, tipo === 'router' ? ref : null, tipo === 'otro' ? (nombre || e.nombre || null) : null, tipo === 'otro' ? clase : null, nota, req.usuario.id);
  if (e.cliente_id) ant.vincular(e.id, null);
  registrar('Equipo de la red asignado', { usuario_id: req.usuario.id, detalle: `${e.nombre || e.mac} (${e.ip || ''}) en ${e.ap} es ${txt}` });
  flash(req, 'ok', `${e.nombre || e.mac} marcado como ${txt}`);
  volver(req, res, '/antenas');
});
app.post('/estaciones/:id/cliente', permiso('antenas.gestionar', 'clientes.editar_servicio'), (req, res) => {
  const e = db.prepare('SELECT * FROM estaciones WHERE id = ?').get(req.params.id);
  if (e) {
    const cid = Number(req.body.cliente_id) || null;
    ant.vincular(e.id, cid);
    const c = cid ? db.prepare('SELECT nombre FROM clientes WHERE id = ?').get(cid) : null;
    registrar(cid ? 'Equipo de antena vinculado' : 'Equipo de antena desvinculado', { usuario_id: req.usuario.id, cliente_id: cid || e.cliente_id, detalle: `${e.nombre || e.mac} (${e.mac})` });
    flash(req, 'ok', cid ? `${e.nombre || e.mac} vinculado a ${c ? c.nombre : 'el cliente'}` : `${e.nombre || e.mac} quedó sin cliente`);
  }
  volver(req, res, '/antenas');
});
app.get('/routers/:id/ver', permiso('routers.ver'), async (req, res) => {
  const r = db.prepare('SELECT r.*, l.ts lectura, l.error FROM routers r LEFT JOIN router_ultima_lectura l ON l.router_id = r.id WHERE r.id = ?').get(req.params.id);
  if (!r) return res.redirect('/routers');
  const rango = tr.RANGOS[req.query.rango] ? req.query.rango : '24h';
  const cli = db.prepare(`SELECT COUNT(*) total, SUM(estado = 'activo') activos, SUM(estado = 'suspendido') suspendidos FROM clientes c WHERE router_id = ? AND estado != 'retirado' ${zonaSql(req)}`).get(r.id);
  const antenas = tiene(req, 'antenas.ver') ? db.prepare(`SELECT a.*, z.nombre zona FROM antenas a LEFT JOIN zonas z ON z.id = a.zona_id WHERE a.router_id = ?
    ORDER BY CASE a.tipo WHEN 'ptp' THEN 0 WHEN 'ap' THEN 1 ELSE 2 END, a.nombre`).all(r.id).filter((a) => ant.visible(a, req.zonas))
    .map((a) => ({ ...a, d: a.ultima ? JSON.parse(a.ultima) : null, n: db.prepare('SELECT COUNT(*) n FROM estaciones WHERE antena_id = ? AND conectada = 1').get(a.id).n })) : [];
  const zonas = db.prepare('SELECT id, nombre FROM zonas WHERE router_id = ? ORDER BY nombre').all(r.id);
  const clientesR = tiene(req, 'clientes.ver') ? db.prepare(`SELECT c.id, c.codigo, c.nombre, c.ip, c.pppoe_usuario, c.estado, c.gratis, p.nombre plan, z.nombre zona_nombre
    FROM clientes c LEFT JOIN planes p ON p.id = c.plan_id LEFT JOIN zonas z ON z.id = c.zona_id WHERE c.router_id = ? AND c.estado != 'retirado' ${zonaSql(req)} ORDER BY c.estado, c.nombre`).all(r.id)
    // Conexiones adicionales de clientes que están en este router
    .concat(db.prepare(`SELECT c.id, c.codigo || '-' || x.numero codigo, c.nombre || ' · ' || x.nombre nombre, x.ip, x.pppoe_usuario, x.estado, x.gratis, p.nombre plan, z.nombre zona_nombre, 1 adicional
      FROM cliente_conexiones x JOIN clientes c ON c.id = x.cliente_id LEFT JOIN planes p ON p.id = x.plan_id LEFT JOIN zonas z ON z.id = c.zona_id
      WHERE x.router_id = ? AND x.estado != 'retirado' AND c.estado != 'retirado' ${zonaSql(req)} ORDER BY x.estado, c.nombre`).all(r.id)) : [];
  const caida = r.simulacion ? null : caidas.caidoDesde('router', r.id);
  // Dónde aparece este router dentro de la red (marcado desde otro router o desde un AP)
  const vistoEn = db.prepare(`SELECT q.ip, q.mac, q.nota, r2.id rid, r2.nombre rnombre,
      (SELECT a.nombre FROM estaciones e JOIN antenas a ON a.id = e.antena_id WHERE UPPER(e.mac) = q.mac LIMIT 1) ap,
      (SELECT a.id FROM estaciones e JOIN antenas a ON a.id = e.antena_id WHERE UPPER(e.mac) = q.mac LIMIT 1) apid
    FROM equipos_red q JOIN routers r2 ON r2.id = q.router_id WHERE q.tipo = 'router' AND q.ref_id = ?`).all(r.id);
  res.render('router', { vistoEn, r, rango, RANGOS: tr.RANGOS, cli, clientesR, antenas, zonas, calificar: ant.calificar, caida, historialCaidas: caidas.historial('router', r.id, 15), disp: caidas.resumen('router', r.id, 30),
    serie: tiene(req, 'trafico.ver') ? tr.serieTiempo(`red:${r.id}`, rango) : null, salud: tr.salud(r.id, rango), ifaces: tiene(req, 'trafico.ver') ? tr.interfaces(r.id, rango) : [],
    conectados: tr.conectadosAhora(r.id), enVpn: r.conexion === 'vpn' ? await vpn.estado().catch(() => null) : null });
});
// Todos los equipos con IP en el router (préstamos DHCP + ARP) y a quién pertenecen.
app.get('/routers/:id/equipos', permiso('routers.ver'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.json({ error: 'Router no encontrado' });
  if (r.simulacion) return res.json({ error: 'El router está en modo simulación: no se le consulta nada' });
  try {
    const [lista, ses] = await Promise.all([conTimeout(mk.equiposEnRouter(r), 30000), conTimeout(mk.sesionesRouter(r), 12000).catch(() => ({ colas: [] }))]);
    const colaDe = new Map(ses.colas.filter((q) => q.ip).map((q) => [ipNorm(q.ip), q]));
    const clis = db.prepare("SELECT id, codigo, nombre, ip, UPPER(mac) mac, estado FROM clientes WHERE estado != 'retirado'").all();
    // Conexiones adicionales (C0015-2…): son del cliente, no equipos sueltos
    const cxsR = db.prepare(`SELECT c.id, c.codigo || '-' || x.numero codigo, c.nombre || ' · ' || x.nombre nombre, x.ip, UPPER(x.mac) mac, x.estado FROM cliente_conexiones x
      JOIN clientes c ON c.id = x.cliente_id WHERE x.estado != 'retirado' AND c.estado != 'retirado'`).all();
    const porMac = new Map([...cxsR, ...clis].filter((c) => c.mac).map((c) => [c.mac.replace(/^!/, ''), c])), porIp = new Map([...cxsR, ...clis].filter((c) => c.ip).map((c) => [ipNorm(c.ip), c]));
    const ants = db.prepare('SELECT id, nombre, ip, tipo, ultima FROM antenas').all();
    const antPor = (ip, mac) => ants.find((a) => ipNorm(a.ip) === ipNorm(ip) || (() => { try { return (JSON.parse(a.ultima || '{}').macs || []).some((m) => String(m).toUpperCase() === mac); } catch { return false; } })());
    const num = (ip) => String(ip).split('.').reduce((a, x) => a * 256 + Number(x), 0);
    const asig = new Map(db.prepare(`SELECT q.*, r2.nombre r_nombre, a2.nombre a_nombre, c2.nombre c_nombre, c2.codigo c_codigo FROM equipos_red q
      LEFT JOIN routers r2 ON q.tipo = 'router' AND r2.id = q.ref_id LEFT JOIN antenas a2 ON q.tipo = 'antena' AND a2.id = q.ref_id LEFT JOIN clientes c2 ON q.tipo = 'cliente' AND c2.id = q.ref_id
      WHERE q.router_id = ?`).all(r.id).map((q) => [q.mac, q]));
    const equipos = lista.map((e) => {
      const m = asig.get(e.mac), q = colaDe.get(ipNorm(e.ip)), cola = q ? { nombre: q.nombre, comentario: q.comentario, limite: q.limite } : null;
      if (m) return { ...e, activo: !!e.activo, cola, asignado: { id: m.id, tipo: m.tipo, ref_id: m.ref_id, nombre: m.r_nombre || m.a_nombre || m.c_nombre || m.nombre || '', codigo: m.c_codigo || '', clase: m.clase || '', nota: m.nota || '' } };
      const c = porMac.get(e.mac) || porIp.get(ipNorm(e.ip)), a = c ? null : antPor(e.ip, e.mac);
      return { ...e, activo: !!e.activo, cola, cliente: c ? { id: c.id, codigo: c.codigo, nombre: c.nombre, estado: c.estado, porIp: !porMac.get(e.mac) } : null,
        antena: a ? { id: a.id, nombre: a.nombre, tipo: a.tipo } : null };
    }).sort((x, y) => (!!(x.cliente || x.antena || x.asignado)) - (!!(y.cliente || y.antena || y.asignado)) || (y.activo - x.activo) || num(x.ip) - num(y.ip));
    res.json({ equipos, puedeCrear: tiene(req, 'clientes.crear'), puedeAsignar: tiene(req, 'routers.gestionar'), puedeAntena: tiene(req, 'antenas.gestionar'),
      routers: db.prepare('SELECT id, nombre FROM routers WHERE id != ? ORDER BY nombre').all(r.id),
      antenas: db.prepare("SELECT id, nombre, ip, tipo FROM antenas ORDER BY CASE tipo WHEN 'ptp' THEN 0 WHEN 'ap' THEN 1 ELSE 2 END, nombre").all(),
      planes: ordenPlanes(db.prepare("SELECT id, nombre, bajada, subida, precio FROM planes WHERE activo = 1 AND tipo = 'cola_simple'").all()),
      puedeServicio: tiene(req, 'clientes.editar_servicio'), amarreRouter: mk.amarreTexto(r.amarre || 'ninguno') });
  } catch (e) { res.json({ error: e.message || 'No se pudo leer el router' }); }
});
// Decir qué es un equipo del router que no es un cliente nuevo: otro router, una antena, un cliente existente u otro equipo.
app.post('/routers/:id/equipos/asignar', permiso('routers.gestionar'), (req, res) => {
  const r = db.prepare('SELECT id, nombre FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.status(404).json({ error: 'Router no encontrado' });
  const b = req.body, mac = String(b.mac || '').toUpperCase().trim(), ip = String(b.ip || '').trim() || null;
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) return res.json({ error: 'MAC inválida' });
  if (b.quitar) {
    const q = db.prepare('SELECT * FROM equipos_red WHERE router_id = ? AND mac = ?').get(r.id, mac);
    db.prepare('DELETE FROM equipos_red WHERE router_id = ? AND mac = ?').run(r.id, mac);
    if (q) registrar('Equipo de la red sin asignar', { usuario_id: req.usuario.id, detalle: `${r.nombre}: ${mac} (${ip || ''}) ya no está asignado` });
    return res.json({ ok: true });
  }
  const tipo = ['router', 'antena', 'cliente', 'otro'].includes(b.tipo) ? b.tipo : null;
  if (!tipo) return res.json({ error: 'Elige qué es el equipo' });
  const ref = Number(b.ref_id) || null, nombre = String(b.nombre || '').trim().slice(0, 80) || null, clase = String(b.clase || '').trim().slice(0, 40) || null, nota = String(b.nota || '').trim().slice(0, 200) || null;
  let txt;
  if (tipo === 'router') { const x = ref && db.prepare('SELECT nombre FROM routers WHERE id = ?').get(ref); if (!x) return res.json({ error: 'Elige el router' }); txt = 'router ' + x.nombre; }
  if (tipo === 'antena') { const x = ref && db.prepare('SELECT nombre FROM antenas WHERE id = ?').get(ref); if (!x) return res.json({ error: 'Elige la antena' }); txt = 'antena ' + x.nombre; }
  if (tipo === 'cliente') { const x = ref && db.prepare("SELECT nombre, codigo FROM clientes WHERE id = ? AND estado != 'retirado'").get(ref); if (!x) return res.json({ error: 'Elige el cliente' }); txt = 'cliente ' + x.codigo + ' ' + x.nombre; }
  if (tipo === 'otro') { if (!nombre) return res.json({ error: 'Ponle un nombre al equipo' }); txt = (clase ? clase + ' ' : '') + nombre; }
  db.prepare(`INSERT INTO equipos_red (router_id, mac, ip, tipo, ref_id, nombre, clase, nota, creado_por) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(router_id, mac) DO UPDATE SET ip=excluded.ip, tipo=excluded.tipo, ref_id=excluded.ref_id, nombre=excluded.nombre, clase=excluded.clase, nota=excluded.nota`)
    .run(r.id, mac, ip, tipo, tipo === 'otro' ? null : ref, tipo === 'otro' ? nombre : null, tipo === 'otro' ? clase : null, nota, req.usuario.id);
  registrar('Equipo de la red asignado', { usuario_id: req.usuario.id, cliente_id: tipo === 'cliente' ? ref : null, detalle: `${r.nombre}: ${mac} (${ip || ''}) es ${txt}` });
  res.json({ ok: true });
});
// Borrar del router equipos que ya no existen (nunca los de clientes). probar=1 solo muestra lo que se borraría.
app.post('/routers/:id/equipos/borrar', permiso('routers.gestionar'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.status(404).json({ error: 'Router no encontrado' });
  let eqs = [];
  try { eqs = JSON.parse(req.body.equipos || '[]'); } catch { /* nada */ }
  eqs = eqs.map((e) => ({ mac: String(e.mac || '').toUpperCase().trim(), ip: /^[\d.]+$/.test(String(e.ip || '').trim()) ? String(e.ip).trim() : '' }))
    .filter((e) => /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(e.mac)).slice(0, 200);
  if (!eqs.length) return res.json({ error: 'No hay equipos para borrar' });
  const protegidos = [];
  eqs = eqs.filter((e) => {
    const c = db.prepare("SELECT codigo, nombre FROM clientes WHERE estado != 'retirado' AND (UPPER(REPLACE(mac, '!', '')) = ? OR (? != '' AND ip = ?))").get(e.mac, e.ip, e.ip);
    const a = e.ip && db.prepare('SELECT nombre FROM antenas WHERE ip = ?').get(e.ip);
    if (c || a) { protegidos.push(`${e.ip || e.mac}: es ${c ? 'del cliente ' + c.codigo + ' ' + c.nombre : 'la antena ' + a.nombre}`); return false; }
    return true;
  });
  if (!eqs.length) return res.json({ error: 'No se borra nada: ' + protegidos.join('; ') });
  const probar = !!req.body.probar;
  try {
    const out = await conTimeout(mk.borrarEquipos(r, eqs, probar), 20000);
    if (!probar) {
      const del = db.prepare('DELETE FROM equipos_red WHERE router_id = ? AND mac = ?');
      for (const e of eqs) del.run(r.id, e.mac);
      for (const e of out.porEquipo) registrar('Equipo borrado del router', { usuario_id: req.usuario.id,
        detalle: `${r.nombre}: ${e.mac} (${e.ip}) · ${e.cosas.length ? e.cosas.map((c) => c.txt + (c.error ? ' [falló: ' + c.error + ']' : '')).join(', ') : 'no quedaba nada'}` });
    }
    res.json({ ok: true, probar, simulado: out.simulado, porEquipo: out.porEquipo, protegidos });
  } catch (e) { res.json({ error: e.message || 'No se pudo leer el router' }); }
});
// Varias colas a la vez (desactivar, activar o borrar). Nunca las de clientes de AuraNet.
app.post('/routers/:id/colas/varias', permiso('routers.gestionar'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.status(404).json({ error: 'Router no encontrado' });
  const accion = ['apagar', 'activar', 'borrar'].includes(req.body.accion) ? req.body.accion : null;
  if (!accion) return res.json({ error: 'Acción inválida' });
  let colas = []; try { colas = JSON.parse(req.body.colas || '[]'); } catch { /* nada */ }
  colas = colas.filter((c) => c && c.id).slice(0, 300);
  const ipsCli = new Set(db.prepare("SELECT ip FROM clientes WHERE router_id = ? AND estado != 'retirado' AND ip IS NOT NULL").all(r.id).map((c) => c.ip));
  const ok = colas.filter((c) => !ipsCli.has(String(c.ip || '')));
  if (!ok.length) return res.json({ error: 'No hay colas para cambiar (las de clientes no se tocan desde aquí)' });
  try {
    const out = await conTimeout(mk.colaAccionVarias(r, ok.map((c) => String(c.id)), accion), 30000);
    const verbo = { apagar: 'desactivadas', activar: 'activadas', borrar: 'borradas' }[accion];
    registrar('Colas simples ' + verbo, { usuario_id: req.usuario.id, detalle: `${r.nombre}: ${out.pasos.join(', ')}` });
    res.json({ ok: true, pasos: out.pasos, simulado: out.simulado, saltadas: colas.length - ok.length, verbo });
  } catch (e) { res.json({ error: e.message || 'No se pudo cambiar las colas' }); }
});
// Colas simples a mano: crear, editar, desactivar/activar y borrar. Las de clientes de AuraNet se cambian desde el cliente (su plan).
app.post('/routers/:id/colas', permiso('routers.gestionar'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.status(404).json({ error: 'Router no encontrado' });
  const b = req.body, id = String(b.id || '').trim() || null, accion = b.accion || 'guardar';
  const ipCola = String(b.ip_actual || b.ip || '').trim();
  const cli = ipCola && db.prepare("SELECT id, codigo, nombre FROM clientes WHERE router_id = ? AND ip = ? AND estado != 'retirado'").get(r.id, ipCola);
  if (cli && id) return res.json({ error: `Esa cola es del cliente ${cli.codigo} ${cli.nombre}: cámbiala desde su ficha (plan, suspender o retirar) para que el sistema no la desajuste.` });
  if (cli && !id) return res.json({ error: `La IP ${ipCola} ya es del cliente ${cli.codigo} ${cli.nombre}.` });
  try {
    const out = accion === 'guardar' ? await conTimeout(mk.colaGuardar(r, id, b), 15000) : await conTimeout(mk.colaAccion(r, id, accion), 15000);
    registrar(accion === 'borrar' ? 'Cola simple borrada' : accion === 'guardar' ? (id ? 'Cola simple editada' : 'Cola simple creada') : 'Cola simple ' + (accion === 'apagar' ? 'desactivada' : 'activada'),
      { usuario_id: req.usuario.id, detalle: `${r.nombre}: ${out.pasos.join(', ')}${accion === 'guardar' ? ` (${b.ip}, ${b.subida}/${b.bajada})` : ''}` });
    res.json({ ok: true, pasos: out.pasos, simulado: out.simulado });
  } catch (e) { res.json({ error: e.message || 'No se pudo cambiar la cola' }); }
});
// Darle a un cliente que ya existe el equipo encontrado en el router: como su conexión principal o como una conexión adicional.
// Se le pone la IP y la MAC, el plan, y se crea su cola con el amarre del router.
app.post('/routers/:id/equipos/asignar-cliente', permiso('clientes.editar_servicio'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.status(404).json({ error: 'Router no encontrado' });
  const b = req.body, cl = db.prepare("SELECT * FROM clientes WHERE id = ? AND estado != 'retirado'").get(Number(b.cliente_id) || 0);
  if (!cl) return res.json({ error: 'Elige el cliente' });
  if (!zonaOk(req, cl.id)) return res.json({ error: 'Ese cliente es de una zona que no tienes asignada' });
  const ip = String(b.ip || '').trim(), mac = String(b.mac || '').toUpperCase().trim(), planId = Number(b.plan_id) || null;
  if (r.servicio === 'pppoe') return res.json({ error: 'Este router es PPPoE: el cliente se conecta con su usuario, no se le asigna un equipo por IP' });
  try {
    if (b.modo === 'adicional') {
      const d = cxs.leer({ nombre: b.nombre || 'Conexión 2', router_id: r.id, plan_id: planId, conexion: 'cola', ip, mac, equipo_tipo: b.equipo_tipo || 'router', equipo_nombre: b.equipo_nombre });
      const err = cxs.validar(d); if (err) return res.json({ error: err });
      const id = cxs.crear(cl.id, d), cx = db.prepare('SELECT * FROM cliente_conexiones WHERE id = ?').get(id);
      registrar('Conexión agregada', { cliente_id: cl.id, usuario_id: req.usuario.id, detalle: `${cl.codigo}-${cx.numero} ${cx.nombre} desde ${r.nombre} (${ip} · ${mac})` });
      let pasos = [];
      try { const sr = await cxs.sincronizar(id, req.usuario.id); pasos = sr ? sr.pasos : []; if (cl.estado === 'suspendido') await cxs.suspender(id, req.usuario.id, 'el cliente está suspendido'); }
      catch (e) { return res.json({ ok: true, aviso: `Conexión ${cl.codigo}-${cx.numero} agregada, pero no se pudo crear en el MikroTik: ${e.message}` }); }
      return res.json({ ok: true, texto: `Conexión ${cl.codigo}-${cx.numero} (${cx.nombre}) agregada a ${cl.nombre}. ${pasos.join(' · ')}` });
    }
    // Conexión principal: el cliente pasa a este router con esta IP/MAC (y el plan elegido)
    const d = { ...cl, router_id: r.id, ip, mac, plan_id: planId || cl.plan_id, conexion: 'cola', pppoe_usuario: null, pppoe_password: null };
    const err = validarIp(d, cl.id, cl); if (err) return res.json({ error: err });
    const antes = [cl.router_id !== r.id ? 'router' : '', cl.ip && cl.ip !== ip ? `IP ${cl.ip}` : ''].filter(Boolean);
    db.prepare("UPDATE clientes SET router_id = ?, ip = ?, mac = ?, plan_id = ?, conexion = 'cola', amarre = 'router', pppoe_usuario = NULL, pppoe_password = NULL, equipo_tipo = COALESCE(?, equipo_tipo), equipo_nombre = COALESCE(?, equipo_nombre) WHERE id = ?")
      .run(r.id, ip, d.mac, d.plan_id, b.equipo_tipo || null, b.equipo_nombre || null, cl.id);
    registrar('Equipo asignado al cliente', { cliente_id: cl.id, usuario_id: req.usuario.id, detalle: `${r.nombre}: ${ip} · ${mac}${antes.length ? ' (antes: ' + antes.join(', ') + ')' : ''}` });
    let pasos = [];
    try { const sr = await sv.sincronizarCliente(cl.id, req.usuario.id); pasos = sr ? sr.pasos : []; }
    catch (e) { return res.json({ ok: true, aviso: `${cl.nombre} quedó con ${ip}, pero no se pudo crear en el MikroTik: ${e.message}` }); }
    res.json({ ok: true, texto: `${cl.nombre} (${cl.codigo}) quedó con ${ip} · ${mac}. ${pasos.join(' · ')}${antes.length ? ` Ojo: antes tenía otro ${antes.join(' y ')}; revisa que no quede su cola vieja.` : ''}` });
  } catch (e) { res.json({ error: e.message }); }
});
// La MAC con que una ONU marca PPPoE suele ser la suya o una muy cercana (mismo fabricante, pocos números de diferencia).
const macHex = (m) => String(m || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
function macCerca(a, b) {
  a = macHex(a); b = macHex(b);
  if (a.length !== 12 || b.length !== 12) return false;
  if (a === b) return true;
  return a.slice(0, 6) === b.slice(0, 6) && Math.abs(parseInt(a.slice(6), 16) - parseInt(b.slice(6), 16)) <= 8;
}
// ONU de las OLT de un router (o de todas si ninguna está puesta en él)
function onusDeRouter(routerId) {
  let ids = db.prepare('SELECT id FROM olts WHERE router_id = ?').all(routerId).map((o) => o.id);
  if (!ids.length) ids = db.prepare('SELECT id FROM olts').all().map((o) => o.id);
  if (!ids.length) return [];
  return db.prepare(`SELECT u.*, o.nombre olt FROM onus u JOIN olts o ON o.id = u.olt_id WHERE u.olt_id IN (${ids.map(() => '?').join(',')}) AND u.estado NOT IN ('no_registrada', 'eliminada')`).all(...ids);
}
const onuDeMac = (onus, mac) => mac ? (onus.find((u) => macHex(u.mac) === macHex(mac)) || onus.find((u) => macCerca(u.mac, mac))) : null;

// Un usuario PPPoE que ya existe en el router y no es de nadie: datos para llenar el formulario del cliente (incluye su contraseña).
app.get('/routers/:id/pppoe-secreto', permiso('clientes.crear', 'clientes.editar_servicio'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id) || r.simulacion) return res.json({ error: 'Router no disponible' });
  const nombre = String(req.query.usuario || '');
  const otro = cxs.quienUsa('pppoe_usuario', nombre, { clienteId: Number(req.query.cliente) || 0 });
  if (otro) return res.json({ error: `ese usuario ya lo tiene ${otro}` });
  try {
    const s = (await conTimeout(mk.usuariosPppoe(r, { conClave: true, usuario: nombre }), 10000)).find((x) => x.usuario === nombre);
    if (!s) return res.json({ error: 'ya no está en el router' });
    const pl = planPorPerfil(s.perfil);
    res.json({ usuario: s.usuario, clave: s.clave, ipFija: s.ipFija || '', comentario: s.comentario || '', plan_id: pl ? pl.id : null, plan: pl ? pl.nombre : '', perfil: s.perfil });
  } catch (e) { res.json({ error: e.message }); }
});
// ONU sin cliente en las OLT de este router (para elegir el equipo al instalar un cliente de fibra).
// Si alguna ya está conectada por PPPoE (caller-id = MAC de la ONU o muy cercana), se dice con qué usuario.
app.get('/routers/:id/onus-libres', permiso('clientes.ver'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.json({ error: 'Router no encontrado' });
  let olts = db.prepare('SELECT * FROM olts WHERE router_id = ?').all(r.id);
  const deOtro = !olts.length;
  if (deOtro) olts = db.prepare('SELECT * FROM olts').all().filter((o) => !o.router_id || routerOk(req, o.router_id));
  if (!olts.length) return res.json({ error: 'No hay ninguna OLT agregada en el sistema (menú OLT → Agregar OLT)' });
  const errores = [];
  if (req.query.leer) for (const o of olts) { try { await conTimeout(olt.leerOlt(o.id), 45000); } catch (e) { errores.push(`${o.nombre}: ${e.message}`); } }
  const yo = Number(req.query.cliente) || 0;
  const lista = db.prepare(`SELECT u.*, o.nombre olt FROM onus u JOIN olts o ON o.id = u.olt_id WHERE u.olt_id IN (${olts.map(() => '?').join(',')})
    AND (u.cliente_id IS NULL OR u.cliente_id = ?) AND u.estado NOT IN ('no_registrada', 'eliminada')`).all(...olts.map((o) => o.id), yo);
  // Sesiones PPPoE del router, para ver si la ONU ya navega con algún usuario
  let ses = [];
  if (!r.simulacion && (r.servicio || 'mixto') !== 'cola') { try { ses = (await conTimeout(mk.sesionesRouter(r), 8000)).pppoe; } catch { /* sin sesiones */ } }
  const cerca = macCerca;
  const usados = new Set(db.prepare('SELECT pppoe_usuario u FROM clientes WHERE pppoe_usuario IS NOT NULL UNION SELECT pppoe_usuario FROM cliente_conexiones WHERE pppoe_usuario IS NOT NULL').all().map((x) => x.u));
  const ahora = Math.floor(Date.now() / 1000);
  // "Recién conectada": se conectó en las últimas 3 h y después de la primera lectura de su OLT (no las que ya estaban)
  const base = new Map(db.prepare(`SELECT olt_id, MIN(en_linea_desde) m FROM onus WHERE olt_id IN (${olts.map(() => '?').join(',')}) GROUP BY olt_id`).all(...olts.map((o) => o.id)).map((x) => [x.olt_id, x.m || 0]));
  const onus = lista.map((u) => {
    const s = ses.find((x) => cerca(x.mac, u.mac));
    return { id: u.id, olt: u.olt, pon: u.pon, onu: u.onu, mac: u.mac, nombre: u.nombre, rx: u.rx, tx: u.tx, distancia: u.distancia, estado: u.estado, mia: u.cliente_id === yo && !!yo,
      nueva: u.estado === 'en_linea' && !!u.en_linea_desde && ahora - u.en_linea_desde < 3 * 3600 && u.en_linea_desde > (base.get(u.olt_id) || 0) + 600, desde: u.en_linea_desde, visto: u.visto,
      pppoe: s ? { usuario: s.usuario, ip: s.ip, libre: !usados.has(s.usuario) } : null };
  }).sort((a, b) => (b.mia - a.mia) || ((b.estado === 'en_linea') - (a.estado === 'en_linea')) || ((b.desde || 0) - (a.desde || 0)));
  const ultima = Math.max(0, ...olts.map((o) => o.ultima_ts || 0));
  res.json({ onus, olts: olts.map((o) => o.nombre), deOtro, ultima: ultima ? ahora - ultima : null, errores });
});
// Conectados ahora: todo lo que está conectado en cada router, separado en clientes, PPPoE sin cliente y equipos de la red
app.get('/conectados', permiso('routers.ver'), (req, res) => {
  const routers = db.prepare('SELECT id, nombre, servicio, simulacion FROM routers ORDER BY nombre').all().filter((r) => routerOk(req, r.id));
  res.render('conectados', { titulo: 'Conectados ahora', routers, elegido: Number(req.query.router) || (routers.find((r) => !r.simulacion) || {}).id || null });
});
// Usuarios PPPoE del router (secrets + conectados) con el cliente de AuraNet de cada uno.
app.get('/routers/:id/pppoe', permiso('routers.ver'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.json({ error: 'Router no encontrado' });
  if (r.simulacion) return res.json({ error: 'El router está en modo simulación: no se le consulta nada' });
  try {
    const lista = await conTimeout(mk.usuariosPppoe(r), 15000);
    const clis = new Map(db.prepare("SELECT id, codigo, nombre, estado, pppoe_usuario, router_id FROM clientes WHERE pppoe_usuario IS NOT NULL AND estado != 'retirado'").all().map((c) => [c.pppoe_usuario, c]));
    const cxsP = new Map(db.prepare(`SELECT x.id, x.numero, x.nombre, x.pppoe_usuario, c.id cliente_id, c.codigo, c.nombre cliente FROM cliente_conexiones x JOIN clientes c ON c.id = x.cliente_id
      WHERE x.pppoe_usuario IS NOT NULL AND x.estado != 'retirado'`).all().map((x) => [x.pppoe_usuario, x]));
    const planes = ordenPlanes(db.prepare("SELECT id, nombre, bajada, subida, perfil_pppoe, precio FROM planes WHERE activo = 1 AND tipo != 'cola_simple'").all());
    const onus = onusDeRouter(r.id);
    const conOnu = new Set(onus.filter((o) => o.cliente_id).map((o) => o.cliente_id));
    const usuarios = lista.map((u) => {
      const c = clis.get(u.usuario), x = c ? null : cxsP.get(u.usuario), pl = planes.find((p) => p.perfil_pppoe === u.perfil);
      const o = u.conectado ? onuDeMac(onus, u.mac) : null;
      const onu = o ? { id: o.id, pon: o.pon, onu: o.onu, mac: o.mac, rx: o.estado === 'en_linea' ? o.rx : null, distancia: o.distancia, de: o.cliente_id || null,
        deEste: !!(c && o.cliente_id === c.id), clienteSinOnu: !!(c && !conOnu.has(c.id)) } : null;
      return { ...u, onu, plan: pl ? pl.nombre : '', cliente: c ? { id: c.id, codigo: c.codigo, nombre: c.nombre, estado: c.estado, otroRouter: c.router_id !== r.id } : null,
        conexion: x ? { id: x.cliente_id, codigo: `${x.codigo}-${x.numero}`, nombre: `${x.cliente} · ${x.nombre}` } : null };
    }).sort((a, b) => (!!(a.cliente || a.conexion)) - (!!(b.cliente || b.conexion)) || (b.conectado - a.conectado) || a.usuario.localeCompare(b.usuario));
    res.json({ usuarios, puedeCrear: tiene(req, 'clientes.crear'), puedeServicio: tiene(req, 'clientes.editar_servicio'), puedeOnu: tiene(req, 'olt.gestionar'),
      porVincular: usuarios.filter((u) => u.cliente && u.onu && !u.onu.de && u.onu.clienteSinOnu).length });
  } catch (e) { res.json({ error: e.message || 'No se pudo leer el router' }); }
});
// ---------- Importar clientes del router por lote ----------
// Lee los usuarios PPPoE y las colas simples que todavía no son de ningún cliente, y los crea de una vez. En el router no se toca nada.
const velNum = (v) => { const m = /^([\d.]+)\s*([kKmMgG]?)/.exec(String(v || '')); if (!m) return 0; return Number(m[1]) * ({ k: 1e3, m: 1e6, g: 1e9 }[m[2].toLowerCase()] || 1); };
function candidatosImportar(r, ppp, colas) {
  const usados = new Set([...db.prepare("SELECT pppoe_usuario u FROM clientes WHERE pppoe_usuario IS NOT NULL AND estado != 'retirado'").all(), ...db.prepare("SELECT pppoe_usuario u FROM cliente_conexiones WHERE pppoe_usuario IS NOT NULL AND estado != 'retirado'").all()].map((x) => x.u));
  const ips = new Set([...db.prepare("SELECT ip FROM clientes WHERE ip IS NOT NULL AND estado != 'retirado'").all(), ...db.prepare("SELECT ip FROM cliente_conexiones WHERE ip IS NOT NULL AND estado != 'retirado'").all()].map((x) => x.ip));
  const planes = ordenPlanes(db.prepare('SELECT id, nombre, bajada, subida, perfil_pppoe, tipo FROM planes WHERE activo = 1').all());
  const porVel = (baja, sube) => planes.find((p) => p.tipo === 'cola_simple' && velNum(p.bajada) === velNum(baja) && velNum(p.subida) === velNum(sube)) || planes.find((p) => velNum(p.bajada) === velNum(baja) && velNum(p.subida) === velNum(sube));
  const nombreDe = (com, alt) => { const c = String(com || '').replace(/^AuraNet\s*/i, '').trim(); return c && !/^(dynamic|default)/i.test(c) ? c.slice(0, 80) : alt; };
  const l = [];
  for (const u of ppp) if (u.usuario && !u.sinSecret && !usados.has(u.usuario)) {
    const pl = planes.find((p) => p.perfil_pppoe && p.perfil_pppoe === u.perfil);
    l.push({ clave: 'p:' + u.usuario, tipo: 'pppoe', usuario: u.usuario, ip: u.ipFija || '', perfil: u.perfil, plan_id: pl ? pl.id : null, nombre: nombreDe(u.comentario, u.usuario), comentario: u.comentario, conectado: u.conectado, deshabilitado: u.deshabilitado, mac: u.mac || '' });
  }
  for (const q of colas) if (q.ip && !ips.has(q.ip) && !/^AuraNet/i.test(q.nombre)) {
    const pl = porVel(q.bajada, q.subida);
    l.push({ clave: 'c:' + q.ip, tipo: 'cola', usuario: '', ip: q.ip, perfil: `${velTxt(q.bajada) || '?'}/${velTxt(q.subida) || '?'}`, plan_id: pl ? pl.id : null, nombre: nombreDe(q.comentario || q.nombre, q.nombre || q.ip), comentario: q.comentario, conectado: null, deshabilitado: q.deshabilitado });
  }
  return { lista: l, planes: planes.map((p) => ({ id: p.id, nombre: p.nombre, tipo: p.tipo })) };
}
async function leerParaImportar(r) {
  const [ppp, colas] = await Promise.all([conTimeout(mk.usuariosPppoe(r, { conClave: true }), 20000).catch(() => []), conTimeout(mk.colasSimples(r), 20000).catch(() => [])]);
  return { ppp, colas };
}
// ---------- Importar planes del router ----------
// Perfiles PPPoE que ningún plan usa, y las velocidades de las colas simples que ningún plan de cola tiene (cada velocidad una sola vez)
const velTxt = (v) => { const n = velNum(v); if (!n) return ''; return n % 1e9 === 0 ? n / 1e9 + 'G' : n % 1e6 === 0 ? n / 1e6 + 'M' : n % 1e3 === 0 ? n / 1e3 + 'K' : String(n); };
async function planesParaImportar(r) {
  const [perfiles, colas] = await Promise.all([conTimeout(mk.perfilesPppoe(r), 20000), conTimeout(mk.colasSimples(r), 20000).catch(() => [])]);
  const planes = db.prepare('SELECT id, nombre, bajada, subida, perfil_pppoe, tipo FROM planes').all();
  const porPerfil = new Map(planes.filter((p) => p.perfil_pppoe).map((p) => [p.perfil_pppoe, p]));
  const pppoe = perfiles.filter((p) => p.nombre && !/^default(-encryption)?$/i.test(p.nombre) && p.nombre !== (r.perfil_corte || 'CORTE') && !/corte|suspend|moros/i.test(p.nombre))
    .map((p) => ({ clave: 'p:' + p.nombre, tipo: 'pppoe', perfil: p.nombre, nombre: p.nombre, bajada: velTxt(p.bajada), subida: velTxt(p.subida), usan: p.usuarios, ya: porPerfil.get(p.nombre) ? porPerfil.get(p.nombre).nombre : null }));
  const grupos = new Map();
  for (const q of colas) {
    if (!q.ip || /^AuraNet/i.test(q.nombre) || !velNum(q.bajada) || !velNum(q.subida)) continue;
    const k = velNum(q.bajada) + '/' + velNum(q.subida), g = grupos.get(k) || { bajada: velTxt(q.bajada), subida: velTxt(q.subida), usan: 0 };
    g.usan++; grupos.set(k, g);
  }
  const cola = [...grupos.values()].map((g) => {
    const ya = planes.find((p) => p.tipo === 'cola_simple' && velNum(p.bajada) === velNum(g.bajada) && velNum(p.subida) === velNum(g.subida));
    return { clave: `c:${g.bajada}/${g.subida}`, tipo: 'cola_simple', perfil: '', nombre: `Cola ${g.bajada}/${g.subida}`, bajada: g.bajada, subida: g.subida, usan: g.usan, ya: ya ? ya.nombre : null };
  }).sort((a, b) => velNum(a.bajada) - velNum(b.bajada));
  return [...pppoe.sort((a, b) => velNum(a.bajada) - velNum(b.bajada)), ...cola];
}
app.get('/routers/:id/importar/planes', permiso('planes.gestionar'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id) || r.simulacion) return res.json({ error: 'Router no disponible' });
  try { res.json({ lista: await planesParaImportar(r) }); } catch (e) { res.json({ error: e.message || 'No se pudo leer el router' }); }
});
app.post('/routers/:id/importar/planes', permiso('planes.gestionar'), express.json(), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id) || r.simulacion) return res.json({ error: 'Router no disponible' });
  try {
    const disp = new Map((await planesParaImportar(r)).filter((x) => !x.ya).map((x) => [x.clave, x]));
    const creados = [], saltados = [];
    const ins = db.prepare('INSERT INTO planes (nombre, bajada, subida, precio, perfil_pppoe, activo, tipo) VALUES (?, ?, ?, ?, ?, 1, ?)');
    for (const f of (Array.isArray(req.body.planes) ? req.body.planes : []).slice(0, 300)) {
      const x = disp.get(String(f.clave || ''));
      if (!x) { saltados.push(`${String(f.clave || '').slice(2)}: ya hay un plan con eso`); continue; }
      const nombre = String(f.nombre || '').trim().slice(0, 60) || x.nombre, precio = Number(String(f.precio || '').replace(/,/g, '')) || 0;
      if (!x.bajada || !x.subida) { saltados.push(`${nombre}: el perfil no tiene velocidad en el router (rate-limit); créalo a mano`); continue; }
      ins.run(nombre, x.bajada, x.subida, precio, x.tipo === 'pppoe' ? x.perfil : '', x.tipo);
      disp.delete(x.clave); creados.push(nombre);
    }
    if (creados.length) registrar('Planes importados del router', { usuario_id: req.usuario.id, detalle: `${r.nombre}: ${creados.join(', ')}` });
    res.json({ ok: true, creados, saltados });
  } catch (e) { res.json({ error: e.message || 'No se pudo leer el router' }); }
});
app.get('/routers/:id/importar', permiso('clientes.crear'), (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.redirect('/routers');
  const zonas = db.prepare('SELECT id, nombre, router_id FROM zonas ORDER BY nombre').all().filter((z) => !req.zonas || req.zonas.includes(z.id));
  res.render('importar', { titulo: 'Importar clientes · ' + r.nombre, r, zonas, hoy: sv.hoy() });
});
app.get('/routers/:id/importar/leer', permiso('clientes.crear'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.json({ error: 'Router no encontrado' });
  if (r.simulacion) return res.json({ error: 'El router está en modo simulación: conéctalo primero para leer sus clientes' });
  try { const { ppp, colas } = await leerParaImportar(r); const c = candidatosImportar(r, ppp, colas); c.lista.forEach((x) => delete x.mac); res.json(c); }
  catch (e) { res.json({ error: e.message || 'No se pudo leer el router' }); }
});
app.post('/routers/:id/importar', permiso('clientes.crear'), express.json({ limit: '2mb' }), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id) || r.simulacion) return res.json({ error: 'Router no disponible' });
  const filas = Array.isArray(req.body.filas) ? req.body.filas.slice(0, 2000) : [];
  if (!filas.length) return res.json({ error: 'Marca los que vas a importar' });
  const pagado = /^\d{4}-\d{2}-\d{2}$/.test(req.body.pagado_hasta || '') ? req.body.pagado_hasta : null;
  try {
    const { ppp, colas } = await leerParaImportar(r);
    const disp = new Map(candidatosImportar(r, ppp, colas).lista.map((x) => [x.clave, x]));
    const secretos = new Map(ppp.map((u) => [u.usuario, u]));
    const creados = [], saltados = [];
    const ins = db.prepare(`INSERT INTO clientes (codigo, nombre, telefono, sector, zona_id, zona, metodo_id, plan_id, router_id, pppoe_usuario, pppoe_password, ip, pagado_hasta, notas,
      portal_password_hash, conexion, mac, amarre, wifi_nombre, wifi_clave, estado) VALUES (?, ?, ?, ?, ?, (SELECT nombre FROM zonas WHERE id = ?), (SELECT metodo_id FROM zonas WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'router', ?, ?, ?)`);
    for (const f of filas) {
      const c = disp.get(String(f.clave || ''));
      if (!c) { saltados.push(`${String(f.clave || '').slice(2)}: ya es de un cliente o ya no está en el router`); continue; }
      const nombre = String(f.nombre || '').trim().slice(0, 100) || c.nombre, zona = Number(f.zona_id) || null, plan = Number(f.plan_id) || c.plan_id;
      if (!plan) { saltados.push(`${c.usuario || c.ip}: no tiene plan`); continue; }
      if (req.zonas && zona && !req.zonas.includes(zona)) { saltados.push(`${nombre}: esa zona no es tuya`); continue; }
      const s = c.tipo === 'pppoe' ? secretos.get(c.usuario) : null;
      const codigo = `C${String((db.prepare('SELECT MAX(id) m FROM clientes').get().m || 0) + 1).padStart(4, '0')}`;
      const w = config().wifi_auto === '1' ? wifiNuevo(nombre) : { wifi_nombre: null, wifi_clave: null };
      const acceso = po.hashPin(); // PIN de 6 números para su portal
      try {
        const id = Number(ins.run(codigo, nombre, String(f.telefono || '').trim() || null, String(f.sector || '').trim() || null, zona, zona, zona, plan, r.id,
          c.tipo === 'pppoe' ? c.usuario : null, s ? s.clave || null : null, c.ip || null, pagado, `Importado del router ${r.nombre}${c.comentario ? ' · ' + c.comentario : ''}`,
          acceso.hash, c.tipo, s && s.mac ? s.mac : null, w.wifi_nombre, w.wifi_clave, c.deshabilitado ? 'suspendido' : 'activo').lastInsertRowid);
        db.prepare('UPDATE clientes SET portal_pin = ? WHERE id = ?').run(acceso.pin, id);
        registrar('Cliente importado del router', { cliente_id: id, usuario_id: req.usuario.id, detalle: `${codigo} ${nombre} · ${c.usuario || c.ip} de ${r.nombre}` });
        creados.push({ id, codigo, nombre });
      } catch (e) { saltados.push(`${nombre}: ${/UNIQUE/.test(e.message) ? 'ya existe' : e.message}`); }
    }
    res.json({ ok: true, creados, saltados });
  } catch (e) { res.json({ error: e.message || 'No se pudo leer el router' }); }
});
// Vincular de una vez la ONU de los clientes PPPoE que ya están en AuraNet y no tienen ONU (por la MAC con que marcan)
app.post('/routers/:id/pppoe/vincular-onus', permiso('olt.gestionar'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id) || r.simulacion) return res.json({ error: 'Router no disponible' });
  try {
    const lista = (await conTimeout(mk.usuariosPppoe(r), 15000)).filter((u) => u.conectado && u.mac);
    const onus = onusDeRouter(r.id);
    const conOnu = new Set(onus.filter((o) => o.cliente_id).map((o) => o.cliente_id));
    let n = 0;
    for (const u of lista) {
      const c = db.prepare("SELECT id FROM clientes WHERE pppoe_usuario = ? AND estado != 'retirado'").get(u.usuario);
      if (!c || conOnu.has(c.id)) continue;
      const o = onuDeMac(onus.filter((x) => !x.cliente_id), u.mac);
      if (o && vincularOnu(o.id, c.id, req.usuario.id)) { o.cliente_id = c.id; conOnu.add(c.id); n++; }
    }
    res.json({ ok: true, texto: n ? `${n} ONU vinculada(s) a su cliente.` : 'No había ONU nuevas que vincular.' });
  } catch (e) { res.json({ error: e.message }); }
});
// Usuario PPPoE que ya existe en el router → a un cliente existente (principal o conexión adicional). No cambia la contraseña.
app.post('/routers/:id/pppoe/asignar', permiso('clientes.editar_servicio'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.status(404).json({ error: 'Router no encontrado' });
  const b = req.body, cl = db.prepare("SELECT * FROM clientes WHERE id = ? AND estado != 'retirado'").get(Number(b.cliente_id) || 0);
  if (!cl) return res.json({ error: 'Elige el cliente' });
  if (!zonaOk(req, cl.id)) return res.json({ error: 'Ese cliente es de una zona que no tienes asignada' });
  if (r.simulacion) return res.json({ error: 'El router está en modo simulación' });
  try {
    const s = (await conTimeout(mk.usuariosPppoe(r, { conClave: true, usuario: String(b.usuario || '') }), 10000)).find((x) => x.usuario === String(b.usuario || ''));
    if (!s) return res.json({ error: 'Ese usuario ya no está en el router' });
    const otro = cxs.quienUsa('pppoe_usuario', s.usuario, { clienteId: b.modo === 'adicional' ? 0 : cl.id });
    if (otro) return res.json({ error: `El usuario ${s.usuario} ya lo tiene ${otro}` });
    const pl = planPorPerfil(s.perfil);
    const onuS = s.conectado ? onuDeMac(onusDeRouter(r.id).filter((o) => !o.cliente_id), s.mac) : null;
    const ligarOnu = () => (onuS && vincularOnu(onuS.id, cl.id, req.usuario.id) ? ` Su ONU (PON ${onuS.pon} / ${onuS.onu}) quedó vinculada.` : '');
    if (b.modo === 'adicional') {
      const d = cxs.leer({ nombre: b.nombre || 'Conexión 2', router_id: r.id, plan_id: pl ? pl.id : null, conexion: 'pppoe', pppoe_usuario: s.usuario, pppoe_password: s.clave, ip: s.ipFija || '' });
      if (!d.plan_id) return res.json({ error: `El perfil "${s.perfil}" no es de ningún plan del sistema: crea el plan con ese perfil o ponle al usuario el perfil de un plan` });
      d.pppoe_usuario = s.usuario; // se respeta tal como está en el router
      const id = cxs.crear(cl.id, d), cx = db.prepare('SELECT * FROM cliente_conexiones WHERE id = ?').get(id);
      registrar('Conexión agregada', { cliente_id: cl.id, usuario_id: req.usuario.id, detalle: `${cl.codigo}-${cx.numero} ${cx.nombre}: usuario PPPoE ${s.usuario} de ${r.nombre}` });
      const txtOnu = ligarOnu();
      return res.json({ ok: true, texto: `${s.usuario} quedó como conexión ${cl.codigo}-${cx.numero} de ${cl.nombre}. No se tocó nada en el router.${txtOnu}` });
    }
    const antes = [cl.router_id && cl.router_id !== r.id ? 'otro router' : '', cl.pppoe_usuario && cl.pppoe_usuario !== s.usuario ? `usuario ${cl.pppoe_usuario}` : '', cl.conexion === 'cola' ? `cola simple${cl.ip ? ' ' + cl.ip : ''}` : ''].filter(Boolean);
    db.prepare("UPDATE clientes SET router_id = ?, conexion = 'pppoe', pppoe_usuario = ?, pppoe_password = ?, ip = ?, plan_id = COALESCE(?, plan_id), amarre = 'router' WHERE id = ?")
      .run(r.id, s.usuario, s.clave, s.ipFija || null, pl ? pl.id : null, cl.id);
    registrar('Usuario PPPoE asignado al cliente', { cliente_id: cl.id, usuario_id: req.usuario.id, detalle: `${s.usuario} de ${r.nombre}${antes.length ? ' (antes: ' + antes.join(', ') + ')' : ''}` });
    const txtOnu = ligarOnu();
    const aviso = pl ? '' : ` Ojo: el perfil "${s.perfil}" no es de ningún plan del sistema; el cliente quedó con su plan de antes. No se tocó el router.`;
    res.json({ ok: true, texto: `${cl.nombre} (${cl.codigo}) quedó con el usuario PPPoE ${s.usuario}${pl ? ' y el plan ' + pl.nombre : ''}. La contraseña y el perfil del router no se cambiaron.${txtOnu}${aviso}${antes.length ? ` Antes tenía ${antes.join(' y ')}: revisa que no quede nada viejo en el router.` : ''}` });
  } catch (e) { res.json({ error: e.message }); }
});
// Sesiones PPPoE y colas simples, con el cliente de cada una.
app.get('/routers/:id/sesiones', permiso('routers.ver'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !routerOk(req, r.id)) return res.json({ error: 'Router no encontrado' });
  if (r.simulacion) return res.json({ error: 'El router está en modo simulación: no se le consulta nada' });
  try {
    const d = await conTimeout(mk.sesionesRouter(r), 10000);
    const clis = db.prepare("SELECT id, codigo, nombre, ip, pppoe_usuario FROM clientes WHERE router_id = ? AND estado != 'retirado'").all(r.id);
    const porUsr = new Map(clis.filter((c) => c.pppoe_usuario).map((c) => [c.pppoe_usuario, c])), porIp = new Map(clis.filter((c) => c.ip).map((c) => [ipNorm(c.ip), c]));
    const ref = (c) => c ? { id: c.id, codigo: c.codigo, nombre: c.nombre } : null;
    res.json({ pppoe: d.pppoe.map((x) => ({ ...x, cliente: ref(porUsr.get(x.usuario)) })), colas: d.colas.map((q) => ({ ...q, cliente: ref(porIp.get(ipNorm(q.ip))) })), puedeGestionar: tiene(req, 'routers.gestionar') });
  } catch (e) { res.json({ error: e.message || 'No se pudo leer el router' }); }
});
app.get('/routers/:id/vivo', permiso('routers.ver'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'No existe' });
  if (r.simulacion) return res.json({ error: 'El router está en modo simulación: no se le consulta nada' });
  try { res.json(await conTimeout(mk.vivoRouter(r), 8000)); }
  catch (e) { res.json({ error: e.message || (e.errno === -111 ? 'El router rechazó la conexión al API (revisa la VPN o el servicio api)' : e.errno === -110 || e.errno === -113 ? 'No se llega al router' : 'No se pudo leer el router') }); }
});
// ---------- calidad de la red: mala señal y AP saturados ----------
app.get('/calidad', permiso('antenas.ver'), (req, res) => {
  const zonas = req.zonas || null;
  const ver = (a) => routerOk(req, a.router_id) && (!zonas || ant.visible(a, zonas));
  const aps = calidad.cargaAPs().filter(ver);
  const idsAP = new Set(aps.map((a) => a.id));
  const malos = calidad.malaSenal().filter((m) => idsAP.has(m.antena_id));
  const apSel = req.query.ap ? aps.find((a) => a.id === Number(req.query.ap)) : null;
  const frec = calidad.frecuencias().filter(ver);
  const lanMal = calidad.lanMala().filter((m) => idsAP.has(m.antena_id));
  const verCli = (x) => !x.antena_id || idsAP.has(x.antena_id);
  const apagados = calidad.apagadosAhora().filter(verCli), apagRes = calidad.apagadosResumen(30);
  res.render('calidad', { aps, malos, lanMal, apagados, apagRes, apSel, frec, hist: apSel ? calidad.historialAP(apSel.id, 24) : [], u: calidad.umbrales() });
});
// ---------- cambiar la frecuencia de un AP o enlace ----------
function antenaVisible(req, id) {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(id);
  if (!a || !routerOk(req, a.router_id) || (req.zonas && !ant.visible(a, req.zonas))) return null;
  return a;
}
app.get('/antenas/:id/canal', permiso('antenas.gestionar'), (req, res) => {
  const a = antenaVisible(req, Number(req.params.id));
  if (!a) return res.redirect('/antenas');
  let d = {}; try { d = JSON.parse(a.ultima || '{}'); } catch { /* nada */ }
  const f = calidad.frecuencias().find((x) => x.id === a.id) || null;
  const r = a.router_id ? db.prepare('SELECT nombre, simulacion FROM routers WHERE id = ?').get(a.router_id) : null;
  res.render('canal', { diag: diagnosticos.get(llaveBase(a.id)) || null, a, d, f, r, trabajo: canal.estado(a.id), historial: canal.historial(a.id), sugerida: Number(req.query.f) || (f && f.sugerida && f.sugerida.frecuencia) || '', espera: canal.ESPERA_SEG });
});
app.get('/antenas/:id/canal/estado', permiso('antenas.gestionar'), (req, res) => {
  const a = antenaVisible(req, Number(req.params.id));
  res.json(a ? canal.estado(a.id) || {} : {});
});
app.post('/antenas/:id/canal/diagnostico', permiso('antenas.gestionar'), async (req, res) => {
  const a = antenaVisible(req, Number(req.params.id));
  if (!a) return res.redirect('/antenas');
  try { diagnosticos.set(llaveBase(a.id), { ts: Date.now(), texto: await conTimeout(canal.diagnostico(a.id), 40000) }); }
  catch (e) { diagnosticos.set(llaveBase(a.id), { ts: Date.now(), texto: 'ERROR: ' + e.message }); }
  res.redirect(`/antenas/${a.id}/canal#diagnostico`);
});
const diagnosticos = new Map();
app.post('/antenas/:id/canal', permiso('antenas.gestionar'), (req, res) => {
  const a = antenaVisible(req, Number(req.params.id));
  if (!a) return res.redirect('/antenas');
  try {
    if (!req.body.confirmo) throw new Error('Marca la casilla para confirmar que revisaste la lista de frecuencias de los clientes');
    canal.cambiar(a.id, req.body.frecuencia, req.usuario.id, req.body.ancho);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/antenas/${a.id}/canal`);
});

app.post('/calidad/ajustes', permiso('config.gestionar'), (req, res) => {
  const b = req.body, put = db.prepare('INSERT OR REPLACE INTO config (valor, clave) VALUES (?, ?)');
  const n = (v, min, max, def) => { const x = Number(v); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : def; };
  put.run(String(n(b.calidad_senal, -95, -40, -75)), 'calidad_senal');
  put.run(String(n(b.calidad_ccq, 10, 100, 70)), 'calidad_ccq');
  put.run(String(n(b.calidad_uso, 30, 100, 80)), 'calidad_uso');
  put.run(b.calidad_avisar ? '1' : '0', 'calidad_avisar');
  flash(req, 'ok', 'Umbrales de calidad guardados');
  res.redirect('/calidad');
});

// ---------- vigilancia (dejar de vigilar un equipo movido, retirado o en mantenimiento) ----------
app.post('/vigilancia/:tipo/:id/:accion', (req, res) => {
  const { tipo, accion } = req.params, id = Number(req.params.id);
  const perm = tipo === 'router' ? 'routers.gestionar' : tipo === 'antena' ? 'antenas.gestionar' : null;
  const volverA = tipo === 'router' ? `/routers/${id}/ver` : `/antenas/${id}`;
  if (!perm || !['pausar', 'reanudar'].includes(accion)) return res.redirect('/');
  if (!tiene(req, perm) && !tiene(req, 'tickets.atender')) { flash(req, 'error', 'No tienes permiso para esto'); return volver(req, res, volverA); }
  const eq = db.prepare(`SELECT * FROM ${tipo === 'router' ? 'routers' : 'antenas'} WHERE id = ?`).get(id);
  if (!eq || !routerOk(req, tipo === 'router' ? eq.id : eq.router_id)) { flash(req, 'error', 'Equipo no encontrado'); return res.redirect('/'); }
  try {
    if (accion === 'pausar') {
      const motivo = String(req.body.motivo || '').trim();
      if (!motivo) throw new Error('Escribe el motivo (por ejemplo: se movió a otro sector, se retiró, mantenimiento)');
      caidas.dejarDeVigilar(tipo, id, motivo, req.usuario.id);
      flash(req, 'ok', `${eq.nombre} ya no se vigila: no habrá avisos ni tickets hasta que lo vuelvas a activar. Si tenía una alerta abierta, se cerró.`);
    } else {
      caidas.volverAVigilar(tipo, id, req.usuario.id);
      flash(req, 'ok', `${eq.nombre} se vigila otra vez.`);
    }
  } catch (e) { flash(req, 'error', e.message); }
  volver(req, res, volverA);
});

// ---------- reglas de suspensión en el router ----------
async function destinoAviso(req) {
  const host = String(process.env.DOMINIO || req.get('host') || '').replace(/:\d+$/, '');
  const { address } = await require('dns').promises.lookup(host, { family: 4 });
  return { host, ip: address };
}
app.get('/routers/:id/corte', permiso('routers.gestionar'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r) return res.redirect('/routers');
  let destino = null, estado = null, error = null;
  try { destino = await destinoAviso(req); } catch (e) { error = `No se pudo averiguar la IP del servidor: ${e.message}`; }
  if (!r.simulacion) { try { estado = await conTimeout(mk.revisarCorte(r), 10000); } catch (e) { error = e.message || 'No se pudo leer el router'; } }
  res.render('router_corte', { r, destino, estado, error, script: destino ? mk.scriptCorte(r, destino) : '' });
});
app.post('/routers/:id/corte/instalar', permiso('routers.gestionar'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r) return res.redirect('/routers');
  try {
    const x = await conTimeout(mk.instalarCorte(r, await destinoAviso(req)), 30000);
    registrar('Reglas de suspensión instaladas', { usuario_id: req.usuario.id, detalle: `${r.nombre}: ${x.pasos.join('. ')}` });
    flash(req, x.simulado ? 'error' : 'ok', x.simulado ? `${r.nombre} está en modo simulación: no se instaló nada` : `Reglas instaladas en ${r.nombre}. ${x.pasos.join('. ')}`);
  } catch (e) { flash(req, 'error', `No se pudieron instalar: ${e.message}`); }
  res.redirect(`/routers/${r.id}/corte`);
});
app.post('/routers/:id/corte/quitar', permiso('routers.gestionar'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r) return res.redirect('/routers');
  try {
    const x = await conTimeout(mk.quitarCorte(r), 20000);
    registrar('Reglas de suspensión quitadas', { usuario_id: req.usuario.id, detalle: `${r.nombre}: ${x.pasos.join('. ')}` });
    flash(req, 'ok', x.pasos.join('. '));
  } catch (e) { flash(req, 'error', `No se pudieron quitar: ${e.message}`); }
  res.redirect(`/routers/${r.id}/corte`);
});

app.post('/routers/:id/reiniciar', permiso('routers.gestionar', 'routers.reiniciar'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r) return res.redirect('/routers');
  try {
    const x = await conTimeout(mk.reiniciar(r), 15000);
    registrar('Router reiniciado', { usuario_id: req.usuario.id, detalle: r.nombre });
    flash(req, x.simulado ? 'error' : 'ok', x.simulado ? `${r.nombre} está en modo simulación: no se le envió nada` : `${r.nombre} se está reiniciando. ${x.pasos.join(' ')}. Vuelve en 1 a 2 minutos; la VPN se reconecta sola.`);
  } catch (e) { flash(req, 'error', `No se pudo reiniciar ${r.nombre}: ${e.message}`); }
  res.redirect('/routers');
});
app.post('/antenas/:id/reiniciar', permiso('antenas.reiniciar'), async (req, res) => {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(req.params.id);
  if (!a) return res.redirect('/antenas');
  try {
    await conTimeout(ant.reiniciar(a.id), 25000);
    registrar('Antena reiniciada', { usuario_id: req.usuario.id, cliente_id: a.cliente_id, detalle: `${a.nombre} (${a.ip})` });
    flash(req, 'ok', `${a.nombre} se está reiniciando. Vuelve a conectar en 1 a 2 minutos.`);
  } catch (e) { flash(req, 'error', `No se pudo reiniciar ${a.nombre}: ${e.message}`); }
  volver(req, res, `/antenas/${a.id}`);
});
app.post('/estaciones/:id/leer', permiso('antenas.ver'), async (req, res) => {
  const e0 = db.prepare('SELECT e.*, a.router_id FROM estaciones e JOIN antenas a ON a.id = e.antena_id WHERE e.id = ?').get(req.params.id);
  if (!e0) return res.redirect('/antenas');
  if (!routerOk(req, e0.router_id)) { flash(req, 'error', 'No tienes acceso a este equipo'); return volver(req, res, '/antenas'); }
  try {
    const r = await conTimeout(ant.leerEstacion(e0.id, { config, mk }), 60000);
    const lan = ant.leerLan(r.e.lan), txtLan = lan.length ? lan.map((p) => (p.conectado ? `LAN ${p.velocidad || ''}${p.velocidad ? ' Mbps' : ''} conectado` : 'LAN desconectado')).join(', ') : 'sin datos del LAN';
    if (!r.e.conectada) flash(req, 'error', `${r.e.nombre || r.e.mac}: el AP no lo ve conectado ahora.${r.ap && r.ap.error ? ' (' + r.ap.error + ')' : ''}`);
    else flash(req, r.aviso && !r.directo ? 'error' : 'ok', `Leída ahora: señal ${r.e.senal ?? '—'} dBm · ${txtLan}${r.aviso && !r.directo ? `. No se pudo leer la antena del cliente directamente: ${r.aviso}` : ''}`);
  } catch (er) { flash(req, 'error', `No se pudo leer ${e0.nombre || e0.mac}: ${er.message}`); }
  volver(req, res, e0.cliente_id && /\/clientes\//.test(req.get('referer') || '') ? `/clientes/${e0.cliente_id}` : `/antenas/${e0.antena_id}`);
});
app.post('/estaciones/:id/reiniciar', permiso('antenas.reiniciar'), async (req, res) => {
  const e = db.prepare('SELECT e.*, a.router_id, a.zona_id, a.zonas_extra, a.cliente_id ap_cliente FROM estaciones e JOIN antenas a ON a.id = e.antena_id WHERE e.id = ?').get(req.params.id);
  if (!e) return res.redirect('/antenas');
  const ap = db.prepare('SELECT * FROM antenas WHERE id = ?').get(e.antena_id);
  const zonaCli = e.cliente_id ? (db.prepare('SELECT zona_id FROM clientes WHERE id = ?').get(e.cliente_id) || {}).zona_id : null;
  const zonas = req.zonas || null;
  if (!routerOk(req, e.router_id) || (zonas && !ant.visible(ap, zonas) && !zonas.includes(zonaCli))) { flash(req, 'error', 'No tienes acceso a este equipo'); return volver(req, res, '/antenas'); }
  try {
    const x = await conTimeout(ant.reiniciarEstacion(e.id, { config, mk }), 45000);
    registrar('Antena de cliente reiniciada', { usuario_id: req.usuario.id, cliente_id: e.cliente_id, detalle: `${x.equipo} (${x.ip})` });
    flash(req, 'ok', `${x.equipo} se está reiniciando. Vuelve en 1 a 2 minutos.`);
  } catch (er) { flash(req, 'error', `No se pudo reiniciar ${e.nombre || e.mac}: ${er.message}`); }
  volver(req, res, e.cliente_id && /\/clientes\//.test(req.get('referer') || '') ? `/clientes/${e.cliente_id}` : `/antenas/${e.antena_id}`);
});
app.get('/antenas/:id/crudo', permiso('antenas.gestionar'), (req, res) => res.json(ant.crudos.get(llaveBase(Number(req.params.id))) || { aviso: 'Pulsa Leer ahora primero' }));
app.post('/antenas/:id/leer', permiso('antenas.ver'), async (req, res) => {
  try { const l = await conTimeout(ant.leerAntena(Number(req.params.id)), 20000); flash(req, 'ok', `Leída ahora: señal ${l.senal ?? '—'} dBm`); }
  catch (e) { flash(req, 'error', `No se pudo leer: ${e.message}`); }
  volver(req, res, `/antenas/${req.params.id}`);
});
app.post('/antenas/:id/acceso', permiso('antenas.gestionar'), async (req, res) => {
  try {
    const r = await conTimeout(ant.prepararAcceso(Number(req.params.id)), 15000);
    let txt = r.pasos.join(' · ');
    try { const l = await conTimeout(ant.leerAntena(Number(req.params.id)), 20000); txt += `. Conectó: señal ${l.senal ?? '—'} dBm`; } catch (e) { txt += `. Todavía no se pudo leer: ${e.message}`; }
    flash(req, 'ok', txt);
  } catch (e) { db.prepare('UPDATE antenas SET error = ? WHERE id = ?').run(e.message, Number(req.params.id)); flash(req, 'error', e.message); }
  res.redirect(`/antenas/${req.params.id}`);
});
app.post('/antenas/:id/eliminar', permiso('antenas.gestionar'), async (req, res) => {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(req.params.id);
  if (a) {
    await ant.quitarAcceso(a);
    // Lo que dependía de ella: lecturas fuera; tickets y otras antenas quedan sin ella (no se pierden)
    const borrar = (sql) => { try { db.prepare(sql).run(a.id); } catch { /* tabla que no existe */ } };
    for (const t of ['antena_lecturas', 'estaciones', 'ap_carga', 'cambios_canal', 'alertas_calidad']) borrar(`DELETE FROM ${t} WHERE antena_id = ?`);
    borrar("DELETE FROM vig_estado WHERE tipo = 'antena' AND equipo_id = ?");
    borrar("UPDATE vig_caidas SET fin = COALESCE(fin, strftime('%s','now')) WHERE tipo = 'antena' AND equipo_id = ?");
    for (const [t, c] of [['tickets', 'antena_id'], ['apagados', 'antena_id'], ['antenas', 'enlace_id']]) borrar(`UPDATE ${t} SET ${c} = NULL WHERE ${c} = ?`);
    db.prepare('DELETE FROM antenas WHERE id = ?').run(a.id);
    registrar('Antena eliminada', { usuario_id: req.usuario.id, detalle: `${a.nombre} (${a.ip})` });
    flash(req, 'ok', `Se eliminó la antena ${a.nombre}`);
  }
  res.redirect('/antenas');
});

// ---------- tickets (averías) ----------
// Qué tickets ve cada quien: todos (según sus zonas), o solo los suyos y los libres de sus zonas.
function ticketsSql(req) {
  const z = req.zonas ? ` AND (t.cliente_id IS NULL OR c.zona_id IN (${req.zonas.join(',')}))` : '';
  if (tiene(req, 'tickets.ver')) return z;
  const me = Number(req.usuario.id);
  if (tiene(req, 'tickets.atender')) return ` AND (t.asignado_id = ${me} OR t.creado_por = ${me} OR (t.asignado_id IS NULL${z}))`;
  return ` AND t.creado_por = ${me}`;
}
function ticketVisible(req, id) {
  return !!db.prepare(`SELECT t.id FROM tickets t LEFT JOIN clientes c ON c.id = t.cliente_id WHERE t.id = ? ${ticketsSql(req)}`).get(id);
}
const equipoAtiende = () => db.prepare('SELECT u.id, u.nombre, u.permisos_propios, r.permisos rol_permisos, r.sistema FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1 ORDER BY u.nombre').all()
  .filter((u) => { if (u.sistema) return true; let p = permisosDeRol({ permisos: u.rol_permisos }); if (u.permisos_propios) { try { p = JSON.parse(u.permisos_propios); } catch { /* rol */ } } return p.includes('tickets.atender'); })
  .map((u) => ({ id: u.id, nombre: u.nombre }));
// ---------- Instalaciones y ventas ----------
const ins = require('./instalaciones');
const PERM_INS = ['instalaciones.ver', 'instalaciones.vender', 'instalaciones.instalar'];
const insTodas = (req) => tiene(req, 'instalaciones.ver');
// Puede ver esta: todas, o la vendió/registró, o le toca instalarla
const insMia = (req, i) => i && (insTodas(req) || [i.vendedor_id, i.creado_por, i.tecnico_id].includes(req.usuario.id));
const insTecnicos = () => db.prepare('SELECT id, nombre FROM usuarios WHERE activo = 1 AND espejo_de IS NULL ORDER BY nombre').all();
function insOpciones() {
  const o = opcionesForm();
  return { planes: o.planes, zonas: db.prepare('SELECT id, nombre FROM zonas ORDER BY nombre').all(), sectores: o.sectores, equipo: insTecnicos(), ESTADOS: ins.ESTADOS };
}
app.get('/instalaciones', permiso(...PERM_INS), (req, res) => {
  const v = ['abiertas', 'venta', 'agendada', 'instalada', 'cancelada', 'todas'].includes(req.query.v) ? req.query.v : 'abiertas';
  const q = String(req.query.q || '').trim().slice(0, 60);
  const o = { usuarioId: req.usuario.id, verTodas: insTodas(req) };
  res.render('instalaciones', { titulo: 'Instalaciones y ventas', v, q, lista: ins.lista({ ...o, estado: v === 'todas' ? null : v, q }), conteo: ins.conteo(o), hoy: sv.hoy(),
    puedeVender: tiene(req, 'instalaciones.vender') || insTodas(req), ...insOpciones() });
});
app.get('/instalaciones/nueva', permiso('instalaciones.vender', 'instalaciones.ver'), (req, res) => {
  res.render('instalacion', { titulo: 'Nueva venta', i: { vendedor_id: req.usuario.id, costo: Number(config().instalacion_costo) || 0 }, volver: ['cobros', 'oficina'].includes(req.query.volver) ? req.query.volver : null, nueva: true, error: null, pu: { gestionar: insTodas(req) }, precio: null, ...insOpciones() });
});
app.post('/instalaciones', permiso('instalaciones.vender', 'instalaciones.ver'), (req, res) => {
  const b = { ...req.body };
  if (!insTodas(req)) { b.vendedor_id = req.usuario.id; delete b.tecnico_id; } // el vendedor no agenda
  try {
    const id = ins.crear(b, req.usuario.id);
    if (ins.obtener(id).estado === 'venta') ins.avisarOficina(id, req.usuario.id);
    flash(req, 'ok', `Venta #${id} registrada${ins.obtener(id).estado === 'agendada' ? ' y agendada (se le avisó al técnico)' : '. La oficina la agenda con un técnico'}`);
    res.redirect(b.volver === 'cobros' ? '/cobros' : b.volver === 'oficina' ? '/oficina' : `/instalaciones/${id}`);
  } catch (e) {
    res.render('instalacion', { titulo: 'Nueva venta', i: { ...ins.leer(b), tecnico_id: b.tecnico_id, fecha: b.fecha, hora: b.hora }, volver: ['cobros', 'oficina'].includes(b.volver) ? b.volver : null, nueva: true, error: e.message, pu: { gestionar: insTodas(req) }, precio: null, ...insOpciones() });
  }
});
app.get('/instalaciones/:id', permiso(...PERM_INS), (req, res) => {
  const i = ins.obtener(req.params.id);
  if (!insMia(req, i)) return res.status(404).render('403', { mensaje: 'Instalación no encontrada' });
  const esTec = i.tecnico_id === req.usuario.id && tiene(req, 'instalaciones.instalar');
  const puede = { gestionar: insTodas(req), editar: insTodas(req) || (i.vendedor_id === req.usuario.id && i.estado === 'venta'), cerrar: insTodas(req) || esTec,
    crearCliente: tiene(req, 'clientes.crear'), verCliente: tiene(req, 'clientes.ver') };
  let tecInv = { materiales: [], equipos: [] }, almacen = [], disponibles = [];
  if (ins.ABIERTAS.includes(i.estado) && puede.cerrar) {
    try {
      tecInv = (i.tecnico_id && inv.porTecnico().find((t) => t.id === i.tecnico_id)) || tecInv;
      almacen = inv.materiales().filter((m) => m.almacen > 0).map((m) => ({ id: m.id, nombre: m.nombre, unidad: m.unidad, cantidad: Math.round(m.almacen * 100) / 100 }));
      disponibles = inv.equipos({ estado: 'disponible' }).map((e) => ({ id: e.id, txt: [e.tipo, e.marca, e.modelo, e.serie || e.mac].filter(Boolean).join(' · ') }));
    } catch { /* sin inventario */ }
  }
  let cierre = null; try { cierre = i.cierre ? JSON.parse(i.cierre) : null; } catch { /* viejo */ }
  if (cierre) { const ms = inv.materiales(); cierre.materialesTxt = (cierre.materiales || []).map((x) => { const m = ms.find((y) => y.id === x.material_id); return m ? `${x.cantidad} ${m.unidad} ${m.nombre}` : null; }).filter(Boolean);
    cierre.equiposTxt = (cierre.equipos || []).map((id) => { const e = inv.equipo(id); return e ? [e.tipo, e.marca, e.modelo, e.serie || e.mac].filter(Boolean).join(' · ') : null; }).filter(Boolean); }
  res.render('instalacion', { titulo: `Instalación #${i.id}`, i, nueva: false, error: null, pu: puede, tecInv, almacen, disponibles, cierre, precio: ins.precioDe(i), hoy: sv.hoy(), ...insOpciones() });
});
const insAccion = (fn) => (req, res) => {
  const i = ins.obtener(req.params.id);
  if (!insMia(req, i)) return res.status(404).render('403', { mensaje: 'Instalación no encontrada' });
  try { const msg = fn(req, i); if (msg) flash(req, 'ok', msg); } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/instalaciones/${i.id}`);
};
app.post('/instalaciones/:id', permiso(...PERM_INS), insAccion((req, i) => {
  if (!(insTodas(req) || (i.vendedor_id === req.usuario.id && i.estado === 'venta'))) throw new Error('No puedes editar esta instalación');
  const b = { ...req.body }; if (!insTodas(req)) b.vendedor_id = i.vendedor_id;
  ins.editar(i.id, b, req.usuario.id); return 'Cambios guardados';
}));
app.post('/instalaciones/:id/agendar', permiso('instalaciones.ver'), insAccion((req, i) => { const n = ins.agendar(i.id, req.body, req.usuario.id); return `Agendada con ${n.tecnico}${n.tecnico_id !== req.usuario.id ? '; se le avisó' : ''}`; }));
app.post('/instalaciones/:id/cancelar', permiso('instalaciones.ver'), insAccion((req, i) => { ins.cancelar(i.id, req.body.motivo, req.usuario.id); return 'Instalación cancelada'; }));
app.post('/instalaciones/:id/reabrir', permiso('instalaciones.ver'), insAccion((req, i) => { ins.reabrir(i.id, req.usuario.id); return 'Instalación reabierta'; }));
app.post('/instalaciones/:id/cliente', permiso(...PERM_INS), insAccion((req, i) => {
  if (!(insTodas(req) || i.tecnico_id === req.usuario.id)) throw new Error('No puedes cambiar esta instalación');
  const b = String(req.body.cliente || '').trim();
  const c = db.prepare("SELECT id FROM clientes WHERE codigo = ? COLLATE NOCASE OR id = ?").get(b, Number(req.body.cliente_id) || -1);
  if (!c) throw new Error('No encontré ese cliente. Pon su código, por ejemplo C0012');
  ins.vincular(i.id, c.id, req.usuario.id); return 'Cliente puesto en la instalación';
}));
app.post('/instalaciones/:id/cerrar', permiso('instalaciones.instalar', 'instalaciones.ver'), insAccion((req, i) => {
  if (!(insTodas(req) || i.tecnico_id === req.usuario.id)) throw new Error('Esta instalación le toca a otro técnico');
  const n = ins.cerrar(i.id, req.body, req.usuario.id);
  return `Instalación cerrada${n.factura_numero ? '. Se facturó la instalación: ' + n.factura_numero : ''}`;
}));

app.get('/tickets', permiso('tickets.ver', 'tickets.atender', 'tickets.crear'), (req, res) => {
  const filtro = ['abiertos', 'mios', 'sin_asignar', 'urgentes', 'resueltos', 'todos'].includes(req.query.filtro) ? req.query.filtro : 'abiertos';
  const q = String(req.query.q || '').trim();
  const cond = [], args = [];
  if (filtro === 'abiertos') cond.push("t.estado IN ('abierto','en_proceso','en_espera')");
  if (filtro === 'mios') { cond.push("t.asignado_id = ? AND t.estado IN ('abierto','en_proceso','en_espera')"); args.push(req.usuario.id); }
  if (filtro === 'sin_asignar') cond.push("t.asignado_id IS NULL AND t.estado IN ('abierto','en_proceso','en_espera')");
  if (filtro === 'urgentes') cond.push("t.prioridad IN ('urgente','alta') AND t.estado IN ('abierto','en_proceso','en_espera')");
  if (filtro === 'resueltos') cond.push("t.estado IN ('resuelto','cancelado')");
  if (req.query.categoria && tk.CATEGORIAS[req.query.categoria]) { cond.push('t.categoria = ?'); args.push(req.query.categoria); }
  if (q) { cond.push('(t.numero LIKE ? OR c.nombre LIKE ? OR c.codigo LIKE ? OR t.descripcion LIKE ? OR t.lugar LIKE ?)'); args.push(...Array(5).fill(`%${q}%`)); }
  const lista = db.prepare(`SELECT t.*, c.nombre cliente, c.codigo, c.telefono, z.nombre zona, a.nombre asignado FROM tickets t
    LEFT JOIN clientes c ON c.id = t.cliente_id LEFT JOIN zonas z ON z.id = COALESCE(c.zona_id, t.zona_id) LEFT JOIN usuarios a ON a.id = t.asignado_id
    WHERE 1 ${ticketsSql(req)} ${cond.length ? 'AND ' + cond.join(' AND ') : ''}
    ORDER BY CASE WHEN t.estado IN ('abierto','en_proceso','en_espera') THEN 0 ELSE 1 END,
      CASE t.prioridad WHEN 'urgente' THEN 0 WHEN 'alta' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.creado ${filtro === 'resueltos' || filtro === 'todos' ? 'DESC' : 'ASC'} LIMIT 300`).all(...args);
  res.render('tickets', { lista, filtro, q, categoria: req.query.categoria || '', est: tk.estadisticas(ticketsSql(req)), T: tk,
    mios: db.prepare(`SELECT COUNT(*) n FROM tickets t WHERE asignado_id = ? AND estado IN ('abierto','en_proceso','en_espera')`).get(req.usuario.id).n });
});
app.get('/tickets/nuevo', permiso('tickets.crear'), (req, res) => {
  const c = req.query.cliente ? db.prepare(`SELECT c.id, c.codigo, c.nombre, c.telefono, c.direccion, c.ip, c.estado, p.nombre plan FROM clientes c LEFT JOIN planes p ON p.id = c.plan_id WHERE c.id = ?`).get(req.query.cliente) : null;
  if (c) c.contactos = db.prepare('SELECT id, nombre, relacion, telefono FROM contactos_cliente WHERE cliente_id = ? AND puede_reportar = 1 ORDER BY nombre').all(c.id);
  if (c && !zonaOk(req, c.id)) return res.status(403).render('403', { mensaje: 'Ese cliente es de una zona que no tienes asignada' });
  res.render('ticket_form', { c, d: {}, T: tk, equipo: tiene(req, 'tickets.asignar') ? equipoAtiende() : [], error: null, volver: ['cobros', 'oficina'].includes(req.query.volver) ? req.query.volver : '', ...opcionesTicket(req) });
});
// Quién reporta la avería: el titular, un contacto autorizado o otra persona.
function quienReporta(b) {
  if (/^\d+$/.test(String(b.reporta || ''))) {
    const k = db.prepare('SELECT * FROM contactos_cliente WHERE id = ?').get(Number(b.reporta));
    if (k) return { contacto_id: k.id, reporta_nombre: k.nombre, reporta_relacion: k.relacion, reporta_telefono: k.telefono };
  }
  if (b.reporta === 'otro') return { reporta_nombre: String(b.r_nombre || '').trim() || null, reporta_relacion: String(b.r_relacion || '').trim() || null, reporta_telefono: String(b.r_telefono || '').trim() || null };
  return {};
}
function opcionesTicket(req) {
  return {
    zonasT: db.prepare('SELECT id, nombre FROM zonas ORDER BY nombre').all().filter((z) => !req.zonas || req.zonas.includes(z.id)),
    antenasT: db.prepare("SELECT * FROM antenas WHERE tipo != 'cpe' ORDER BY nombre").all().filter((a) => ant.visible(a, req.zonas)).map((a) => ({ id: a.id, nombre: a.nombre })),
    routersT: db.prepare('SELECT id, nombre FROM routers ORDER BY nombre').all().filter((r) => routerOk(req, r.id)),
    totalClientes: db.prepare(`SELECT COUNT(*) n FROM clientes c WHERE estado != 'retirado' ${zonaSql(req)}`).get().n,
  };
}
app.get('/tickets/afectados', permiso('tickets.crear', 'tickets.ver', 'tickets.atender'), (req, res) => {
  const l = tk.afectados({ zona_id: Number(req.query.zona) || null, antena_id: Number(req.query.antena) || null, router_id: Number(req.query.router) || null })
    .filter((c) => zonaOk(req, c.id));
  res.json({ n: l.length, conTelefono: l.filter((c) => c.telefono).length });
});
app.get('/tickets/buscar-cliente', permiso('tickets.crear'), (req, res) => {
  const q = String(req.query.q || '').trim();
  res.json(listaClientes(q, 'todos', req).slice(0, q ? 12 : 8).map((c) => ({ id: c.id, codigo: c.codigo, nombre: c.nombre, telefono: c.telefono, direccion: c.direccion, ip: c.ip, estado: c.estado, plan: c.plan,
    contactos: db.prepare('SELECT id, nombre, relacion, telefono FROM contactos_cliente WHERE cliente_id = ? AND puede_reportar = 1 ORDER BY nombre').all(c.id) })));
});
app.post('/tickets', permiso('tickets.crear'), (req, res) => {
  const b = req.body;
  const d = { cliente_id: Number(b.cliente_id) || null, categoria: b.categoria, prioridad: b.prioridad, descripcion: b.descripcion, lugar: b.lugar,
    zona_id: Number(b.zona_id) || null, antena_id: Number(b.antena_id) || null, router_id: Number(b.router_id) || null,
    ...quienReporta(b),
    asignado_id: tiene(req, 'tickets.asignar') && Number(b.asignado_id) ? Number(b.asignado_id) : (b.tomar && tiene(req, 'tickets.atender') ? req.usuario.id : null) };
  try {
    if (d.cliente_id && !zonaOk(req, d.cliente_id)) throw new Error('Ese cliente es de una zona que no tienes asignada');
    if (d.cliente_id && b.reporta === 'otro' && !d.reporta_nombre) throw new Error('Escribe el nombre de quien reporta');
    if (d.cliente_id && b.reporta === 'otro' && b.guardar_contacto) {
      d.contacto_id = guardarContacto(d.cliente_id, { c_nombre: d.reporta_nombre, c_relacion: d.reporta_relacion, c_telefono: d.reporta_telefono, c_reportar: 1 }, req.usuario.id);
    }
    if (d.contacto_id && !db.prepare('SELECT 1 FROM contactos_cliente WHERE id = ? AND cliente_id = ?').get(d.contacto_id, d.cliente_id)) d.contacto_id = null;
    const t = tk.crear(d, req.usuario.id);
    flash(req, 'ok', `Ticket ${t.numero} creado${t.asignado ? ' y asignado a ' + t.asignado : '. Se avisó a los técnicos'}`);
    res.redirect(req.body.volver === 'cobros' ? '/cobros' : req.body.volver === 'oficina' ? '/oficina' : `/tickets/${t.id}`);
  } catch (e) {
    const c = d.cliente_id ? db.prepare('SELECT c.id, c.codigo, c.nombre, c.telefono, c.direccion, c.ip, c.estado FROM clientes c WHERE id = ?').get(d.cliente_id) : null;
    if (c) c.contactos = db.prepare('SELECT id, nombre, relacion, telefono FROM contactos_cliente WHERE cliente_id = ? AND puede_reportar = 1 ORDER BY nombre').all(c.id);
    res.render('ticket_form', { c, d, T: tk, equipo: tiene(req, 'tickets.asignar') ? equipoAtiende() : [], volver: ['cobros', 'oficina'].includes(req.body.volver) ? req.body.volver : '', error: e.message, ...opcionesTicket(req) });
  }
});
app.get('/tickets/:id', permiso('tickets.ver', 'tickets.atender', 'tickets.crear'), (req, res) => {
  const id = Number(req.params.id);
  if (!ticketVisible(req, id)) return res.status(403).render('403', { mensaje: 'No tienes acceso a ese ticket' });
  const t = tk.obtener(id);
  db.prepare('UPDATE avisos SET leido = 1 WHERE usuario_id = ? AND ticket_id = ?').run(req.usuario.id, id);
  const eventos = db.prepare('SELECT e.*, u.nombre quien FROM ticket_eventos e LEFT JOIN usuarios u ON u.id = e.usuario_id WHERE ticket_id = ? ORDER BY e.fecha, e.id').all(id);
  const cli = t.cliente_id ? db.prepare(`SELECT c.*, p.nombre plan, r.nombre router FROM clientes c LEFT JOIN planes p ON p.id = c.plan_id LEFT JOIN routers r ON r.id = c.router_id WHERE c.id = ?`).get(t.cliente_id) : null;
  const est = cli ? db.prepare('SELECT e.*, a.nombre antena FROM estaciones e JOIN antenas a ON a.id = e.antena_id WHERE e.cliente_id = ?').get(cli.id) : null;
  const previos = cli ? db.prepare('SELECT id, numero, categoria, estado, creado FROM tickets WHERE cliente_id = ? AND id != ? ORDER BY creado DESC LIMIT 5').all(cli.id, id) : [];
  const deuda = cli ? fac.deuda(cli.id) : null;
  const afect = !cli ? tk.afectados(t).filter((c) => zonaOk(req, c.id)) : [];
  const caidaT = caidas.caidaDeTicket(t.id);
  res.render('ticket', { caidaT, afect, t, eventos, cli, est, previos, deuda, T: tk, equipo: tiene(req, 'tickets.asignar') ? equipoAtiende() : [],
    puedeAtender: tiene(req, 'tickets.atender') && (!t.asignado_id || t.asignado_id === req.usuario.id || tiene(req, 'tickets.asignar')) });
});
function accionTicket(fn) {
  return (req, res) => {
    const id = Number(req.params.id);
    if (!ticketVisible(req, id)) return res.status(403).render('403', { mensaje: 'No tienes acceso a ese ticket' });
    const t = tk.obtener(id);
    try { const m = fn(req, t); if (m) flash(req, 'ok', m); } catch (e) { flash(req, 'error', e.message); }
    res.redirect(req.body.volver === 'tecnico' ? '/tecnico' : `/tickets/${id}`);
  };
}
const puedeTocar = (req, t) => {
  if (tiene(req, 'tickets.asignar')) return;
  if (!tiene(req, 'tickets.atender')) throw new Error('No puedes atender tickets');
  if (t.asignado_id && t.asignado_id !== req.usuario.id) throw new Error(`Este ticket lo tiene ${t.asignado}`);
};
app.post('/tickets/:id/tomar', permiso('tickets.atender'), accionTicket((req, t) => {
  if (t.asignado_id && t.asignado_id !== req.usuario.id && !tiene(req, 'tickets.asignar')) throw new Error(`Ya lo tiene ${t.asignado}`);
  tk.asignar(t.id, req.usuario.id, req.usuario.id); return 'El ticket es tuyo';
}));
app.post('/tickets/:id/asignar', permiso('tickets.asignar'), accionTicket((req, t) => { tk.asignar(t.id, Number(req.body.asignado_id) || null, req.usuario.id); return 'Asignación guardada'; }));
app.post('/tickets/:id/estado', permiso('tickets.atender', 'tickets.asignar'), accionTicket((req, t) => {
  puedeTocar(req, t);
  if (!t.asignado_id && ['en_proceso', 'resuelto'].includes(req.body.estado) && tiene(req, 'tickets.atender')) tk.asignar(t.id, req.usuario.id, req.usuario.id);
  tk.cambiarEstado(t.id, req.body.estado, req.usuario.id, req.body.solucion); return `Ticket ${tk.ESTADOS[req.body.estado].toLowerCase()}`;
}));
app.post('/tickets/:id/nota', permiso('tickets.ver', 'tickets.atender', 'tickets.crear'), accionTicket((req, t) => { tk.nota(t.id, req.body.texto, req.usuario.id); return 'Nota agregada'; }));
app.post('/tickets/:id/prioridad', permiso('tickets.atender', 'tickets.asignar'), accionTicket((req, t) => { puedeTocar(req, t); tk.cambiarPrioridad(t.id, req.body.prioridad, req.usuario.id); return 'Prioridad cambiada'; }));

// ---------- avisos y notificaciones ----------
app.get('/avisos/estado', (req, res) => {
  if (!req.usuario) return res.status(401).json({});
  const n = db.prepare('SELECT COUNT(*) n FROM avisos WHERE usuario_id = ? AND leido = 0').get(req.usuario.id).n;
  const ultimos = db.prepare('SELECT id, titulo, texto, url, leido, fecha FROM avisos WHERE usuario_id = ? ORDER BY fecha DESC, id DESC LIMIT 12').all(req.usuario.id);
  const al = require('./alarmas');
  res.json({ n, ultimos, max: ultimos.length ? ultimos[0].id : 0, alarmas: al.activas(req.usuario.id), alarma: al.prefs(req.usuario.id) });
});
// ---------- alarmas de emergencia (cada usuario elige) ----------
app.get('/mis-alarmas', (req, res) => {
  if (!req.usuario) return res.redirect('/login');
  const al = require('./alarmas');
  res.render('mis_alarmas', { titulo: 'Alarmas y notificaciones', p: al.prefs(req.usuario.id), SONIDOS: al.SONIDOS, REPETIR: al.REPETIR,
    nPush: db.prepare('SELECT COUNT(*) n FROM push_suscripciones WHERE usuario_id = ?').get(req.usuario.id).n,
    equipos: db.prepare('SELECT id, equipo, endpoint, creado, ultimo FROM push_suscripciones WHERE usuario_id = ? ORDER BY creado DESC').all(req.usuario.id)
      .map((x) => { let u = null; try { u = x.ultimo ? JSON.parse(x.ultimo) : null; } catch { /* nada */ } return { id: x.id, nombre: tk.nombreEquipo(x.equipo, x.endpoint), creado: x.creado, ultimo: u }; }) });
});
app.post('/mis-alarmas', (req, res) => {
  if (!req.usuario) return res.redirect('/login');
  require('./alarmas').guardarPrefs(req.usuario.id, req.body);
  flash(req, 'ok', 'Listo, guardado'); res.redirect('/mis-alarmas');
});
app.post('/mis-alarmas/probar', async (req, res) => {
  if (!req.usuario) return res.status(401).json({});
  let r = []; try { r = await require('./alarmas').probar(req.usuario.id); } catch (e) { r = [{ ok: false, error: e.message }]; }
  res.json({ ok: true, resultados: r || [] });
});
app.post('/mis-alarmas/equipo/:id/quitar', (req, res) => {
  if (!req.usuario) return res.status(401).json({});
  db.prepare('DELETE FROM push_suscripciones WHERE id = ? AND usuario_id = ?').run(Number(req.params.id), req.usuario.id); res.json({ ok: true });
});
app.post('/alarmas/:id/vista', (req, res) => {
  if (!req.usuario) return res.status(401).json({});
  require('./alarmas').vista(req.params.id, req.usuario.id); res.json({ ok: true });
});
app.post('/avisos/:id/leido', (req, res) => {
  if (!req.usuario) return res.status(401).json({});
  db.prepare('UPDATE avisos SET leido = 1 WHERE id = ? AND usuario_id = ?').run(Number(req.params.id), req.usuario.id); res.json({ ok: true });
});
app.post('/avisos/leidos', (req, res) => {
  if (!req.usuario) return res.status(401).json({});
  db.prepare('UPDATE avisos SET leido = 1 WHERE usuario_id = ?').run(req.usuario.id);
  res.json({ ok: true });
});
app.get('/push/clave', (req, res) => { if (!req.usuario) return res.status(401).json({}); res.json({ clave: tk.clavePublica() }); });
app.post('/push/suscribir', express.json(), (req, res) => {
  if (!req.usuario) return res.status(401).json({});
  try { tk.suscribir(req.usuario.id, req.body.sus, req.get('user-agent')); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/push/quitar', express.json(), (req, res) => {
  if (!req.usuario) return res.status(401).json({});
  tk.desuscribir(req.usuario.id, String((req.body && req.body.endpoint) || '')); res.json({ ok: true });
});
app.post('/push/probar', async (req, res) => {
  if (!req.usuario) return res.status(401).json({});
  const n = db.prepare('SELECT COUNT(*) n FROM push_suscripciones WHERE usuario_id = ?').get(req.usuario.id).n;
  let r = []; try { r = await tk.enviarPush(req.usuario.id, { titulo: config().nombre_empresa || 'Avisos', texto: 'Las notificaciones funcionan en este equipo ✓', url: '/tickets' }); } catch (e) { r = [{ ok: false, error: e.message }]; }
  res.json({ ok: true, equipos: n, resultados: r });
});
app.get('/sw.js', (req, res) => { res.set('Service-Worker-Allowed', '/'); res.type('application/javascript').sendFile(path.join(__dirname, '..', 'public', 'sw.js')); });
app.get('/manifest.webmanifest', (req, res) => res.type('application/manifest+json').json({
  name: config().nombre_empresa || 'Sistema', short_name: String(config().nombre_empresa || 'Sistema').slice(0, 12), start_url: '/panel', display: 'standalone', background_color: '#0f1b3d', theme_color: '#0f1b3d',
  icons: [{ src: '/static/icono-192.png', sizes: '192x192', type: 'image/png' }, { src: '/static/icono-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
}));

// ---------- mapa ----------
app.get('/mapa', permiso('mapa.ver'), (req, res) => {
  res.render('mapa', {
    zonas: db.prepare('SELECT id, nombre FROM zonas ORDER BY nombre').all().filter((z) => !req.zonas || req.zonas.includes(z.id)),
    routers: db.prepare('SELECT id, nombre FROM routers ORDER BY nombre').all().filter((r) => routerOk(req, r.id)),
    foco: req.query.tipo && req.query.id ? { tipo: req.query.tipo, id: Number(req.query.id) } : null,
  });
});
app.get('/mapa/datos', permiso('mapa.ver'), (req, res) => {
  const hoy = sv.hoy();
  const clientes = db.prepare(`SELECT c.id, c.codigo, c.nombre, c.estado, c.lat, c.lng, c.zona_id, c.router_id, c.ip, c.telefono, c.direccion,
      p.nombre plan, (SELECT COUNT(*) FROM facturas f WHERE f.cliente_id = c.id AND f.estado = 'pendiente' AND f.vence < ?) vencidas,
      e.antena_id ap, e.senal, e.conectada
    FROM clientes c LEFT JOIN planes p ON p.id = c.plan_id LEFT JOIN estaciones e ON e.cliente_id = c.id
    WHERE c.estado != 'retirado' ${zonaSql(req)}`).all(hoy);
  // Conexiones adicionales con ubicación propia: salen como un punto más del cliente
  clientes.push(...db.prepare(`SELECT c.id, c.codigo || '-' || x.numero codigo, c.nombre || ' · ' || x.nombre nombre, CASE WHEN x.estado = 'suspendido' THEN 'suspendido' ELSE c.estado END estado,
      x.lat, x.lng, c.zona_id, x.router_id, x.ip, c.telefono, x.direccion, p.nombre plan,
      (SELECT COUNT(*) FROM facturas f WHERE f.cliente_id = c.id AND f.estado = 'pendiente' AND f.vence < ?) vencidas, x.id cx
    FROM cliente_conexiones x JOIN clientes c ON c.id = x.cliente_id LEFT JOIN planes p ON p.id = x.plan_id
    WHERE x.estado != 'retirado' AND c.estado != 'retirado' AND x.lat IS NOT NULL ${zonaSql(req)}`).all(hoy));
  const antenas = db.prepare(`SELECT a.id, a.nombre, a.tipo, a.ip, a.lat, a.lng, a.altura_equipo, a.zona_id, a.router_id, a.cliente_id, a.enlace_id, a.error, a.zonas_extra, a.modelo, a.torre_id,
      (SELECT COUNT(*) FROM estaciones s WHERE s.antena_id = a.id AND s.conectada = 1) conectados, a.ultima FROM antenas a`).all()
    .filter((a) => ant.visible(a, req.zonas))
    .map((a) => { let d = {}; try { d = JSON.parse(a.ultima || '{}'); } catch { /* nada */ } delete a.ultima; delete a.zonas_extra;
      return { ...a, senal: d.senal ?? null, consumo: d.consumo || null }; });
  const routers = db.prepare('SELECT id, nombre, lat, lng, vpn_ip, simulacion FROM routers').all().filter((r) => routerOk(req, r.id));
  const olts = tiene(req, 'olt.ver') ? db.prepare(`SELECT o.id, o.nombre, o.lat, o.lng, o.router_id, o.modelo,
      (SELECT COUNT(*) FROM onus u WHERE u.olt_id = o.id AND u.estado = 'en_linea') en_linea, (SELECT COUNT(*) FROM onus u WHERE u.olt_id = o.id AND u.estado != 'eliminada') total FROM olts o`).all()
    .filter((o) => !o.router_id || routerOk(req, o.router_id)) : [];
  // Las OLT que están dentro de una central de fibra salen solo como la central
  const enCentral = fib.oltsEnCentral();
  // Torres: las que tienen algún equipo que este usuario ve (o ninguno todavía)
  const visiblesT = new Set(antenas.map((a) => a.torre_id).filter(Boolean)), todasT = new Set(db.prepare('SELECT DISTINCT torre_id t FROM antenas WHERE torre_id IS NOT NULL').all().map((x) => x.t));
  const torres = tor.lista().filter((t) => visiblesT.has(t.id) || !todasT.has(t.id) && !req.zonas);
  res.json({ clientes, antenas, routers, olts: olts.filter((o) => !enCentral.has(o.id)), torres, puedeUbicar: tiene(req, 'mapa.ubicar') });
});
// Buscar torre con la cámara (GPS + brújula), para orientar la antena del cliente.
app.get('/torre', permiso('mapa.ver'), (req, res) => {
  const ap = /^\d+$/.test(String(req.query.ap || '')) ? 'a' + req.query.ap : null;
  const ref = String(req.get('referer') || '');
  let volver = '/mapa';
  try { const u = new URL(ref); if (u.host === req.get('host') && !u.pathname.startsWith('/torre')) volver = u.pathname + u.search; } catch { /* sin referer */ }
  res.render('torre', { ap, volver });
});
const TABLAS_MAPA = { cliente: 'clientes', antena: 'antenas', router: 'routers', olt: 'olts', torre: 'torres' };
// ---------- torres (agrupan los AP en un solo punto del mapa) ----------
const tor = require('./torres');
const torreJson = (fn) => (req, res) => { try { res.json({ ok: true, ...(fn(req) || {}) }); } catch (e) { res.json({ error: e.message }); } };
app.post('/mapa/torres', permiso('mapa.ubicar'), express.json(), torreJson((req) => ({ id: tor.guardar(null, req.body, req.usuario.id) })));
app.post('/mapa/torres/agrupar', permiso('mapa.ubicar'), express.json(), torreJson((req) => tor.agrupar(Math.max(5, Math.min(200, Number(req.body.metros) || 30)), req.usuario.id)));
app.post('/mapa/torres/:id', permiso('mapa.ubicar'), express.json(), torreJson((req) => ({ id: tor.guardar(req.params.id, req.body, req.usuario.id) })));
app.post('/mapa/torres/:id/borrar', permiso('mapa.ubicar'), torreJson((req) => { tor.borrar(req.params.id, req.usuario.id); }));
app.post('/mapa/torres/:id/equipo', permiso('mapa.ubicar'), express.json(), torreJson((req) => {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(Number(req.body.antena_id));
  if (!a || !ant.visible(a, req.zonas)) throw new Error('No tienes acceso a ese equipo');
  tor.ponerEquipo(a.id, req.body.quitar ? null : req.params.id);
}));
// ---------- fibra (FTTH) en el mapa ----------
app.get('/fibra/datos', permiso('mapa.ver'), (req, res) => res.json({ ...fib.datos(), puedeEditar: tiene(req, 'fibra.gestionar') }));
const fibraJson = (fn) => (req, res) => { try { res.json({ ok: true, ...(fn(req) || {}) }); } catch (e) { res.json({ error: e.message }); } };
app.post('/fibra/otdr', permiso('mapa.ver'), express.json({ limit: '9mb' }), async (req, res) => {
  try {
    const m = /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(String(req.body.foto || ''));
    if (!m) return res.json({ error: 'Manda una foto' });
    res.json(await require('./otdr').leer(m[2], m[1]));
  } catch (e) { res.json({ error: e.message || 'No se pudo leer la foto' }); }
});
app.post('/fibra/tipos', permiso('fibra.gestionar'), express.json(), fibraJson((req) => ({ id: fib.guardarTipo(req.body.id, req.body) })));
app.post('/fibra/tipos/:id/borrar', permiso('fibra.gestionar'), fibraJson((req) => { fib.borrarTipo(req.params.id); }));
app.post('/fibra/proyectos', permiso('fibra.gestionar'), express.json(), fibraJson((req) => ({ id: fib.guardarProyecto(req.body.id, req.body) })));
app.post('/fibra/proyectos/:id/borrar', permiso('fibra.gestionar'), express.json(), fibraJson((req) => { fib.borrarProyecto(req.params.id, { conTodo: !!req.body.conTodo }); }));
app.post('/fibra/elementos', permiso('fibra.gestionar'), express.json(), fibraJson((req) => ({ id: fib.guardarElemento(req.body.id, req.body, req.usuario.nombre) })));
app.post('/fibra/elementos/:id/borrar', permiso('fibra.gestionar'), fibraJson((req) => { fib.borrarElemento(req.params.id); }));
app.post('/fibra/cables', permiso('fibra.gestionar'), express.json({ limit: '2mb' }), fibraJson((req) => {
  const id = fib.guardarCable(req.body.id, req.body, req.usuario.nombre);
  // Lo marcado durante un recorrido con el GPS
  for (const m of Array.isArray(req.body.marcas) ? req.body.marcas.slice(0, 200) : []) { try { fib.guardarElemento(null, { ...m, proyecto_id: req.body.proyecto_id }, req.usuario.nombre); } catch { /* marca inválida */ } }
  if (!req.body.id) registrar(req.body.grabado ? 'Recorrido de fibra grabado' : 'Cable de fibra dibujado', { usuario_id: req.usuario.id, detalle: req.body.nombre || '' });
  return { id };
}));
app.post('/fibra/cables/:id/borrar', permiso('fibra.gestionar'), fibraJson((req) => { fib.borrarCable(req.params.id); }));
app.post('/fibra/fusiones', permiso('fibra.gestionar'), express.json(), fibraJson((req) => ({ id: fib.fusionar(req.body) })));
app.post('/fibra/fusiones/:id/borrar', permiso('fibra.gestionar'), fibraJson((req) => { fib.borrarFusion(req.params.id); }));
app.post('/fibra/conectar', permiso('fibra.gestionar'), express.json(), fibraJson((req) => ({ id: fib.conectar(req.body) })));
app.post('/fibra/pasa', permiso('fibra.gestionar'), express.json(), fibraJson((req) => { fib.pasaDeLargo(req.body); }));
app.post('/fibra/parear', permiso('fibra.gestionar'), express.json(), fibraJson((req) => ({ n: fib.parear(req.body) })));
app.post('/fibra/splitters', permiso('fibra.gestionar'), express.json(), fibraJson((req) => ({ id: fib.guardarSplitterCaja(req.body) })));
app.post('/fibra/splitters/:id/mover', permiso('fibra.gestionar'), express.json(), fibraJson((req) => { fib.moverSplitterCaja(req.params.id, req.body.dir); }));
app.post('/fibra/splitters/:id/borrar', permiso('fibra.gestionar'), fibraJson((req) => { fib.borrarSplitterCaja(req.params.id); }));
app.post('/fibra/nap/:id/puerto', permiso('fibra.gestionar'), express.json(), fibraJson((req) => ({ cliente: fib.ponerEnPuerto(req.params.id, req.body.puerto, req.body.cliente) })));
app.get('/mapa/altitud', permiso('mapa.ver'), async (req, res) => {
  const pts = String(req.query.p || '').split('|').slice(0, 300).map((x) => x.split(',').map(Number)).filter((x) => x.length === 2 && x.every(isFinite));
  res.json({ metros: await require('./altitud').de(pts) });
});
app.post('/mapa/ubicar', permiso('mapa.ubicar'), (req, res) => {
  const tabla = TABLAS_MAPA[req.body.tipo], id = Number(req.body.id);
  if (!tabla || !id) return res.status(400).json({ error: 'Datos incompletos' });
  const fila = db.prepare(`SELECT * FROM ${tabla} WHERE id = ?`).get(id);
  if (!fila) return res.status(404).json({ error: 'No existe' });
  const permitido = tabla === 'clientes' ? zonaOk(req, id) : tabla === 'antenas' ? ant.visible(fila, req.zonas) : tabla === 'routers' ? routerOk(req, id) : tabla === 'torres' ? true : (!fila.router_id || routerOk(req, fila.router_id));
  if (!permitido) return res.status(403).json({ error: 'No tienes acceso' });
  const k = req.body.quitar ? { lat: null, lng: null } : coords(req.body);
  if (!req.body.quitar && k.lat == null) return res.status(400).json({ error: 'Coordenadas no válidas' });
  if (tabla === 'torres') tor.mover(id, k.lat, k.lng); else db.prepare(`UPDATE ${tabla} SET lat = ?, lng = ? WHERE id = ?`).run(k.lat, k.lng, id);
  registrar(k.lat == null ? 'Ubicación quitada' : 'Ubicación guardada', { usuario_id: req.usuario.id, cliente_id: tabla === 'clientes' ? id : null,
    detalle: `${fila.nombre || fila.codigo}${k.lat != null ? ` (${k.lat}, ${k.lng})` : ''}` });
  res.json({ ok: true, ...k });
});
// Enlaces cortos de Google Maps (maps.app.goo.gl): se sigue la redirección para sacar las coordenadas.
app.get('/mapa/resolver', permiso('mapa.ver'), async (req, res) => {
  let u;
  try { u = new URL(String(req.query.u || '')); } catch { return res.json({ error: 'Enlace no válido' }); }
  if (u.protocol !== 'https:' || !/^(maps\.app\.goo\.gl|goo\.gl|maps\.google\.com|www\.google\.com|google\.com)$/.test(u.hostname)) return res.json({ error: 'Solo enlaces de Google Maps' });
  try {
    let url = u.toString();
    for (let i = 0; i < 4; i++) {
      const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(6000) });
      const sig = r.headers.get('location');
      if (!sig) break;
      url = new URL(sig, url).toString();
      if (!/google\.com|goo\.gl/.test(new URL(url).hostname)) break;
    }
    const m = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || url.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || decodeURIComponent(url).match(/[?&](?:q|ll|query|center)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/);
    if (!m) return res.json({ error: 'No encontré coordenadas en ese enlace' });
    res.json({ lat: Number(m[1]), lng: Number(m[2]) });
  } catch (e) { res.json({ error: 'No se pudo abrir el enlace' }); }
});

// ---------- OLT ----------
function leerOltForm(b) {
  return {
    nombre: String(b.nombre || '').trim(), ip: String(b.ip || '').trim(), comunidad: String(b.comunidad || '').trim(),
    puerto_snmp: parseInt(b.puerto_snmp, 10) || 161, router_id: b.router_id ? Number(b.router_id) : null,
    acceso: b.acceso === 'directa' ? 'directa' : 'nat',
    lectura: b.lectura === 'snmp' ? 'snmp' : 'web',
    usuario_web: String(b.usuario_web || '').trim(), clave_web: String(b.clave_web || ''),
    puerto_web: parseInt(b.puerto_web, 10) || 80,
    ...coords(b),
  };
}
async function leerOltAviso(req, id, txt) {
  try {
    const r = await conTimeout(olt.leerOlt(id), 60000);
    const en = r.onus.filter((u) => u.estado === 'en_linea').length;
    flash(req, 'ok', `${txt ? txt + '. ' : ''}Conectó: ${r.sistema.modelo || 'OLT'} con ${r.onus.length} ONU (${en} en línea)`);
  } catch (e) { flash(req, 'error', `${txt ? txt + ', pero ' : ''}todavía no se pudo leer: ${e.message}`); }
}
app.get('/olt', permiso('olt.ver'), (req, res) => {
  const olts = db.prepare('SELECT o.*, r.nombre router FROM olts o LEFT JOIN routers r ON r.id = o.router_id ORDER BY o.nombre').all().filter((o) => !o.router_id || routerOk(req, o.router_id));
  const filtro = ['todas', 'caidas', 'malas', 'sin_cliente'].includes(req.query.filtro) ? req.query.filtro : 'todas';
  const q = String(req.query.q || '').trim().toLowerCase();
  const onus = db.prepare(`SELECT u.*, o.nombre olt, c.nombre cliente, c.codigo, c.estado estado_cliente FROM onus u JOIN olts o ON o.id = u.olt_id
    LEFT JOIN clientes c ON c.id = u.cliente_id WHERE u.estado != 'eliminada' ORDER BY o.nombre, u.pon, u.onu`).all()
    .filter((u) => filtro === 'todas' ? true : filtro === 'caidas' ? u.estado !== 'en_linea' : filtro === 'malas' ? u.estado === 'en_linea' && u.rx != null && u.rx < -27 : !u.cliente_id)
    .filter((u) => !q || [u.nombre, u.mac, u.cliente, u.codigo].some((x) => String(x || '').toLowerCase().includes(q)))
    .map((u) => ({ ...u, sug: !u.cliente_id ? olt.sugerirCliente(u) : null }));
  const tot = db.prepare(`SELECT COUNT(*) n, SUM(estado = 'en_linea') en, SUM(estado = 'caida') caidas, SUM(estado = 'en_linea' AND rx < -27) malas, SUM(cliente_id IS NULL) sin FROM onus WHERE estado != 'eliminada'`).get();
  const editar = req.query.editar && tiene(req, 'olt.gestionar') ? olts.find((o) => o.id === Number(req.query.editar)) : (req.query.nueva ? {} : null);
  // Clientes de fibra que no tienen ONU vinculada (para no perderlos de vista)
  const sinOnu = db.prepare(`SELECT c.id, c.codigo, c.nombre, c.estado, c.pppoe_usuario, r.nombre router FROM clientes c LEFT JOIN routers r ON r.id = c.router_id
    WHERE c.equipo_tipo = 'onu' AND c.estado != 'retirado' AND NOT EXISTS (SELECT 1 FROM onus u WHERE u.cliente_id = c.id AND u.estado != 'eliminada') ${zonaSql(req)} ORDER BY c.nombre`).all();
  res.render('olt', { olts, onus, tot, filtro, q, editar, calificar: olt.calificar, sinOnu, cruzadas: (() => { try { return olt.revisarVinculos(); } catch { return []; } })(),
    routers: db.prepare('SELECT id, nombre, conexion, simulacion FROM routers ORDER BY nombre').all() });
});
app.post('/olt/corregir-vinculos', permiso('olt.gestionar'), (req, res) => {
  const l = olt.corregirVinculos();
  for (const p of l) registrar('ONU corregida', { usuario_id: req.usuario.id, cliente_id: p.cliente_id, detalle: `Su ONU ${p.a.mac} está en PON ${p.a.pon} / ONU ${p.a.onu}${p.antes.length ? ' (tenía ' + p.antes.map((u) => `PON ${u.pon} / ONU ${u.onu}`).join(', ') + ')' : ''}` });
  flash(req, 'ok', l.length ? `Listo: ${l.length} cliente${l.length === 1 ? '' : 's'} con su ONU de verdad (por su MAC).` : 'No había nada que corregir');
  res.redirect('/olt');
});
app.post('/olt', permiso('olt.gestionar'), async (req, res) => {
  const b = req.body;
  const d = leerOltForm(b);
  try {
    if (!d.nombre) throw new Error('Ponle un nombre a la OLT');
    const igualOlt = db.prepare('SELECT nombre FROM olts WHERE ip = ? AND COALESCE(router_id, 0) = COALESCE(?, 0) AND id != ?').get(d.ip, d.router_id, Number(b.id) || 0);
    if (igualOlt) throw new Error(`Ya existe una OLT con la IP ${d.ip} en ese router: "${igualOlt.nombre}"`);
    if (!ips.esIp(d.ip)) throw new Error('Pon la IP de administración de la OLT (de fábrica suele ser 192.168.0.88)');
    if (d.acceso === 'nat' && !d.router_id) throw new Error('Elige el router por el que se llega a la OLT');
    let id = b.id ? Number(b.id) : null;
    if (id) {
      const antes = db.prepare('SELECT * FROM olts WHERE id = ?').get(id);
      const cambia = antes.router_id !== d.router_id || antes.acceso !== d.acceso || antes.ip !== d.ip || antes.puerto_snmp !== d.puerto_snmp
        || antes.lectura !== d.lectura || antes.puerto_web !== d.puerto_web;
      if (cambia) await olt.quitarAcceso(antes);
      if (!d.clave_web) d.clave_web = antes.clave_web || ''; // vacía = dejar la que tenía
      db.prepare(`UPDATE olts SET nombre=@nombre, ip=@ip, comunidad=@comunidad, puerto_snmp=@puerto_snmp, router_id=@router_id, acceso=@acceso, lat=@lat, lng=@lng,
        lectura=@lectura, usuario_web=@usuario_web, clave_web=@clave_web, puerto_web=@puerto_web WHERE id=@id`).run({ ...d, id });
    } else {
      if (d.lectura === 'web' && (!d.usuario_web || !d.clave_web)) throw new Error('Pon el usuario y la contraseña con que entras a la página web de la OLT');
      id = Number(db.prepare(`INSERT INTO olts (nombre, ip, comunidad, puerto_snmp, router_id, acceso, lat, lng, lectura, usuario_web, clave_web, puerto_web)
        VALUES (@nombre,@ip,@comunidad,@puerto_snmp,@router_id,@acceso,@lat,@lng,@lectura,@usuario_web,@clave_web,@puerto_web)`).run(d).lastInsertRowid);
    }
    registrar(b.id ? 'OLT editada' : 'OLT agregada', { usuario_id: req.usuario.id, detalle: `${d.nombre} (${d.ip})` });
    let txt = 'OLT guardada';
    try { const a = await conTimeout(olt.prepararAcceso(id), 15000); if (d.acceso === 'nat') txt += `. ${a.pasos.join(' · ')}`; }
    catch (e) { db.prepare('UPDATE olts SET error = ? WHERE id = ?').run(e.message, id); flash(req, 'error', `${txt}, pero falta el acceso: ${e.message}`); return res.redirect('/olt'); }
    await leerOltAviso(req, id, txt);
    return res.redirect('/olt');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(b.id ? `/olt?editar=${b.id}` : '/olt?nueva=1');
});
// ---------- Asistente "Instalar OLT" ----------
app.get('/olt/instalar', permiso('olt.gestionar'), (req, res) => res.render('olt_instalar', {
  routers: db.prepare('SELECT id, nombre, conexion, simulacion FROM routers ORDER BY nombre').all().filter((r) => routerOk(req, r.id)),
  centrales: (() => { try { return db.prepare("SELECT id, nombre FROM fibra_elementos WHERE tipo = 'olt' ORDER BY nombre").all(); } catch { return []; } })(),
  perfiles: db.prepare("SELECT DISTINCT perfil_pppoe p FROM planes WHERE activo = 1 AND coalesce(perfil_pppoe, '') != ''").all().map((x) => x.p) }));
const oi = () => require('./olt_instalar');
const oiJson = (fn) => async (req, res) => { try { res.json(await conTimeout(fn(req), 25000)); } catch (e) { res.json({ error: e.message, hechos: e.hechos }); } };
app.post('/olt/instalar/detectar', permiso('olt.gestionar'), express.json(), oiJson((req) => oi().detectar(req.body.router_id, req.body.olt_ip)));
app.post('/olt/instalar/plan', permiso('olt.gestionar'), express.json(), oiJson(async (req) => {
  const a = await oi().detectar(req.body.router_id, req.body.olt_ip);
  return { pasos: oi().plan(a, { gestion: req.body.gestion, clientes: req.body.clientes, vlan: Number(req.body.vlan) || null, oltIp: req.body.olt_ip || '192.168.0.88',
    crearPppoe: !!req.body.crear_pppoe, rango: req.body.rango || undefined, puerta: req.body.puerta || undefined, perfiles: req.body.crear_pppoe ? (req.body.perfiles || []) : [] }) };
}));
app.post('/olt/instalar/aplicar', permiso('olt.gestionar'), permiso('routers.gestionar'), express.json(), oiJson(async (req) => {
  const a = await oi().detectar(req.body.router_id, req.body.olt_ip);
  const pasos = oi().plan(a, { gestion: req.body.gestion, clientes: req.body.clientes, vlan: Number(req.body.vlan) || null, oltIp: req.body.olt_ip || '192.168.0.88',
    crearPppoe: !!req.body.crear_pppoe, rango: req.body.rango || undefined, puerta: req.body.puerta || undefined, perfiles: req.body.crear_pppoe ? (req.body.perfiles || []) : [] });
  return oi().aplicar(req.body.router_id, pasos, req.usuario.id);
}));
app.post('/olt/instalar/probar', permiso('olt.gestionar'), express.json(), oiJson((req) => oi().probar(req.body.router_id, req.body.olt_ip)));
app.post('/olt/instalar/guardar', permiso('olt.gestionar'), express.json(), oiJson((req) => oi().guardar({ ...req.body, ip: req.body.olt_ip }, req.usuario.id)));
app.post('/olt/:id/enlazar-sugeridas', permiso('olt.gestionar'), (req, res) => {
  const n = oi().enlazarSugeridas(req.params.id, req.usuario.id); flash(req, 'ok', n ? `${n} ONU enlazadas con su cliente` : 'No había ONU para enlazar'); res.redirect('/olt');
});
app.post('/olt/:id/leer', permiso('olt.ver'), async (req, res) => { await leerOltAviso(req, Number(req.params.id)); volver(req, res, '/olt'); });
app.post('/olt/:id/acceso', permiso('olt.gestionar'), async (req, res) => {
  try { const r = await conTimeout(olt.prepararAcceso(Number(req.params.id)), 15000); await leerOltAviso(req, Number(req.params.id), r.pasos.join(' · ')); }
  catch (e) { db.prepare('UPDATE olts SET error = ? WHERE id = ?').run(e.message, Number(req.params.id)); flash(req, 'error', e.message); }
  res.redirect('/olt');
});
app.post('/olt/:id/eliminar', permiso('olt.gestionar'), async (req, res) => {
  const o = db.prepare('SELECT * FROM olts WHERE id = ?').get(req.params.id);
  if (o) {
    await olt.quitarAcceso(o);
    db.prepare('DELETE FROM onu_lecturas WHERE onu_id IN (SELECT id FROM onus WHERE olt_id = ?)').run(o.id);
    db.prepare('DELETE FROM onus WHERE olt_id = ?').run(o.id);
    db.prepare('DELETE FROM olts WHERE id = ?').run(o.id);
    registrar('OLT eliminada', { usuario_id: req.usuario.id, detalle: `${o.nombre} (${o.ip})` });
    flash(req, 'ok', `Se eliminó la OLT ${o.nombre}`);
  }
  res.redirect('/olt');
});
// Buscador de clientes para vincular ONU (lista de la OLT)
app.get('/onus/buscar-cliente', permiso('olt.gestionar'), (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  const conOnu = new Set(db.prepare('SELECT cliente_id FROM onus WHERE cliente_id IS NOT NULL').all().map((x) => x.cliente_id));
  res.json(listaClientes(q, 'todos', req).filter((c) => c.estado !== 'retirado').slice(0, 8)
    .map((c) => ({ id: c.id, codigo: c.codigo, nombre: c.nombre, direccion: [c.direccion, c.sector].filter(Boolean).join(', '), estado: c.estado, tieneOnu: conOnu.has(c.id) })));
});
app.get('/onus/:id', permiso('olt.ver'), (req, res) => {
  const u = db.prepare(`SELECT u.*, o.nombre olt, o.modelo, c.nombre cliente, c.codigo, c.pppoe_usuario FROM onus u JOIN olts o ON o.id = u.olt_id
    LEFT JOIN clientes c ON c.id = u.cliente_id WHERE u.id = ?`).get(req.params.id);
  if (!u) return res.redirect('/olt');
  const horas = { '24h': 24, '7d': 168, '30d': 720 }[req.query.rango] || 24;
  res.render('onu', { u, hist: olt.historial(u.id, horas), rango: req.query.rango || '24h', calificar: olt.calificar, sug: u.cliente_id ? null : olt.sugerirCliente(u),
    clientes: tiene(req, 'olt.gestionar') ? db.prepare("SELECT id, codigo, nombre, pppoe_usuario FROM clientes WHERE estado != 'retirado' ORDER BY nombre").all() : [] });
});
// ---------- ONU remotas (TR-069) ----------
const empresaIdActual = () => (empresaActual() || {}).id || null;
// Nombre del cliente de un equipo, esté en la principal o en una empresa
function clienteDeEquipo(e) {
  const c = acs.clienteDe(e);
  return c ? { id: c.id, nombre: c.nombre, codigo: c.codigo, empresa: e.empresa_id ? (empresas().find((x) => x.id === e.empresa_id) || {}).nombre : null } : null;
}
app.get('/onus-remotas', permiso('olt.ver'), (req, res) => {
  const emp = empresaIdActual();
  const lista = dbPrincipal.prepare('SELECT * FROM acs_equipos ORDER BY ultimo DESC').all()
    .filter((e) => e.revision !== 'baja' && (e.cliente_id || e.revision ? (e.empresa_id || null) === emp : !emp)) // cada empresa ve las suyas; las sin cliente, la principal; las dadas de baja ya no
    .map((e) => ({ ...e, r: acs.resumen(e), cli: clienteDeEquipo(e) }));
  const cr = acs.credenciales();
  res.render('onus_remotas', { titulo: 'ONU remotas', lista, cr, rechazo: acs.rechazoReciente(), modelos: acs.modelosAprendidos(), archivos: plantillas.lista(), url: `http://${req.hostname}:${process.env.ACS_PORT || 7547}/` });
});
// Archivos de configuración de ONU: el modelo se sube una vez; cada cliente baja el suyo
app.post('/onus-remotas/plantillas', permiso('olt.gestionar'), express.json({ limit: '8mb' }), (req, res) => {
  try {
    const buf = req.body.b64 ? Buffer.from(String(req.body.b64), 'base64') : Buffer.from(String(req.body.xml || ''), 'latin1');
    const r = plantillas.guardar(req.body.nombre, buf, req.usuario.nombre);
    const avisos = [];
    if (r.tipo === 'huawei' && !r.acsUrl.includes(req.hostname)) avisos.push(r.acsUrl
      ? `La ONU modelo tenía otra dirección de TR-069 ("${r.acsUrl}"). En los archivos de los clientes se pone la del sistema, pero la clave de TR-069 se copia del modelo tal cual: tiene que ser la que sale arriba en esta página, o las ONU no van a poder entrar.`
      : 'La ONU modelo no tenía TR-069 puesto. Así las ONU de los clientes no van a llamar al sistema, porque la clave de TR-069 va cifrada y se copia del modelo. Ponle a esa ONU el TR-069 con los datos de arriba en esta página, guarda, vuelve a bajar su archivo, elimina este modelo y súbelo otra vez.');
    if (r.tipo === 'huawei' && !r.cwmp) avisos.push('La ONU modelo tenía TR-069 apagado. En los archivos de los clientes el sistema lo enciende solo.');
    if (!/TR069/i.test(r.servicio)) avisos.push(`La conexión PPPoE del modelo tiene servicio "${r.servicio || '?'}". Debe ser TR069_INTERNET para que la ONU llame al sistema.`);
    registrar('Archivo modelo de ONU subido', { usuario_id: req.usuario.id, detalle: String(req.body.nombre || '') });
    res.json({ ok: true, avisos });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});
app.post('/onus-remotas/plantillas/:id/eliminar', permiso('olt.gestionar'), (req, res) => {
  flash(req, plantillas.borrar(req.params.id) ? 'ok' : 'error', 'Archivo modelo eliminado.'); res.redirect('/onus-remotas#archivos');
});
app.get('/clientes/:id/onu-archivo', permiso('clientes.editar_servicio'), (req, res) => {
  const cl = db.prepare('SELECT * FROM clientes WHERE id = ?').get(req.params.id);
  let x = cl && Number(req.query.cx) ? db.prepare('SELECT * FROM cliente_conexiones WHERE id = ? AND cliente_id = ?').get(Number(req.query.cx), cl.id) : null;
  const falta = (o) => o && (!o.wifi_nombre || !o.wifi_clave);
  const eqYa = falta(x || cl) ? acs.equipoDeCliente(empresaIdActual(), cl.id, x && x.id) : null;
  if (falta(x || cl)) { // le falta el WiFi: el que tiene su ONU si está en AuraNet; si no, uno con el formato de siempre
    const o = x || cl, k = eqYa ? acs.wifiConocido(eqYa) : null, n = k ? { wifi_nombre: k.ssid24 || k.ssid5, wifi_clave: k.clave24 || k.clave5 } : wifiNuevo(cl.nombre);
    if (!(o.wifi_nombre || n.wifi_nombre) || !(o.wifi_clave || n.wifi_clave)) { flash(req, 'error', 'Su ONU está en el sistema pero no deja leer la clave del WiFi. Ponle el WiFi en Editar y vuelve a bajarlo.'); return res.redirect(`/clientes/${cl.id}${x ? '?srv=' + x.id : ''}#wifi`); }
    db.prepare(`UPDATE ${x ? 'cliente_conexiones' : 'clientes'} SET wifi_nombre = ?, wifi_clave = ? WHERE id = ?`).run(o.wifi_nombre || n.wifi_nombre, o.wifi_clave || n.wifi_clave, o.id);
    o.wifi_nombre = o.wifi_nombre || n.wifi_nombre; o.wifi_clave = o.wifi_clave || n.wifi_clave;
    registrar('WiFi armado al bajar el archivo de la ONU', { usuario_id: req.usuario.id, cliente_id: cl.id, detalle: o.wifi_nombre });
  }
  const c = x ? { ...cl, codigo: `${cl.codigo}-${x.numero}`, pppoe_usuario: x.pppoe_usuario, pppoe_password: x.pppoe_password, wifi_nombre: x.wifi_nombre, wifi_clave: x.wifi_clave } : cl;
  try {
    if (!c) throw new Error('Cliente no encontrado');
    const cr = acs.credenciales();
    const { datos } = plantillas.paraCliente(req.query.p, c, { acsUrl: `http://${req.hostname}:${process.env.ACS_PORT || 7547}/`, acsUsuario: cr.usuario, acsClave: cr.clave, crUsuario: cr.crUsuario, crClave: cr.crClave });
    acs.ponerWifiCliente(empresaIdActual(), c.id, x && x.id); // si su ONU ya está en AuraNet, la clave del WiFi queda esperando
    registrar('Archivo de ONU descargado', { usuario_id: req.usuario.id, cliente_id: c.id, detalle: `PPPoE ${c.pppoe_usuario}${c.wifi_nombre ? ' · WiFi ' + c.wifi_nombre : ''}` });
    res.set('Content-Type', 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="config-${c.codigo}.xml"`);
    res.send(datos);
  } catch (e) { flash(req, 'error', e.message); res.redirect(volverWifi(req)); }
});
// ONU retirada de un cliente: en revisión → reparada (queda disponible) o dañada (sale del inventario)
app.post('/onus-remotas/:id/revision', permiso('olt.gestionar'), (req, res) => {
  const e = acs.equipo(req.params.id), r = req.body.resultado;
  if (!e || !['reparada', 'baja'].includes(r) || ((e.empresa_id || null) !== empresaIdActual())) { flash(req, 'error', 'Equipo no encontrado'); return res.redirect('/onus-remotas'); }
  dbPrincipal.prepare('UPDATE acs_equipos SET revision = ?, revision_nota = ? WHERE id = ?').run(r, `${e.revision_nota ? e.revision_nota + '. ' : ''}${r === 'reparada' ? 'Revisada: sirve' : 'Revisada: dañada, dada de baja'} (${req.usuario.nombre}, ${new Date().toLocaleDateString('es-DO')})`, e.id);
  registrar(r === 'reparada' ? 'ONU revisada: sirve' : 'ONU dada de baja', { usuario_id: req.usuario.id, detalle: `${e.modelo || e.clase} ${e.serie}` });
  flash(req, 'ok', r === 'reparada' ? `${e.modelo || e.clase} ${e.serie} quedó disponible para otro cliente.` : `${e.modelo || e.clase} ${e.serie} se dio de baja y ya no sale en la lista.`);
  res.redirect('/onus-remotas');
});
app.post('/onus-remotas/olvidar', permiso('olt.gestionar'), (req, res) => {
  const n = acs.olvidarModelo(String(req.body.modelo || ''));
  flash(req, n ? 'ok' : 'error', n ? `Olvidado lo aprendido de ${req.body.modelo}. Lo vuelve a aprender con las próximas órdenes.` : 'No había nada aprendido de ese modelo');
  res.redirect('/onus-remotas#aprendido');
});
app.post('/onus-remotas/:id/cliente', permiso('olt.gestionar'), (req, res) => {
  const e = acs.equipo(req.params.id);
  const q = String(req.body.cliente || '').trim();
  if (!e) { flash(req, 'error', 'Equipo no encontrado'); return res.redirect('/onus-remotas'); }
  if (!q) { acs.enlazar(e.id, null, null); flash(req, 'ok', 'Equipo sin cliente.'); return res.redirect('/onus-remotas'); }
  let c = db.prepare("SELECT id, nombre FROM clientes WHERE estado != 'retirado' AND (codigo = ? OR pppoe_usuario = ?)").get(q, q), cxId = null;
  if (!c) { const x = db.prepare("SELECT x.id, x.cliente_id, c.nombre FROM cliente_conexiones x JOIN clientes c ON c.id = x.cliente_id WHERE x.estado != 'retirado' AND (x.pppoe_usuario = ? OR c.codigo || '-' || x.numero = ?)").get(q, q); if (x) { c = { id: x.cliente_id, nombre: x.nombre }; cxId = x.id; } }
  if (!c) { flash(req, 'error', `No encontré un cliente con código o usuario PPPoE "${q}"`); return res.redirect('/onus-remotas'); }
  acs.enlazar(e.id, empresaIdActual(), c.id, cxId);
  registrar('ONU remota enlazada', { usuario_id: req.usuario.id, cliente_id: c.id, detalle: `${e.modelo || e.clase} ${e.serie}` });
  flash(req, 'ok', `Equipo enlazado a ${c.nombre}.`); res.redirect('/onus-remotas');
});
// Volver a la tarjeta WiFi del servicio que se estaba viendo
const volverWifi = (req) => `/clientes/${req.params.id}${Number(req.body && req.body.cx || req.query.cx) ? '?srv=' + Number(req.body && req.body.cx || req.query.cx) : ''}#wifi`;
// Equipo remoto del cliente (de esta empresa)
function remotoDe(req) {
  const e = acs.equipoDeCliente(empresaIdActual(), Number(req.params.id), Number(req.body.cx || req.query.cx) || null);
  if (!e) throw new Error('Este cliente no tiene una ONU reportándose al sistema');
  return e;
}
async function avisarCambio(req, e, txt) {
  const ya = await acs.pedirConexion(e);
  flash(req, 'ok', `${txt} ${ya ? 'Se le pidió al equipo que lo aplique ahora mismo; en unos segundos toca Actualizar.' : 'Se aplica cuando la ONU pase a buscar órdenes (en menos de 1 minuto).'}`);
}
app.post('/clientes/:id/wifi', permiso('clientes.editar_servicio'), async (req, res) => {
  try {
    const e = remotoDe(req), b = req.body;
    const on = (x) => (x === undefined ? undefined : x === '1');
    const misma = !!b.misma;
    const d = {
      b24: { ssid: b.ssid24, clave: b.clave24, on: on(b.on24) },
      b5: { ssid: b.ssid5, clave: misma ? b.clave24 : b.clave5, on: on(b.on5) },
    };
    acs.tareaWifi(e, d, req.usuario.nombre);
    registrar('WiFi cambiado (remoto)', { usuario_id: req.usuario.id, cliente_id: Number(req.params.id),
      detalle: [['2.4', d.b24], ['5G', d.b5]].map(([n, x]) => [x.on === true && 'encender', x.on === false && 'apagar', x.ssid && `nombre ${x.ssid}`, x.clave && 'clave nueva'].filter(Boolean).map((t) => `${n}: ${t}`).join(', ')).filter(Boolean).join(' · ') });
    await avisarCambio(req, e, 'Cambios de WiFi guardados en una sola orden.');
  } catch (er) { flash(req, 'error', er.message); }
  res.redirect(volverWifi(req));
});
app.post('/clientes/:id/onu/wifi-encender', permiso('clientes.editar_servicio'), async (req, res) => {
  try {
    const e = remotoDe(req), on = req.body.encender === '1', banda = ['2.4', '5'].includes(req.body.banda) ? req.body.banda : null;
    const nb = banda ? ` ${banda === '5' ? '5 GHz' : '2.4 GHz'}` : '';
    acs.tareaEncender(e, on, req.usuario.nombre, banda);
    registrar(`WiFi${nb} ${on ? 'encendido' : 'apagado'} (remoto)`, { usuario_id: req.usuario.id, cliente_id: Number(req.params.id) });
    await avisarCambio(req, e, `${on ? 'Encender' : 'Apagar'} WiFi${nb} pedido.`);
  } catch (er) { flash(req, 'error', er.message); }
  res.redirect(volverWifi(req));
});
// Todo lo que reporta una ONU (para revisar marcas nuevas)
app.get('/onus-remotas/:id/datos', permiso('olt.gestionar'), (req, res) => {
  const e = acs.equipo(req.params.id);
  if (!e || (e.cliente_id && (e.empresa_id || null) !== empresaIdActual())) return res.status(404).render('403', { mensaje: 'Equipo no encontrado' });
  const p = acs.leerParams(e), q = String(req.query.q || '').trim().toLowerCase();
  const filas = Object.entries(p).filter(([k]) => !q || k.toLowerCase().includes(q))
    .map(([k, x]) => [k, /Password|KeyPassphrase|PreSharedKey|WEPKey/i.test(k) && x.v ? '••••••' : x.v]);
  res.render('onu_datos', { titulo: 'Datos de la ONU', e, filas, q, cli: clienteDeEquipo(e) });
});
app.post('/clientes/:id/onu/reiniciar', permiso('clientes.editar_servicio'), async (req, res) => {
  try { const e = remotoDe(req); acs.encolar(e.id, 'reboot', {}, req.usuario.nombre); registrar('ONU reiniciada (remoto)', { usuario_id: req.usuario.id, cliente_id: Number(req.params.id) }); await avisarCambio(req, e, 'Reinicio pedido: el cliente se queda sin internet 1 a 2 minutos.'); }
  catch (er) { flash(req, 'error', er.message); }
  res.redirect(volverWifi(req));
});
app.post('/clientes/:id/onu/pppoe', permiso('clientes.editar_servicio'), async (req, res) => {
  try {
    const e = remotoDe(req), c = acs.clienteDe(e);
    if (!c.pppoe_usuario) throw new Error('El cliente no tiene usuario PPPoE en el sistema');
    acs.tareaPppoe(e, c.pppoe_usuario, c.pppoe_password, req.usuario.nombre);
    registrar('PPPoE puesto en la ONU (remoto)', { usuario_id: req.usuario.id, cliente_id: c.id, detalle: c.pppoe_usuario });
    await avisarCambio(req, e, `Se le pone a la ONU el usuario PPPoE "${c.pppoe_usuario}" con la clave del sistema.`);
  } catch (er) { flash(req, 'error', er.message); }
  res.redirect(volverWifi(req));
});
app.post('/clientes/:id/onu/deshacer-cambio', permiso('clientes.editar_servicio'), (req, res) => {
  try {
    const e = remotoDe(req), v = acs.deshacerCambio(e);
    registrar('Cambio de ONU deshecho', { usuario_id: req.usuario.id, cliente_id: Number(req.params.id), detalle: `Vuelve ${v.modelo || v.clase} ${v.serie}; ${e.modelo || e.clase} ${e.serie} queda sin cliente` });
    flash(req, 'ok', `Listo: el cliente vuelve a tener ${v.modelo || v.clase} ${v.serie}. La otra ONU quedó sin cliente en ONU remotas y no se le vuelve a asignar sola.`);
  } catch (er) { flash(req, 'error', er.message); }
  res.redirect(volverWifi(req));
});
app.post('/clientes/:id/onu/leer', permiso('olt.ver'), async (req, res) => {
  try { const e = remotoDe(req); acs.encolar(e.id, 'leer', {}, req.usuario.nombre); await avisarCambio(req, e, 'Lectura pedida.'); }
  catch (er) { flash(req, 'error', er.message); }
  res.redirect(volverWifi(req));
});

// ---------- inventario ----------
// Cliente por código (C0021 o C0021-2 para una conexión adicional)
function clientePorCodigo(q) {
  q = String(q || '').trim().toUpperCase(); if (!q) return null;
  const c = db.prepare("SELECT id, nombre FROM clientes WHERE UPPER(codigo) = ? OR pppoe_usuario = ?").get(q, q.toLowerCase());
  if (c) return { cliente_id: c.id, conexion_id: null, nombre: c.nombre };
  const m = q.match(/^(.+)-(\d+)$/);
  if (m) { const x = db.prepare('SELECT x.id, x.cliente_id, c.nombre FROM cliente_conexiones x JOIN clientes c ON c.id = x.cliente_id WHERE UPPER(c.codigo) = ? AND x.numero = ?').get(m[1], Number(m[2])); if (x) return { cliente_id: x.cliente_id, conexion_id: x.id, nombre: x.nombre }; }
  return null;
}
const tecnicosLista = () => db.prepare('SELECT id, nombre FROM usuarios WHERE activo = 1 ORDER BY nombre').all();
app.get('/inventario', permiso('inventario.ver'), (req, res) => {
  const v = ['resumen', 'equipos', 'materiales', 'tecnicos', 'compras', 'proveedores', 'movimientos'].includes(req.query.v) ? req.query.v : 'resumen';
  let nuevos = 0; try { nuevos = inv.sincronizar(); } catch (e) { console.error('inventario: sincronizar', e.message); }
  const f = { estado: inv.ESTADOS[req.query.estado] ? req.query.estado : '', tipo: inv.TIPOS[req.query.tipo] ? req.query.tipo : '', q: String(req.query.q || '').trim() };
  const d = { v, f, nuevos, TIPOS: inv.TIPOS, ESTADOS: inv.ESTADOS, tecnicos: tecnicosLista(), conteo: {}, materiales: [], movs: [], lista: [], tecnicosInv: [], compras: [], proveedores: [], precios: { eq: [], mt: [] }, titMov: '', drive: false };
  if (v === 'resumen') { d.conteo = inv.conteo(); d.materiales = inv.materiales(); d.movs = inv.movimientos({ limite: 12 }); }
  if (v === 'equipos') d.lista = inv.equipos(f);
  if (v === 'materiales') d.materiales = inv.materiales();
  if (v === 'tecnicos') d.tecnicosInv = inv.porTecnico();
  if (v === 'compras') {
    const mes = /^\d{4}-\d{2}$/.test(req.query.mes || '') ? req.query.mes : new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' }).slice(0, 7);
    d.fc = { q: String(req.query.q || '').trim(), mes, todo: req.query.todo === '1', tipo: ['compra', 'gasto'].includes(req.query.tipo) ? req.query.tipo : '' };
    d.compras = inv.compras({ q: d.fc.q, mes: d.fc.todo || d.fc.q ? null : mes, tipo: d.fc.tipo }); d.totales = inv.totalesMes(mes); d.CATEGORIAS = inv.CATEGORIAS;
    d.drive = !!(config().drive_script_url || config().drive_refresh);
  }
  if (v === 'proveedores') { d.proveedores = inv.proveedores(); d.precios = inv.precios(); }
  if (v === 'movimientos') {
    const q = { equipo_id: Number(req.query.equipo) || null, material_id: Number(req.query.material) || null, tecnico_id: Number(req.query.tecnico) || null, limite: 300 };
    d.movs = inv.movimientos(q);
    if (q.equipo_id) { const e = inv.equipo(q.equipo_id); d.titMov = e ? `${inv.TIPOS[e.tipo]} ${e.modelo || ''} ${e.serie || e.mac || ''}` : ''; }
    if (q.material_id) d.titMov = (db.prepare('SELECT nombre FROM inv_materiales WHERE id = ?').get(q.material_id) || {}).nombre || '';
    if (q.tecnico_id) d.titMov = (db.prepare('SELECT nombre FROM usuarios WHERE id = ?').get(q.tecnico_id) || {}).nombre || '';
  }
  res.render('inventario', { titulo: 'Inventario', ...d });
});
// Foto de una o varias cajas de equipos: Gemini lee serie, MAC y modelo de cada etiqueta
app.post('/inventario/leer-etiquetas', permiso('inventario.ver'), express.json({ limit: '15mb' }), async (req, res) => {
  const m = String(req.body.imagen || '').match(/^data:(image\/[a-z+]+);base64,(.+)$/);
  if (!m) return res.json({ error: 'Foto no válida' });
  try { res.json({ equipos: await require('./etiquetas').leer(m[2], m[1]) }); }
  catch (e) { res.json({ error: e.message, sinClave: !!e.sinClave }); }
});
app.get('/inventario/entrada', permiso('inventario.gestionar'), (req, res) => {
  const dis = (col) => db.prepare(`SELECT DISTINCT ${col} v FROM inv_equipos WHERE ${col} IS NOT NULL ORDER BY 1`).all().map((x) => x.v);
  res.render('inventario_entrada', { titulo: 'Entrada al almacén', TIPOS: inv.TIPOS, proveedores: inv.proveedores(), materiales: inv.materiales(), marcas: dis('marca'), modelos: dis('modelo'),
    hoy: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' }), drive: !!(config().drive_script_url || config().drive_refresh) });
});
async function fotoADrive(compraId) {
  const c = inv.compra(compraId), ruta = inv.rutaFoto(c);
  if (!ruta) return;
  try {
    const nombre = `${c.fecha} ${c.proveedor || 'compra'}${c.numero ? ' factura ' + c.numero : ''} (${c.id}).jpg`.replace(/[\\/:*?"<>|]/g, '-');
    const r = await require('./respaldos').subirArchivo(nombre, fs.readFileSync(ruta));
    db.prepare('UPDATE inv_compras SET foto_drive = ?, foto_error = NULL WHERE id = ?').run(r.url, c.id);
  } catch (e) { db.prepare('UPDATE inv_compras SET foto_error = ? WHERE id = ?').run(String(e.message).slice(0, 300), c.id); }
}
app.post('/inventario/entrada', permiso('inventario.gestionar'), express.json({ limit: '25mb' }), async (req, res) => {
  try {
    const r = inv.entrada(req.body || {}, req.usuario.nombre);
    if (req.body.foto && r.compraId) { inv.guardarFoto(r.compraId, req.body.foto); if (!(config().drive_script_url || config().drive_refresh)) { /* solo en AuraNet */ } else { const emp = empresaActual(); setImmediate(() => (emp ? conEmpresa(emp.id, () => fotoADrive(r.compraId)) : fotoADrive(r.compraId))); } }
    registrar('Entrada al almacén', { usuario_id: req.usuario.id, detalle: [r.equipos && `${r.equipos} equipo(s)`, r.materiales && `${r.materiales} material(es)`].filter(Boolean).join(', ') });
    flash(req, 'ok', `Entrada guardada: ${[r.equipos && r.equipos + ' equipo(s) en el almacén', r.materiales && r.materiales + ' material(es)', req.body.foto && 'la factura'].filter(Boolean).join(', ')}.`);
    res.json({ ok: true, ir: r.equipos ? '/inventario?v=equipos&estado=disponible' : r.compraId ? '/inventario?v=compras' : '/inventario?v=materiales' });
  } catch (e) { res.json({ error: e.message }); }
});
app.post('/inventario/gastos', permiso('inventario.gestionar'), (req, res) => {
  try {
    inv.gasto(req.body, req.usuario.nombre, req.usuario.id);
    registrar('Gasto sin factura', { usuario_id: req.usuario.id, detalle: `RD$ ${req.body.monto} · ${req.body.lugar}` });
    flash(req, 'ok', `Gasto de RD$ ${Number(String(req.body.monto).replace(/,/g, '')).toLocaleString('es-DO')} en ${req.body.lugar} guardado.`);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(req.body.volver === '/panel' ? '/panel' : /^\/finanzas\?mes=\d{4}-\d{2}$/.test(req.body.volver || '') ? req.body.volver : '/inventario?v=compras');
});
app.post('/inventario/compras/:id/borrar', permiso('inventario.gestionar'), (req, res) => {
  const c = inv.compra(req.params.id);
  if (c && c.tipo === 'gasto') { db.prepare('DELETE FROM inv_compras WHERE id = ?').run(c.id); registrar('Gasto borrado', { usuario_id: req.usuario.id, detalle: `RD$ ${c.total} · ${c.lugar}` }); flash(req, 'ok', 'Gasto borrado.'); }
  else flash(req, 'error', 'Solo se pueden borrar gastos sin factura');
  res.redirect('/inventario?v=compras');
});
app.get('/inventario/compras/:id', permiso('inventario.ver'), (req, res) => {
  const c = inv.compra(req.params.id);
  if (!c) return res.status(404).render('403', { mensaje: 'Compra no encontrada' });
  const eqs = db.prepare('SELECT * FROM inv_equipos WHERE compra_id = ?').all(c.id);
  const mats = db.prepare('SELECT m.*, mt.nombre, mt.unidad FROM inv_movimientos m JOIN inv_materiales mt ON mt.id = m.material_id WHERE m.compra_id = ?').all(c.id);
  res.render('inventario_compra', { titulo: c.tipo === 'gasto' ? 'Gasto' : 'Factura de compra', c, lineas: (() => { try { return JSON.parse(c.lineas || '[]'); } catch { return []; } })(), eqs, mats, TIPOS: inv.TIPOS, CATEGORIAS: inv.CATEGORIAS });
});
app.get('/inventario/compras/:id/foto', permiso('inventario.ver'), (req, res) => {
  const ruta = inv.rutaFoto(inv.compra(req.params.id));
  if (!ruta || !fs.existsSync(ruta)) return res.status(404).render('403', { mensaje: 'Foto no encontrada' });
  res.sendFile(ruta);
});
app.post('/inventario/compras/:id/drive', permiso('inventario.gestionar'), async (req, res) => {
  await fotoADrive(Number(req.params.id));
  const c = inv.compra(req.params.id);
  flash(req, c && c.foto_drive ? 'ok' : 'error', c && c.foto_drive ? 'Foto subida a Google Drive.' : `No se pudo subir: ${c ? c.foto_error : 'compra no encontrada'}`);
  res.redirect('/inventario?v=compras');
});
app.get('/inventario/entregar', permiso('inventario.gestionar'), (req, res) => {
  res.render('inventario_entregar', { titulo: 'Entregar a técnico', TIPOS: inv.TIPOS, tecnicos: tecnicosLista(), sel: req.query.t, disponibles: inv.equipos({ estado: 'disponible' }), materiales: inv.materiales() });
});
app.post('/inventario/entregar', permiso('inventario.gestionar'), express.json(), (req, res) => {
  try {
    const r = inv.entregar({ ...req.body, nota: String(req.body.nota || '').slice(0, 200) }, req.usuario.nombre);
    registrar('Entrega a técnico', { usuario_id: req.usuario.id, detalle: `${r.tecnico}: ${r.n} cosa(s)` });
    flash(req, 'ok', `Entregado a ${r.tecnico}.`);
    res.json({ ok: true, ir: '/inventario?v=tecnicos' });
  } catch (e) { res.json({ error: e.message }); }
});
app.post('/inventario/equipos/:id/accion', permiso('inventario.gestionar'), (req, res) => {
  try {
    const b = req.body, extra = { tecnico_id: Number(b.tecnico_id) || null, nota: String(b.nota || '').slice(0, 200) || undefined };
    if (b.accion === 'instalar') { const c = clientePorCodigo(b.cliente); if (!c) throw new Error(`No encontré el cliente "${b.cliente}"`); Object.assign(extra, c); }
    const e = inv.accionEquipo(req.params.id, b.accion, extra, req.usuario.nombre);
    flash(req, 'ok', `${inv.TIPOS[e.tipo]} ${e.serie || e.mac || ''}: ${inv.ESTADOS[e.estado].toLowerCase()}.`);
  } catch (e) { flash(req, 'error', e.message); }
  volver(req, res, '/inventario?v=equipos');
});
app.post('/inventario/materiales', permiso('inventario.gestionar'), (req, res) => {
  const n = String(req.body.nombre || '').trim().slice(0, 60);
  if (!n) { flash(req, 'error', 'Ponle nombre al material'); return res.redirect('/inventario?v=materiales'); }
  if (db.prepare('SELECT id FROM inv_materiales WHERE lower(nombre) = lower(?)').get(n)) { flash(req, 'error', 'Ya hay un material con ese nombre'); return res.redirect('/inventario?v=materiales'); }
  db.prepare('INSERT INTO inv_materiales (nombre, unidad, minimo) VALUES (?, ?, ?)').run(n, req.body.unidad === 'metros' ? 'metros' : 'unidades', req.body.minimo === '' || req.body.minimo == null ? null : Number(req.body.minimo) || 0);
  flash(req, 'ok', `${n} agregado. Ponle cantidad con Entrada al almacén.`); res.redirect('/inventario?v=materiales');
});
app.post('/inventario/materiales/:id', permiso('inventario.gestionar'), (req, res) => {
  db.prepare('UPDATE inv_materiales SET minimo = ? WHERE id = ?').run(req.body.minimo === '' ? null : Number(req.body.minimo) || 0, Number(req.params.id));
  flash(req, 'ok', 'Guardado.'); res.redirect('/inventario?v=materiales');
});
app.post('/inventario/materiales/:id/ajuste', permiso('inventario.gestionar'), (req, res) => {
  const q = Number(String(req.body.cantidad || '').replace(',', '.'));
  if (!q) { flash(req, 'error', 'Pon la cantidad (ej.: +10 o -3)'); return res.redirect('/inventario?v=materiales'); }
  inv.mover({ tipo: 'ajuste', material_id: Number(req.params.id), cantidad: q, quien: req.usuario.nombre, nota: String(req.body.nota || '').slice(0, 200) || 'Ajuste de conteo' });
  flash(req, 'ok', 'Cantidad ajustada.'); res.redirect('/inventario?v=materiales');
});
app.post('/inventario/materiales/:id/tecnico', permiso('inventario.gestionar'), (req, res) => {
  try {
    let cli;
    if (req.body.tipo === 'uso' && String(req.body.cliente || '').trim()) { const c = clientePorCodigo(req.body.cliente); if (!c) throw new Error(`No encontré el cliente "${req.body.cliente}"`); cli = c.cliente_id; }
    const m = inv.devolverMaterial(req.params.id, req.body.tecnico_id, String(req.body.cantidad || '').replace(',', '.'), req.usuario.nombre, req.body.tipo === 'uso' ? cli || null : undefined);
    flash(req, 'ok', `${m.nombre}: ${req.body.tipo === 'uso' ? 'gastado' : 'devuelto al almacén'}.`);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/inventario?v=tecnicos');
});
app.post('/inventario/proveedores', permiso('inventario.gestionar'), (req, res) => {
  const b = req.body, n = String(b.nombre || '').trim().slice(0, 80);
  if (n) db.prepare('INSERT INTO inv_proveedores (nombre, telefono, contacto, notas) VALUES (?, ?, ?, ?)').run(n, String(b.telefono || '').trim() || null, String(b.contacto || '').trim() || null, String(b.notas || '').trim() || null);
  flash(req, n ? 'ok' : 'error', n ? `Proveedor ${n} agregado.` : 'Ponle nombre al proveedor'); res.redirect('/inventario?v=proveedores');
});
app.post('/inventario/proveedores/:id', permiso('inventario.gestionar'), (req, res) => {
  const b = req.body, n = String(b.nombre || '').trim().slice(0, 80);
  if (n) db.prepare('UPDATE inv_proveedores SET nombre = ?, telefono = ?, contacto = ?, notas = ? WHERE id = ?').run(n, String(b.telefono || '').trim() || null, String(b.contacto || '').trim() || null, String(b.notas || '').trim() || null, Number(req.params.id));
  flash(req, 'ok', 'Proveedor guardado.'); res.redirect('/inventario?v=proveedores');
});

// Leer la OLT ahora mismo para ver cómo está la ONU de un cliente
app.post('/onus/:id/leer', permiso('olt.ver'), async (req, res) => {
  const u = db.prepare('SELECT * FROM onus WHERE id = ?').get(req.params.id);
  if (!u) { flash(req, 'error', 'ONU no encontrada'); return volver(req, res, '/olt'); }
  try {
    await conTimeout(olt.leerOlt(u.olt_id), 60000);
    const n = db.prepare('SELECT * FROM onus WHERE id = ?').get(u.id);
    flash(req, n.estado === 'en_linea' ? 'ok' : 'error', n.estado === 'en_linea' ? `Leída ahora: la ONU está en línea con ${n.rx != null ? n.rx + ' dBm' : 'señal sin dato'}.` : `Leída ahora: la ONU está ${n.estado === 'caida' ? 'caída' : 'sin registrar en la OLT'}.`);
  } catch (e) { flash(req, 'error', `No se pudo leer la OLT: ${e.message}`); }
  res.redirect((req.get('Referer') || `/onus/${u.id}`).split('#')[0] + '#fibra');
});

// Revisar la conexión de un cliente: lee su ONU en la OLT y pregunta al MikroTik (ping y sus intentos PPPoE), y dice qué pasa.
app.post('/clientes/:id/diagnostico', permiso('clientes.activar', 'routers.ver'), async (req, res) => {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(req.params.id);
  if (!c) return res.json({ error: 'Cliente no encontrado' });
  const router = c.router_id ? db.prepare('SELECT * FROM routers WHERE id = ?').get(c.router_id) : null;
  if (router && !routerOk(req, router.id)) return res.json({ error: 'No tienes acceso a ese router' });
  const onusCli = tiene(req, 'olt.ver') ? db.prepare('SELECT * FROM onus WHERE cliente_id = ?').all(c.id) : [];
  const [rMk, ...rOlt] = await Promise.allSettled([
    router ? conTimeout(mk.diagnostico(router, c), 25000) : Promise.reject(new Error('El cliente no tiene router asignado')),
    ...[...new Set(onusCli.map((u) => u.olt_id))].map((id) => conTimeout(olt.leerOlt(id), 60000)),
  ]);
  const errOlt = rOlt.filter((x) => x.status === 'rejected').map((x) => x.reason.message);
  const onus = onusCli.map((u) => db.prepare('SELECT o.*, t.nombre olt FROM onus o JOIN olts t ON t.id = o.olt_id WHERE o.id = ?').get(u.id));
  const d = rMk.status === 'fulfilled' ? rMk.value : { error: rMk.reason.message };
  const onuOk = onus.some((u) => u.estado === 'en_linea');
  const reg = (d.registro || []).map((l) => l.texto.toLowerCase());
  const fallaClave = reg.some((t) => /authentication failed|wrong password|bad password|no such user/.test(t));
  const conclusion = [];
  if (d.simulacion) conclusion.push(['info', 'El router está en modo simulación: no se le puede preguntar.']);
  else if (d.error) conclusion.push(['error', `No se pudo hablar con el MikroTik: ${d.error}`]);
  else if (!d.pppoe) {
    if (d.ping && d.ping.recibidos) conclusion.push(['ok', `El equipo del cliente responde (${d.ping.recibidos} de ${d.ping.enviados}, ${d.ping.ms} ms promedio).`]);
    else conclusion.push(['error', `El equipo del cliente (${c.ip}) no responde al ping desde el router. Revisa la antena o el router del cliente y la corriente.`]);
  } else if (!d.existe) conclusion.push(['error', 'El usuario PPPoE no existe en el MikroTik. Toca "Sincronizar" para crearlo.']);
  else if (d.deshabilitado) conclusion.push(['error', 'El usuario PPPoE está deshabilitado en el MikroTik (cortado). Actívalo para que pueda conectar.']);
  else if (d.conectado) {
    if (d.ping && d.ping.recibidos) conclusion.push(['ok', `Conectado (${d.ip}, hace ${d.uptime}) y responde al ping: ${d.ping.ms} ms promedio${d.ping.recibidos < d.ping.enviados ? `, pero se perdieron ${d.ping.enviados - d.ping.recibidos} de ${d.ping.enviados}` : ''}.`]);
    else conclusion.push(['info', `Conectado (${d.ip}) pero no responde al ping. Muchos routers de clientes bloquean el ping: si el cliente navega, está bien.`]);
  } else {
    if (onus.length && !onuOk) conclusion.push(['error', 'La ONU está caída en la OLT: no llega la fibra o la ONU está apagada. Revisa corriente de la ONU, conectores y la fibra.']);
    else if (fallaClave) conclusion.push(['error', `El router del cliente sí intenta conectarse, pero el MikroTik rechaza el usuario o la contraseña. Revisa que en el router del cliente esté el usuario PPPoE "${c.pppoe_usuario}" con su contraseña correcta.`]);
    else if (onuOk) conclusion.push(['error', 'La fibra llega bien (ONU en línea), pero el router del cliente no está conectado por PPPoE. Revisa que su router esté encendido, que el cable vaya de la ONU al puerto WAN/Internet del router, y que el router tenga PPPoE con su usuario y contraseña.']);
    else conclusion.push(['error', 'No está conectado por PPPoE. Revisa el equipo del cliente.']);
    if (d.ultimaSalida) conclusion.push(['info', `Última vez que se desconectó: ${d.ultimaSalida}${d.ultimoMotivo ? ` (${d.ultimoMotivo})` : ''}.`]);
  }
  if (errOlt.length) conclusion.push(['error', `No se pudo leer la OLT ahora (se muestra lo último que se leyó): ${errOlt.join('; ')}`]);
  res.json({ conclusion, mk: d, onus: onus.map((u) => ({ nombre: u.nombre || u.mac, olt: u.olt, estado: u.estado, rx: u.rx, cal: olt.calificar(u.rx, u.estado), visto: u.visto })), leidoOlt: rOlt.length > 0 && !errOlt.length });
});

// La ONU de la OLT y la remota (TR-069) son el mismo aparato si sus MAC casi coinciden (la del PON y la de la WAN van seguidas)
function onuServicioDeducido(clienteId, onus) {
  const out = {}, num = (m) => { const h = String(m || '').replace(/[^0-9a-f]/gi, ''); return h.length === 12 ? parseInt(h, 16) : null; };
  const remotas = dbPrincipal.prepare('SELECT * FROM acs_equipos WHERE cliente_id = ? AND coalesce(empresa_id, 0) = ?').all(clienteId, empresaIdActual() || 0);
  const macsDe = (e) => { let p = {}; try { p = JSON.parse(e.parametros || '{}'); } catch { /* nada */ }
    return Object.entries(p).filter(([k]) => /MACAddress$/.test(k) && !/Hosts\.Host|AssociatedDevice/.test(k)).map(([, x]) => num(x && x.v)).filter((x) => x != null); };
  for (const u of onus) {
    const m = num(u.mac);
    const r = m != null && remotas.find((e) => macsDe(e).some((x) => Math.abs(x - m) <= 4));
    if (r) out[u.id] = r.conexion_id || 0;
  }
  // Una sola ONU y un solo servicio: no hay duda
  if (onus.length === 1 && out[onus[0].id] == null && !cxs.deCliente(clienteId).length) out[onus[0].id] = 0;
  return out;
}
app.post('/onus/:id/eliminar', permiso('olt.gestionar'), (req, res) => {
  try {
    const { u, otra } = olt.eliminar(req.params.id);
    registrar('ONU quitada de la lista', { usuario_id: req.usuario.id, cliente_id: u.cliente_id || null, detalle: `${u.nombre || u.mac} (PON ${u.pon} / ONU ${u.onu})${otra ? ` · la misma ONU está en PON ${otra.pon} / ONU ${otra.onu}` : ''}` });
    flash(req, 'ok', `Listo: la ONU del PON ${u.pon} / ONU ${u.onu} ya no sale en la lista.${otra && u.cliente_id ? ` Su cliente pasó a la del PON ${otra.pon} / ONU ${otra.onu}.` : ''} En la OLT sigue guardada: si quieres, bórrala también en la página de la OLT.`);
    return res.redirect(otra ? `/onus/${otra.id}` : '/olt');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/onus/${req.params.id}`);
});
app.post('/onus/:id/servicio', permiso('olt.gestionar'), (req, res) => {
  const u = db.prepare('SELECT * FROM onus WHERE id = ?').get(req.params.id);
  if (u && u.cliente_id) {
    const v = req.body.servicio === '' ? null : Number(req.body.servicio);
    if (v && !db.prepare('SELECT 1 FROM cliente_conexiones WHERE id = ? AND cliente_id = ?').get(v, u.cliente_id)) { flash(req, 'error', 'Ese servicio no es de este cliente'); return res.redirect(`/clientes/${u.cliente_id}#fibra`); }
    db.prepare('UPDATE onus SET conexion_id = ? WHERE id = ?').run(v, u.id);
    flash(req, 'ok', 'Listo: quedó anotado de qué servicio es esa ONU.');
    return res.redirect(`/clientes/${u.cliente_id}#fibra`);
  }
  res.redirect('/clientes');
});
// Reemplazar la ONU de un cliente: la nueva (sin cliente) toma su lugar y la vieja va a revisión o se da de baja
app.post('/clientes/:id/onu-reemplazar', permiso('olt.gestionar'), (req, res) => {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(req.params.id);
  if (!c) return res.redirect('/clientes');
  try {
    const vieja = db.prepare('SELECT u.*, o.nombre olt FROM onus u JOIN olts o ON o.id = u.olt_id WHERE u.id = ?').get(Number(req.body.vieja));
    const nueva = db.prepare('SELECT u.*, o.nombre olt FROM onus u JOIN olts o ON o.id = u.olt_id WHERE u.id = ?').get(Number(req.body.nueva));
    if (!vieja || vieja.cliente_id !== c.id) throw new Error('Esa ONU ya no es de este cliente');
    if (!nueva) throw new Error('Elige la ONU nueva');
    if (nueva.cliente_id) throw new Error('La ONU nueva ya tiene cliente');
    const destino = req.body.destino === 'baja' ? 'baja' : 'revision', quien = req.usuario.nombre;
    const nom = (u) => `${u.nombre || u.mac} (${u.olt} · PON ${u.pon} / ONU ${u.onu})`;
    const sid = vieja.conexion_id != null ? vieja.conexion_id : onuServicioDeducido(c.id, [vieja])[vieja.id];
    db.prepare(`UPDATE onus SET cliente_id = NULL, conexion_id = NULL${destino === 'baja' ? ", estado = CASE WHEN estado = 'en_linea' THEN estado ELSE 'eliminada' END" : ''} WHERE id = ?`).run(vieja.id);
    db.prepare('UPDATE onus SET cliente_id = ?, conexion_id = ? WHERE id = ?').run(c.id, sid ?? null, nueva.id);
    const nota = `Reemplazada por ${nueva.nombre || nueva.mac} en ${c.nombre} (${c.codigo}) el ${new Date().toLocaleDateString('es-DO')}`;
    let eqInv = null; try { eqInv = inv.retirarOnuOlt(vieja, destino, quien, nota); } catch (e) { console.error('Inventario al reemplazar ONU:', e.message); }
    // Si la vieja también se reportaba por TR-069, cuando la nueva llame se le pasa el WiFi y la vieja queda como se eligió aquí
    try {
      // El inventario junta la misma ONU vista por la OLT (MAC) y por TR-069 (serie): por esa serie se sabe cuál es
      const emp = empresaIdActual(), series = [eqInv && eqInv.serie, inv.normMac(vieja.mac) ? null : inv.normSerie(vieja.mac)].filter(Boolean);
      for (const a of dbPrincipal.prepare('SELECT id, serie FROM acs_equipos WHERE cliente_id = ? AND coalesce(empresa_id, 0) = ?').all(c.id, emp || 0))
        if (series.includes(inv.normSerie(a.serie))) dbPrincipal.prepare('UPDATE acs_equipos SET destino_retiro = ? WHERE id = ?').run(destino, a.id);
    } catch { /* sin ONU remotas */ }
    try { inv.sincronizar(); } catch { /* sin inventario */ }
    registrar('ONU reemplazada', { usuario_id: req.usuario.id, cliente_id: c.id, detalle: `${nom(vieja)} → ${nom(nueva)}. La vieja ${destino === 'baja' ? 'se dio de baja' : 'pasó a revisión'}` });
    flash(req, 'ok', `Listo: ahora tiene la ONU ${nueva.nombre || nueva.mac}. La vieja ${destino === 'baja' ? 'salió del inventario (dada de baja) y de la lista de la OLT' : 'quedó en revisión en el inventario'}.`);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/clientes/${c.id}#fibra`);
});
app.post('/onus/:id/cliente', permiso('olt.gestionar'), (req, res) => {
  const u = db.prepare('SELECT * FROM onus WHERE id = ?').get(req.params.id);
  if (u) {
    const cid = req.body.cliente_id ? Number(req.body.cliente_id) : null;
    const sv0 = cid && req.body.servicio !== undefined && req.body.servicio !== '' ? Number(req.body.servicio) : null;
    db.prepare('UPDATE onus SET cliente_id = ?, conexion_id = ? WHERE id = ?').run(cid, sv0, u.id);
    registrar(cid ? 'ONU vinculada' : 'ONU desvinculada', { usuario_id: req.usuario.id, cliente_id: cid || u.cliente_id, detalle: `${u.nombre || u.mac} (PON ${u.pon} / ONU ${u.onu})` });
    flash(req, 'ok', cid ? 'ONU vinculada al cliente' : 'ONU desvinculada');
  }
  volver(req, res, `/onus/${req.params.id}`);
});

// ---------- planes de prueba ----------
// De vuelta a la página de trabajo de donde se hizo (oficina, calle o técnico), a la tarjeta del cliente
const volverTrabajo = (req) => ({ oficina: '/oficina', cobros: '/cobros', tecnico: '/tecnico' }[req.body.volver] ? { oficina: '/oficina', cobros: '/cobros', tecnico: '/tecnico' }[req.body.volver] + (req.body.q ? '?q=' + encodeURIComponent(req.body.q) : '') + '#c' + Number(req.params.id) : null);
// Suspensión de este cliente: como su zona, con otra cantidad de facturas, o que no se le suspenda (sigue facturando)
app.post('/clientes/:id/corte', permiso('clientes.editar_servicio'), (req, res) => {
  const id = Number(req.params.id);
  if (!zonaOk(req, id)) return res.status(403).render('403');
  const v = String(req.body.corte ?? ''), n = v === '' ? null : Math.min(12, Math.max(0, parseInt(v, 10) || 0));
  db.prepare('UPDATE clientes SET corte_facturas = ? WHERE id = ?').run(n, id);
  const txt = n === null ? 'como su zona' : n === 0 ? 'no se le suspende' : `se suspende con ${n} factura${n > 1 ? 's' : ''}`;
  registrar('Suspensión del cliente cambiada', { usuario_id: req.usuario.id, cliente_id: id, detalle: txt });
  flash(req, 'ok', `Listo: ${txt}. Las facturas se le siguen generando igual.`);
  res.redirect(`/clientes/${id}`);
});
app.post('/clientes/:id/prueba', permiso('planes.probar'), async (req, res) => {
  try {
    const horas = req.body.duracion === 'otro' ? (Number(req.body.dias) || 0) * 24 + (Number(req.body.horas) || 0) : Number(req.body.duracion);
    if (req.body.cuando === 'programar') {
      // la hora que se escribe es la de aquí (UTC-4, sin horario de verano)
      const ini = new Date(String(req.body.empieza || '') + ':00-04:00');
      const p = pl.programarPrueba(Number(req.params.id), Number(req.body.plan_id), horas, ini, req.usuario.id, req.body.nota);
      const f = (d) => d.toLocaleString('es-DO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santo_Domingo' });
      flash(req, 'ok', `Prueba programada: empieza sola el ${f(p.inicio)} y termina el ${f(p.fin)}; la facturación no cambia`);
      return res.redirect(volverTrabajo(req) || `/clientes/${req.params.id}`);
    }
    const r = await conTimeout(pl.iniciarPrueba(Number(req.params.id), Number(req.body.plan_id), horas, req.usuario.id, req.body.nota), 20000);
    flash(req, 'ok', `Prueba activada hasta ${r.fin.toLocaleString('es-DO', { dateStyle: 'short', timeStyle: 'short' })}${r.simulado ? ' (modo simulación)' : ''}. La facturación no cambia. ${r.pasos.join(' · ')}`);
  } catch (e) { flash(req, 'error', `No se pudo activar la prueba: ${e.message}`); }
  res.redirect(volverTrabajo(req) || `/clientes/${req.params.id}`);
});
app.post('/pruebas/:id/cancelar', permiso('planes.probar'), (req, res) => {
  try { const pr = pl.cancelarProgramada(Number(req.params.id), req.usuario.id); flash(req, 'ok', 'Prueba programada cancelada'); return res.redirect(`/clientes/${pr.cliente_id}`); }
  catch (e) { flash(req, 'error', e.message); }
  volver(req, res, '/clientes');
});
app.post('/pruebas/:id/terminar', permiso('planes.probar'), async (req, res) => {
  const pr = db.prepare('SELECT * FROM pruebas_plan WHERE id = ?').get(req.params.id);
  try { const r = await conTimeout(pl.terminarPrueba(Number(req.params.id), req.usuario.id, 'Terminada a mano'), 20000); flash(req, 'ok', `Prueba terminada: vuelve a su plan. ${r.pasos.join(' · ')}`); }
  catch (e) { flash(req, 'error', e.message); }
  volver(req, res, pr ? `/clientes/${pr.cliente_id}` : '/planes');
});
app.post('/pruebas/:id/aceptar', permiso('clientes.editar_servicio'), (req, res) => {
  const pr = db.prepare('SELECT * FROM pruebas_plan WHERE id = ?').get(req.params.id);
  try { const p = pl.aceptarPrueba(Number(req.params.id), req.usuario.id); flash(req, 'ok', `Listo: ahora su plan es ${p.nombre}. Se le factura así desde la próxima factura.`); }
  catch (e) { flash(req, 'error', e.message); }
  volver(req, res, pr ? `/clientes/${pr.cliente_id}` : '/planes');
});

// ---------- routers ----------
app.get('/routers', permiso('routers.ver'), async (req, res) => {
  const routers = db.prepare(`SELECT r.*, (SELECT COUNT(*) FROM clientes c WHERE c.router_id = r.id AND c.estado != 'retirado') clientes
    FROM routers r ORDER BY r.nombre`).all().filter((r) => routerOk(req, r.id));
  const editar = req.query.editar && tiene(req, 'routers.gestionar') && routerOk(req, req.query.editar) ? db.prepare('SELECT * FROM routers WHERE id = ?').get(req.query.editar) : null;
  const ipsClientes = db.prepare("SELECT ip FROM clientes WHERE ip IS NOT NULL AND estado != 'retirado'").all();
  for (const r of routers) if (r.rango_ip) { r.ips_total = ips.total(r.rango_ip); r.ips_usadas = ipsClientes.filter((c) => ips.contiene(r.rango_ip, c.ip)).length; }
  const enVpn = routers.some((r) => r.conexion === 'vpn') ? await vpn.estado() : null;
  const zonasRouter = editar ? db.prepare(`SELECT z.*, m.nombre metodo, m.dia_factura, m.dia_corte, m.facturas_corte,
    (SELECT COUNT(*) FROM clientes c WHERE c.zona_id = z.id AND c.estado != 'retirado') clientes
    FROM zonas z LEFT JOIN metodos_facturacion m ON m.id = z.metodo_id WHERE z.router_id = ? ORDER BY z.nombre`).all(editar.id) : [];
  const metodos = db.prepare('SELECT * FROM metodos_facturacion WHERE activo = 1 ORDER BY id').all();
  for (const r of routers) r.caida = r.simulacion ? null : caidas.caidoDesde('router', r.id);
  const otrasEmpresas = !empresaActual() && req.usuario.sistema ? empresas().map((e) => ({ ...e, routers: routersDeEmpresa(e.id) })).filter((e) => e.routers.length) : [];
  res.render('routers', { routers, editar, enVpn, vpnDisponible: vpn.disponible(), zonasRouter, metodos, otrasEmpresas });
});
app.post('/routers', permiso('routers.gestionar'), async (req, res) => {
  const b = req.body;
  const conVpn = b.conexion === 'vpn';
  const d = {
    nombre: String(b.nombre || '').trim() || 'Router',
    metodo_corte: ['address_list', 'deshabilitar', 'perfil'].includes(b.metodo_corte) ? b.metodo_corte : 'address_list',
    lista_corte: b.lista_corte || 'morosos', perfil_corte: b.perfil_corte || 'CORTE', simulacion: b.simulacion ? 1 : 0,
    // "PPPoE por antena": en el router es PPPoE igual; solo cambia que sus clientes usan antena y no ONU
    servicio: b.servicio === 'pppoe_antena' ? 'pppoe' : ['pppoe', 'cola', 'mixto'].includes(b.servicio) ? b.servicio : 'mixto',
    red: b.servicio === 'pppoe_antena' ? 'antena' : 'fibra',
    amarre: [].concat(b.amarre || []).includes('ninguno') ? 'ninguno' : mk.amarreLimpio(b.amarre),
    personalizado: 0, asignar_ip: null,
  };
  // Personalizado: cómo entra el cliente, con qué equipo y cómo se le pone la IP, cada cosa por separado
  if (b.servicio === 'personal') Object.assign(d, {
    personalizado: 1,
    servicio: ['pppoe', 'cola', 'mixto'].includes(b.p_servicio) ? b.p_servicio : 'mixto',
    red: ['fibra', 'antena', 'mixta'].includes(b.p_red) ? b.p_red : 'fibra',
    asignar_ip: ['auto', 'manual', 'router'].includes(b.p_ip) ? b.p_ip : 'auto',
  });
  const directa = { host: String(b.host || '').trim(), puerto: parseInt(b.puerto, 10) || 8728, usuario: String(b.usuario || '').trim() };
  if (conVpn && !vpn.disponible()) { flash(req, 'error', 'La VPN todavía no está instalada en el servidor'); return res.redirect('/routers'); }
  if (!conVpn && (!directa.host || !directa.usuario)) { flash(req, 'error', 'Para conexión directa pon la IP y el usuario de la API'); return res.redirect('/routers'); }
  const rango_ip = String(b.rango_ip || '').trim().replace(/\s*,\s*/g, ',') || null;
  if (rango_ip) { try { ips.partes(rango_ip); } catch (e) { flash(req, 'error', e.message); return res.redirect(b.id ? `/routers?editar=${b.id}` : '/routers'); } }
  let id = b.id ? Number(b.id) : null;
  if (id) {
    db.prepare(`UPDATE routers SET nombre=@nombre, metodo_corte=@metodo_corte, lista_corte=@lista_corte, perfil_corte=@perfil_corte,
      simulacion=@simulacion, servicio=@servicio, amarre=@amarre, red=@red, personalizado=@personalizado, asignar_ip=@asignar_ip WHERE id=@id`).run({ ...d, id });
    db.prepare('UPDATE routers SET rango_ip = ?, pool = ? WHERE id = ?').run(rango_ip, String(b.pool || '').trim() || null, id);
    if (!conVpn) {
      const antes = db.prepare('SELECT * FROM routers WHERE id = ?').get(id);
      if (antes.conexion === 'vpn') await vpn.quitar(antes);
      db.prepare(`UPDATE routers SET conexion='directa', host=@host, puerto=@puerto, usuario=@usuario WHERE id=@id`).run({ ...directa, id });
      if (b.password) db.prepare('UPDATE routers SET password = ? WHERE id = ?').run(b.password, id);
    }
  } else {
    id = Number(db.prepare(`INSERT INTO routers (nombre, host, puerto, usuario, password, metodo_corte, lista_corte, perfil_corte, simulacion)
      VALUES (@nombre,@host,@puerto,@usuario,@password,@metodo_corte,@lista_corte,@perfil_corte,@simulacion)`)
      .run({ nombre: d.nombre, metodo_corte: d.metodo_corte, lista_corte: d.lista_corte, perfil_corte: d.perfil_corte, simulacion: d.simulacion,
        ...(conVpn ? { host: '', puerto: 8728, usuario: 'auranet' } : directa), password: conVpn ? '' : (b.password || '') }).lastInsertRowid);
    db.prepare('UPDATE routers SET rango_ip = ?, pool = ?, servicio = ?, amarre = ?, red = ?, personalizado = ?, asignar_ip = ? WHERE id = ?').run(rango_ip, String(b.pool || '').trim() || null, d.servicio, d.amarre, d.red, d.personalizado, d.asignar_ip, id);
  }
  { const k = coords(b); db.prepare('UPDATE routers SET lat = ?, lng = ? WHERE id = ?').run(k.lat, k.lng, id); }
  registrar(b.id ? 'Router editado' : 'Router agregado', { usuario_id: req.usuario.id, detalle: d.nombre });
  if (conVpn) {
    const antes = db.prepare('SELECT * FROM routers WHERE id = ?').get(id);
    if (antes.conexion !== 'vpn' || !antes.vpn_usuario) {
      try { await vpn.preparar(id); } catch (e) { flash(req, 'error', `No se pudo preparar la VPN: ${e.message}`); return res.redirect('/routers'); }
    }
    return res.redirect(`/routers/${id}/conectar`);
  }
  flash(req, 'ok', 'Router guardado');
  res.redirect('/routers');
});

app.get('/routers/:id/conectar', permiso('routers.gestionar'), (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || r.conexion !== 'vpn') return res.redirect('/routers');
  res.render('router_conectar', { r, codigo: vpn.script(r), quitar: vpn.scriptQuitar() });
});

app.post('/routers/:id/modo-real', permiso('routers.gestionar'), (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (r) {
    db.prepare('UPDATE routers SET simulacion = 0 WHERE id = ?').run(r.id);
    registrar('Router en modo real', { usuario_id: req.usuario.id, detalle: r.nombre });
    flash(req, 'ok', `${r.nombre} ya no está en simulación: las acciones se envían al router y se empieza a leer su tráfico`);
  }
  res.redirect('/routers');
});

// Estado de la conexión: ¿llegó la VPN? ¿responde la API?
app.get('/routers/:id/estado', permiso('routers.ver'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({});
  const e = r.conexion === 'vpn' ? await vpn.estado() : null;
  const enVpn = !!(e && e[r.vpn_usuario]);
  let api = null;
  if (r.conexion !== 'vpn' || enVpn) {
    const puerto = await mk.tocarPuerto(r.host, r.puerto);
    if (puerto === 'cerrado_por_router') api = { ok: false, detalle: 'El router cierra la conexión a la API. En Winbox ve a IP → Services → api y en "Available From" agrega 10.99.0.1 (o vuelve a pegar el código, que ya lo hace solo).' };
    else if (puerto === 'rechazado') api = { ok: false, detalle: `El servicio API está apagado o en otro puerto (no es el ${r.puerto}). En Winbox: IP → Services → api.` };
    else if (puerto === 'sin_respuesta') api = { ok: false, detalle: 'El router no responde. Revisa que esté encendido y conectado.' };
    else {
      try { const x = await conTimeout(mk.probar({ ...r, simulacion: 0 }), 10000); api = { ok: true, detalle: x.pasos.join(' · ') }; }
      catch (err) {
        const m = String(err.message || err);
        api = { ok: false, detalle: /invalid user|password|cannot log/i.test(m) ? 'Usuario o clave de la API incorrectos. Vuelve a pegar el código en Winbox.' : m };
      }
    }
  }
  res.json({ simulacion: !!r.simulacion, vpn: r.conexion === 'vpn' ? { conectado: enVpn, desde: enVpn ? e[r.vpn_usuario].desde : null, servidor: e !== null } : null, api });
});

app.post('/routers/:id/probar', permiso('routers.ver'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  try {
    const x = await conTimeout(mk.probar(r), 12000);
    flash(req, 'ok', `${r.nombre}: ${x.pasos.join(' · ')}`);
  } catch (e) {
    flash(req, 'error', `${r.nombre}: no se pudo conectar (${e.message})`);
  }
  res.redirect('/routers');
});

// ---------- equipo ----------
// Pasar un miembro del equipo a otra empresa (solo el administrador principal, desde la principal)
app.post('/equipo/:id/pasar', permiso('staff.gestionar'), (req, res) => {
  if (!req.esAdminPrincipal || empresaActual()) return res.status(403).render('403');
  try {
    const h = require('./empresas').moverUsuarios([Number(req.params.id)], Number(req.body.empresa_id), req.usuario.id, { adminId: req.body.admin ? Number(req.params.id) : null });
    const e = empresas().find((x) => x.id === Number(req.body.empresa_id));
    flash(req, 'ok', `${h.join(', ')} ya entra a ${e ? e.nombre : 'la otra empresa'} con su mismo usuario y contraseña. Aquí quedó desactivado.`);
    return res.redirect('/equipo');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/equipo?editar=${req.params.id}#form`);
});
// Eliminar a quien no ha registrado nada (si ya trabajó, se desactiva para no perder su historial)
app.post('/equipo/:id/ver-como', permiso('staff.gestionar'), (req, res) => {
  const v = db.prepare('SELECT id, nombre FROM usuarios WHERE id = ? AND espejo_de IS NULL').get(Number(req.params.id));
  if (!v || v.id === req.usuario.id) return res.redirect('/equipo');
  req.session.verComo = v.id;
  registrar('Ver el sistema como otra persona', { usuario_id: req.usuario.id, detalle: v.nombre });
  res.redirect('/');
});
app.post('/ver-como/salir', (req, res) => {
  const id = req.session.verComo; delete req.session.verComo;
  res.redirect(id ? `/equipo?editar=${id}#form` : '/');
});

app.post('/equipo/:id/devolver', permiso('staff.gestionar'), (req, res) => {
  const u = db.prepare('SELECT * FROM usuarios WHERE id = ? AND archivado IS NOT NULL').get(Number(req.params.id));
  if (u) { db.prepare('UPDATE usuarios SET archivado = NULL WHERE id = ?').run(u.id); flash(req, 'ok', `${u.nombre} volvió a la lista (sigue sin acceso hasta que marques "Puede entrar al sistema")`); }
  res.redirect(u ? `/equipo?editar=${u.id}#form` : '/equipo');
});
app.post('/equipo/:id/eliminar', permiso('staff.gestionar'), (req, res) => {
  const id = Number(req.params.id), u = db.prepare('SELECT * FROM usuarios WHERE id = ? AND espejo_de IS NULL').get(id);
  try {
    if (!u) throw new Error('Ese usuario no existe');
    if (id === req.usuario.id) throw new Error('No puedes eliminarte a ti mismo');
    const esAdmin = db.prepare('SELECT sistema FROM roles WHERE id = ?').get(u.rol_id);
    if (esAdmin && esAdmin.sistema && db.prepare('SELECT COUNT(*) n FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE r.sistema = 1 AND u.activo = 1 AND u.espejo_de IS NULL AND u.id != ?').get(id).n === 0) throw new Error('Debe quedar al menos un administrador');
    const usos = [['pagos', 'usuario_id', 'pagos'], ['tickets', 'creado_por', 'tickets'], ['tickets', 'asignado_id', 'tickets asignados'], ['ticket_eventos', 'usuario_id', 'notas en tickets'], ['historial', 'usuario_id', 'cambios en el historial'], ['cargos', 'creado_por', 'cargos']]
      .map(([t, c, txt]) => { try { const n = db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE ${c} = ?`).get(id).n; return n ? `${n} ${txt}` : null; } catch { return null; } }).filter(Boolean);
    if (usos.length && u.activo) throw new Error(`${u.nombre} tiene ${usos.join(', ')}. Primero desmarca "Puede entrar al sistema" y guarda; después lo puedes quitar de la lista sin perder ese historial.`);
    if (usos.length) { // ya trabajó: se quita de la lista, pero sus pagos, tickets y cambios siguen con su nombre
      db.prepare("UPDATE usuarios SET archivado = datetime('now','localtime'), activo = 0 WHERE id = ?").run(id);
      require('./db').cerrarSesionesDe(id, empresaActual() ? empresaActual().id : null);
      registrar('Usuario quitado de la lista', { usuario_id: req.usuario.id, detalle: `${u.nombre} (${u.usuario})` });
      flash(req, 'ok', `${u.nombre} ya no sale en la lista. Su historial (${usos.join(', ')}) se conserva.`);
      return res.redirect('/equipo');
    }
    for (const t of ['usuario_prefs', 'push_suscripciones', 'avisos']) { try { db.prepare(`DELETE FROM ${t} WHERE usuario_id = ?`).run(id); } catch { /* nada */ } }
    db.prepare('DELETE FROM usuarios WHERE id = ?').run(id);
    require('./fotos').borrar('u', id); require('./carnets').borrar(id);
    require('./db').cerrarSesionesDe(id, empresaActual() ? empresaActual().id : null);
    registrar('Usuario eliminado', { usuario_id: req.usuario.id, detalle: `${u.nombre} (${u.usuario})` });
    flash(req, 'ok', `${u.nombre} fue eliminado`);
    return res.redirect('/equipo');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/equipo?editar=${id}#form`);
});
// Fotos de perfil de clientes (c) y del equipo (u)
const puedeFoto = (req, tipo, id) => tipo === 'u' ? (tiene(req, 'staff.gestionar') || req.usuario.id === id) : tiene(req, 'clientes.editar') && zonaOk(req, id);
app.get('/fotos/:tipo/:id', (req, res) => {
  const tipo = req.params.tipo, id = Number(req.params.id);
  if (!['c', 'u'].includes(tipo)) return res.status(404).end();
  if (!req.usuario || (tipo === 'c' && !zonaOk(req, id))) return res.status(403).end();
  const img = require('./fotos').imagen(tipo, id);
  if (!img) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=31536000').type('jpeg').send(img);
});
app.post('/fotos/:tipo/:id', express.json({ limit: '1mb' }), (req, res) => {
  const tipo = req.params.tipo, id = Number(req.params.id);
  if (!req.usuario || !['c', 'u'].includes(tipo)) return res.status(403).json({ error: 'No permitido' });
  if (!puedeFoto(req, tipo, id)) return res.status(403).json({ error: 'No tienes permiso para cambiar esta foto' });
  const existe = tipo === 'c' ? db.prepare('SELECT id, nombre FROM clientes WHERE id = ?').get(id) : db.prepare('SELECT id, nombre FROM usuarios WHERE id = ?').get(id);
  if (!existe) return res.status(404).json({ error: 'No encontrado' });
  try {
    const d = require('./fotos').guardar(tipo, id, { imagen: req.body.imagen, color: req.body.color, quitar: !!req.body.quitar });
    registrar(req.body.imagen ? 'Foto cambiada' : req.body.quitar ? 'Foto quitada' : 'Color de perfil cambiado', { usuario_id: req.usuario.id, ...(tipo === 'c' ? { cliente_id: id } : {}), detalle: existe.nombre });
    res.json({ ok: true, ...d });
  } catch (e) { res.json({ error: e.message }); }
});

// ---------- Carnet del equipo ----------
const kar = require('./carnets');
const baseUrl = (req) => `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`;
const empIdActual = () => (empresaActual() ? empresaActual().id : 0);
async function datosCarnet(req, res, k) {
  const e = empIdActual();
  const qr = await require('qrcode').toDataURL(`${baseUrl(req)}/v/${e}/${k.token}`, { margin: 0, width: 240, errorCorrectionLevel: 'M' });
  const f = require('./fotos').datos('u', k.id);
  return { k, d: kar.diseno(), empresa: config().nombre_empresa || 'Empresa', logo: res.locals.marca().logo ? `/marca/logo.png?e=${e}` : null,
    foto: f.foto ? `/fotos/u/${k.id}?v=${f.v}` : null, qr };
}
app.get('/equipo/carnet', permiso('staff.gestionar'), async (req, res) => {
  const primero = db.prepare('SELECT id FROM usuarios WHERE activo = 1 ORDER BY id').get();
  const k = kar.de(primero ? primero.id : req.usuario.id);
  res.render('carnet_diseno', { titulo: 'Diseño del carnet', ...(await datosCarnet(req, res, k)), muestra: k, estilos: kar.ESTILOS, campos: kar.CAMPOS });
});
app.post('/equipo/carnet', permiso('staff.gestionar'), (req, res) => {
  kar.guardarDiseno(req.body);
  registrar('Diseño del carnet cambiado', { usuario_id: req.usuario.id });
  flash(req, 'ok', 'Diseño del carnet guardado');
  res.redirect('/equipo/carnet');
});
app.get('/equipo/:id/carnet', async (req, res) => {
  const id = Number(req.params.id);
  if (!req.usuario) return res.redirect('/login');
  if (!tiene(req, 'staff.gestionar') && req.usuario.id !== id) return res.status(403).render('403');
  const k = kar.de(id);
  if (!k) return res.redirect('/equipo');
  res.render('carnet', { titulo: 'Carnet', ...(await datosCarnet(req, res, k)) });
});
app.post('/equipo/:id/carnet', permiso('staff.gestionar'), (req, res) => {
  kar.guardar(Number(req.params.id), req.body);
  registrar('Carnet editado', { usuario_id: req.usuario.id, detalle: `Usuario #${req.params.id}` });
  flash(req, 'ok', 'Datos del carnet guardados');
  res.redirect(`/equipo/${req.params.id}/carnet`);
});
app.post('/equipo/:id/carnet/renovar', permiso('staff.gestionar'), (req, res) => {
  kar.renovar(Number(req.params.id));
  registrar('Carnet nuevo', { usuario_id: req.usuario.id, detalle: `Usuario #${req.params.id}` });
  flash(req, 'ok', 'Carnet nuevo listo: el QR del anterior ya no sirve. Imprímelo otra vez.');
  res.redirect(`/equipo/${req.params.id}/carnet`);
});
// Verificación pública del carnet (lo que abre el QR): no hace falta entrar al sistema
const empresaCarnet = (req) => { const e = Number(req.params.emp) || 0; return e && !empresas().some((x) => x.id === e) ? -1 : e; };
app.get('/v/:emp/:token', (req, res) => {
  const e = empresaCarnet(req);
  if (e < 0) return res.status(404).render('carnet_verificar', { k: null, empresa: '', color: '#475569' });
  conEmpresa(e || null, () => {
    const k = kar.porToken(req.params.token), c = config(), d = kar.diseno(), f = k ? require('./fotos').datos('u', k.id) : {};
    res.set('Cache-Control', 'no-store').render('carnet_verificar', { k, empresa: c.nombre_empresa || '', color: d.color, tel: d.telefono, hoy: kar.hoy(),
      logo: fs.existsSync(emp.archivoLogo(e, 'logo')) ? `/marca/logo.png?e=${e}` : null, foto: f.foto ? `/v/${e}/${req.params.token}/foto?v=${f.v}` : null });
  });
});
app.get('/v/:emp/:token/foto', (req, res) => {
  const e = empresaCarnet(req);
  if (e < 0) return res.status(404).end();
  conEmpresa(e || null, () => {
    const k = kar.porToken(req.params.token), img = k && require('./fotos').imagen('u', k.id);
    if (!img) return res.status(404).end();
    res.set('Cache-Control', 'public, max-age=86400').type('jpeg').send(img);
  });
});

app.get('/equipo', permiso('staff.gestionar'), (req, res) => {
  const verArch = req.query.archivados === '1';
  const usuarios = db.prepare(`SELECT u.*, r.nombre rol FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.espejo_de IS NULL AND u.archivado IS ${verArch ? 'NOT ' : ''}NULL ORDER BY u.activo DESC, u.nombre`).all();
  const archivados = db.prepare('SELECT COUNT(*) n FROM usuarios WHERE espejo_de IS NULL AND archivado IS NOT NULL').get().n;
  const roles = db.prepare('SELECT * FROM roles ORDER BY sistema DESC, nombre').all();
  const editar = req.query.editar ? db.prepare('SELECT * FROM usuarios WHERE id = ?').get(req.query.editar) : null;
  const leer = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
  res.render('equipo', { usuarios: usuarios.map((u) => ({ ...u, z: leer(u.zonas), pp: leer(u.permisos_propios) })), roles: roles.map((r) => ({ ...r, lista: permisosDeRol(r) })),
    editar: editar && { ...editar, z: leer(editar.zonas) || [], rs: leer(editar.routers) || [], pp: leer(editar.permisos_propios) }, MODULOS,
    carnet: editar ? require('./carnets').de(editar.id) : null, INICIOS, verArch, archivados,
    zonas: db.prepare('SELECT id, nombre, router_id FROM zonas ORDER BY nombre').all(), routers: db.prepare('SELECT id, nombre FROM routers ORDER BY nombre').all() });
});
app.post('/equipo', permiso('staff.gestionar'), (req, res) => {
  const b = req.body;
  const activo = b.activo ? 1 : 0;
  try {
    // El nombre de usuario sirve para entrar: no puede repetirse en ninguna empresa
    const nombreU = String(b.usuario || '').trim();
    const aqui = db.location();
    for (const base of [dbPrincipal, ...empresas().map((e) => baseDe(e.id))]) {
      const x = base.prepare('SELECT id FROM usuarios WHERE usuario = ?').get(nombreU);
      if (x && !(base.location() === aqui && Number(b.id) === x.id)) throw new Error(`El usuario "${nombreU}" ya existe${base.location() === aqui ? '' : ' en otra empresa'}: elige otro`);
    }
    if (b.id) {
      if (Number(b.id) === req.usuario.id && !activo) throw new Error('No puedes desactivarte a ti mismo');
      db.prepare('UPDATE usuarios SET nombre=?, usuario=?, rol_id=?, activo=? WHERE id=?').run(b.nombre, b.usuario, b.rol_id, activo, b.id);
      if (b.clave) db.prepare('UPDATE usuarios SET password_hash=? WHERE id=?').run(bcrypt.hashSync(b.clave, 10), b.id);
    } else {
      if (!b.clave || b.clave.length < 6) throw new Error('La contraseña debe tener al menos 6 caracteres');
      db.prepare('INSERT INTO usuarios (nombre, usuario, password_hash, rol_id, activo) VALUES (?,?,?,?,?)')
        .run(b.nombre, b.usuario, bcrypt.hashSync(b.clave, 10), b.rol_id, activo);
    }
    const uid = b.id ? Number(b.id) : Number(db.prepare('SELECT id FROM usuarios WHERE usuario = ?').get(b.usuario).id);
    if ('nss' in b) require('./carnets').guardar(uid, b);
    if ('telefono' in b) { const tel = String(b.telefono || '').replace(/[^\d+]/g, '').slice(0, 20); db.prepare('UPDATE usuarios SET telefono = ? WHERE id = ?').run(tel || null, uid); }
    if ('inicio' in b) db.prepare('UPDATE usuarios SET inicio = ? WHERE id = ?').run(INICIOS.some((x) => x.url && x.url === b.inicio) ? b.inicio : null, uid);
    if ('email' in b) { const em = String(b.email || '').trim(); if (em && !correo.valido(em)) throw new Error('Ese correo no es válido'); db.prepare('UPDATE usuarios SET email = ? WHERE id = ?').run(em || null, uid); }
    const zs = [].concat(b.zonas || []).map(Number).filter(Boolean);
    const rs = [].concat(b.routers || []).map(Number).filter(Boolean);
    db.prepare('UPDATE usuarios SET routers = ? WHERE id = ?').run(rs.length ? JSON.stringify(rs) : null, uid);
    const pp = b.personalizar ? [].concat(b.permisos || []).filter((p) => TODOS.includes(p)) : null;
    db.prepare('UPDATE usuarios SET zonas = ?, permisos_propios = ? WHERE id = ?').run(zs.length ? JSON.stringify(zs) : null, pp ? JSON.stringify(pp) : null, uid);
    const admins = db.prepare('SELECT COUNT(*) n FROM usuarios u JOIN roles r ON r.id=u.rol_id WHERE r.sistema=1 AND u.activo=1').get().n;
    if (!admins) throw new Error('Debe quedar al menos un administrador activo');
    registrar(b.id ? 'Usuario editado' : 'Usuario creado', { usuario_id: req.usuario.id, detalle: b.usuario });
    flash(req, 'ok', 'Usuario guardado');
  } catch (e) {
    flash(req, 'error', /UNIQUE/.test(e.message) ? 'Ese nombre de usuario ya existe' : e.message);
  }
  res.redirect('/equipo');
});

// ---------- roles ----------
app.get('/roles', permiso('roles.gestionar'), (req, res) => {
  const roles = db.prepare(`SELECT r.*, (SELECT COUNT(*) FROM usuarios u WHERE u.rol_id = r.id) usuarios FROM roles r ORDER BY sistema DESC, nombre`).all()
    .map((r) => ({ ...r, lista: permisosDeRol(r) }));
  const editar = req.query.editar ? roles.find((r) => r.id === Number(req.query.editar)) : null;
  res.render('roles', { roles, editar, MODULOS, INICIOS });
});
app.post('/roles', permiso('roles.gestionar'), (req, res) => {
  const b = req.body;
  const elegidos = [].concat(b.permisos || []).filter((p) => TODOS.includes(p));
  try {
    if (b.id) {
      const r = db.prepare('SELECT * FROM roles WHERE id = ?').get(b.id);
      if (r.sistema) throw new Error('El rol Administrador siempre tiene todos los permisos');
      db.prepare('UPDATE roles SET nombre=?, permisos=? WHERE id=?').run(b.nombre, JSON.stringify(elegidos), b.id);
    } else {
      b.id = db.prepare('INSERT INTO roles (nombre, permisos) VALUES (?, ?)').run(b.nombre, JSON.stringify(elegidos)).lastInsertRowid;
    }
    db.prepare('UPDATE roles SET inicio = ? WHERE id = ?').run(INICIOS.some((x) => x.url === b.inicio) && b.inicio ? b.inicio : null, b.id);
    registrar(b.id ? 'Rol editado' : 'Rol creado', { usuario_id: req.usuario.id, detalle: `${b.nombre}: ${elegidos.join(', ')}` });
    flash(req, 'ok', 'Rol guardado');
  } catch (e) {
    flash(req, 'error', /UNIQUE/.test(e.message) ? 'Ya existe un rol con ese nombre' : e.message);
  }
  res.redirect('/roles');
});

// ---------- historial y configuración ----------
app.get('/historial', permiso('historial.ver'), (req, res) => {
  const filas = db.prepare(`SELECT h.*, u.nombre quien, c.nombre cliente, c.codigo FROM historial h
    LEFT JOIN usuarios u ON u.id = h.usuario_id LEFT JOIN clientes c ON c.id = h.cliente_id ORDER BY h.id DESC LIMIT 300`).all();
  res.render('historial', { filas });
});

app.get('/configuracion', permiso('config.gestionar'), (req, res) => {
  res.render('configuracion', { finDefecto: fac.RECARGOS_DEFECTO, correoEstado: correo.resumen(), sinPin: db.prepare("SELECT COUNT(*) n FROM clientes WHERE estado != 'retirado' AND portal_pin IS NULL AND portal_propia = 0").get().n, sinWifi: sinWifi().length, morosos: sv.morososParaCorte(), copias: respaldos.estado(), codigoScript: respaldos.codigoScript() });
});
// ---------- copias de seguridad ----------
// Las copias de seguridad son de todo el sistema (todas las empresas): solo se manejan desde la empresa principal
app.use('/respaldos', (req, res, next) => (empresaActual() ? res.status(403).render('403', { mensaje: 'Las copias de seguridad se manejan desde la empresa principal' }) : next()));
app.post('/respaldos/ajustes', permiso('config.gestionar'), (req, res) => {
  const b = req.body, put = db.prepare('INSERT OR REPLACE INTO config (valor, clave) VALUES (?, ?)');
  if ('drive_client_id' in b && String(b.drive_client_id).trim()) put.run(String(b.drive_client_id).trim(), 'drive_client_id');
  if ('drive_client_secret' in b && String(b.drive_client_secret).trim()) put.run(String(b.drive_client_secret).trim(), 'drive_client_secret');
  put.run(b.respaldo_auto ? '1' : '0', 'respaldo_auto');
  flash(req, 'ok', 'Ajustes de copias guardados');
  res.redirect('/configuracion#copias');
});
app.post('/respaldos/hacer', permiso('config.gestionar'), async (req, res) => {
  const x = await conTimeout(respaldos.hacerCopia({ manual: true }), 240000).catch((e) => ({ ok: false, error: e.message }));
  flash(req, x.ok ? 'ok' : 'error', x.ok ? `Copia hecha: ${x.pasos.join(', ')}${x.routers && x.routers.some((r) => !r.ok) ? '. Sin respuesta: ' + x.routers.filter((r) => !r.ok).map((r) => r.nombre).join(', ') : ''}` : `La copia falló: ${x.error}`);
  res.redirect('/configuracion#copias');
});
app.post('/respaldos/script', permiso('config.gestionar'), async (req, res) => {
  const put = db.prepare('INSERT OR REPLACE INTO config (valor, clave) VALUES (?, ?)');
  try {
    const d = await respaldos.probarScript(req.body.url);
    put.run(JSON.stringify({ ok: true, texto: `Conectado${d.correo ? ' a ' + d.correo : ''}. Toca "Hacer copia ahora" para subir la primera.`, fecha: Date.now() }), 'drive_intento');
  } catch (e) { put.run(JSON.stringify({ ok: false, texto: e.message, fecha: Date.now() }), 'drive_intento'); }
  res.redirect('/configuracion#copias');
});
app.post('/respaldos/conectar', permiso('config.gestionar'), async (req, res) => {
  try { res.json(await respaldos.iniciarConexion()); } catch (e) { res.json({ error: e.message }); }
});
app.get('/respaldos/conexion', permiso('config.gestionar'), (req, res) => res.json(respaldos.estadoConexion() || {}));
app.post('/respaldos/desconectar', permiso('config.gestionar'), (req, res) => {
  respaldos.desconectar(); flash(req, 'ok', 'Google Drive desconectado. Las copias se siguen haciendo en el servidor.'); res.redirect('/configuracion#copias');
});
app.get('/respaldos/descargar/:nombre', permiso('config.gestionar'), (req, res) => {
  const f = respaldos.archivoLocal(req.params.nombre);
  if (!f) return res.redirect('/configuracion#copias');
  registrar('Copia de seguridad descargada', { usuario_id: req.usuario.id, detalle: req.params.nombre });
  res.download(f);
});

app.post('/configuracion', permiso('config.gestionar'), (req, res) => {
  const b = req.body;
  const set = db.prepare('UPDATE config SET valor = ? WHERE clave = ?');
  set.run(String(b.nombre_empresa || 'Mi ISP'), 'nombre_empresa');
  set.run(String(b.moneda || 'RD$'), 'moneda');
  set.run(b.corte_automatico ? '1' : '0', 'corte_automatico');
  set.run(b.reconectar_al_pagar ? '1' : '0', 'reconectar_al_pagar');
  if ('fin_recargos' in b) { const t = String(b.fin_recargos || '').trim(); if (t && !fac.tablaRecargos(t).length) flash(req, 'error', 'La tabla de recargos no se entendió; quedó la de antes.'); else db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run('fin_recargos', t); }
  { const up = db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)'); up.run('reconexion_activo', b.reconexion_activo ? '1' : '0');
    up.run('reconexion_monto', String(Math.max(0, Number(String(b.reconexion_monto || '').replace(/,/g, '')) || 0))); }
  if ('correo_usuario' in b) guardarCorreo(b);
  if ('wifi_prefijo' in b) {
    const up = db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)');
    up.run('wifi_auto', b.wifi_auto ? '1' : '0'); up.run('wifi_prefijo', String(b.wifi_prefijo || '').trim().slice(0, 20) || String(config().nombre_empresa || 'Mi WiFi').slice(0, 20));
    const cl = String(b.wifi_clave_defecto || '').trim();
    if (cl && (cl.length < 8 || cl.length > 63)) { flash(req, 'error', 'La clave del WiFi debe tener de 8 a 63 caracteres'); return res.redirect('/configuracion'); }
    up.run('wifi_clave_defecto', cl);
  }
  if ('pppoe_clave_defecto' in b) db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('pppoe_clave_defecto', ?)").run(String(b.pppoe_clave_defecto || '').trim());
  if ('cpe_usuario' in b) {
    set.run(String(b.cpe_usuario || '').trim() || 'ubnt', 'cpe_usuario');
    // Las claves solo se cambian si se escribe algo (el campo vacío deja la que ya estaba).
    for (const k of ['cpe_clave_m', 'cpe_clave_ac']) {
      if (b[k + '_borrar']) set.run('', k);
      else if (String(b[k] || '') !== '') set.run(String(b[k]), k);
    }
  }
  if ('sus_titulo' in b) {
    set.run(String(b.sus_titulo || '').trim() || 'Tu servicio de internet está suspendido', 'sus_titulo');
    set.run(String(b.sus_mensaje || '').trim(), 'sus_mensaje');
    set.run(String(b.sus_whatsapp || '').trim(), 'sus_whatsapp');
    set.run(b.sus_consulta ? '1' : '0', 'sus_consulta');
  }

  registrar('Configuración cambiada', { usuario_id: req.usuario.id });
  flash(req, 'ok', 'Configuración guardada');
  res.redirect('/configuracion');
});

// Poner la clave PPPoE por defecto a todos los clientes (en AuraNet y en cada MikroTik)
app.post('/configuracion/pppoe-clave-todos', permiso('config.gestionar'), async (req, res) => {
  const clave = String(req.body.clave || config().pppoe_clave_defecto || '').trim();
  if (!clave) { flash(req, 'error', 'Primero pon la clave PPPoE por defecto y guarda.'); return res.redirect('/configuracion#pppoe'); }
  db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('pppoe_clave_defecto', ?)").run(clave);
  const cls = db.prepare("SELECT id, router_id, pppoe_usuario FROM clientes WHERE estado != 'retirado' AND pppoe_usuario IS NOT NULL AND pppoe_usuario != '' AND COALESCE(conexion, 'pppoe') = 'pppoe'").all();
  const cxsP = db.prepare("SELECT x.id, x.router_id, x.pppoe_usuario FROM cliente_conexiones x JOIN clientes c ON c.id = x.cliente_id WHERE c.estado != 'retirado' AND x.pppoe_usuario IS NOT NULL AND x.pppoe_usuario != '' AND x.conexion = 'pppoe'").all();
  const porRouter = new Map();
  for (const x of [...cls, ...cxsP]) { if (!x.router_id) continue; if (!porRouter.has(x.router_id)) porRouter.set(x.router_id, []); porRouter.get(x.router_id).push(x.pppoe_usuario); }
  const partes = [], errores = [];
  let cambiados = 0, ya = 0; const faltan = [];
  for (const [rid, usuarios] of porRouter) {
    const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(rid);
    if (!r || r.simulacion) { partes.push(`${r ? r.nombre : 'router ' + rid}: en simulación, no se tocó`); continue; }
    try {
      const o = await conTimeout(mk.claveSecrets(r, usuarios, clave), 60000);
      cambiados += o.cambiados.length; ya += o.yaEstaban.length; faltan.push(...o.noExisten);
      partes.push(`${r.nombre}: ${o.cambiados.length} cambiados`);
    } catch (e) { errores.push(`${r.nombre}: ${e.message}`); }
  }
  // En AuraNet también, para que al sincronizar no se vuelva a cambiar
  db.prepare("UPDATE clientes SET pppoe_password = ? WHERE estado != 'retirado' AND pppoe_usuario IS NOT NULL AND pppoe_usuario != '' AND COALESCE(conexion, 'pppoe') = 'pppoe'").run(clave);
  db.prepare("UPDATE cliente_conexiones SET pppoe_password = ? WHERE pppoe_usuario IS NOT NULL AND pppoe_usuario != '' AND conexion = 'pppoe'").run(clave);
  registrar('Clave PPPoE puesta a todos', { usuario_id: req.usuario.id, detalle: `${cambiados} cambiados en el MikroTik, ${ya} ya la tenían. ${partes.join(' · ')}${errores.length ? ' · Errores: ' + errores.join('; ') : ''}` });
  flash(req, errores.length ? 'error' : 'ok', `Listo: ${cambiados} usuarios PPPoE con la clave nueva en el MikroTik y ${ya} que ya la tenían (${partes.join(' · ')}). Nadie fue desconectado: la usan la próxima vez que se conecten.`
    + (faltan.length ? ` No están en el MikroTik: ${faltan.slice(0, 15).join(', ')}${faltan.length > 15 ? '…' : ''}.` : '')
    + (errores.length ? ` No se pudo con: ${errores.join('; ')}.` : ''));
  res.redirect('/configuracion#pppoe');
});

// ---------- facturación (métodos y zonas) ----------
app.get('/facturacion', permiso('facturacion.gestionar'), (req, res) => {
  const metodos = db.prepare(`SELECT m.*, (SELECT COUNT(*) FROM zonas z WHERE z.metodo_id = m.id) zonas,
    (SELECT COUNT(*) FROM clientes c WHERE c.metodo_id = m.id AND c.estado != 'retirado') propios FROM metodos_facturacion m ORDER BY m.id`).all();
  const sinZona = db.prepare("SELECT COUNT(*) n FROM clientes WHERE zona_id IS NULL AND estado != 'retirado'").get().n;
  const editarMetodo = req.query.metodo ? metodos.find((m) => m.id === Number(req.query.metodo)) : null;
  const ciclos = Object.fromEntries(metodos.map((m) => [m.id, fac.ciclo(m)]));
  res.render('facturacion', { metodos, sinZona, editarMetodo, ciclos, nombrePeriodo: fac.nombrePeriodo, rangoPeriodo: fac.rangoPeriodo });
});

// ---------- zonas ----------
app.get('/zonas', permiso('zonas.gestionar'), (req, res) => {
  const zonas = db.prepare(`SELECT z.*, r.nombre router, m.nombre metodo, m.modalidad, m.dia_factura, m.dia_corte, m.facturas_corte,
    (SELECT COUNT(*) FROM clientes c WHERE c.zona_id = z.id AND c.estado != 'retirado') clientes,
    (SELECT COUNT(*) FROM clientes c WHERE c.zona_id = z.id AND c.estado = 'activo') activos,
    (SELECT COUNT(*) FROM clientes c WHERE c.zona_id = z.id AND c.estado = 'suspendido') suspendidos,
    (SELECT COUNT(*) FROM clientes c WHERE c.zona_id = z.id AND c.estado != 'retirado' AND c.metodo_id IS NOT NULL) propios,
    (SELECT COALESCE(SUM(f.monto - f.pagado),0) FROM facturas f JOIN clientes c ON c.id = f.cliente_id WHERE c.zona_id = z.id AND f.estado = 'pendiente') pendiente
    FROM zonas z LEFT JOIN routers r ON r.id = z.router_id LEFT JOIN metodos_facturacion m ON m.id = z.metodo_id ORDER BY z.nombre`).all();
  const sinZona = db.prepare("SELECT COUNT(*) n FROM clientes WHERE zona_id IS NULL AND estado != 'retirado'").get().n;
  const routers = db.prepare('SELECT id, nombre FROM routers ORDER BY nombre').all();
  const metodos = db.prepare('SELECT * FROM metodos_facturacion WHERE activo = 1 ORDER BY id').all();
  const editar = req.query.editar ? zonas.find((z) => z.id === Number(req.query.editar)) : null;
  const routerSugerido = req.query.router ? Number(req.query.router) : null;
  res.render('zonas', { zonas, sinZona, routers, metodos, editar, routerSugerido });
});

app.post('/zonas', permiso('zonas.gestionar'), (req, res) => {
  const b = req.body;
  const d = { nombre: String(b.nombre || '').trim(), router_id: b.router_id ? Number(b.router_id) : null,
    metodo_id: b.metodo_id ? Number(b.metodo_id) : fac.metodoGeneral().id,
    reconexion_monto: String(b.reconexion_monto ?? '').trim() === '' ? null : Math.max(0, Number(String(b.reconexion_monto).replace(/,/g, '')) || 0) };
  try {
    if (!d.nombre) throw new Error('Ponle un nombre a la zona');
    if (b.id) {
      db.prepare('UPDATE zonas SET nombre=@nombre, router_id=@router_id, metodo_id=@metodo_id, reconexion_monto=@reconexion_monto WHERE id=@id').run({ ...d, id: Number(b.id) });
      db.prepare('UPDATE clientes SET zona = ? WHERE zona_id = ?').run(d.nombre, Number(b.id));
      if (b.mover_router && d.router_id) db.prepare('UPDATE clientes SET router_id = ? WHERE zona_id = ?').run(d.router_id, Number(b.id));
    } else db.prepare('INSERT INTO zonas (nombre, router_id, metodo_id, reconexion_monto) VALUES (@nombre,@router_id,@metodo_id,@reconexion_monto)').run(d);
    registrar(b.id ? 'Zona editada' : 'Zona creada', { usuario_id: req.usuario.id, detalle: d.nombre });
    flash(req, 'ok', b.id ? 'Zona guardada' : `Zona ${d.nombre} creada`);
  } catch (e) { flash(req, 'error', /UNIQUE/.test(e.message) ? 'Ya existe una zona con ese nombre' : e.message); }
  res.redirect(b.volver === 'router' && d.router_id ? `/routers?editar=${d.router_id}` : '/zonas');
});

app.get('/routers/:id/pools', permiso('routers.gestionar'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Router no encontrado' });
  try { res.json(await conTimeout(mk.leerPools(r), 10000)); }
  catch (e) { res.status(502).json({ error: `No se pudieron leer los pools: ${e.message}` }); }
});

// Próxima IP libre del rango de un router (no usada por otro cliente)
// Cuenta como usada: la de otro cliente o conexión adicional, y lo que el router tenga ocupado ahora
// (IP fija de un usuario PPPoE, IP de quien está conectado, cola simple, DHCP o ARP), aunque no esté en el sistema.
app.get('/routers/:id/siguiente-ip', permiso('clientes.crear', 'clientes.editar_servicio'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  if (!r || !r.rango_ip) return res.json({ ip: null, motivo: 'Ese router no tiene rango de IP para clientes (se pone en Routers → Editar)' });
  const yo = Number(req.query.cliente) || 0;
  const usadas = new Set(db.prepare("SELECT ip FROM clientes WHERE ip IS NOT NULL AND estado != 'retirado' AND id != ?").all(yo).map((c) => c.ip));
  try { for (const x of db.prepare("SELECT ip FROM cliente_conexiones WHERE ip IS NOT NULL AND estado != 'retirado'").all()) usadas.add(x.ip); } catch { /* sin tabla */ }
  const mio = yo ? db.prepare('SELECT ip, pppoe_usuario FROM clientes WHERE id = ?').get(yo) : null;
  let delRouter = 0;
  if (!r.simulacion) {
    const ipDe = (v) => String(v || '').split('/')[0].trim();
    const sumar = (ip, usuario) => { ip = ipDe(ip); if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return; if (mio && (ip === mio.ip || (usuario && usuario === mio.pppoe_usuario))) return; if (!usadas.has(ip)) { usadas.add(ip); delRouter++; } };
    const [ses, ppp, eq] = await Promise.all([
      conTimeout(mk.sesionesRouter(r), 8000).catch(() => null),
      conTimeout(mk.usuariosPppoe(r), 8000).catch(() => null),
      conTimeout(mk.equiposEnRouter(r), 10000).catch(() => null),
    ]);
    if (ses) { for (const s of ses.pppoe || []) sumar(s.ip, s.usuario); for (const q of ses.colas || []) sumar(q.ip); }
    if (ppp) for (const u of ppp) { sumar(u.ipFija, u.usuario); sumar(u.ip, u.usuario); }
    if (Array.isArray(eq)) for (const e of eq) sumar(e.ip);
  }
  const ip = ips.siguienteLibre(r.rango_ip, usadas);
  res.json(ip ? { ip, rango: r.rango_ip, router: r.nombre, delRouter } : { ip: null, motivo: `No quedan IPs libres en ${r.rango_ip}` });
});

// Eliminar un router: solo si ya no tiene clientes, antenas ni OLT (los retirados quedan sin router)
app.post('/routers/:id/eliminar', permiso('routers.gestionar'), async (req, res) => {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(req.params.id);
  try {
    if (!r || !routerOk(req, r.id)) throw new Error('Router no encontrado');
    const n = (sql) => { try { return db.prepare(sql).get(r.id).n; } catch { return 0; } };
    const usos = [[n("SELECT COUNT(*) n FROM clientes WHERE router_id = ? AND estado != 'retirado'"), 'cliente(s)'], [n("SELECT COUNT(*) n FROM cliente_conexiones WHERE router_id = ? AND estado != 'retirado'"), 'conexión(es) adicional(es)'],
      [n('SELECT COUNT(*) n FROM antenas WHERE router_id = ?'), 'antena(s)'], [n('SELECT COUNT(*) n FROM olts WHERE router_id = ?'), 'OLT']].filter(([x]) => x).map(([x, t]) => `${x} ${t}`);
    if (usos.length) throw new Error(`${r.nombre} todavía tiene ${usos.join(', ')}. Pásalos a otro router (o quítalos) para poder eliminarlo.`);
    if (r.conexion === 'vpn') await vpn.quitar(r).catch(() => {});
    const q = (sql) => { try { db.prepare(sql).run(r.id); } catch { /* nada */ } };
    for (const t of ['clientes', 'cliente_conexiones', 'zonas', 'tickets']) q(`UPDATE ${t} SET router_id = NULL WHERE router_id = ?`);
    for (const t of ['router_salud', 'router_ultima_lectura', 'equipos_red', 'conexiones']) q(`DELETE FROM ${t} WHERE router_id = ?`);
    q("DELETE FROM vig_estado WHERE tipo = 'router' AND equipo_id = ?");
    q("UPDATE vig_caidas SET fin = COALESCE(fin, strftime('%s','now')) WHERE tipo = 'router' AND equipo_id = ?");
    db.prepare("DELETE FROM trafico WHERE serie = ? OR serie LIKE ?").run(`red:${r.id}`, `i:${r.id}:%`);
    db.prepare('DELETE FROM routers WHERE id = ?').run(r.id);
    registrar('Router eliminado', { usuario_id: req.usuario.id, detalle: r.nombre });
    flash(req, 'ok', `Se eliminó el router ${r.nombre}. En el MikroTik no se tocó nada${r.conexion === 'vpn' ? ' (su usuario de VPN se dio de baja)' : ''}.`);
    return res.redirect('/routers');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/routers?editar=${req.params.id}`);
});
// Eliminar un rol que nadie tiene (el de administrador no se puede)
app.post('/roles/:id/eliminar', permiso('roles.gestionar'), (req, res) => {
  const r = db.prepare('SELECT * FROM roles WHERE id = ?').get(req.params.id);
  try {
    if (!r) throw new Error('Ese rol no existe');
    if (r.sistema) throw new Error('El rol de administrador no se puede eliminar');
    const n = db.prepare('SELECT COUNT(*) n FROM usuarios WHERE rol_id = ?').get(r.id).n;
    if (n) throw new Error(`El rol ${r.nombre} lo tienen ${n} usuario(s): cámbiales el rol en Equipo para poder eliminarlo.`);
    db.prepare('DELETE FROM roles WHERE id = ?').run(r.id);
    registrar('Rol eliminado', { usuario_id: req.usuario.id, detalle: r.nombre });
    flash(req, 'ok', `Se eliminó el rol ${r.nombre}`);
    return res.redirect('/roles');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/roles?editar=${req.params.id}`);
});
// Eliminar un método de facturación que no usa ninguna zona ni cliente
app.post('/facturacion/metodos/:id/eliminar', permiso('facturacion.gestionar'), (req, res) => {
  const m = db.prepare('SELECT * FROM metodos_facturacion WHERE id = ?').get(req.params.id);
  try {
    if (!m) throw new Error('Ese método no existe');
    const z = db.prepare('SELECT COUNT(*) n FROM zonas WHERE metodo_id = ?').get(m.id).n;
    const c = db.prepare("SELECT COUNT(*) n FROM clientes WHERE metodo_id = ? AND estado != 'retirado'").get(m.id).n;
    if (z || c) throw new Error(`${m.nombre} lo usan ${[z && `${z} zona(s)`, c && `${c} cliente(s)`].filter(Boolean).join(' y ')}: ponles otro método para poder eliminarlo.`);
    db.prepare("UPDATE clientes SET metodo_id = NULL WHERE metodo_id = ?").run(m.id);
    db.prepare('DELETE FROM metodos_facturacion WHERE id = ?').run(m.id);
    registrar('Método de facturación eliminado', { usuario_id: req.usuario.id, detalle: m.nombre });
    flash(req, 'ok', `Se eliminó el método ${m.nombre}`);
    return res.redirect('/facturacion');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/facturacion?metodo=${req.params.id}`);
});
app.post('/zonas/:id/eliminar', permiso('zonas.gestionar'), (req, res) => {
  const z = db.prepare('SELECT * FROM zonas WHERE id = ?').get(req.params.id);
  const n = z ? db.prepare("SELECT COUNT(*) n FROM clientes WHERE zona_id = ?").get(z.id).n : 0;
  if (!z) flash(req, 'error', 'Zona no encontrada');
  else if (n) flash(req, 'error', `No se puede eliminar ${z.nombre}: tiene ${n} cliente(s). Pásalos a otra zona primero.`);
  else {
    try { db.prepare('DELETE FROM plan_precios WHERE zona_id = ?').run(z.id); } catch { /* nada */ }
    for (const t of ['antenas', 'tickets', 'apagados']) { try { db.prepare(`UPDATE ${t} SET zona_id = NULL WHERE zona_id = ?`).run(z.id); } catch { /* nada */ } }
    db.prepare('DELETE FROM zonas WHERE id = ?').run(z.id);
    registrar('Zona eliminada', { usuario_id: req.usuario.id, detalle: z.nombre });
    flash(req, 'ok', `Se eliminó la zona ${z.nombre}`);
  }
  res.redirect('/zonas');
});

app.post('/facturacion/metodos', permiso('facturacion.gestionar'), (req, res) => {
  const b = req.body;
  const dia = (v, def) => Math.min(31, Math.max(1, parseInt(v, 10) || def));
  const d = { nombre: String(b.nombre || '').trim(), dia_factura: dia(b.dia_factura, 25), dia_corte: dia(b.dia_corte, 6),
    facturas_corte: Math.min(12, Math.max(1, parseInt(b.facturas_corte, 10) || 1)), modalidad: b.modalidad === 'pospago' ? 'pospago' : 'prepago' };
  try {
    if (!d.nombre) throw new Error('Ponle un nombre al método');
    if (b.id) db.prepare('UPDATE metodos_facturacion SET nombre=@nombre, dia_factura=@dia_factura, dia_corte=@dia_corte, facturas_corte=@facturas_corte, modalidad=@modalidad WHERE id=@id').run({ ...d, id: Number(b.id) });
    else db.prepare('INSERT INTO metodos_facturacion (nombre, dia_factura, dia_corte, facturas_corte, modalidad) VALUES (@nombre,@dia_factura,@dia_corte,@facturas_corte,@modalidad)').run(d);
    registrar(b.id ? 'Método de facturación editado' : 'Método de facturación creado', { usuario_id: req.usuario.id,
      detalle: `${d.nombre} (${d.modalidad}): factura día ${d.dia_factura}, corte día ${d.dia_corte} con ${d.facturas_corte} factura(s)` });
    flash(req, 'ok', 'Método guardado');
  } catch (e) { flash(req, 'error', /UNIQUE/.test(e.message) ? 'Ya existe un método con ese nombre' : e.message); }
  res.redirect('/facturacion');
});

// Cambiar solo el método de una zona (desde la edición del router)
app.post('/facturacion/zonas/:id/metodo', permiso('facturacion.gestionar', 'zonas.gestionar'), (req, res) => {
  const z = db.prepare('SELECT * FROM zonas WHERE id = ?').get(req.params.id);
  if (z && req.body.metodo_id) {
    db.prepare('UPDATE zonas SET metodo_id = ? WHERE id = ?').run(Number(req.body.metodo_id), z.id);
    registrar('Zona editada', { usuario_id: req.usuario.id, detalle: `${z.nombre}: cambio de método de facturación` });
    flash(req, 'ok', `Método de facturación de ${z.nombre} actualizado`);
  }
  volver(req, res, '/facturacion');
});

app.post('/facturacion/generar', permiso('facturacion.gestionar'), (req, res) => {
  try {
    const nuevas = fac.generar({ zonaId: req.body.zona_id ? Number(req.body.zona_id) : null });
    registrar('Facturas generadas', { usuario_id: req.usuario.id, detalle: `${nuevas.length} facturas${req.body.zona_id ? ' (zona ' + req.body.zona_id + ')' : ''}` });
    flash(req, 'ok', nuevas.length ? `Se generaron ${nuevas.length} facturas` : 'No había facturas por generar: todos tienen la de este período');
  } catch (e) { flash(req, 'error', e.message); }
  volver(req, res, '/facturacion');
});

app.post('/facturacion/automatica', permiso('facturacion.gestionar'), (req, res) => {
  const on = req.body.activar === '1';
  db.prepare("UPDATE config SET valor = ? WHERE clave = 'facturacion_automatica'").run(on ? '1' : '0');
  registrar(on ? 'Facturación automática encendida' : 'Facturación automática apagada', { usuario_id: req.usuario.id });
  flash(req, 'ok', on ? 'Facturación automática encendida: las facturas se generan solas en el día de cada método' : 'Facturación automática apagada');
  res.redirect('/facturacion');
});

app.post('/facturacion/hora', permiso('facturacion.gestionar'), (req, res) => {
  const h = parseInt(req.body.hora, 10);
  if (!(h >= 0 && h <= 23)) { flash(req, 'error', 'Elige una hora válida'); return res.redirect('/facturacion'); }
  db.prepare('INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').run('facturacion_hora', String(h));
  registrar('Hora de facturación cambiada', { usuario_id: req.usuario.id, detalle: `${h}:00` });
  flash(req, 'ok', `Listo: las facturas automáticas salen a partir de las ${h12(h)} del día de facturación`);
  res.redirect('/facturacion');
});
const h12 = (h) => `${h % 12 || 12}:00 ${h < 12 ? 'a. m.' : 'p. m.'}`;
app.post('/facturacion/dias-uso', permiso('facturacion.gestionar'), (req, res) => {
  const up = db.prepare('INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor');
  if ('desde' in req.body) { const v = parseInt(req.body.desde, 10); up.run('fac_dias_uso_desde', String(v >= 0 && v <= 28 ? v : 10)); }
  if (!('activo' in req.body)) { flash(req, 'ok', 'Guardado'); return res.redirect('/facturacion'); }
  const on = req.body.activo === '1';
  up.run('fac_dias_uso', on ? '1' : '0');
  registrar('Días de uso', { usuario_id: req.usuario.id, detalle: on ? 'encendido' : 'apagado' });
  flash(req, 'ok', on ? 'Listo: la primera factura de cada cliente nuevo se rebaja por los días que no usó' : 'Días de uso apagado: los clientes nuevos pagan el mes completo');
  res.redirect('/facturacion');
});

// Factura de otros servicios: artículos con cantidad y precio
app.get('/clientes/:id/factura-otros', permiso('facturacion.gestionar'), (req, res) => {
  const c = db.prepare('SELECT id, codigo, nombre, saldo_favor, estado FROM clientes WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).render('403', { mensaje: 'Cliente no encontrado' });
  // Para sugerir: lo que ya se ha facturado antes (con su último precio) y los materiales del inventario
  const usados = db.prepare(`SELECT l.concepto, l.precio FROM factura_lineas l JOIN facturas f ON f.id = l.factura_id
    WHERE l.tipo = 'otro' AND f.estado != 'anulada' AND l.id IN (SELECT MAX(id) FROM factura_lineas WHERE tipo = 'otro' GROUP BY concepto) ORDER BY l.concepto`).all();
  let mats = []; try { mats = db.prepare('SELECT nombre concepto, NULL precio FROM inv_materiales ORDER BY nombre').all(); } catch { /* sin inventario */ }
  const vistos = new Set(usados.map((x) => x.concepto.toLowerCase()));
  let tecnicos = [], materialesInv = []; try { const inv = require('./inventario'); materialesInv = inv.materiales().map((m) => ({ nombre: m.nombre, almacen: m.almacen, unidad: m.unidad })); tecnicos = inv.porTecnico().filter((t) => t.materiales.length).map((t) => ({ id: t.id, nombre: t.nombre })); } catch { /* sin inventario */ }
  res.render('factura_otros', { titulo: 'Factura de otros servicios', c, sugerencias: [...usados, ...mats.filter((m) => !vistos.has(m.concepto.toLowerCase()))], materialesInv, tecnicos });
});
app.post('/clientes/:id/factura-otros', permiso('facturacion.gestionar'), express.json(), (req, res) => {
  try {
    const inv = require('./inventario'), salida = req.body.salida && req.body.salida !== 'no' ? String(req.body.salida) : null;
    let usados = [];
    if (salida) { const prueba = inv.materiales(); for (const l of req.body.lineas || []) { const m = prueba.find((x) => x.nombre.trim().toLowerCase() === String(l.concepto || '').trim().toLowerCase()); const q = Number(String(l.cantidad ?? '').replace(/,/g, '')) || 0;
      if (m && q > 0) { const tiene = salida === 'almacen' ? m.almacen : m.tecnicos[Number(salida)] || 0; if (q > tiene + 1e-9) throw new Error(`No alcanza ${m.nombre}: ${salida === 'almacen' ? 'en el almacén hay' : 'el técnico tiene'} ${Math.round(tiene * 100) / 100} ${m.unidad} y pusiste ${q}`); } } }
    const f = fac.facturaOtros(req.params.id, req.body);
    if (salida) usados = inv.usarMateriales(req.body.lineas, salida, f.cliente_id, req.usuario.nombre, `Factura ${f.numero}`);
    registrar('Factura de otros servicios', { cliente_id: f.cliente_id, usuario_id: req.usuario.id, detalle: `${f.numero} ${f.descripcion} · RD$ ${f.monto}${usados.length ? ' · inventario: ' + usados.map((u) => u.cantidad + ' ' + u.nombre).join(', ') : ''}` });
    flash(req, 'ok', `Factura ${f.numero} creada: ${f.descripcion}` + (usados.length ? `. Se rebajó del inventario: ${usados.map((u) => u.cantidad + ' ' + u.unidad + ' de ' + u.nombre).join(', ')}.` : ''));
    res.json({ ok: true, id: f.id, ir: `/clientes/${f.cliente_id}` });
  } catch (e) { res.json({ error: e.message }); }
});
app.post('/clientes/:id/facturar', permiso('facturacion.gestionar'), (req, res) => {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(req.params.id);
  const f = c ? fac.facturarCliente({ ...c, pagado_hasta: null }) : null;
  if (f) registrar('Factura generada', { cliente_id: c.id, usuario_id: req.usuario.id, detalle: `${f.numero} ${f.descripcion}` });
  flash(req, f ? 'ok' : 'error', f ? `Factura ${f.numero} generada` : 'Ya tiene la factura de este período (o no tiene plan con precio)');
  volver(req, res);
});

// ---------- facturas ----------
app.get('/facturas', permiso('facturas.ver'), (req, res) => {
  const estado = ['pendientes', 'vencidas', 'pagadas', 'anuladas', 'todas'].includes(req.query.estado) ? req.query.estado : 'pendientes';
  const q = String(req.query.q || '').trim();
  const zonaId = req.query.zona ? Number(req.query.zona) : null;
  const cond = [], args = [];
  if (estado === 'pendientes') cond.push("f.estado = 'pendiente'");
  if (estado === 'vencidas') cond.push("f.estado = 'pendiente' AND f.vence <= date('now','localtime')");
  if (estado === 'pagadas') cond.push("f.estado = 'pagada'");
  if (estado === 'anuladas') cond.push("f.estado = 'anulada'");
  if (zonaId) { cond.push('c.zona_id = ?'); args.push(zonaId); }
  if (req.zonas) cond.push(`c.zona_id IN (${req.zonas.join(',')})`);
  if (q) { cond.push('(c.nombre LIKE ? OR c.codigo LIKE ? OR f.numero LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const facturas = db.prepare(`SELECT f.*, c.nombre, c.codigo, c.estado cliente_estado, z.nombre zona FROM facturas f
    JOIN clientes c ON c.id = f.cliente_id LEFT JOIN zonas z ON z.id = c.zona_id
    ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY f.vence DESC, f.id DESC LIMIT 1000`).all(...args);
  const total = facturas.filter((f) => f.estado === 'pendiente').reduce((s2, f) => s2 + f.monto - f.pagado, 0);
  const zonas = db.prepare('SELECT id, nombre FROM zonas ORDER BY nombre').all().filter((z) => !req.zonas || req.zonas.includes(z.id));
  res.render('facturas', { facturas, estado, q, zonaId, zonas, total, hoy: sv.hoy() });
});

// ---------- diseño de la factura ----------
const CAMPOS_FACTURA = ['fac_razon_social', 'fac_lema', 'fac_rnc', 'fac_telefono', 'fac_email', 'fac_web', 'fac_cobertura',
  'fac_concepto', 'fac_titulo_pagos', 'fac_formas_pago', 'fac_oficina', 'fac_gracias', 'fac_notas', 'fac_color'];
app.get('/facturacion/diseno', permiso('facturacion.gestionar'), (req, res) => {
  // De muestra, una factura reciente; mejor si el cliente tiene correo, para ver cómo sale
  const muestra = db.prepare("SELECT f.id FROM facturas f JOIN clientes c ON c.id = f.cliente_id WHERE f.estado != 'anulada' ORDER BY (COALESCE(c.email, '') != '') DESC, f.id DESC LIMIT 1").get();
  const pagoMuestra = db.prepare('SELECT id FROM pagos WHERE anulado = 0 ORDER BY id DESC LIMIT 1').get();
  const e = empresaActual();
  res.render('factura_diseno', { logoPropio: fs.existsSync(emp.archivoLogo(e ? e.id : 0, 'logo')), esPrincipal: !e, muestra, pagoMuestra, ticket: ajustesTicket(), TICKET_VER, tieneLogo: res_marcaLogo() });
});
app.post('/facturacion/diseno', permiso('facturacion.gestionar'), (req, res) => {
  const set = db.prepare('INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor');
  for (const k of CAMPOS_FACTURA) if (req.body[k] !== undefined) set.run(k, String(req.body[k]).slice(0, 5000));
  if (!/^#[0-9a-fA-F]{6}$/.test(req.body.fac_color || '')) set.run('fac_color', '#1f6feb');
  set.run('fac_mostrar_impuestos', req.body.fac_mostrar_impuestos ? '1' : '0');
  set.run('fac_mostrar_atendido', req.body.fac_mostrar_atendido ? '1' : '0');
  set.run('fac_mostrar_email', req.body.fac_mostrar_email ? '1' : '0');
  set.run('fac_logo_tam', String(Math.max(60, Math.min(360, Math.round(Number(req.body.fac_logo_tam) || 200)))));
  registrar('Diseño de factura cambiado', { usuario_id: req.usuario.id });
  flash(req, 'ok', 'Factura guardada');
  res.redirect('/facturacion/diseno');
});
// Vista previa con datos de ejemplo cuando todavía no hay facturas
app.get('/facturacion/diseno/muestra', permiso('facturacion.gestionar'), (req, res) => {
  const hoy = sv.hoy();
  const [y, m] = hoy.split('-');
  const f = { id: 0, numero: 'F000001', estado: 'pendiente', monto: 1000, pagado: 0, emision: `${y}-${m}-25`, vence: `${y}-${m}-06`,
    descripcion: 'Internet Residencial 10 Mb · mes de ejemplo', nombre: 'Cliente de Ejemplo', codigo: 'C0000', telefono: '809-000-0000',
    direccion: 'Calle Principal #1', cedula: '', email: 'cliente@correo.com', zona: 'Zona de ejemplo', bajada: '10M', subida: '5M', cid: 0 };
  res.render('factura', { f, limite: `${y}-${m}-05`, fechaPago: `${y}-${m}-01`, pagos: [], propio: false, muestra: true });
});

// Vista previa de la próxima factura de un cliente, sin crearla.
// ---------- Cargos extra, descuentos y financiamiento ----------
app.post('/clientes/:id/cargos', permiso('cargos.gestionar'), (req, res) => {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(req.params.id);
  if (!c) return res.redirect('/clientes');
  const b = req.body, concepto = String(b.concepto || '').trim().slice(0, 80);
  let monto = Math.round(Math.abs(Number(String(b.monto || '').replace(/,/g, ''))) * 100) / 100;
  const tipo = ['mensual', 'cuotas', 'una_vez'].includes(b.tipo) ? b.tipo : 'mensual', cuotas = tipo === 'cuotas' ? Math.round(Number(b.cuotas)) : null;
  const err = !concepto ? 'Ponle un concepto (ej.: IP pública, Alquiler de router)' : !(monto > 0) ? 'Pon el monto' : tipo === 'cuotas' && !(cuotas >= 1 && cuotas <= 60) ? 'Elige cuántos meses (1 a 60)' : null;
  if (err) { flash(req, 'error', err); return res.redirect(`/clientes/${c.id}#cargos`); }
  if (b.signo === 'descuento') monto = -monto;
  db.prepare('INSERT INTO cargos (cliente_id, concepto, monto, tipo, cuotas, creado_por, nota) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(c.id, concepto, monto, tipo, cuotas, req.usuario.id, String(b.nota || '').trim() || null);
  const cuando = tipo === 'mensual' ? 'cada mes' : tipo === 'una_vez' ? 'en la próxima factura' : `por ${cuotas} mes${cuotas > 1 ? 'es' : ''}`;
  registrar(monto < 0 ? 'Descuento agregado' : 'Cargo agregado', { cliente_id: c.id, usuario_id: req.usuario.id, detalle: `${concepto}: ${monto} ${cuando}` });
  flash(req, 'ok', `${monto < 0 ? 'Descuento' : 'Cargo'} "${concepto}" agregado: ${res.locals.dinero(Math.abs(monto))} ${cuando}. Sale en las próximas facturas.`);
  res.redirect(`/clientes/${c.id}#cargos`);
});
// Descuento desde la ficha: a una factura pendiente (se rebaja ya) o a la próxima factura
app.post('/clientes/:id/descuento', permiso('cargos.gestionar'), async (req, res) => {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(req.params.id);
  if (!c) return res.redirect('/clientes');
  const b = req.body, concepto = String(b.concepto || '').trim().slice(0, 80) || 'Descuento';
  const monto = Math.round(Math.abs(Number(String(b.monto || '').replace(/,/g, ''))) * 100) / 100;
  try {
    if (!(monto > 0)) throw new Error('Pon el monto del descuento');
    if (b.a === 'proxima') {
      db.prepare("INSERT INTO cargos (cliente_id, concepto, monto, tipo, creado_por, nota) VALUES (?, ?, ?, 'una_vez', ?, ?)").run(c.id, concepto, -monto, req.usuario.id, String(b.nota || '').trim() || null);
      registrar('Descuento agregado', { cliente_id: c.id, usuario_id: req.usuario.id, detalle: `${concepto}: -${monto} en la próxima factura` });
      flash(req, 'ok', `Descuento de ${res.locals.dinero(monto)} para la próxima factura.`);
    } else {
      const f0 = db.prepare('SELECT * FROM facturas WHERE id = ? AND cliente_id = ?').get(Number(b.a), c.id);
      if (!f0) throw new Error('Elige la factura');
      const f = fac.descontarFactura(f0.id, monto, concepto);
      registrar('Descuento a factura', { cliente_id: c.id, usuario_id: req.usuario.id, detalle: `${f.numero}: -${monto} (${concepto})${b.nota ? ' · ' + String(b.nota).slice(0, 100) : ''}` });
      let txt = `Descuento de ${res.locals.dinero(monto)} en la factura ${f.numero}. ${f.estado === 'pagada' ? 'Quedó pagada.' : 'Ahora debe ' + res.locals.dinero(f.monto - f.pagado) + '.'}`;
      const cc = db.prepare('SELECT * FROM clientes WHERE id = ?').get(c.id);
      if (cc.estado === 'suspendido' && config().reconectar_al_pagar === '1' && !fac.cumpleCorte(cc)) {
        try { await conTimeout(sv.activarCliente(c.id, req.usuario.id, 'Reconexión: quedó al día con un descuento'), 20000); txt += ' Se reconectó.'; } catch (e) { txt += ' No se pudo reconectar: ' + e.message; }
      }
      flash(req, 'ok', txt);
    }
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/clientes/${c.id}`);
});
app.post('/cargos/:id/quitar', permiso('cargos.gestionar'), (req, res) => {
  const k = db.prepare('SELECT * FROM cargos WHERE id = ?').get(req.params.id);
  if (!k) return res.redirect('/clientes');
  if (k.financia) { flash(req, 'error', 'El financiamiento de una deuda no se quita: si hace falta, anula las facturas o registra el pago.'); return res.redirect(`/clientes/${k.cliente_id}#cargos`); }
  db.prepare('UPDATE cargos SET activo = 0 WHERE id = ?').run(k.id);
  registrar(k.monto < 0 ? 'Descuento quitado' : 'Cargo quitado', { cliente_id: k.cliente_id, usuario_id: req.usuario.id, detalle: k.concepto });
  flash(req, 'ok', `"${k.concepto}" quitado: ya no sale en las próximas facturas`);
  res.redirect(`/clientes/${k.cliente_id}#cargos`);
});
// Financiar: con el recargo de la tabla se hace al momento; con otro recargo (o fuera de la tabla) lo aprueba un supervisor
function hacerFinanciamiento(req, res, c, cuotas, recargo, extra = '') {
  const r = fac.financiar(c.id, { cuotas, recargo, usuarioId: req.usuario.id });
  registrar('Deuda financiada', { cliente_id: c.id, usuario_id: req.usuario.id, detalle: `${r.facturas.join(', ')}: debía ${r.debe}, total ${r.total} en ${r.cuotas} cuota(s) de ${r.cuota}${recargo ? ` (recargo ${recargo} %)` : ''}${extra}` });
  return `Deuda de ${res.locals.dinero(r.debe)} financiada: ${r.cuotas} cuota(s) de ${res.locals.dinero(r.cuota)} (total ${res.locals.dinero(r.total)}). Las facturas ${r.facturas.join(', ')} ya no cuentan para el corte.`;
}
app.post('/clientes/:id/financiar', permiso('cargos.gestionar', 'pagos.registrar'), (req, res) => {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(req.params.id);
  if (!c) return res.redirect('/clientes');
  try {
    const cuotas = Math.round(Number(req.body.cuotas)), recargo = Math.max(0, Number(req.body.recargo) || 0), sug = fac.recargoSugerido(cuotas);
    if (!(cuotas >= 1 && cuotas <= 36)) throw new Error('Elige entre 1 y 36 cuotas');
    if (tiene(req, 'cargos.financiar_aprobar') || (sug != null && Math.abs(recargo - sug) < 0.001)) {
      flash(req, 'ok', hacerFinanciamiento(req, res, c, cuotas, recargo));
    } else {
      const debe = db.prepare("SELECT coalesce(sum(monto - pagado), 0) d FROM facturas WHERE cliente_id = ? AND estado = 'pendiente'").get(c.id).d;
      if (!(debe > 0)) throw new Error('El cliente no tiene deuda pendiente');
      const motivo = String(req.body.motivo || '').trim().slice(0, 300) || null;
      const id = Number(db.prepare('INSERT INTO fin_solicitudes (cliente_id, cuotas, recargo, sugerido, debe, motivo, pedido_por, creado) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(c.id, cuotas, recargo, sug, debe, motivo, req.usuario.id, Math.floor(Date.now() / 1000)).lastInsertRowid);
      const sup = po.conPermiso('cargos.financiar_aprobar').filter((u) => u !== req.usuario.id);
      tk.avisar(sup, { titulo: `Aprobar financiamiento: ${c.nombre}`, texto: `${req.usuario.nombre} pide financiar ${res.locals.dinero(debe)} en ${cuotas} cuota(s) con ${recargo} % de recargo${sug != null ? ` (la tabla dice ${sug} %)` : ' (fuera de la tabla)'}${motivo ? ': ' + motivo : ''}`, url: `/clientes/${c.id}#financiar` });
      registrar('Financiamiento pedido para aprobación', { cliente_id: c.id, usuario_id: req.usuario.id, detalle: `#${id}: ${cuotas} cuota(s), ${recargo} % (tabla: ${sug ?? 'fuera'})` });
      flash(req, 'ok', `Se le pidió aprobación a un supervisor: ${cuotas} cuota(s) con ${recargo} % de recargo. Cuando lo apruebe, la deuda queda financiada.`);
    }
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(req.body.volver === 'cobros' ? `/cobros#c${c.id}` : req.body.volver === 'oficina' ? `/oficina?q=${encodeURIComponent(c.codigo || '')}#c${c.id}` : `/clientes/${c.id}#financiar`);
});
app.post('/financiar/:id/:accion', permiso('cargos.financiar_aprobar'), (req, res) => {
  const s0 = db.prepare("SELECT * FROM fin_solicitudes WHERE id = ? AND estado = 'pendiente'").get(req.params.id);
  if (!s0) { flash(req, 'error', 'Esa solicitud ya no está pendiente'); return volver(req, res, '/clientes'); }
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(s0.cliente_id);
  const fin = (estado) => db.prepare('UPDATE fin_solicitudes SET estado = ?, resuelto_por = ?, resuelto = ? WHERE id = ?').run(estado, req.usuario.id, Math.floor(Date.now() / 1000), s0.id);
  try {
    if (req.params.accion === 'aprobar') {
      const txt = hacerFinanciamiento(req, res, c, s0.cuotas, s0.recargo, ` · aprobado por ${req.usuario.nombre}`);
      fin('aprobada'); flash(req, 'ok', 'Aprobado. ' + txt);
      if (s0.pedido_por) tk.avisar([s0.pedido_por], { titulo: `Financiamiento aprobado: ${c.nombre}`, texto: txt, url: `/clientes/${c.id}` });
    } else {
      fin('rechazada'); flash(req, 'ok', 'Solicitud rechazada.');
      if (s0.pedido_por) tk.avisar([s0.pedido_por], { titulo: `Financiamiento no aprobado: ${c.nombre}`, texto: `${req.usuario.nombre} no aprobó ${s0.cuotas} cuota(s) con ${s0.recargo} %. Usa el recargo de la tabla o habla con el supervisor.`, url: `/clientes/${c.id}` });
    }
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/clientes/${c.id}#financiar`);
});

app.get('/clientes/:id/factura-previa', permiso('facturacion.gestionar'), (req, res) => {
  const c = db.prepare(`SELECT c.*, z.nombre zona, p.nombre plan, p.bajada, p.subida, p.precio precio_general, ${PRECIO()} precio
    FROM clientes c LEFT JOIN zonas z ON z.id = c.zona_id LEFT JOIN planes p ON p.id = c.plan_id WHERE c.id = ?`).get(req.params.id);
  if (!c) return res.redirect('/clientes');
  // La próxima factura: si la del período actual ya salió, se muestra la del siguiente
  const met = fac.metodoDe(c);
  let cic = fac.ciclo(met, fac.hoy());
  if (db.prepare("SELECT 1 FROM facturas WHERE cliente_id = ? AND periodo = ? AND estado != 'anulada'").get(c.id, cic.periodo)) {
    const [y, m, d] = cic.emision.split('-').map(Number);
    cic = fac.ciclo(met, new Date(y, m, Math.min(d, 28)).toLocaleDateString('en-CA'));
  }
  const lineas = fac.topeDescuentos(fac.conDiasDeUso(c, cic, fac.lineasDe(c))).map((x) => ({ ...x, concepto: x.concepto + (x.detalle && x.tipo !== 'plan' && x.tipo !== 'conexion' ? ` (${x.detalle})` : '') }));
  const montoPrev = fac.totalDe(lineas), usaSaldo = Math.min(c.saldo_favor || 0, montoPrev);
  const descPendiente = lineas.reduce((t, x) => t + (x.sobra || 0), 0);
  const f = { id: 0, numero: 'VISTA PREVIA', estado: montoPrev - usaSaldo < 0.01 ? 'pagada' : 'pendiente', monto: montoPrev, pagado: usaSaldo, saldo_favor: (c.saldo_favor || 0) - usaSaldo, emision: cic.emision, vence: cic.vence, lineas, periodoTxt: `${fac.nombrePeriodo(cic.periodo)} (${fac.rangoPeriodo(cic.periodo)})`,
    descripcion: c.plan ? `Internet ${c.plan} · ${fac.nombrePeriodo(cic.periodo)} (${fac.rangoPeriodo(cic.periodo)})` : 'Sin plan',
    nombre: c.nombre, codigo: c.codigo, telefono: c.telefono, cedula: c.cedula, email: c.email, direccion: [c.direccion, c.sector].filter(Boolean).join(', '),
    zona: c.zona, plan: c.plan, bajada: c.bajada, subida: c.subida, cid: c.id };
  const limite = new Date(new Date(f.vence + 'T12:00:00').getTime() - 864e5).toLocaleDateString('en-CA');
  const [vy, vm] = f.vence.split('-');
  res.render('factura', { f, limite, fechaPago: `${vy}-${vm}-01`, pagos: [], propio: false, muestra: false, previa: true, descPendiente });
});

// Factura imprimible (equipo con permiso o el propio cliente)
// Factura y recibo en PDF (el cliente puede bajar las suyas desde su portal)
app.get('/facturas/:id/pdf', async (req, res) => {
  const f = db.prepare('SELECT id, numero, cliente_id FROM facturas WHERE id = ?').get(req.params.id);
  if (!f) return res.status(404).render('403', { mensaje: 'Factura no encontrada' });
  if (!(req.cliente && req.cliente.id === f.cliente_id) && !tiene(req, 'facturas.ver') && !tiene(req, 'pagos.ver')) return res.status(403).render('403');
  try { const buf = await require('./pdf').facturaPdf(f.id); res.type('application/pdf').set('Content-Disposition', `inline; filename="Factura-${f.numero || f.id}.pdf"`).send(buf); }
  catch (e) { res.status(500).send(e.message); }
});
app.get('/pagos/:id/pdf', async (req, res) => {
  const p = db.prepare('SELECT id, cliente_id FROM pagos WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).render('403', { mensaje: 'Pago no encontrado' });
  if (!(req.cliente && req.cliente.id === p.cliente_id) && !tiene(req, 'pagos.ver')) return res.status(403).render('403');
  try { const buf = await require('./pdf').reciboPdf(p.id); res.type('application/pdf').set('Content-Disposition', `inline; filename="Recibo-${p.id}.pdf"`).send(buf); }
  catch (e) { res.status(500).send(e.message); }
});
app.get('/facturas/:id/ver', (req, res) => {
  const f = db.prepare(`SELECT f.*, c.nombre, c.codigo, c.cedula, c.email, c.saldo_favor, c.telefono, TRIM(COALESCE(c.direccion,'') || CASE WHEN c.sector IS NOT NULL AND c.sector != '' THEN CASE WHEN c.direccion IS NOT NULL AND c.direccion != '' THEN ', ' ELSE '' END || c.sector ELSE '' END) direccion, c.id cid, z.nombre zona, p.nombre plan, p.bajada, p.subida
    FROM facturas f JOIN clientes c ON c.id = f.cliente_id LEFT JOIN zonas z ON z.id = c.zona_id LEFT JOIN planes p ON p.id = c.plan_id
    WHERE f.id = ?`).get(req.params.id);
  if (!f) return res.status(404).render('403', { mensaje: 'Factura no encontrada' });
  const propio = req.cliente && req.cliente.id === f.cid;
  if (!propio && !tiene(req, 'facturas.ver') && !tiene(req, 'pagos.ver')) return res.status(403).render('403');
  const limite = new Date(new Date(f.vence + 'T12:00:00').getTime() - 864e5).toLocaleDateString('en-CA');
  const [vy, vm] = f.vence.split('-');
  const pagos = db.prepare(`SELECT pg.fecha, pf.monto, u.nombre cobrador FROM pago_factura pf JOIN pagos pg ON pg.id = pf.pago_id
    LEFT JOIN usuarios u ON u.id = pg.usuario_id WHERE pf.factura_id = ? AND pg.anulado = 0 ORDER BY pg.fecha`).all(f.id);
  f.lineas = db.prepare('SELECT * FROM factura_lineas WHERE factura_id = ? ORDER BY orden, id').all(f.id);
  f.periodoTxt = /^\d{4}-\d{2}/.test(f.periodo) ? `${fac.nombrePeriodo(f.periodo)} (${fac.rangoPeriodo(f.periodo)})` : '';
  f.otros = fac.esOtros(f);
  // Volver a la pantalla de donde vino (facturas pendientes, inicio, cobros…); si no se sabe, a la ficha del cliente
  let volverA = null;
  try {
    const r = new URL(req.get('referer') || '', `${req.protocol}://${req.get('host')}`);
    if (r.host === req.get('host') && !r.pathname.startsWith(`/facturas/${f.id}/`) && r.pathname !== '/login') volverA = r.pathname + r.search;
  } catch { /* sin referencia */ }
  if (/^\/[^/]/.test(String(req.query.volver || ''))) volverA = String(req.query.volver);
  // Descuentos que todavía le quedan para las próximas facturas (por ejemplo, lo que sobró de un descuento grande)
  const descPendiente = f.estado === 'anulada' ? 0 : -(db.prepare("SELECT COALESCE(SUM(monto), 0) t FROM cargos WHERE cliente_id = ? AND activo = 1 AND monto < 0 AND tipo = 'una_vez'").get(f.cliente_id).t || 0);
  res.render('factura', { f, limite, fechaPago: `${vy}-${vm}-01`, pagos, propio, muestra: !!req.query.vista, volverA, descPendiente });
});

// ---------- Editar una factura ----------
// Se cambian sus renglones (concepto, cantidad, precio), la fecha de vencimiento y la nota. Queda en el historial con el motivo.
// Con comprobante fiscal (NCF) ya puesto, el monto no se toca (eso va con nota de crédito): solo vencimiento y nota.
const editableFactura = (f) => f && (f.estado === 'pendiente' || f.estado === 'pagada');
app.get('/facturas/:id/editar', permiso('facturas.editar'), (req, res) => {
  const f = db.prepare('SELECT f.*, c.nombre cliente, c.codigo FROM facturas f JOIN clientes c ON c.id = f.cliente_id WHERE f.id = ?').get(Number(req.params.id));
  if (!f || !zonaOk(req, f.cliente_id)) return res.status(404).render('403', { mensaje: 'Factura no encontrada' });
  const lineas = db.prepare('SELECT * FROM factura_lineas WHERE factura_id = ? ORDER BY orden, id').all(f.id);
  res.render('factura_editar', { titulo: 'Editar factura ' + f.numero, f, lineas, editable: editableFactura(f), fiscal: !!f.ncf, volverA: String(req.query.volver || req.get('referer') || `/clientes/${f.cliente_id}`) });
});
app.post('/facturas/:id/editar', permiso('facturas.editar'), (req, res) => {
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(Number(req.params.id));
  const ir = `/facturas/${req.params.id}/editar`;
  try {
    if (!f || !zonaOk(req, f.cliente_id)) throw new Error('Factura no encontrada');
    if (!editableFactura(f)) throw new Error('Esta factura no se puede editar (anulada o financiada)');
    const b = req.body, motivo = String(b.motivo || '').trim().slice(0, 200);
    if (!motivo) throw new Error('Escribe por qué se edita (queda en el historial)');
    const vence = /^\d{4}-\d{2}-\d{2}$/.test(b.vence || '') ? b.vence : f.vence;
    const nota = String(b.nota || '').trim().slice(0, 300) || null;
    const antes = db.prepare('SELECT * FROM factura_lineas WHERE factura_id = ? ORDER BY orden, id').all(f.id);
    const cambios = [];
    if (vence !== f.vence) cambios.push(`vence ${f.vence} → ${vence}`);
    if ((nota || '') !== (f.nota || '')) cambios.push('nota');
    let total = f.monto, nuevas = null;
    if (!f.ncf) {
      const arr = (k) => [].concat(b[k] ?? []);
      const ids = arr('l_id'), con = arr('l_concepto'), can = arr('l_cantidad'), pre = arr('l_precio');
      nuevas = con.map((t, i) => {
        const cantidad = Math.max(0, Number(String(can[i] || '1').replace(',', '.')) || 0), precio = Number(String(pre[i] || '0').replace(/,/g, '')) || 0;
        const viejo = antes.find((x) => String(x.id) === String(ids[i]));
        return { concepto: String(t || '').trim().slice(0, 160), cantidad, precio, monto: Math.round(cantidad * precio * 100) / 100, tipo: viejo ? viejo.tipo : (precio < 0 ? 'descuento_manual' : 'manual'), ref_id: viejo ? viejo.ref_id : null, viejo };
      }).filter((x) => x.concepto && x.cantidad > 0);
      if (!nuevas.length) throw new Error('La factura necesita al menos un renglón');
      total = Math.round(nuevas.reduce((t, x) => t + x.monto, 0) * 100) / 100;
      if (total < 0) throw new Error('El total no puede quedar negativo');
      if (total < f.pagado - 0.009) throw new Error(`Ya se pagaron ${dinero(f.pagado)} de esta factura: el total no puede quedar por debajo de eso. Si hace falta, anula o corrige el pago primero.`);
      if (Math.abs(total - f.monto) > 0.009) cambios.push(`total ${dinero(f.monto)} → ${dinero(total)}`);
      const quitadas = antes.filter((x) => !nuevas.some((n) => n.viejo && n.viejo.id === x.id));
      if (quitadas.length) cambios.push('quitó: ' + quitadas.map((x) => x.concepto).join(', '));
      const agregadas = nuevas.filter((n) => !n.viejo);
      if (agregadas.length) cambios.push('agregó: ' + agregadas.map((x) => x.concepto).join(', '));
      const cambiadas = nuevas.filter((n) => n.viejo && (n.viejo.concepto !== n.concepto || Math.abs(n.viejo.monto - n.monto) > 0.009));
      if (cambiadas.length) cambios.push('cambió: ' + cambiadas.map((x) => x.concepto).join(', '));
      db.exec('BEGIN');
      try {
        // un cargo o descuento que se quita de la factura vuelve a quedar pendiente para la próxima
        for (const x of quitadas) if ((x.tipo === 'cargo' || x.tipo === 'descuento') && x.ref_id)
          db.prepare("UPDATE cargos SET cobradas = MAX(0, cobradas - 1), activo = 1 WHERE id = ? AND tipo IN ('cuotas','una_vez')").run(x.ref_id);
        db.prepare('DELETE FROM factura_lineas WHERE factura_id = ?').run(f.id);
        const ins = db.prepare('INSERT INTO factura_lineas (factura_id, concepto, monto, tipo, ref_id, orden, cantidad, precio) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        nuevas.forEach((x, i) => ins.run(f.id, x.concepto, x.monto, x.tipo, x.ref_id, i, x.cantidad, x.precio));
        const estado = total > 0.009 && f.pagado >= total - 0.009 ? 'pagada' : 'pendiente';
        db.prepare('UPDATE facturas SET monto = ?, estado = ?, vence = ?, nota = ? WHERE id = ?').run(total, total <= 0.009 ? 'pagada' : estado, vence, nota, f.id);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    } else {
      db.prepare('UPDATE facturas SET vence = ?, nota = ? WHERE id = ?').run(vence, nota, f.id);
    }
    if (!cambios.length) { flash(req, 'ok', 'No había cambios'); return res.redirect(ir); }
    registrar('Factura editada', { usuario_id: req.usuario.id, cliente_id: f.cliente_id, detalle: `${f.numero}: ${cambios.join('; ')}. Motivo: ${motivo}` });
    flash(req, 'ok', `Factura ${f.numero} guardada`);
    return res.redirect(String(b.volver || '').startsWith('/') && !String(b.volver).startsWith('//') ? b.volver : `/clientes/${f.cliente_id}`);
  } catch (e) { flash(req, 'error', e.message); res.redirect(ir); }
});
// ---------- Actualizar ahora quién está conectado (botón en Inicio y en la lista de desconectados) ----------
// Lee ya los routers y las antenas de esta empresa en vez de esperar la vuelta automática. Máximo ~25 segundos.
app.post('/en-linea/actualizar', permiso('clientes.ver', 'dashboard.ver'), async (req, res) => {
  const espera = async (ocupado) => { for (let i = 0; i < 60 && ocupado(); i++) await new Promise((r) => setTimeout(r, 300)); };
  let listo = false;
  await Promise.race([
    (async () => {
      try { await espera(tr.ocupado); await tr.recolectar(); } catch (e) { console.error('Actualizar routers:', e.message); }
      try { await espera(ant.ocupado); await ant.leerTodas(); } catch (e) { console.error('Actualizar antenas:', e.message); }
      listo = true;
    })(),
    new Promise((r) => setTimeout(r, 25000)),
  ]);
  flash(req, 'ok', listo ? 'Conexiones actualizadas' : 'Se está actualizando; algunas antenas tardan. Vuelve a mirar en un minuto.');
  volver(req, res, '/clientes?filtro=desconectados');
});
app.post('/facturas/:id/anular', permiso('facturas.anular'), (req, res) => {
  try {
    const f = fac.anularFactura(Number(req.params.id));
    registrar('Factura anulada', { cliente_id: f.cliente_id, usuario_id: req.usuario.id, detalle: `${f.numero}${f.pagado ? ' (lo pagado pasó a saldo a favor)' : ''}` });
    flash(req, 'ok', `Factura ${f.numero} anulada`);
  } catch (e) { flash(req, 'error', e.message); }
  volver(req, res, '/facturas');
});

// ---------- ancho de banda ----------
// ---------- Registro de conexiones (Ley 53-07) ----------
const regCon = require('./registro');
const fechaHoraRD = (x) => x ? new Date(x * 1000).toLocaleString('es-DO', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }) : '';
function filtrosRegistro(q) {
  const f = { ip: String(q.ip || '').trim(), fecha: String(q.fecha || ''), hora: String(q.hora || ''), texto: String(q.q || '').trim(),
    desde: String(q.desde || ''), hasta: String(q.hasta || ''), cliente: Number(q.cliente) || null };
  const ts = (d, h = '00:00') => { const x = new Date(`${d}T${h}`); return Number.isNaN(x.getTime()) ? null : Math.floor(x.getTime() / 1000); };
  const busq = { ip: f.ip || null, texto: f.texto || null, clienteId: f.cliente };
  if (/^\d{4}-\d{2}-\d{2}$/.test(f.fecha)) {
    if (/^\d{2}:\d{2}/.test(f.hora)) busq.momento = ts(f.fecha, f.hora.slice(0, 5));
    else { busq.desde = ts(f.fecha); busq.hasta = busq.desde + 86399; }
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(f.desde)) busq.desde = ts(f.desde);
  if (/^\d{4}-\d{2}-\d{2}$/.test(f.hasta)) busq.hasta = ts(f.hasta) + 86399;
  f.hay = !!(busq.ip || busq.texto || busq.clienteId || busq.momento || busq.desde || busq.hasta);
  return { f, busq };
}
const tipoRegistro = (r) => r.tipo === 'pppoe' ? `PPPoE ${r.usuario || ''}` : 'IP fija';
app.get('/registro-conexiones', permiso('registro.ver'), (req, res) => {
  const { f, busq } = filtrosRegistro(req.query);
  const filas = regCon.buscar({ ...busq, limite: f.hay ? 2000 : 100 });
  if (f.hay) registrar('Consulta del registro de conexiones', { usuario_id: req.usuario.id, ...(f.cliente ? { cliente_id: f.cliente } : {}),
    detalle: [f.ip && `IP ${f.ip}`, f.fecha && `${f.fecha} ${f.hora}`, f.texto, f.desde && `desde ${f.desde}`, f.hasta && `hasta ${f.hasta}`].filter(Boolean).join(' · ') || 'Por cliente' });
  const cli = f.cliente ? db.prepare('SELECT id, codigo, nombre FROM clientes WHERE id = ?').get(f.cliente) : null;
  res.render('registro_conexiones', { titulo: 'Registro de conexiones', f, filas, cli, resumen: regCon.resumen(), fechaHoraRD, tipoRegistro,
    consulta: new URLSearchParams(Object.entries(req.query).filter(([k, v]) => v && ['ip', 'fecha', 'hora', 'q', 'desde', 'hasta', 'cliente'].includes(k))).toString() });
});
app.post('/registro-conexiones/dias', permiso('config.gestionar'), (req, res) => {
  const d = parseInt(req.body.dias, 10);
  if (!(d >= 90 && d <= 730)) { flash(req, 'error', 'Elige entre 90 días y 2 años'); return res.redirect('/registro-conexiones'); }
  db.prepare('INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').run('registro_dias', String(d));
  registrar('Tiempo del registro de conexiones cambiado', { usuario_id: req.usuario.id, detalle: `${d} días` });
  flash(req, 'ok', `Listo: el registro se guarda ${d} días`);
  res.redirect('/registro-conexiones');
});
app.get('/registro-conexiones/descargar', permiso('registro.ver'), (req, res) => {
  const { f, busq } = filtrosRegistro(req.query);
  const filas = regCon.buscar({ ...busq, limite: 5000 });
  const formato = req.query.formato === 'pdf' ? 'pdf' : 'csv';
  registrar('Registro de conexiones descargado', { usuario_id: req.usuario.id, ...(f.cliente ? { cliente_id: f.cliente } : {}), detalle: `${formato.toUpperCase()} · ${filas.length} filas` });
  const nombre = `registro-conexiones-${new Date().toLocaleDateString('en-CA')}`;
  if (formato === 'csv') {
    const c = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const csv = ['Cliente,Código,Tipo,Usuario,IP,MAC,Router,Entró,Salió']
      .concat(filas.map((r) => [r.nombre, r.codigo, r.tipo === 'pppoe' ? 'PPPoE' : 'IP fija', r.usuario, r.ip, r.mac, r.router, fechaHoraRD(r.inicio), r.fin ? fechaHoraRD(r.fin) : 'Conectado'].map(c).join(',')));
    return res.type('text/csv; charset=utf-8').attachment(`${nombre}.csv`).send('\ufeff' + csv.join('\r\n'));
  }
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margin: 30 });
  res.type('application/pdf').attachment(`${nombre}.pdf`);
  doc.pipe(res);
  const cfg0 = config();
  doc.font('Helvetica-Bold').fontSize(14).text(`Registro de conexiones · ${cfg0.nombre_empresa || ''}`);
  doc.font('Helvetica').fontSize(9).fillColor('#475569')
    .text(`Generado el ${fechaHoraRD(Math.floor(Date.now() / 1000))} por ${req.usuario.nombre}. Datos de conexión (Ley 53-07); no incluye contenido ni páginas visitadas.`)
    .text([f.ip && `IP: ${f.ip}`, f.fecha && `Fecha: ${f.fecha} ${f.hora}`, f.texto && `Búsqueda: ${f.texto}`, f.desde && `Desde: ${f.desde}`, f.hasta && `Hasta: ${f.hasta}`].filter(Boolean).join('   ') || 'Sin filtros (lo más reciente)');
  doc.moveDown(.6).fillColor('#0f172a');
  const cols = [['Cliente', 150], ['Tipo / usuario', 110], ['IP', 80], ['MAC', 95], ['Router', 70], ['Entró', 113], ['Salió', 113]];
  const fila = (vals, negrita) => {
    if (doc.y > 560) doc.addPage();
    const y = doc.y; let x = 30;
    doc.font(negrita ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    vals.forEach((v, i) => { doc.text(String(v || ''), x, y, { width: cols[i][1] - 4, lineBreak: false, ellipsis: true }); x += cols[i][1]; });
    doc.moveTo(30, y + 12).lineTo(761, y + 12).strokeColor('#e2e8f0').lineWidth(.5).stroke();
    doc.y = y + 15; doc.x = 30;
  };
  fila(cols.map((c) => c[0]), true);
  for (const r of filas) fila([`${r.codigo || ''} ${r.nombre || '(sin cliente)'}`, tipoRegistro(r), r.ip, r.mac, r.router, fechaHoraRD(r.inicio), r.fin ? fechaHoraRD(r.fin) : 'Conectado']);
  if (!filas.length) doc.font('Helvetica').fontSize(10).text('No hay conexiones con esos datos.');
  doc.end();
});

// ---------- Fiscal (DGII): NCF, 606/607/608, IT-1, IR-17 y nómina de ley ----------
const fisc = require('./fiscal');
const nomLegal = require('./nomina_legal');
const mesFiscal = (m) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(m || '') ? m : (() => { const d = new Date(); d.setDate(0); return d.toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' }).slice(0, 7); })());
// Nómina del mes con los descuentos de ley: lo pagado (con su detalle) y lo que falta por pagar (calculado)
function nominaFiscal(mes) {
  const docs = new Map();
  try { db.prepare('SELECT usuario_id, documento FROM carnets').all().forEach((x) => docs.set(x.usuario_id, x.documento)); } catch { /* sin carnets */ }
  return nom.delMes(mes).filter((u) => u.esquema && (u.pago || (u.calc && u.calc.bruto > 0))).map((u) => {
    const d = u.pago ? (u.detalle || {}) : u.calc;
    const bruto = u.pago ? r2(u.pago.sueldo + u.pago.comisiones) : u.calc.bruto;
    const legal = d.legal || (nomLegal.ajustes().activo && u.esquema.legal !== 0 ? nomLegal.calcular(bruto, mes) : null);
    return { id: u.id, nombre: u.nombre, rol: u.rol, cedula: docs.get(u.id) || '', pagado: !!u.pago, bruto,
      afp: legal ? legal.afp : 0, sfs: legal ? legal.sfs : 0, isr: legal ? legal.isr : 0, neto: r2(bruto - (legal ? legal.total : 0)),
      patronal: legal ? legal.patronal : { afp: 0, sfs: 0, srl: 0, infotep: 0, total: 0 }, legal: !!legal };
  });
}
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
app.get('/fiscal', permiso('fiscal.ver', 'fiscal.gestionar'), (req, res) => {
  fisc.asegurarColumnas();
  const mes = mesFiscal(req.query.mes), ver = ['resumen', '607', '606', '608', 'nomina', 'ajustes'].includes(req.query.ver) ? req.query.ver : 'resumen';
  const a = fisc.ajustes();
  const datos = { resumen: null, ventas: null, compras: null, anulados: null, nomina: null };
  if (a.activo || ver === 'nomina') {
    if (ver === 'resumen') { datos.resumen = fisc.resumen(mes); datos.nomina = nominaFiscal(mes); }
    if (ver === '607') datos.ventas = fisc.ventas(mes);
    if (ver === '606') datos.compras = fisc.compras(mes);
    if (ver === '608') datos.anulados = fisc.anulados(mes);
    if (ver === 'nomina') datos.nomina = nominaFiscal(mes);
  }
  res.render('fiscal', { titulo: 'Fiscal (DGII)', mes, ver, a, ...datos, avisos: fisc.avisos(), secuencias: fisc.secuencias(), sinNcf: a.activo ? fisc.sinNcf(50) : [],
    nl: nomLegal.ajustes(), F: fisc, mesNombre: nom.nombreMes(mes),
    mesAnt: (() => { const [y, m] = mes.split('-').map(Number); const d = new Date(y, m - 2, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })(),
    mesSig: (() => { const [y, m] = mes.split('-').map(Number); const d = new Date(y, m, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })() });
});
app.post('/fiscal/ajustes', permiso('fiscal.gestionar'), (req, res) => {
  const b = req.body, set = db.prepare('INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor');
  const rnc = String(b.rnc || '').replace(/\D/g, '');
  if (b.activo && rnc.length !== 9 && rnc.length !== 11) { flash(req, 'error', 'Pon el RNC de la empresa (9 dígitos) o la cédula (11) para encender la parte fiscal'); return res.redirect('/fiscal?ver=ajustes'); }
  set.run('fiscal_activo', b.activo ? '1' : '0');
  set.run('fiscal_rnc', rnc);
  if (rnc && !config().fac_rnc) set.run('fac_rnc', rnc);
  const p = (v, d) => { if (v == null || String(v).trim() === '') return d; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) && n >= 0 && n <= 100 ? String(n) : d; };
  set.run('fiscal_itbis_pct', p(b.itbis, '18')); set.run('fiscal_isc_pct', p(b.isc, '0')); set.run('fiscal_otros_pct', p(b.otros, '0'));
  set.run('fiscal_precios_con_itbis', b.con_impuestos ? '1' : '0');
  set.run('fiscal_tipo_ingreso', fisc.TIPOS_INGRESO[b.tipo_ingreso] ? b.tipo_ingreso : '01');
  set.run('fiscal_aviso_quedan', String(Math.max(1, parseInt(b.aviso, 10) || 50)));
  set.run('nomina_legal', b.nomina_legal ? '1' : '0');
  set.run('nomina_srl_pct', p(b.srl, '1.10'));
  const sm = Number(String(b.salario_minimo || '').replace(/,/g, ''));
  if (sm > 0) set.run('nomina_salario_minimo', String(sm));
  registrar('Ajustes fiscales cambiados', { usuario_id: req.usuario.id, detalle: b.activo ? `Encendida · RNC ${rnc}` : 'Apagada' });
  flash(req, 'ok', 'Ajustes fiscales guardados');
  res.redirect('/fiscal?ver=ajustes');
});
app.post('/fiscal/secuencias', permiso('fiscal.gestionar'), (req, res) => {
  try {
    fisc.agregarSecuencia(req.body);
    registrar('Rango de NCF agregado', { usuario_id: req.usuario.id, detalle: `${req.body.tipo} ${req.body.desde}-${req.body.hasta}` });
    flash(req, 'ok', 'Rango de NCF agregado');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/fiscal?ver=ajustes#ncf');
});
app.post('/fiscal/secuencias/:id/apagar', permiso('fiscal.gestionar'), (req, res) => {
  fisc.apagarSecuencia(req.params.id);
  registrar('Rango de NCF apagado', { usuario_id: req.usuario.id, detalle: `#${req.params.id}` });
  flash(req, 'ok', 'Rango apagado: ya no se usa');
  res.redirect('/fiscal?ver=ajustes#ncf');
});
app.post('/fiscal/asignar-faltantes', permiso('fiscal.gestionar'), (req, res) => {
  try { const n = fisc.asignarFaltantes(); flash(req, n ? 'ok' : 'error', n ? `Listo: ${n} factura(s) con NCF` : 'No hay rango disponible para esas facturas'); registrar('NCF puestos a facturas', { usuario_id: req.usuario.id, detalle: String(n) }); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect('/fiscal');
});
app.post('/fiscal/compras/:id', permiso('fiscal.gestionar'), (req, res) => {
  fisc.guardarCompra(req.params.id, req.body);
  flash(req, 'ok', 'Compra corregida');
  res.redirect(`/fiscal?ver=606&mes=${mesFiscal(req.body.mes)}#c${req.params.id}`);
});
app.post('/fiscal/anulacion/:id', permiso('fiscal.gestionar'), (req, res) => {
  fisc.asegurarColumnas();
  if (fisc.TIPOS_ANULACION[req.body.tipo]) db.prepare('UPDATE facturas SET f_anulacion = ? WHERE id = ?').run(req.body.tipo, Number(req.params.id));
  res.redirect(`/fiscal?ver=608&mes=${mesFiscal(req.body.mes)}`);
});
app.post('/clientes/:id/ncf-tipo', permiso('clientes.editar'), (req, res) => {
  fisc.asegurarColumnas();
  const t = fisc.TIPOS_CLIENTE[req.body.tipo] ? req.body.tipo : 'auto';
  db.prepare('UPDATE clientes SET ncf_tipo = ? WHERE id = ?').run(t, Number(req.params.id));
  registrar('Comprobante fiscal del cliente cambiado', { usuario_id: req.usuario.id, cliente_id: Number(req.params.id), detalle: t });
  flash(req, 'ok', 'Comprobante fiscal guardado');
  res.redirect(`/clientes/${req.params.id}`);
});
app.get('/fiscal/descargar/:que', permiso('fiscal.ver', 'fiscal.gestionar'), (req, res) => {
  const mes = mesFiscal(req.query.mes), que = req.params.que, a = fisc.ajustes(), per = mes.replace('-', '');
  const csv = (cab, filas) => '\ufeff' + [cab].concat(filas).map((f) => f.map((v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  registrar('Informe fiscal descargado', { usuario_id: req.usuario.id, detalle: `${que} · ${mes}` });
  if (['606', '607', '608'].includes(que)) {
    if (!a.rnc) { flash(req, 'error', 'Falta el RNC de la empresa en los ajustes fiscales'); return res.redirect('/fiscal?ver=ajustes'); }
    const txt = que === '606' ? fisc.txt606(mes) : que === '607' ? fisc.txt607(mes) : fisc.txt608(mes);
    return res.type('text/plain; charset=utf-8').attachment(`DGII_F_${que}_${a.rnc}_${per}.TXT`).send(txt);
  }
  if (que === '607.csv') {
    const v = fisc.ventas(mes);
    return res.type('text/csv; charset=utf-8').attachment(`ventas-607-${mes}.csv`).send(csv(['Cliente', 'RNC/Cédula', 'NCF', 'Tipo', 'Fecha', 'Monto sin impuestos', 'ITBIS', 'ISC', 'Otros', 'Total', 'Efectivo', 'Banco', 'Tarjeta', 'A crédito'],
      v.map((f) => [`${f.codigo} ${f.nombre}`, f.doc, f.ncf, f.ncf_tipo, f.emision, f.base, f.itbis, f.isc, f.otros, f.total, f.forma.efectivo, f.forma.banco, f.forma.tarjeta, f.forma.credito])));
  }
  if (que === '606.csv') {
    const v = fisc.compras(mes);
    return res.type('text/csv; charset=utf-8').attachment(`compras-606-${mes}.csv`).send(csv(['Proveedor', 'RNC/Cédula', 'NCF', 'Fecha', 'Tipo', 'Servicios', 'Bienes', 'ITBIS', 'ITBIS retenido', 'ISR retenido', 'Forma de pago', 'Avisos'],
      v.map((x) => [x.proveedor || x.lugar || '', x.doc, x.ncf, x.fecha, fisc.TIPOS_COMPRA[x.tipoCompra], x.servicios, x.bienes, x.itbis, x.f_itbis_ret || 0, x.f_isr_ret || 0, fisc.FORMAS_PAGO[x.forma], x.excluir ? 'No se envía' : x.avisos.join('; ')])));
  }
  if (que === 'nomina.csv') {
    const v = nominaFiscal(mes);
    return res.type('text/csv; charset=utf-8').attachment(`nomina-ley-${mes}.csv`).send(csv(['Empleado', 'Cédula', 'Salario bruto', 'AFP empleado', 'SFS empleado', 'ISR retenido', 'Neto', 'AFP empresa', 'SFS empresa', 'Riesgos laborales', 'INFOTEP', 'Pagado'],
      v.map((x) => [x.nombre, x.cedula, x.bruto, x.afp, x.sfs, x.isr, x.neto, x.patronal.afp, x.patronal.sfs, x.patronal.srl, x.patronal.infotep, x.pagado ? 'Sí' : 'No'])));
  }
  res.status(404).send('No existe');
});

app.get('/trafico', permiso('trafico.ver'), (req, res) => {
  const rango = tr.RANGOS[req.query.rango] ? req.query.rango : '24h';
  const routers = db.prepare('SELECT r.*, l.ts lectura, l.error FROM routers r LEFT JOIN router_ultima_lectura l ON l.router_id = r.id ORDER BY r.nombre').all();
  const routerId = routers.some((r) => r.id === Number(req.query.router)) ? Number(req.query.router) : null;
  const patron = routerId ? `red:${routerId}` : 'red:%';
  const serie = tr.serieTiempo(patron, rango);
  const R = tr.RANGOS[rango];
  const tot = tr.totales(patron, tr.ahora() - R.segundos);
  const ifaces = routerId ? tr.interfaces(routerId, rango) : [];
  const iface = ifaces.find((i) => i.nombre === req.query.iface) ? req.query.iface : ifaces[0] && ifaces[0].nombre;
  res.render('trafico', {
    rango, R, routers, routerId, serie, tot,
    picoBajada: Math.max(0, ...serie.pico_tx), picoSubida: Math.max(0, ...serie.pico_rx),
    top: tr.mayoresConsumos(rango, routerId, 50),
    ifaces, iface, serieIface: iface ? tr.serieTiempo(`i:${routerId}:${iface}`, rango) : null,
    salud: tr.salud(routerId, rango),
    conectados: tr.conectadosAhora(routerId),
    RANGOS: tr.RANGOS,
  });
});

// Datos de una serie para los gráficos del cliente (equipo con permiso o el propio cliente).
// Conexión adicional pedida con ?cx= (debe ser del mismo cliente)
const cxDe = (clienteId, cx) => (Number(cx) ? db.prepare('SELECT * FROM cliente_conexiones WHERE id = ? AND cliente_id = ?').get(Number(cx), clienteId) : null);
app.get('/trafico/cliente/:id', (req, res) => {
  const id = Number(req.params.id);
  const propio = req.cliente && req.cliente.id === id;
  if (!propio && !tiene(req, 'trafico.ver')) return res.status(403).json({ error: 'Sin acceso' });
  const x = cxDe(id, req.query.cx);
  res.json(tr.serieTiempo(x ? `x:${x.id}` : `c:${id}`, req.query.rango));
});

app.get('/trafico/cliente/:id/vivo', async (req, res) => {
  const id = Number(req.params.id);
  const propio = req.cliente && req.cliente.id === id;
  if (!propio && !tiene(req, 'trafico.ver')) return res.status(403).json({ error: 'Sin acceso' });
  let c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
  const x = c && cxDe(id, req.query.cx);
  if (x) c = cxs.datos(x.id).como;
  const router = c && c.router_id ? db.prepare('SELECT * FROM routers WHERE id = ?').get(c.router_id) : null;
  const cola = c && mk.esColaC(c, null);
  if (!c || !router || (cola ? !c.ip : !c.pppoe_usuario)) return res.json({ disponible: false, motivo: cola ? 'Sin router o sin IP' : 'Sin router o usuario PPPoE' });
  if (router.simulacion) return res.json({ disponible: false, motivo: 'Router en modo simulación' });
  try {
    const v = await conTimeout(cola ? mk.velocidadCola(router, c) : mk.velocidadAhora(router, `<pppoe-${c.pppoe_usuario}>`), 4000);
    res.json({ disponible: true, bajada: v.tx, subida: v.rx });
  } catch (e) {
    res.json({ disponible: false, motivo: /no such|not found|input does not match/i.test(e.message) ? 'Desconectado' : e.message });
  }
});

// ---------- estadísticas generales ----------
app.get('/estadisticas', permiso('estadisticas.ver'), (req, res) => {
  const estados = db.prepare(`SELECT estado, COUNT(*) n FROM clientes GROUP BY estado`).all();
  const altas = db.prepare(`SELECT strftime('%Y-%m', creado) mes, COUNT(*) n FROM clientes
    WHERE creado >= date('now','localtime','start of month','-11 months') GROUP BY mes`).all();
  const bajas = db.prepare(`SELECT strftime('%Y-%m', fecha) mes, COUNT(*) n FROM historial WHERE accion = 'Cliente retirado'
    AND fecha >= date('now','localtime','start of month','-11 months') GROUP BY mes`).all();
  const cortes = db.prepare(`SELECT strftime('%Y-%m', fecha) mes, COUNT(*) n FROM historial WHERE accion = 'Servicio suspendido'
    AND fecha >= date('now','localtime','start of month','-11 months') GROUP BY mes`).all();
  const meses = [];
  const d = new Date(); d.setDate(1);
  for (let i = 11; i >= 0; i--) { const x = new Date(d.getFullYear(), d.getMonth() - i, 1); meses.push(`${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`); }
  const porMes = (filas) => meses.map((m) => (filas.find((f) => f.mes === m) || { n: 0 }).n);
  const agrupar = (col, join = '') => db.prepare(`SELECT COALESCE(${col}, 'Sin asignar') nombre, COUNT(*) n FROM clientes c ${join}
    WHERE c.estado != 'retirado' GROUP BY 1 ORDER BY n DESC LIMIT 15`).all();
  const activos = db.prepare(`SELECT COUNT(*) n FROM clientes WHERE estado = 'activo'`).get().n;
  const atrasados = db.prepare(`SELECT COUNT(DISTINCT c.id) n FROM clientes c JOIN facturas f ON f.cliente_id = c.id
    WHERE c.estado = 'activo' AND f.estado = 'pendiente' AND f.vence <= date('now','localtime')`).get().n;
  const finanzas = tiene(req, 'finanzas.reportes') ? {
    esperado: db.prepare(`SELECT COALESCE(SUM(${PRECIO()}),0) t FROM clientes c JOIN planes p ON p.id = c.plan_id WHERE c.estado != 'retirado'`).get().t,
    ingresos: porMes(db.prepare(`SELECT strftime('%Y-%m', fecha) mes, SUM(monto) n FROM pagos WHERE anulado = 0
      AND fecha >= date('now','localtime','start of month','-11 months') GROUP BY mes`).all()),
  } : null;
  res.render('estadisticas', {
    estados, meses, altas: porMes(altas), bajas: porMes(bajas), cortes: porMes(cortes),
    porPlan: agrupar('p.nombre', 'LEFT JOIN planes p ON p.id = c.plan_id'),
    porZona: agrupar('zz.nombre', 'LEFT JOIN zonas zz ON zz.id = c.zona_id'),
    porRouter: agrupar('r.nombre', 'LEFT JOIN routers r ON r.id = c.router_id'),
    activos, atrasados, finanzas,
    caidas: db.prepare(`SELECT c.id, c.nombre, c.codigo, COUNT(*) n FROM conexiones x JOIN clientes c ON c.id = x.cliente_id
      WHERE x.fin IS NOT NULL AND x.fin >= ? GROUP BY c.id ORDER BY n DESC LIMIT 10`).all(tr.ahora() - 7 * 86400),
  });
});

// ---------- empresas ----------
const emp = require('./empresas');
// Estado de los routers de otra empresa (para verlos desde la principal sin ver sus clientes)
function routersDeEmpresa(empresaId) {
  let lista = [];
  try {
    conEmpresa(empresaId, () => {
      lista = db.prepare('SELECT * FROM routers ORDER BY nombre').all().map((r) => {
        const u = db.prepare('SELECT ts, error FROM router_ultima_lectura WHERE router_id = ?').get(r.id) || {};
        const s = db.prepare('SELECT cpu, mem_pct, conectados, ts FROM router_salud WHERE router_id = ? ORDER BY ts DESC LIMIT 1').get(r.id) || {};
        const caido = caidas.caidoDesde('router', r.id);
        const t = tr.ahora(), rx = db.prepare("SELECT SUM(rx) rx, SUM(tx) tx FROM trafico WHERE serie = ? AND nivel = 'm' AND ts >= ?").get(`red:${r.id}`, t - 3600) || {};
        return { nombre: r.nombre, simulacion: !!r.simulacion, ultima: u.ts || null, error: u.error || null, cpu: s.cpu, mem: s.mem_pct, conectados: s.conectados,
          caido: caido ? caido.inicio : null, enLinea: !r.simulacion && !caido && !u.error && u.ts && t - u.ts < 600, horaRx: rx.rx || 0, horaTx: rx.tx || 0 };
      });
    });
  } catch { /* empresa sin base */ }
  return lista;
}
// Antenas de la principal que una empresa puede ver (solo mirar): por ejemplo el enlace que le da servicio
function antenasCompartidasCon(empresaId) {
  let lista = [];
  conEmpresa(null, () => {
    lista = db.prepare("SELECT * FROM antenas WHERE compartida_con IS NOT NULL AND compartida_con != '[]'").all()
      .filter((a) => { try { return JSON.parse(a.compartida_con).includes(empresaId); } catch { return false; } })
      .map((a) => ({ id: a.id, nombre: a.nombre, tipo: a.tipo, ip: a.ip, modelo: a.modelo, error: a.error, ultima_ts: a.ultima_ts, d: a.ultima ? JSON.parse(a.ultima) : null, caida: caidas.caidoDesde('antena', a.id) }));
  });
  return lista;
}
const soloPrincipal = (req, res, next) => {
  if (!req.usuario) return res.redirect('/login');
  if (!req.esAdminPrincipal) return res.status(403).render('403');
  next();
};
app.get('/empresas', soloPrincipal, (req, res) => {
  if (empresaActual()) return conEmpresa(null, () => res.redirect('/empresas')); // se administra desde la principal
  const lista = empresas().map((e) => {
    let datos = {};
    try { conEmpresa(e.id, () => { datos = {
      clientes: db.prepare("SELECT COUNT(*) n FROM clientes WHERE estado != 'retirado'").get().n,
      activos: db.prepare("SELECT COUNT(*) n FROM clientes WHERE estado = 'activo'").get().n,
      routers: db.prepare('SELECT nombre FROM routers ORDER BY nombre').all().map((x) => x.nombre),
      usuarios: db.prepare('SELECT nombre, usuario FROM usuarios WHERE espejo_de IS NULL AND activo = 1 ORDER BY nombre').all(),
      caidos: caidas.todosCaidos().length,
    }; }); } catch (er) { datos.error = er.message; }
    let cuenta = null; try { cuenta = sus.cuenta(e.id); } catch { /* nada */ }
    return { ...e, ...datos, cuenta, logo: fs.existsSync(emp.archivoLogo(e.id, 'logo')), act: emp.actividad(e) };
  });
  const routers = db.prepare('SELECT id, nombre FROM routers ORDER BY nombre').all();
  const previa = req.query.mover ? (() => { try { return { ...emp.vistaPrevia(Number(req.query.mover)), router_id: Number(req.query.mover), empresa_id: Number(req.query.a) || null }; } catch (er) { return { error: er.message }; } })() : null;
  const clientesPrincipal = db.prepare("SELECT id, codigo, nombre FROM clientes WHERE estado != 'retirado' ORDER BY nombre").all();
  const equipoPrincipal = db.prepare('SELECT u.id, u.nombre, u.usuario, r.nombre rol, r.sistema FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1 AND u.espejo_de IS NULL AND u.id != ? ORDER BY u.nombre').all(req.usuario.id);
  res.render('empresas', { titulo: 'Empresas', lista, routers, previa, clientesPrincipal, equipoPrincipal, instruccionesCobro: sus.instrucciones(), planesSaas: sus.planes(), descAnual: sus.DESC_ANUAL(), nuevas: sus.ajustesNuevas(), registro: registroAbierto(), host: `${req.secure || req.get('x-forwarded-proto') === 'https' || !/localhost|127\.0\.0\.1/.test(req.get('host')) ? 'https' : 'http'}://${req.get('host')}`, filtro: ['activas', 'inactivas'].includes(req.query.f) ? req.query.f : '', diasInactiva: emp.DIAS_INACTIVA });
});
app.post('/empresas', soloPrincipal, (req, res) => {
  try { const id = emp.crear({ nombre: req.body.nombre, dueno: req.body.dueno, telefono: req.body.telefono }); flash(req, 'ok', `Empresa creada con tus planes, zonas, roles y diseño de factura. Entra a ella para ajustar sus datos y crear el usuario de su dueño.`); return res.redirect(`/empresas#e${id}`); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect('/empresas');
});
app.post('/empresas/:id/cliente', soloPrincipal, (req, res) => {
  const e = empresas().find((x) => x.id === Number(req.params.id));
  const cid = Number(req.body.cliente_id) || null;
  if (e) { dbPrincipal.prepare('UPDATE empresas SET cliente_id = ? WHERE id = ?').run(cid, e.id); flash(req, 'ok', cid ? 'Cliente mayorista guardado: en su ficha verás el estado del servidor de la empresa.' : 'Ya no tiene cliente mayorista.'); }
  res.redirect(`/empresas#e${req.params.id}`);
});
app.post('/empresas/:id/usuarios', soloPrincipal, (req, res) => {
  try {
    const ids = [].concat(req.body.usuarios || []).map(Number).filter(Boolean);
    if (Number(req.body.admin) && !ids.includes(Number(req.body.admin))) ids.push(Number(req.body.admin)); // el administrador también se pasa
    if (!ids.length) throw new Error('Marca a quién vas a pasar');
    const h = emp.moverUsuarios(ids, Number(req.params.id), req.usuario.id, { adminId: Number(req.body.admin) || null });
    flash(req, 'ok', `${h.join(', ')} ya ${h.length > 1 ? 'entran' : 'entra'} a la otra empresa con su mismo usuario y contraseña. En la tuya ${h.length > 1 ? 'quedaron desactivados' : 'quedó desactivado'}.`);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/empresas#e${req.params.id}`);
});
app.post('/empresas/:id/logo', soloPrincipal, express.json({ limit: '6mb' }), (req, res) => {
  try { emp.guardarLogo(Number(req.params.id), req.body.imagen, req.body.menu); res.json({ ok: true }); } catch (e) { res.json({ error: e.message }); }
});
app.post('/empresas/:id/mover', soloPrincipal, (req, res) => {
  try {
    if (String(req.body.confirmar || '').trim().toUpperCase() !== 'MOVER') throw new Error('Escribe MOVER para confirmar');
    const r = emp.moverRouter(Number(req.body.router_id), Number(req.params.id));
    flash(req, 'ok', `Listo: ${r.router} y todo lo suyo ya está en la otra empresa (${r.movidos.clientes || 0} clientes, ${r.movidos.antenas || 0} antenas, ${r.movidos.facturas || 0} facturas). Se guardó una copia de antes por si hay que volver atrás.`);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/empresas');
});
// Entrar a una empresa (administrador principal) y volver
app.post('/empresas/:id/entrar', soloPrincipal, (req, res) => {
  const e = empresas().find((x) => x.id === Number(req.params.id));
  if (!e) { flash(req, 'error', 'Esa empresa no existe'); return res.redirect('/empresas'); }
  const principalId = req.session.principalId || req.usuario.id;
  const admin = dbPrincipal.prepare('SELECT * FROM usuarios WHERE id = ?').get(principalId);
  const u = emp.espejo(e.id, admin);
  req.session.principalId = principalId; req.session.empresaId = e.id; req.session.staffId = u.id;
  conEmpresa(e.id, () => registrar('Entró el administrador principal', { usuario_id: u.id }));
  res.redirect('/');
});
app.post('/empresas/salir', (req, res) => {
  if (req.session.principalId) { req.session.staffId = req.session.principalId; delete req.session.principalId; delete req.session.empresaId; }
  res.redirect('/');
});
// Mensualidad de cada empresa por usar el sistema (solo el administrador principal)
const empresaOk = (req, res, next) => { if (!dbPrincipal.prepare('SELECT 1 FROM empresas WHERE id = ?').get(Number(req.params.id))) { flash(req, 'error', 'Esa empresa no existe'); return res.redirect('/empresas'); } next(); };
const aMensualidad = (req, res) => res.redirect(`/empresas/${req.params.id}/mensualidad`);
app.get('/empresas/:id/mensualidad', soloPrincipal, empresaOk, (req, res) => {
  try { sus.subirPlan(Number(req.params.id)); } catch { /* se revisa luego */ }
  const c = sus.cuenta(Number(req.params.id));
  res.render('empresa_mensualidad', { titulo: 'Mensualidad', c, hoy: sus.hoy(), planesSaas: sus.planes(), nombreMes: sus.nombreMes, anual: c.modo === 'gratis' ? null : sus.cotizarAnual(c.empresa.id) });
});
app.post('/empresas/:id/mensualidad', soloPrincipal, empresaOk, (req, res) => {
  try {
    sus.guardarAjustes(Number(req.params.id), req.body);
    const subio = sus.subirPlan(Number(req.params.id));
    const ce = sus.cuenta(Number(req.params.id));
    if (subio) { flash(req, 'ok', `Guardado, pero tiene ${ce.activosAhora} clientes activos: pasó solo al plan ${subio.nombre}.`); return aMensualidad(req, res); }
    flash(req, 'ok', { gratis: `Guardado: usa el sistema gratis${ce.plan ? ' con el plan ' + ce.plan.nombre : ''}. No se le factura ni le sale aviso.${ce.limite ? ` Si pasa de ${ce.limite} clientes activos te aviso para cambiarle el plan.` : ''}`, prueba: `Guardado: gratis hasta el ${fmtFecha(req.body.cobro_gratis_hasta)}; después se le factura sola cada mes.` }[ce.modo] || 'Guardado. Se le factura sola cada mes.');
  } catch (e) { flash(req, 'error', e.message); }
  aMensualidad(req, res);
});
app.post('/empresas/:id/mensualidad/anual', soloPrincipal, empresaOk, (req, res) => {
  try { const r = sus.facturarAnual(Number(req.params.id)); flash(req, 'ok', `Factura anual hecha: ${res.locals.dinero(r.monto)} (${r.pct}% de descuento), de ${sus.nombreMes(r.desde)} a ${sus.nombreMes(r.hasta)}. Esos meses ya no se facturan aparte.`); } catch (e) { flash(req, 'error', e.message); }
  aMensualidad(req, res);
});
app.post('/empresas/:id/mensualidad/facturar', soloPrincipal, empresaOk, (req, res) => {
  try { sus.facturar(Number(req.params.id), sus.mesDe(sus.hoy()), { forzar: true }); flash(req, 'ok', `Factura de ${sus.nombreMes(sus.mesDe(sus.hoy()))} hecha con los clientes activos de hoy.`); } catch (e) { flash(req, 'error', e.message); }
  aMensualidad(req, res);
});
app.post('/empresas/:id/mensualidad/pago', soloPrincipal, empresaOk, (req, res) => {
  try {
    const m = sus.registrarPago(Number(req.params.id), req.body, req.session.principalId || req.usuario.id);
    const c = sus.cuenta(Number(req.params.id));
    flash(req, 'ok', `Pago de ${res.locals.dinero(m)} guardado. ${c.debe > 0 ? `Todavía debe ${res.locals.dinero(c.debe)}.` : 'Quedó al día.'}`);
  } catch (e) { flash(req, 'error', e.message); }
  aMensualidad(req, res);
});
app.post('/empresas/:id/mensualidad/pagos/:pid/anular', soloPrincipal, empresaOk, (req, res) => {
  flash(req, sus.anularPago(req.params.id, req.params.pid) ? 'ok' : 'error', 'Pago anulado.'); aMensualidad(req, res);
});
app.post('/empresas/:id/mensualidad/facturas/:fid/anular', soloPrincipal, empresaOk, (req, res) => {
  flash(req, sus.anularFactura(req.params.id, req.params.fid) ? 'ok' : 'error', 'Factura anulada. Si quieres, hazla de nuevo con "Facturar este mes ahora".'); aMensualidad(req, res);
});
app.post('/empresas/:id/mensualidad/prorroga', soloPrincipal, empresaOk, (req, res) => {
  const f = sus.prorroga(req.params.id, req.body.fecha);
  flash(req, 'ok', f ? `No se bloquea hasta el ${fmtFecha(f)}.` : 'Prórroga quitada.'); aMensualidad(req, res);
});
app.post('/empresas/nuevas', soloPrincipal, (req, res) => {
  sus.guardarNuevas(req.body.plan_id, req.body.dias);
  dbPrincipal.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('saas_registro', ?)").run(req.body.registro ? '1' : '0');
  flash(req, 'ok', 'Guardado: así empiezan las empresas nuevas.'); res.redirect('/empresas#nuevas');
});
app.post('/empresas/:id/eliminar', soloPrincipal, (req, res) => {
  try { const r = emp.eliminar(Number(req.params.id), req.body.confirmar); flash(req, 'ok', `${r.nombre} eliminada. Su base quedó guardada aparte por si hace falta recuperarla.${r.vueltos.length ? ' Vuelven a tu equipo: ' + r.vueltos.join(', ') + '.' : ''}`); return res.redirect('/empresas'); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/empresas#e${req.params.id}`);
});
app.post('/empresas/:id/contacto', soloPrincipal, (req, res) => {
  const t = (x, n) => String(x || '').trim().slice(0, n) || null, b = req.body;
  dbPrincipal.prepare('UPDATE empresas SET dueno = ?, telefono = ?, correo = ?, ubicacion = ? WHERE id = ?').run(t(b.dueno, 80), t(b.telefono, 30), t(b.correo, 120), t(b.ubicacion, 80), Number(req.params.id));
  flash(req, 'ok', 'Datos del dueño guardados.'); res.redirect(`/empresas#e${req.params.id}`);
});
app.post('/empresas/planes', soloPrincipal, (req, res) => {
  try { sus.guardarPlan(null, req.body); flash(req, 'ok', `Plan ${req.body.nombre} creado. Asígnalo en la Mensualidad de cada empresa.`); } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/empresas#planes');
});
app.post('/empresas/planes/:pid', soloPrincipal, (req, res) => {
  try { sus.guardarPlan(Number(req.params.pid), req.body); flash(req, 'ok', `Plan ${req.body.nombre} guardado. Las empresas con este plan pasan al precio nuevo desde su próxima factura.`); } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/empresas#planes');
});
app.post('/empresas/planes/:pid/borrar', soloPrincipal, (req, res) => {
  try { sus.borrarPlan(Number(req.params.pid)); flash(req, 'ok', 'Plan borrado.'); } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/empresas#planes');
});
app.post('/empresas/instrucciones', soloPrincipal, (req, res) => {
  sus.guardarInstrucciones(req.body.instrucciones);
  if (req.body.desc_anual !== undefined) { const v = Math.min(50, Math.max(0, Number(req.body.desc_anual) || 0)); dbPrincipal.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('saas_desc_anual', ?)").run(String(v)); }
  flash(req, 'ok', 'Guardado.'); res.redirect('/empresas#cobro');
});

// Logo de la empresa actual (si no tiene propio, el de siempre)
app.get('/marca/:archivo', (req, res) => {
  const e = empresaActual() || empresas().find((x) => x.id === Number(req.query.e)) || null, tipo = req.params.archivo === 'logo-menu.png' ? 'menu' : 'logo';
  const f = emp.archivoLogo(e ? e.id : 0, tipo);
  if (fs.existsSync(f)) return res.sendFile(f);
  res.sendFile(path.join(__dirname, '..', 'public', tipo === 'menu' ? 'logo-menu.png' : 'logo.png'));
});

app.use((req, res) => res.status(404).render('403', { mensaje: 'Página no encontrada' }));

// Corte automático: revisa cada hora (solo actúa si está encendido en Configuración).
// Una sola vez en cada empresa: Atención en oficina y Cobros en la calle pasan a tener su propio permiso.
// La secretaria (inicio en oficina) queda solo con oficina; el cobrador (inicio en la calle) solo con la calle; los demás con los dos.
paraCadaEmpresa(() => {
  if (config().mig_cobros_2712) return;
  const dar = (lista, inicio) => {
    const s = new Set(lista), cobra = s.has('pagos.registrar'), atiende = cobra || s.has('instalaciones.vender');
    if (inicio === '/cobros') { if (cobra) s.add('cobros.calle'); }
    else if (inicio === '/oficina') { if (atiende) s.add('cobros.oficina'); }
    else { if (cobra) s.add('cobros.calle'); if (atiende) s.add('cobros.oficina'); }
    return [...s];
  };
  for (const r of db.prepare('SELECT * FROM roles WHERE sistema = 0').all()) {
    try { db.prepare('UPDATE roles SET permisos = ? WHERE id = ?').run(JSON.stringify(dar(JSON.parse(r.permisos), r.inicio)), r.id); } catch { /* rol dañado */ }
  }
  for (const u of db.prepare('SELECT u.id, u.permisos_propios, u.inicio, r.inicio rol_inicio FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.permisos_propios IS NOT NULL').all()) {
    try { db.prepare('UPDATE usuarios SET permisos_propios = ? WHERE id = ?').run(JSON.stringify(dar(JSON.parse(u.permisos_propios), u.inicio || u.rol_inicio)), u.id); } catch { /* nada */ }
  }
  db.prepare("INSERT INTO config (clave, valor) VALUES ('mig_cobros_2712', '1') ON CONFLICT(clave) DO UPDATE SET valor = '1'").run();
});
// Una sola vez en cada empresa (pedido del dueño, dic 2026): facturas automáticas el 25 a las 12 a. m. y Días de uso desde el día 10
paraCadaEmpresa(() => {
  if (config().mig_fac_2612) return;
  const up = db.prepare('INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor');
  for (const [k, v] of [['facturacion_automatica', '1'], ['facturacion_hora', '0'], ['fac_dias_uso', '1'], ['fac_dias_uso_desde', '10'], ['mig_fac_2612', '1']]) up.run(k, v);
  fac.metodoGeneral(); // la empresa que no tenía métodos recibe el General
  db.prepare("UPDATE metodos_facturacion SET dia_factura = 25 WHERE nombre = 'General'").run();
});
setInterval(() => paraCadaEmpresa(() => sv.corteAutomatico()), 60 * 60 * 1000);
// Facturas automáticas: se revisa cada 10 minutos para respetar la hora puesta en Facturación.
setInterval(() => paraCadaEmpresa(() => { try { sv.facturarAutomatico(); } catch (e) { if (!/no such table/.test(e.message)) console.error('Facturas automáticas:', e.message); } }), 10 * 60 * 1000);
// Correos: cada minuto se envía lo que está en cola; cada hora se revisan recordatorios y facturas vencidas
setInterval(() => paraCadaEmpresa(() => correo.enviarPendientes()), 60 * 1000);
// WhatsApp: al abrir, la IA contesta lo que quedó para el día siguiente
// Chats repetidos de WhatsApp (número y código interno): se juntan al arrancar
setTimeout(() => paraCadaEmpresa(() => { try { const n = wa.limpiarDuplicados(); if (n) console.log('WhatsApp: chats repetidos juntados:', n); } catch (e) { if (!/no such table/.test(e.message)) console.error('WhatsApp duplicados:', e.message); } }), 15000);
setInterval(() => paraCadaEmpresa(() => { try { wa.reintentarAudios().catch((e) => console.error('WhatsApp audios:', e.message)); } catch { /* sin tablas */ } }), 3 * 60 * 1000);
setInterval(() => paraCadaEmpresa(() => { try { wa.contestarPendientes().catch((e) => console.error('WhatsApp pendientes:', e.message)); } catch (e) { if (!/no such table/.test(e.message)) console.error('WhatsApp pendientes:', e.message); } }), 60 * 1000);
// Alarmas de caídas sin ver: se repiten al celular cada tantos minutos (lo elige cada usuario)
setInterval(() => paraCadaEmpresa(() => { try { require('./alarmas').repetir(); } catch (e) { if (!/no such table/.test(e.message)) console.error('Alarmas:', e.message); } }), 60 * 1000);
setInterval(() => paraCadaEmpresa(() => correo.revisarAvisos()), 60 * 60 * 1000);

// Mensualidad de las empresas: cada hora revisa si ya toca facturar el mes
setInterval(() => { try { sus.revisar(); } catch (e) { console.error('Mensualidad:', e.message); } }, 60 * 60 * 1000);

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  tr.iniciar();
  acs.iniciar();
  setTimeout(() => waQr.iniciarTodas().catch((e) => console.error('WhatsApp QR:', e.message)), 5000); // vuelve a conectar el WhatsApp vinculado
  pl.iniciar();
  ant.iniciar();
  olt.iniciar();
  respaldos.iniciar();
  setTimeout(() => vpn.resincronizar().catch((e) => console.error('VPN:', e.message)), 15000);
  setTimeout(() => { try { require('./empresas').revisarZonas(); } catch (e) { console.error('Zonas:', e.message); } }, 5000);
  setTimeout(() => { try { require('./empresas').revisarPropios(); } catch (e) { console.error('Datos propios:', e.message); } }, 6000);
  setTimeout(() => require('./db').paraCadaEmpresa(() => { fib.tiposFibra(); fib.unirOltUnica(); }), 7000); // tipos de fibra de ejemplo; la central se une a la única OLT
  setTimeout(() => require('./db').paraCadaEmpresa(() => { const x = require('./instalaciones'); x.permisoTecnicos(); x.permisoCobradores(); }), 8000); // los técnicos pueden cerrar instalaciones
  setTimeout(() => { try { sus.revisar(); } catch (e) { console.error('Mensualidad:', e.message); } }, 20000);
  setTimeout(() => { try { require('./empresas').aplicarLogosGuardados(); } catch (e) { console.error('Logos:', e.message); } }, 3000);
  // Una vez: los IP Binding creados como "regular" se pasan a "bypassed" (si no, al cliente le sale el hotspot)
  setTimeout(() => paraCadaEmpresa(async () => {
    if (config().arreglo_bindings_bypassed === '1') return;
    let todoOk = true;
    for (const r of db.prepare("SELECT * FROM routers WHERE simulacion = 0 AND amarre LIKE '%binding%'").all()) {
      try {
        const l = await conTimeout(mk.arreglarBindings(r), 30000);
        if (l.length) registrar('IP Binding corregidos', { detalle: `${r.nombre}: ${l.length} pasados a bypassed (${l.join(', ')})` });
      } catch (e) { todoOk = false; console.error('Bindings', r.nombre, e.message); }
    }
    if (todoOk) db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('arreglo_bindings_bypassed', '1')").run();
  }), 25000);
  app.listen(PORT, () => console.log(`AuraNet en http://localhost:${PORT}`));
}
module.exports = app;
