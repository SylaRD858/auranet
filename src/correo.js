// Correos desde AuraNet con el Gmail de cada empresa (contraseña de aplicación de Google, gratis ~500 al día).
// Todo pasa por una cola: se guarda el correo y un ciclo cada minuto lo envía (pocos a la vez, para no pasar el límite).
const { db, config, permisosDeRol } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS correos (id INTEGER PRIMARY KEY, para TEXT NOT NULL, asunto TEXT NOT NULL, html TEXT NOT NULL, tipo TEXT, ref TEXT,
  estado TEXT NOT NULL DEFAULT 'pendiente', intentos INTEGER NOT NULL DEFAULT 0, error TEXT, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')), enviado TEXT)`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS correos_unico ON correos (tipo, ref) WHERE ref IS NOT NULL');
if (!db.prepare('PRAGMA table_info(usuarios)').all().some((c) => c.name === 'email')) db.exec('ALTER TABLE usuarios ADD COLUMN email TEXT');
if (!db.prepare('PRAGMA table_info(correos)').all().some((c) => c.name === 'adjunto')) db.exec('ALTER TABLE correos ADD COLUMN adjunto TEXT'); // {"tipo":"factura"|"recibo","id":n}: el PDF se arma al enviar

const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const valido = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || '').trim());
const activo = () => { const c = config(); return c.correo_activo === '1' && valido(c.correo_usuario) && !!c.correo_clave; };
const quiere = (k) => config()[k] !== '0';
const dinero = (n) => `${config().moneda || 'RD$'} ${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fecha = (f) => (f ? String(f).slice(0, 10).split('-').reverse().join('/') : '');
const hoy = () => new Date().toLocaleDateString('en-CA');
const nom = (n) => String(n || '').split(/\s+/)[0];

// Correo con la marca de la empresa
function plantilla(titulo, cuerpo, boton) {
  const c = config(), color = /^#[0-9a-f]{6}$/i.test(c.fac_color || '') ? c.fac_color : '#1f6feb';
  return `<!DOCTYPE html><html><body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<div style="max-width:560px;margin:0 auto;padding:20px">
<div style="background:${color};color:#fff;border-radius:12px 12px 0 0;padding:16px 20px;font-size:18px;font-weight:bold">${esc(c.nombre_empresa || 'Tu internet')}</div>
<div style="background:#fff;border-radius:0 0 12px 12px;padding:20px;line-height:1.5">
<h2 style="margin:0 0 12px;font-size:20px">${esc(titulo)}</h2>${cuerpo}
${boton ? `<p style="margin:20px 0 4px"><a href="${esc(boton.url)}" style="background:${color};color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px;display:inline-block;font-weight:bold">${esc(boton.texto)}</a></p>` : ''}
</div>
<p style="color:#64748b;font-size:12px;text-align:center;margin-top:12px">${esc([c.fac_telefono, c.fac_email, c.fac_web].filter(Boolean).join(' · '))}</p>
</div></body></html>`;
}
const tabla = (filas) => `<table style="width:100%;border-collapse:collapse;margin:8px 0">${filas.map(([a, b, fuerte]) => `<tr><td style="padding:6px 0;border-bottom:1px solid #e2e8f0;color:#475569">${esc(a)}</td><td style="padding:6px 0;border-bottom:1px solid #e2e8f0;text-align:right;${fuerte ? 'font-weight:bold;font-size:17px' : ''}">${esc(b)}</td></tr>`).join('')}</table>`;
const formasPago = () => { const l = String(config().fac_formas_pago || '').split('\n').map((x) => x.trim()).filter(Boolean); return l.length ? `<div style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:8px;padding:10px 12px;margin-top:12px;font-size:14px"><b>Puedes pagar a:</b>${l.map((x) => `<div>${esc(x)}</div>`).join('')}</div>` : ''; };
const portal = () => { const u = config().url_publica; return u ? { texto: 'Ver mi cuenta', url: u.replace(/\/$/, '') + '/portal' } : null; };

function encolar({ para, asunto, html, tipo = null, ref = null, adjunto = null }) {
  if (!activo() || !valido(para)) return null;
  try { return Number(db.prepare('INSERT INTO correos (para, asunto, html, tipo, ref, adjunto) VALUES (?, ?, ?, ?, ?, ?)').run(String(para).trim(), asunto, html, tipo, ref == null ? null : String(ref), adjunto ? JSON.stringify(adjunto) : null).lastInsertRowid); }
  catch (e) { if (/UNIQUE/.test(e.message)) return null; throw e; } // ya se envió ese aviso
}

