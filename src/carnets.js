// Carnet de los miembros del equipo: datos de cada carnet y diseño general (estilo, color, textos)
const crypto = require('crypto');
const { db, config } = require('./db');

const ESTILOS = [
  { id: 'clasico', nombre: 'Clásico', vertical: false },
  { id: 'vertical', nombre: 'Vertical', vertical: true },
  { id: 'moderno', nombre: 'Moderno oscuro', vertical: false },
  { id: 'franja', nombre: 'Franja lateral', vertical: false },
];
const CAMPOS = [
  { id: 'cargo', nombre: 'Cargo' },
  { id: 'codigo', nombre: 'Código de empleado' },
  { id: 'documento', nombre: 'Cédula' },
  { id: 'telefono', nombre: 'Teléfono del empleado' },
  { id: 'sangre', nombre: 'Tipo de sangre' },
  { id: 'vence', nombre: 'Fecha de vencimiento' },
  { id: 'qr', nombre: 'Código QR para verificar' },
];
const CAMPOS_DEFECTO = ['cargo', 'codigo', 'vence', 'qr'];

function asegurar() {
  db.exec(`CREATE TABLE IF NOT EXISTS carnets (usuario_id INTEGER PRIMARY KEY, cargo TEXT, documento TEXT, sangre TEXT,
    vence TEXT, token TEXT NOT NULL, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);
}

const hoy = () => new Date().toLocaleDateString('en-CA');
function sumarMeses(fecha, n) {
  const [y, m, d] = fecha.split('-').map(Number);
  const f = new Date(y, m - 1 + n, d);
  return f.toLocaleDateString('en-CA');
}

// Diseño general (igual para todos los carnets de la empresa)
function diseno() {
  const c = config();
  let campos = CAMPOS_DEFECTO;
  try { if (c.carnet_campos) campos = JSON.parse(c.carnet_campos).filter((x) => CAMPOS.some((k) => k.id === x)); } catch { /* defecto */ }
  const estilo = ESTILOS.some((e) => e.id === c.carnet_estilo) ? c.carnet_estilo : 'clasico';
  const meses = parseInt(c.carnet_meses, 10);
  return {
    estilo,
    color: /^#[0-9a-f]{6}$/i.test(c.carnet_color || '') ? c.carnet_color : (/^#[0-9a-f]{6}$/i.test(c.fac_color || '') ? c.fac_color : '#1f6feb'),
    titulo: c.carnet_titulo != null ? c.carnet_titulo : 'PERSONAL AUTORIZADO',
    reverso: c.carnet_reverso != null ? c.carnet_reverso : `Este carnet es personal e intransferible e identifica al portador como miembro del equipo de ${c.nombre_empresa || 'la empresa'}. Si lo encuentra, por favor comuníquese con nosotros.`,
    telefono: c.carnet_tel != null ? c.carnet_tel : (c.fac_telefono || ''),
    campos,
    meses: meses >= 1 && meses <= 60 ? meses : 12,
  };
}

function guardarDiseno(d) {
  const set = db.prepare('INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor');
  if (ESTILOS.some((e) => e.id === d.estilo)) set.run('carnet_estilo', d.estilo);
  if (/^#[0-9a-f]{6}$/i.test(d.color || '')) set.run('carnet_color', d.color);
  set.run('carnet_titulo', String(d.titulo || '').trim().slice(0, 40));
  set.run('carnet_reverso', String(d.reverso || '').trim().slice(0, 300));
  set.run('carnet_tel', String(d.telefono || '').trim().slice(0, 40));
  const campos = [].concat(d.campos || []).filter((x) => CAMPOS.some((k) => k.id === x));
  set.run('carnet_campos', JSON.stringify(campos));
  const m = parseInt(d.meses, 10); if (m >= 1 && m <= 60) set.run('carnet_meses', String(m));
}

// Datos del carnet de un miembro (se crea la primera vez que se pide)
function de(usuarioId) {
  asegurar();
  const u = db.prepare('SELECT u.id, u.nombre, u.telefono, u.activo, r.nombre rol FROM usuarios u LEFT JOIN roles r ON r.id = u.rol_id WHERE u.id = ?').get(Number(usuarioId));
  if (!u) return null;
  let k = db.prepare('SELECT * FROM carnets WHERE usuario_id = ?').get(u.id);
  if (!k) {
    db.prepare('INSERT INTO carnets (usuario_id, vence, token) VALUES (?, ?, ?)').run(u.id, sumarMeses(hoy(), diseno().meses), crypto.randomBytes(12).toString('base64url'));
    k = db.prepare('SELECT * FROM carnets WHERE usuario_id = ?').get(u.id);
  }
  return {
    id: u.id, nombre: u.nombre, activo: !!u.activo, telefono: u.telefono || '',
    cargo: k.cargo || u.rol || '', documento: k.documento || '', sangre: k.sangre || '',
    vence: k.vence || '', emitido: String(k.creado || '').slice(0, 10), token: k.token,
    codigo: 'EMP-' + String(u.id).padStart(4, '0'),
  };
}

function guardar(usuarioId, d) {
  de(usuarioId);
  const vence = /^\d{4}-\d{2}-\d{2}$/.test(d.vence || '') ? d.vence : null;
  db.prepare('UPDATE carnets SET cargo = ?, documento = ?, sangre = ?, vence = ? WHERE usuario_id = ?')
    .run(String(d.cargo || '').trim().slice(0, 50) || null, String(d.documento || '').trim().slice(0, 30) || null,
      String(d.sangre || '').trim().slice(0, 5) || null, vence, Number(usuarioId));
}

// Carnet nuevo: otro QR (el viejo deja de servir) y vigencia desde hoy
function renovar(usuarioId) {
  de(usuarioId);
  db.prepare("UPDATE carnets SET token = ?, vence = ?, creado = datetime('now','localtime') WHERE usuario_id = ?")
    .run(crypto.randomBytes(12).toString('base64url'), sumarMeses(hoy(), diseno().meses), Number(usuarioId));
}

function porToken(token) {
  try { asegurar(); } catch { return null; }
  const k = db.prepare('SELECT usuario_id FROM carnets WHERE token = ?').get(String(token || ''));
  return k ? de(k.usuario_id) : null;
}

function borrar(usuarioId) { try { asegurar(); db.prepare('DELETE FROM carnets WHERE usuario_id = ?').run(Number(usuarioId)); } catch { /* nada */ } }

module.exports = { ESTILOS, CAMPOS, diseno, guardarDiseno, de, guardar, renovar, porToken, borrar, hoy };
