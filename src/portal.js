// Portal del cliente: acceso con teléfono (o código) + PIN, pagos reportados con comprobante y averías.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { db, DATA_DIR, empresaActual, permisosDeRol, registrar } = require('./db');

const columna = (t, c, def) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
// PIN visible para el personal (para reenviarlo); se borra cuando el cliente pone su propia contraseña
columna('clientes', 'portal_pin', 'TEXT');
columna('clientes', 'portal_propia', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`CREATE TABLE IF NOT EXISTS pagos_reportados (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL, monto REAL NOT NULL, facturas TEXT,
  referencia TEXT, nota TEXT, foto TEXT, estado TEXT NOT NULL DEFAULT 'pendiente', motivo TEXT, pago_id INTEGER,
  creado TEXT NOT NULL DEFAULT (datetime('now','localtime')), revisado_por INTEGER, revisado TEXT)`);

const digitos = (t) => String(t || '').replace(/\D/g, '');
const ultimos10 = (t) => digitos(t).slice(-10);

// ---------- PIN ----------
function nuevoPin(clienteId) {
  const pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  db.prepare('UPDATE clientes SET portal_password_hash = ?, portal_pin = ?, portal_propia = 0 WHERE id = ?').run(bcrypt.hashSync(pin, 8), pin, Number(clienteId));
  return pin;
}
const hashPin = () => { const pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0'); return { pin, hash: bcrypt.hashSync(pin, 8) }; };
// A todos los que no tienen PIN y no pusieron su propia contraseña
function pinsFaltantes() {
  const l = db.prepare("SELECT id FROM clientes WHERE estado != 'retirado' AND portal_pin IS NULL AND portal_propia = 0").all();
  for (const c of l) nuevoPin(c.id);
  return l.length;
}
function contrasenaPropia(clienteId, nueva) {
  db.prepare('UPDATE clientes SET portal_password_hash = ?, portal_pin = NULL, portal_propia = 1 WHERE id = ?').run(bcrypt.hashSync(nueva, 10), Number(clienteId));
}

// Cliente de esta base que entra con ese dato (teléfono, código, usuario PPPoE o cédula) y esa clave
function buscarAcceso(base, dato, clave) {
  const q = String(dato || '').trim(), d = digitos(q), tel = d.length >= 7 ? d.slice(-10) : '';
  if (!q || !clave) return null;
  const cs = base.prepare(`SELECT * FROM clientes WHERE estado != 'retirado' AND portal_password_hash IS NOT NULL`).all()
    .filter((c) => lower(c.codigo) === lower(q) || (c.pppoe_usuario && c.pppoe_usuario === q) || (d.length >= 9 && digitos(c.cedula) === d)
      || (tel && (ultimos10(c.telefono) === tel || ultimos10(c.telefono2) === tel)));
  return cs.find((c) => bcrypt.compareSync(String(clave), c.portal_password_hash)) || null;
}
const lower = (t) => String(t || '').toLowerCase();

// Mensaje con el acceso, para WhatsApp o correo
function mensajeAcceso(c, cfg, url) { return require('./correo').textoAcceso(c, url); } // misma plantilla que el correo (Plantillas de correo)

// ---------- pagos reportados ----------
const carpeta = () => { const d = path.join(DATA_DIR, 'comprobantes', String((empresaActual() || {}).id || 0)); fs.mkdirSync(d, { recursive: true }); return d; };
function reportarPago(c, v) {
  const monto = Math.round(Number(String(v.monto || '').replace(/,/g, '')) * 100) / 100;
  if (!(monto > 0)) throw new Error('Escribe cuánto pagaste');
  if (db.prepare("SELECT COUNT(*) n FROM pagos_reportados WHERE cliente_id = ? AND estado = 'pendiente'").get(c.id).n >= 5) throw new Error('Ya tienes varios pagos por confirmar. Espera a que los revisemos.');
  const pend = new Set(db.prepare("SELECT id FROM facturas WHERE cliente_id = ? AND estado = 'pendiente'").all(c.id).map((f) => f.id));
  const facturas = (Array.isArray(v.facturas) ? v.facturas : []).map(Number).filter((id) => pend.has(id));
  let buf = null;
  if (v.foto) {
    const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(String(v.foto));
    if (!m) throw new Error('La foto no se pudo leer');
    buf = Buffer.from(m[2], 'base64');
    if (buf.length > 6 * 1024 * 1024) throw new Error('La foto es muy grande');
  }
  if (!buf && !String(v.referencia || '').trim()) throw new Error('Sube la foto del comprobante o escribe el número de la transferencia');
  // No repetir el mismo pago: la misma foto ya reportada, o el mismo monto por confirmar en las últimas 2 horas
  const ref = String(v.referencia || '').trim();
  for (const r of db.prepare("SELECT * FROM pagos_reportados WHERE cliente_id = ? AND estado IN ('pendiente','confirmado') ORDER BY id DESC LIMIT 30").all(c.id)) {
    let igualFoto = false;
    if (buf && r.foto) { try { igualFoto = fs.readFileSync(path.join(carpeta(), r.foto)).equals(buf); } catch { /* sin foto */ } }
    const igualRef = ref && r.referencia && r.referencia === ref;
    const reciente = r.estado === 'pendiente' && Math.abs(r.monto - monto) < 0.01 && db.prepare("SELECT ? >= datetime('now','localtime','-2 hours') ok").get(r.creado).ok;
    if (igualFoto || igualRef || reciente) {
      if (r.estado === 'confirmado') throw new Error('Ese comprobante ya lo recibimos y el pago ya está registrado.');
      return r.id; // ya está por confirmar: no se crea otro
    }
  }
  const id = Number(db.prepare('INSERT INTO pagos_reportados (cliente_id, monto, facturas, referencia, nota) VALUES (?, ?, ?, ?, ?)')
    .run(c.id, monto, JSON.stringify(facturas), String(v.referencia || '').trim().slice(0, 60) || null, String(v.nota || '').trim().slice(0, 300) || null).lastInsertRowid);
  if (buf) { const f = id + '.jpg'; fs.writeFileSync(path.join(carpeta(), f), buf); db.prepare('UPDATE pagos_reportados SET foto = ? WHERE id = ?').run(f, id); }
  registrar('Pago reportado por el cliente', { cliente_id: c.id, detalle: `${monto}${v.referencia ? ' · ref ' + v.referencia : ''}` });
  try { require('./tickets').avisar(conPermiso('pagos.registrar'), { titulo: '💵 Pago reportado', texto: `${c.codigo} ${c.nombre} reportó un pago de ${monto}. Revísalo para confirmarlo.`, url: '/pagos/reportados' }); } catch { /* sin avisos */ }
  return id;
}
const reportados = (estado = 'pendiente') => db.prepare(`SELECT r.*, c.codigo, c.nombre, c.telefono, u.nombre revisor FROM pagos_reportados r JOIN clientes c ON c.id = r.cliente_id
  LEFT JOIN usuarios u ON u.id = r.revisado_por WHERE ${estado === 'todos' ? '1' : 'r.estado = ?'} ORDER BY r.id DESC LIMIT 200`).all(...(estado === 'todos' ? [] : [estado]))
  .map((r) => ({ ...r, facturas: (() => { try { return JSON.parse(r.facturas || '[]'); } catch { return []; } })() }));
const fotoDe = (id) => { const r = db.prepare('SELECT foto FROM pagos_reportados WHERE id = ?').get(Number(id)); return r && r.foto ? path.join(carpeta(), r.foto) : null; };
async function confirmar(id, v, usuarioId) {
  const r = db.prepare('SELECT * FROM pagos_reportados WHERE id = ?').get(Number(id));
  if (!r) throw new Error('No encontré ese pago reportado');
  if (r.estado !== 'pendiente') throw new Error('Ese pago ya fue ' + (r.estado === 'confirmado' ? 'confirmado' : 'rechazado'));
  db.prepare("UPDATE pagos_reportados SET estado = 'procesando' WHERE id = ? AND estado = 'pendiente'").run(r.id);
  try {
    const monto = v && v.monto ? String(v.monto).replace(/,/g, '') : r.monto;
    const res = await require('./servicios').registrarPago(r.cliente_id, { monto, metodo: 'transferencia', referencia: r.referencia, nota: 'Reportado por el cliente en el portal' }, usuarioId);
    db.prepare("UPDATE pagos_reportados SET estado = 'confirmado', pago_id = ?, revisado_por = ?, revisado = datetime('now','localtime') WHERE id = ?").run(res.pago_id, usuarioId, r.id);
    mandarComprobante(r.cliente_id, res).catch((e) => console.error('Factura por WhatsApp:', e.message));
    return res;
  } catch (e) { db.prepare("UPDATE pagos_reportados SET estado = 'pendiente' WHERE id = ?").run(r.id); throw e; }
}
// Al confirmar un pago reportado: la IA le manda por WhatsApp la factura que quedó pagada (o el recibo si fue un abono)
async function mandarComprobante(clienteId, res) {
  const wa = require('./whatsapp');
  if (!wa.listo() || db.prepare("SELECT valor FROM config WHERE clave = 'wa_factura_al_pagar'").get()?.valor === '0') return;
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(clienteId);
  const ch = c && wa.chatDeCliente(c);
  if (!ch) return;
  const completas = (res.aplicadas || []).filter((x) => x.completa && x.numero);
  const f = completas.length ? db.prepare('SELECT id FROM facturas WHERE cliente_id = ? AND numero = ?').get(clienteId, completas[completas.length - 1].numero) : null;
  try {
    if (f) await wa.enviarFactura(f.id, { de: 'ia', texto: `Confirmamos tu pago ✅. Aquí tienes tu factura ${completas[completas.length - 1].numero} pagada. ¡Gracias!` });
    else if (res.pago_id) {
      const buf = await require('./pdf').reciboPdf(res.pago_id);
      await wa.enviarPdf(ch, buf, `Recibo-${res.pago_id}.pdf`, 'Confirmamos tu pago ✅. Aquí tienes tu recibo. ¡Gracias!', { de: 'ia' });
    }
  } catch (e) { db.prepare("INSERT INTO wa_mensajes (chat_id, de, tipo, texto) VALUES (?, 'sistema', 'texto', ?)").run(ch.id, 'No se pudo mandar la factura pagada: ' + e.message); }
}
function rechazar(id, motivo, usuarioId) {
  const r = db.prepare("SELECT * FROM pagos_reportados WHERE id = ? AND estado = 'pendiente'").get(Number(id));
  if (!r) throw new Error('Ese pago ya fue revisado');
  db.prepare("UPDATE pagos_reportados SET estado = 'rechazado', motivo = ?, revisado_por = ?, revisado = datetime('now','localtime') WHERE id = ?").run(String(motivo || '').trim().slice(0, 200) || null, usuarioId, r.id);
  registrar('Pago reportado rechazado', { cliente_id: r.cliente_id, usuario_id: usuarioId, detalle: motivo || '' });
}
const misReportes = (clienteId) => db.prepare('SELECT * FROM pagos_reportados WHERE cliente_id = ? ORDER BY id DESC LIMIT 10').all(clienteId);

// ---------- averías ----------
const AVERIAS = { sin_internet: 'No tengo internet', lento: 'El internet está lento', intermitente: 'Se cae a cada rato', equipo: 'Un equipo está dañado' };
function reportarAveria(c, v) {
  if (!AVERIAS[v.categoria]) throw new Error('Elige qué te pasa');
  const abierto = db.prepare("SELECT numero FROM tickets WHERE cliente_id = ? AND estado IN ('abierto','en_proceso','en_espera') LIMIT 1").get(c.id);
  if (abierto) throw new Error(`Ya tienes una avería reportada (${abierto.numero}). Te avisamos cuando la atendamos.`);
  const tk = require('./tickets').crear({ cliente_id: c.id, categoria: v.categoria, descripcion: ('Reportado por el cliente en su portal. ' + String(v.descripcion || '').trim()).slice(0, 500),
    reporta_nombre: c.nombre, reporta_relacion: 'Cliente (portal)', reporta_telefono: String(v.telefono || c.telefono || '').trim() || null }, null);
  return tk;
}
const misAverias = (clienteId) => db.prepare("SELECT numero, categoria, estado, creado, actualizado FROM tickets WHERE cliente_id = ? ORDER BY id DESC LIMIT 5").all(clienteId);

// Usuarios activos con un permiso (para avisar)
function conPermiso(permiso) {
  return db.prepare('SELECT u.*, r.permisos rol_permisos, r.sistema FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1').all().filter((u) => {
    if (u.sistema) return true;
    let p = permisosDeRol({ permisos: u.rol_permisos, sistema: u.sistema });
    if (u.permisos_propios) { try { p = JSON.parse(u.permisos_propios); } catch { /* rol */ } }
    return p.includes(permiso);
  }).map((u) => u.id);
}

module.exports = { nuevoPin, hashPin, pinsFaltantes, contrasenaPropia, buscarAcceso, mensajeAcceso, reportarPago, reportados, fotoDe, confirmar, rechazar, misReportes, AVERIAS, reportarAveria, misAverias, conPermiso, ultimos10 };