// ---------- plantillas editables (Plantillas de correo) ----------
// Cada correo: asunto, título y texto con variables {así}. El detalle (tabla), las formas de pago y el botón los pone AuraNet.
const PLANTILLAS = {
  factura: { nombre: 'Factura nueva', para: 'Cliente', cuando: 'Cuando se le genera una factura', formas: true, boton: true,
    asunto: 'Tu factura {numero} de {empresa}', titulo: 'Hola {nombre}, tu factura está lista', texto: 'Factura {numero} · código de cliente {codigo}. Paga a más tardar el {paga_hasta}.',
    vars: ['nombre', 'codigo', 'numero', 'monto', 'paga_hasta', 'empresa'] },
  recibo: { nombre: 'Recibo de pago', para: 'Cliente', cuando: 'Cuando se registra su pago', formas: false, boton: true,
    asunto: 'Recibimos tu pago de {monto}', titulo: 'Gracias por tu pago, {nombre}', texto: 'Recibimos tu pago de {monto} el {fecha}. Te queda por pagar: {deuda}.',
    vars: ['nombre', 'codigo', 'monto', 'fecha', 'metodo', 'deuda', 'empresa'] },
  recordatorio: { nombre: 'Recordatorio de pago', para: 'Cliente', cuando: 'Unos días antes de que venza su factura', formas: true, boton: true,
    asunto: 'Tu factura vence el {vence}', titulo: 'Hola {nombre}, te recordamos tu pago', texto: 'Tu factura {numero} de {monto} vence el {vence}. Paga a tiempo para no quedarte sin servicio.',
    vars: ['nombre', 'codigo', 'numero', 'monto', 'vence', 'empresa'] },
  vencida: { nombre: 'Factura vencida', para: 'Cliente', cuando: 'Cuando vence su factura sin pagar', formas: true, boton: true,
    asunto: 'Tienes una factura vencida', titulo: 'Hola {nombre}, tu factura venció', texto: 'Tu factura {numero} de {monto} venció el {vence}. Paga lo antes posible para evitar el corte del servicio. Si ya pagaste, repórtalo en tu cuenta con la foto del comprobante.',
    vars: ['nombre', 'codigo', 'numero', 'monto', 'vence', 'empresa'] },
  corte: { nombre: 'Servicio suspendido', para: 'Cliente', cuando: 'Cuando se le corta por falta de pago', formas: true, boton: true,
    asunto: 'Tu servicio de internet fue suspendido', titulo: 'Hola {nombre}, tu servicio está suspendido', texto: 'Tu servicio se suspendió por falta de pago. Debes {deuda}. Cuando pagues se reconecta.',
    vars: ['nombre', 'codigo', 'deuda', 'empresa'] },
  acceso: { nombre: 'Acceso al portal', para: 'Cliente', cuando: 'Al enviarle su acceso (por correo y también por WhatsApp)', formas: false, boton: true,
    asunto: 'Tu acceso a Mi cuenta de {empresa}', titulo: 'Hola {nombre}', texto: 'Este es tu acceso a Mi cuenta de {empresa}:\n{portal}\n\nEntra con tu teléfono ({telefono}) o tu código {codigo}\nPIN: {pin}\n\nAhí puedes ver lo que debes, tus facturas, reportar un pago o una avería y ver tu WiFi.',
    vars: ['nombre', 'codigo', 'telefono', 'pin', 'portal', 'empresa'] },
  personal: { nombre: 'Aviso al personal', para: 'Equipo', cuando: 'Pagos reportados, tickets, caídas…', formas: false, boton: true,
    asunto: '{aviso}', titulo: '{aviso}', texto: '{detalle}', vars: ['aviso', 'detalle', 'empresa'] },
};
const EJEMPLO = { nombre: 'María', codigo: 'C0012', numero: 'F-000245', monto: 'RD$ 900.00', paga_hasta: '14/01/2027', vence: '15/01/2027', fecha: '15/12/2026', metodo: 'transferencia',
  deuda: 'RD$ 0.00', telefono: '809-555-1234', pin: '482915', portal: 'https://tuisp.com/portal', aviso: 'Pago reportado', detalle: 'C0012 María reportó un pago de RD$ 900.00.' };
