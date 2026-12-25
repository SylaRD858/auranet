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
  { id: 'sangre', nombre: 'Tipo de sangre (reverso)' },
  { id: 'seguro', nombre: 'Seguro médico / ARS (reverso)' },
  { id: 'nss', nombre: 'NSS (reverso)' },
  { id: 'emergencia', nombre: 'Contacto de emergencia (reverso)' },
  { id: 'vence', nombre: 'Fecha de vencimiento' },
  { id: 'qr', nombre: 'Código QR para verificar' },
];
const CAMPOS_DEFECTO = ['cargo', 'codigo', 'vence', 'qr', 'sangre', 'seguro', 'nss', 'emergencia'];
// Datos que se llenan en la ficha del empleado (y en su carnet)
const DATOS = { cargo: 50, documento: 30, sangre: 5, nss: 30, seguro: 50, emerg_nombre: 60, emerg_tel: 30 };
const SANGRE = ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'];
const ARS = ['SENASA', 'ARS Humano', 'ARS Universal', 'ARS Palic', 'ARS Mapfre Salud', 'ARS Monumental', 'ARS Futuro', 'ARS Renacer', 'ARS Yunén', 'ARS Primera', 'ARS Meta Salud', 'ARS Asemap', 'ARS CMD', 'ARS Simag', 'ARS Semma'];

function asegurar() {
  db.exec(`CREATE TABLE IF NOT EXISTS carnets (usuario_id INTEGER PRIMARY KEY, cargo TEXT, documento TEXT, sangre TEXT,
    vence TEXT, token TEXT NOT NULL, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);
  const cols = db.prepare('PRAGMA table_info(carnets)').all().map((c) => c.name);
  for (const c of ['nss', 'seguro', 'emerg_nombre', 'emerg_tel']) if (!cols.includes(c)) db.exec(`ALTER TABLE carnets ADD COLUMN ${c} TEXT`);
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
  // Diseños guardados antes de que existieran los datos de emergencia: se les agregan
  if (c.carnet_campos && c.carnet_campos_v !== '2') campos = [...new Set([...campos, 'sangre', 'seguro', 'nss', 'emergencia'])];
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
  set.run('carnet_campos_v', '2');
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
    cargo: k.cargo || u.rol || '', cargoPropio: k.cargo || '', rol: u.rol || '', documento: k.documento || '', sangre: k.sangre || '',
    nss: k.nss || '', seguro: k.seguro || '', emerg_nombre: k.emerg_nombre || '', emerg_tel: k.emerg_tel || '',
    vence: k.vence || '', emitido: String(k.creado || '').slice(0, 10), token: k.token,
    codigo: 'EMP-' + String(u.id).padStart(4, '0'),
  };
}

function guardar(usuarioId, d) {
  de(usuarioId);
  const sets = [], vals = [];
  for (const [c, max] of Object.entries(DATOS)) {
    if (!(c in d)) continue;
    let v = String(d[c] || '').trim().slice(0, max);
    if (c === 'sangre' && !SANGRE.includes(v)) v = '';
    sets.push(`${c} = ?`); vals.push(v || null);
  }
  if ('vence' in d) { sets.push('vence = ?'); vals.push(/^\d{4}-\d{2}-\d{2}$/.test(d.vence || '') ? d.vence : null); }
  if (sets.length) db.prepare(`UPDATE carnets SET ${sets.join(', ')} WHERE usuario_id = ?`).run(...vals, Number(usuarioId));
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

module.exports = { ESTILOS, CAMPOS, SANGRE, ARS, diseno, guardarDiseno, de, guardar, renovar, porToken, borrar, hoy };