function tpl(k) {
  const d = PLANTILLAS[k], c = config(), v = (x) => c['tpl_' + k + '_' + x];
  return { ...d, asunto: v('asunto') || d.asunto, titulo: v('titulo') || d.titulo, texto: v('texto') || d.texto,
    formas: v('formas') != null ? v('formas') === '1' : d.formas, boton: v('boton') != null ? v('boton') === '1' : d.boton, cambiada: !!(v('asunto') || v('titulo') || v('texto')) };
}
const llenar = (t, vars) => String(t || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
// Arma el correo de una plantilla: { asunto, html }
function armar(k, vars, { detalle = '', boton = null } = {}) {
  const t = tpl(k), v = { empresa: config().nombre_empresa || 'tu internet', ...vars };
  const cuerpo = `<p style="white-space:pre-line">${esc(llenar(t.texto, v))}</p>${detalle}${t.formas ? formasPago() : ''}`;
  return { asunto: llenar(t.asunto, v).replace(/\s+/g, ' ').trim(), html: plantilla(llenar(t.titulo, v), cuerpo, t.boton ? boton || (k === 'personal' ? null : portal()) : null) };
}
function guardarPlantilla(k, b) {
  if (!PLANTILLAS[k]) throw new Error('Esa plantilla no existe');
  const up = db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)'), d = PLANTILLAS[k];
  for (const x of ['asunto', 'titulo', 'texto']) { const val = String(b[x] ?? '').trim().slice(0, x === 'texto' ? 3000 : 200); up.run('tpl_' + k + '_' + x, val && val !== d[x] ? val : ''); }
  up.run('tpl_' + k + '_formas', b.formas ? '1' : '0'); up.run('tpl_' + k + '_boton', b.boton ? '1' : '0');
}
function restaurarPlantilla(k) { db.prepare("DELETE FROM config WHERE clave LIKE ?").run('tpl_' + k + '_%'); }
// Vista previa con datos de ejemplo (y lo que se está escribiendo, sin guardar)
function vistaPrevia(k, b) {
  if (!PLANTILLAS[k]) throw new Error('Esa plantilla no existe');
  const d = PLANTILLAS[k], t = { ...tpl(k), ...(b ? { asunto: b.asunto ?? '', titulo: b.titulo ?? '', texto: b.texto ?? '', formas: !!b.formas, boton: !!b.boton } : {}) };
  const v = { empresa: config().nombre_empresa || 'tu internet', ...EJEMPLO };
  const detalle = k === 'factura' ? tabla([['Internet · enero 2027', v.monto], ['Total', v.monto, true]]) : k === 'recibo' ? tabla([['Fecha', v.fecha], ['Método', v.metodo], ['Monto', v.monto, true]]) : '';
  const base = (config().url_publica || '').replace(/\/$/, '');
  return { asunto: llenar(t.asunto || d.asunto, v), html: plantilla(llenar(t.titulo || d.titulo, v), `<p style="white-space:pre-line">${esc(llenar(t.texto || d.texto, v))}</p>${detalle}${t.formas ? formasPago() : ''}`, t.boton ? { texto: k === 'personal' ? 'Abrir en AuraNet' : 'Ver mi cuenta', url: (base || 'https://tuisp.com') + '/portal' } : null) };
}

// ---------- al cliente ----------
function factura(f) {
  if (!quiere('correo_factura')) return;
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(f.cliente_id); if (!c || !valido(c.email)) return;
  const lineas = db.prepare('SELECT * FROM factura_lineas WHERE factura_id = ? ORDER BY orden').all(f.id);
  const filas = (lineas.length ? lineas.map((l) => [l.concepto, dinero(l.monto)]) : [[f.descripcion, dinero(f.monto)]]).concat([['Total', dinero(f.monto), true], ['Paga a más tardar', fecha(new Date(new Date(f.vence + 'T12:00:00').getTime() - 864e5).toLocaleDateString('en-CA'))]]);
  const ph = fecha(new Date(new Date(f.vence + 'T12:00:00').getTime() - 864e5).toLocaleDateString('en-CA'));
  encolar({ para: c.email, tipo: 'factura', ref: f.id, adjunto: { tipo: 'factura', id: f.id }, ...armar('factura', { nombre: nom(c.nombre), codigo: c.codigo, numero: f.numero || '', monto: dinero(f.monto), paga_hasta: ph }, { detalle: tabla(filas) }) });
}
function reenviarFactura(f) {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(f.cliente_id);
  if (!c || !valido(c.email)) throw new Error('El cliente no tiene un correo válido');
  if (!activo()) throw new Error('El correo no está configurado (Correo (Gmail))');
  const lineas = db.prepare('SELECT * FROM factura_lineas WHERE factura_id = ? ORDER BY orden').all(f.id);
  const ph = fecha(new Date(new Date(f.vence + 'T12:00:00').getTime() - 864e5).toLocaleDateString('en-CA'));
  const filas = (lineas.length ? lineas.map((l) => [l.concepto, dinero(l.monto)]) : [[f.descripcion, dinero(f.monto)]]).concat([['Total', dinero(f.monto), true], ['Paga a más tardar', ph]]);
  const id = encolar({ para: c.email, tipo: 'factura_reenvio', ref: `${f.id}-${Date.now()}`, adjunto: { tipo: 'factura', id: f.id },
    ...armar('factura', { nombre: nom(c.nombre), codigo: c.codigo, numero: f.numero || '', monto: dinero(f.monto), paga_hasta: ph }, { detalle: tabla(filas) }) });
  if (!id) throw new Error('No se pudo poner en la cola de correos');
  return c.email;
}
function recibo(pagoId) {
  if (!quiere('correo_recibo')) return;
  const p = db.prepare('SELECT pg.*, c.nombre, c.email, c.codigo FROM pagos pg JOIN clientes c ON c.id = pg.cliente_id WHERE pg.id = ?').get(pagoId);
  if (!p || !valido(p.email)) return;
  const d = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(monto - pagado), 0) t FROM facturas WHERE cliente_id = ? AND estado = 'pendiente'").get(p.cliente_id);
  encolar({ para: p.email, tipo: 'recibo', ref: p.id, adjunto: { tipo: 'recibo', id: p.id }, ...armar('recibo', { nombre: nom(p.nombre), codigo: p.codigo, monto: dinero(p.monto), fecha: fecha(p.fecha), metodo: p.metodo || '', deuda: d.n ? dinero(d.t) : dinero(0) },
    { detalle: tabla([['Fecha', fecha(p.fecha)], ['Método', p.metodo || ''], ['Monto', dinero(p.monto), true], ['Te queda por pagar', d.n ? dinero(d.t) : 'Nada: estás al día']]) }) });
}
// Cada hora: recordatorio antes de vencer y aviso de factura vencida (una vez por factura)
function revisarAvisos() {
  if (!activo()) return;
  const c = config(), dias = Math.max(1, Math.min(15, Number(c.correo_dias) || 3)), h = hoy();
  const limite = new Date(Date.now() + dias * 864e5).toLocaleDateString('en-CA');
  const desde = new Date(Date.now() - 3 * 864e5).toLocaleDateString('en-CA'); // no se avisan deudas viejas de golpe
  const filas = db.prepare(`SELECT f.*, cl.email, cl.nombre, cl.codigo FROM facturas f JOIN clientes cl ON cl.id = f.cliente_id
    WHERE f.estado = 'pendiente' AND cl.estado != 'retirado' AND cl.email IS NOT NULL AND cl.email != '' AND f.vence BETWEEN ? AND ?`).all(desde, limite);
  for (const f of filas) {
    const v = { nombre: nom(f.nombre), codigo: f.codigo, numero: f.numero || '', monto: dinero(f.monto - (f.pagado || 0)), vence: fecha(f.vence) };
    if (f.vence > h && quiere('correo_recordatorio')) encolar({ para: f.email, tipo: 'recordatorio', ref: f.id, ...armar('recordatorio', v) });
    if (f.vence <= h && quiere('correo_vencida')) encolar({ para: f.email, tipo: 'vencida', ref: f.id, ...armar('vencida', v) });
  }
}
function corte(clienteId) {
  if (!quiere('correo_corte')) return;
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(clienteId); if (!c || !valido(c.email)) return;
  const d = db.prepare("SELECT COALESCE(SUM(monto - pagado), 0) t FROM facturas WHERE cliente_id = ? AND estado = 'pendiente'").get(c.id);
  encolar({ para: c.email, tipo: 'corte', ref: c.id + ':' + hoy(), ...armar('corte', { nombre: nom(c.nombre), codigo: c.codigo, deuda: dinero(d.t) }) });
}
function acceso(c, url) {
  if (!valido(c.email)) throw new Error('El cliente no tiene correo');
  if (!activo()) throw new Error('Primero configura el correo en Configuración');
  return encolar({ para: c.email, ...armar('acceso', varsAcceso(c, url)) });
}
const varsAcceso = (c, url) => ({ nombre: nom(c.nombre), codigo: c.codigo, telefono: c.telefono || '—', pin: c.portal_pin || '(tu contraseña)', portal: url });
// Mensaje de texto del acceso (para WhatsApp), con la misma plantilla
const textoAcceso = (c, url) => { const t = tpl('acceso'), v = { empresa: config().nombre_empresa || 'tu internet', ...varsAcceso(c, url) }; return llenar(t.titulo, v) + ', ' + llenar(t.texto, v).replace(/^\s+/, ''); };

// ---------- al personal (lo llama el aviso al teléfono: pagos reportados, tickets, caídas…) ----------
function personal(usuarioIds, titulo, texto, url) {
  if (!activo() || !quiere('correo_personal') || !usuarioIds || !usuarioIds.length) return;
  const base = (config().url_publica || '').replace(/\/$/, '');
  for (const u of db.prepare(`SELECT email FROM usuarios WHERE activo = 1 AND email IS NOT NULL AND email != '' AND id IN (${usuarioIds.map(Number).filter(Boolean).join(',') || 0})`).all())
    encolar({ para: u.email, ...armar('personal', { aviso: String(titulo || 'Aviso').replace(/[\u{1F300}-\u{1FAFF}]/gu, '').trim(), detalle: texto || '' }, { boton: base && url ? { texto: 'Abrir en el sistema', url: base + url } : null }) });
}
function avisarPersonal(permiso, titulo, texto, url) {
  const ids = db.prepare('SELECT u.*, r.permisos rol_permisos, r.sistema FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1').all().filter((u) => {
    if (u.sistema) return true; let p = permisosDeRol({ permisos: u.rol_permisos, sistema: u.sistema });
    if (u.permisos_propios) { try { p = JSON.parse(u.permisos_propios); } catch { /* rol */ } }
    return p.includes(permiso);
  }).map((u) => u.id);
  personal(ids, titulo, texto, url);
}

// ---------- envío ----------
let transportes = new Map();
function transporte() {
  const c = config(), k = c.correo_usuario + '|' + c.correo_clave;
  if (process.env.CORREO_PRUEBA) return require('nodemailer').createTransport({ jsonTransport: true }); // pruebas: no sale a internet
  if (!transportes.has(k)) transportes.set(k, require('nodemailer').createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: c.correo_usuario.trim(), pass: String(c.correo_clave).replace(/\s+/g, '') } }));
  return transportes.get(k);
}
const de = () => { const c = config(); return { name: c.correo_nombre || c.nombre_empresa || 'Sistema', address: c.correo_usuario.trim() }; };
async function enviarPendientes(max = 15) {
  if (!activo()) return 0;
  const l = db.prepare("SELECT * FROM correos WHERE estado = 'pendiente' ORDER BY id LIMIT ?").all(max);
  let n = 0;
  for (const m of l) {
    try {
      const attachments = [];
      if (m.adjunto && config().correo_pdf !== '0') {
        try { const a = JSON.parse(m.adjunto), pdf = require('./pdf'); const buf = a.tipo === 'factura' ? await pdf.facturaPdf(a.id) : await pdf.reciboPdf(a.id);
          attachments.push({ filename: (a.tipo === 'factura' ? 'Factura-' : 'Recibo-') + a.id + '.pdf', content: buf, contentType: 'application/pdf' }); } catch (e) { console.error('PDF del correo:', e.message); }
      }
      await transporte().sendMail({ from: de(), to: m.para, subject: m.asunto, html: m.html, attachments });
      db.prepare("UPDATE correos SET estado = 'enviado', enviado = datetime('now','localtime'), error = NULL WHERE id = ?").run(m.id); n++;
    } catch (e) {
      const auth = /auth|login|credentials|535|534/i.test(e.message);
      db.prepare("UPDATE correos SET intentos = intentos + 1, error = ?, estado = CASE WHEN intentos + 1 >= 3 THEN 'error' ELSE 'pendiente' END WHERE id = ?").run(e.message.slice(0, 300), m.id);
      if (auth) { db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('correo_error', ?)").run('Gmail no aceptó el correo o la contraseña de aplicación: ' + e.message.slice(0, 160)); break; }
    }
  }
  if (n) db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('correo_error', '')").run();
  return n;
}
async function probar(para) {
  if (!valido(config().correo_usuario) || !config().correo_clave) throw new Error('Escribe el Gmail y la contraseña de aplicación y guarda');
  transportes = new Map();
  await transporte().sendMail({ from: de(), to: para, subject: 'Prueba de correo de ' + (config().nombre_empresa || 'tu empresa'), html: plantilla('¡Funciona!', '<p>Este es un correo de prueba. Desde ahora el sistema puede enviar correos con esta cuenta.</p>') });
  db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('correo_error', '')").run();
}
const resumen = () => db.prepare("SELECT SUM(estado = 'pendiente') pendientes, SUM(estado = 'enviado' AND enviado >= datetime('now','localtime','-1 day')) hoy, SUM(estado = 'error') errores FROM correos").get();

module.exports = { reenviarFactura, PLANTILLAS, EJEMPLO, tpl, guardarPlantilla, restaurarPlantilla, vistaPrevia, textoAcceso, activo, valido, encolar, factura, recibo, revisarAvisos, corte, acceso, personal, avisarPersonal, enviarPendientes, probar, resumen, plantilla };
