// Instalaciones y ventas: la venta (prospecto) → se agenda con un técnico → se instala (cliente, materiales, equipos y cobro).
const { db, registrar, precioPlan } = require('./db');
require('./nomina'); // columnas vendedor_id e instalador_id de clientes (comisiones)

db.exec(`CREATE TABLE IF NOT EXISTS instalaciones (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, telefono TEXT, direccion TEXT, sector TEXT, referencia TEXT,
  lat REAL, lng REAL, plan_id INTEGER, zona_id INTEGER, costo REAL NOT NULL DEFAULT 0, nota TEXT, vendedor_id INTEGER, tecnico_id INTEGER, fecha TEXT, hora TEXT,
  estado TEXT NOT NULL DEFAULT 'venta', motivo TEXT, cliente_id INTEGER, factura_id INTEGER, cierre TEXT,
  creado TEXT NOT NULL DEFAULT (datetime('now','localtime')), creado_por INTEGER, instalada TEXT)`);

const ESTADOS = { venta: 'Por agendar', agendada: 'Agendada', instalada: 'Instalada', cancelada: 'Cancelada' };
const ABIERTAS = ['venta', 'agendada'];
const num = (x) => Number(String(x ?? '').replace(/,/g, '')) || 0;
const idOk = (x) => Number(x) > 0 ? Number(x) : null;
const fechaOk = (f) => (/^\d{4}-\d{2}-\d{2}$/.test(f || '') ? f : null);
const horaOk = (h) => (/^\d{2}:\d{2}$/.test(h || '') ? h : null);
const coord = (v, max) => { const n = Number(v); return v !== '' && v != null && Number.isFinite(n) && Math.abs(n) <= max ? n : null; };

function leer(b) {
  return {
    nombre: String(b.nombre || '').trim().slice(0, 80),
    telefono: String(b.telefono || '').trim().slice(0, 40) || null,
    direccion: String(b.direccion || '').trim().slice(0, 200) || null,
    sector: String(b.sector || '').trim().replace(/\s+/g, ' ').slice(0, 80) || null,
    referencia: String(b.referencia || '').trim().slice(0, 200) || null,
    lat: coord(b.lat, 90), lng: coord(b.lng, 180),
    plan_id: idOk(b.plan_id), zona_id: idOk(b.zona_id),
    costo: Math.max(0, num(b.costo)),
    nota: String(b.nota || '').trim().slice(0, 500) || null,
    vendedor_id: idOk(b.vendedor_id),
  };
}
function obtener(id) {
  return db.prepare(`SELECT i.*, p.nombre plan, p.precio plan_precio, z.nombre zona, v.nombre vendedor, t.nombre tecnico, c.codigo cliente_codigo, c.nombre cliente_nombre, f.numero factura_numero
    FROM instalaciones i LEFT JOIN planes p ON p.id = i.plan_id LEFT JOIN zonas z ON z.id = i.zona_id LEFT JOIN usuarios v ON v.id = i.vendedor_id
    LEFT JOIN usuarios t ON t.id = i.tecnico_id LEFT JOIN clientes c ON c.id = i.cliente_id LEFT JOIN facturas f ON f.id = i.factura_id WHERE i.id = ?`).get(Number(id));
}
// verTodas: ve todo. Si no: las que vendió o las que le tocan instalar.
function lista({ estado, usuarioId, verTodas, q } = {}) {
  const w = [], p = [];
  if (estado === 'abiertas') w.push(`i.estado IN ('venta','agendada')`);
  else if (ESTADOS[estado]) { w.push('i.estado = ?'); p.push(estado); }
  if (!verTodas) { w.push('(i.vendedor_id = ? OR i.tecnico_id = ? OR i.creado_por = ?)'); p.push(usuarioId, usuarioId, usuarioId); }
  if (q) { w.push('(i.nombre LIKE ? OR i.telefono LIKE ? OR i.direccion LIKE ? OR i.sector LIKE ?)'); const l = `%${q}%`; p.push(l, l, l, l); }
  return db.prepare(`SELECT i.*, p.nombre plan, z.nombre zona, v.nombre vendedor, t.nombre tecnico, c.codigo cliente_codigo FROM instalaciones i
    LEFT JOIN planes p ON p.id = i.plan_id LEFT JOIN zonas z ON z.id = i.zona_id LEFT JOIN usuarios v ON v.id = i.vendedor_id LEFT JOIN usuarios t ON t.id = i.tecnico_id
    LEFT JOIN clientes c ON c.id = i.cliente_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
    ORDER BY CASE i.estado WHEN 'agendada' THEN 0 WHEN 'venta' THEN 1 ELSE 2 END, CASE WHEN i.estado IN ('venta','agendada') THEN COALESCE(i.fecha, '9999') || COALESCE(i.hora, '') END, i.id DESC LIMIT 300`).all(...p);
}
function conteo({ usuarioId, verTodas } = {}) {
  const r = { venta: 0, agendada: 0, hoy: 0 }, hoy = new Date().toLocaleDateString('en-CA');
  for (const i of lista({ estado: 'abiertas', usuarioId, verTodas })) { r[i.estado]++; if (i.estado === 'agendada' && i.fecha === hoy) r.hoy++; }
  return r;
}

function crear(b, quien) {
  const d = leer(b);
  if (!d.nombre) throw new Error('Pon el nombre de la persona');
  if (!d.telefono) throw new Error('Pon un teléfono para llamarle');
  if (!d.vendedor_id) d.vendedor_id = quien || null;
  const id = Number(db.prepare(`INSERT INTO instalaciones (nombre, telefono, direccion, sector, referencia, lat, lng, plan_id, zona_id, costo, nota, vendedor_id, creado_por)
    VALUES (@nombre, @telefono, @direccion, @sector, @referencia, @lat, @lng, @plan_id, @zona_id, @costo, @nota, @vendedor_id, @creado_por)`).run({ ...d, creado_por: quien || null }).lastInsertRowid);
  registrar('Venta registrada', { usuario_id: quien, detalle: `Instalación #${id}: ${d.nombre}` });
  if (b.tecnico_id && fechaOk(b.fecha)) agendar(id, b, quien);
  return id;
}
function editar(id, b, quien) {
  const i = obtener(id); if (!i) throw new Error('Instalación no encontrada');
  if (!ABIERTAS.includes(i.estado)) throw new Error('Esa instalación ya está cerrada');
  const d = leer(b);
  if (!d.nombre) throw new Error('Pon el nombre de la persona');
  if (!d.vendedor_id) d.vendedor_id = i.vendedor_id;
  db.prepare(`UPDATE instalaciones SET nombre=@nombre, telefono=@telefono, direccion=@direccion, sector=@sector, referencia=@referencia, lat=@lat, lng=@lng,
    plan_id=@plan_id, zona_id=@zona_id, costo=@costo, nota=@nota, vendedor_id=@vendedor_id WHERE id=@id`).run({ ...d, id: i.id });
  registrar('Instalación editada', { usuario_id: quien, detalle: `#${i.id} ${d.nombre}` });
}
// Venta nueva de un vendedor o cobrador: se avisa a quien agenda (permiso "ver todas")
function avisarOficina(id, quien) {
  const i = obtener(id); if (!i) return;
  const { permisosDeRol } = require('./db');
  const ids = db.prepare('SELECT u.id, u.permisos_propios, r.permisos rol_permisos, r.sistema FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1 AND u.espejo_de IS NULL').all()
    .filter((u) => { if (u.id === quien) return false; if (u.sistema) return true; let p = permisosDeRol({ permisos: u.rol_permisos }); if (u.permisos_propios) { try { p = JSON.parse(u.permisos_propios); } catch { /* rol */ } } return p.includes('instalaciones.ver'); })
    .map((u) => u.id);
  if (!ids.length) return;
  try { require('./tickets').avisar(ids, { titulo: `Venta nueva: ${i.nombre}`, texto: `${i.vendedor || 'Alguien'} vendió${i.plan ? ' ' + i.plan : ''}${i.sector ? ' en ' + i.sector : ''}. Falta agendarla.`, url: `/instalaciones/${i.id}` }); } catch (e) { console.error('Aviso de venta:', e.message); }
}
function avisarTecnico(i, texto) {
  if (!i.tecnico_id) return;
  try { require('./tickets').avisar([i.tecnico_id], { titulo: `Instalación: ${i.nombre}`, texto, url: `/instalaciones/${i.id}` }); } catch (e) { console.error('Aviso de instalación:', e.message); }
}
const cuando = (i) => [i.fecha && i.fecha.split('-').reverse().join('/'), i.hora].filter(Boolean).join(' a las ');
function agendar(id, b, quien) {
  const i = obtener(id); if (!i) throw new Error('Instalación no encontrada');
  if (!ABIERTAS.includes(i.estado)) throw new Error('Esa instalación ya está cerrada');
  const tec = idOk(b.tecnico_id), fecha = fechaOk(b.fecha), hora = horaOk(b.hora);
  if (!tec) throw new Error('Elige el técnico');
  if (!fecha) throw new Error('Pon la fecha');
  const u = db.prepare('SELECT id FROM usuarios WHERE id = ? AND activo = 1').get(tec); if (!u) throw new Error('Ese técnico no existe');
  db.prepare("UPDATE instalaciones SET tecnico_id = ?, fecha = ?, hora = ?, estado = 'agendada' WHERE id = ?").run(tec, fecha, hora, i.id);
  const n = obtener(i.id);
  registrar('Instalación agendada', { usuario_id: quien, detalle: `#${i.id} ${i.nombre} · ${n.tecnico} · ${cuando(n)}` });
  if (tec !== i.tecnico_id || fecha !== i.fecha || hora !== i.hora) avisarTecnico(n, `${cuando(n)}${n.direccion ? ' · ' + n.direccion : ''}${n.sector ? ', ' + n.sector : ''}${n.plan ? ' · ' + n.plan : ''}`);
  return n;
}
function cancelar(id, motivo, quien) {
  const i = obtener(id); if (!i) throw new Error('Instalación no encontrada');
  if (!ABIERTAS.includes(i.estado)) throw new Error('Esa instalación ya está cerrada');
  db.prepare("UPDATE instalaciones SET estado = 'cancelada', motivo = ? WHERE id = ?").run(String(motivo || '').trim().slice(0, 200) || null, i.id);
  registrar('Instalación cancelada', { usuario_id: quien, detalle: `#${i.id} ${i.nombre}${motivo ? ' · ' + motivo : ''}` });
  if (i.estado === 'agendada') avisarTecnico(i, 'Se canceló' + (motivo ? ': ' + motivo : ''));
}
function reabrir(id, quien) {
  const i = obtener(id); if (!i || i.estado !== 'cancelada') throw new Error('Solo se reabre una cancelada');
  db.prepare("UPDATE instalaciones SET estado = CASE WHEN tecnico_id IS NOT NULL AND fecha IS NOT NULL THEN 'agendada' ELSE 'venta' END, motivo = NULL WHERE id = ?").run(i.id);
  registrar('Instalación reabierta', { usuario_id: quien, detalle: `#${i.id} ${i.nombre}` });
}
function vincular(id, clienteId, quien) {
  const i = obtener(id); if (!i) throw new Error('Instalación no encontrada');
  if (!ABIERTAS.includes(i.estado)) throw new Error('Esa instalación ya está cerrada');
  const c = db.prepare('SELECT id, codigo, nombre FROM clientes WHERE id = ?').get(Number(clienteId)); if (!c) throw new Error('Cliente no encontrado');
  db.prepare('UPDATE instalaciones SET cliente_id = ? WHERE id = ?').run(c.id, i.id);
  // Comisiones: quien vendió e instaló quedan en el cliente si no tenía
  db.prepare('UPDATE clientes SET vendedor_id = COALESCE(vendedor_id, ?), instalador_id = COALESCE(instalador_id, ?) WHERE id = ?').run(i.vendedor_id, i.tecnico_id, c.id);
  registrar('Instalación con cliente', { usuario_id: quien, cliente_id: c.id, detalle: `#${i.id} → ${c.codigo} ${c.nombre}` });
}
// Datos para llenar el formulario de cliente nuevo
function prellenado(id) {
  const i = obtener(id); if (!i) return null;
  return { nombre: i.nombre, telefono: i.telefono, direccion: i.direccion, sector: i.sector, referencia: i.referencia, lat: i.lat, lng: i.lng,
    plan_id: i.plan_id, zona_id: i.zona_id, vendedor_id: i.vendedor_id, instalador_id: i.tecnico_id };
}
// Cerrar: rebaja materiales (del técnico o del almacén), marca los equipos instalados y factura el costo.
// Todo se revisa antes de escribir: si algo no alcanza o un equipo no está, no se toca nada.
function cerrar(id, b, quien) {
  const i = obtener(id); if (!i) throw new Error('Instalación no encontrada');
  if (!ABIERTAS.includes(i.estado)) throw new Error('Esa instalación ya está cerrada');
  if (!i.cliente_id) throw new Error('Primero crea el cliente o elige uno que ya exista');
  const inv = require('./inventario');
  let items = b.materiales; if (typeof items === 'string') { try { items = JSON.parse(items); } catch { items = []; } }
  items = (Array.isArray(items) ? items : []).map((x) => ({ material_id: idOk(x.material_id), cantidad: num(x.cantidad) })).filter((x) => x.material_id && x.cantidad > 0);
  const eqIds = [].concat(b.equipos || []).map(Number).filter(Boolean);
  const salida = b.salida === 'almacen' || !i.tecnico_id ? 'almacen' : String(i.tecnico_id);
  for (const eid of eqIds) {
    const e = inv.equipo(eid); if (!e) throw new Error('Equipo no encontrado');
    if (!['tecnico', 'disponible'].includes(e.estado)) throw new Error(`El equipo ${e.serie || e.mac || '#' + e.id} no está disponible`);
  }
  const cobro = b.cobrar === '0' || b.cobrar === false ? 0 : Math.max(0, b.monto != null && b.monto !== '' ? num(b.monto) : i.costo);
  const nota = `Instalación #${i.id}`;
  {
    if (items.length) inv.usarMateriales(items, salida, i.cliente_id, quien, nota);
    for (const eid of eqIds) inv.accionEquipo(eid, 'instalar', { cliente_id: i.cliente_id, nota }, quien);
    let fid = null;
    if (cobro > 0) fid = require('./facturacion').facturaOtros(i.cliente_id, { lineas: [{ concepto: 'Instalación', cantidad: 1, precio: cobro }], nota }).id;
    const cierre = JSON.stringify({ materiales: items, equipos: eqIds, salida, cobro });
    db.prepare("UPDATE instalaciones SET estado = 'instalada', instalada = datetime('now','localtime'), factura_id = ?, cierre = ?, nota = COALESCE(?, nota) WHERE id = ?")
      .run(fid, cierre, String(b.nota_cierre || '').trim().slice(0, 500) || null, i.id);
    registrar('Instalación cerrada', { usuario_id: quien, cliente_id: i.cliente_id, detalle: `#${i.id} ${i.nombre}${items.length ? ' · ' + items.length + ' material(es)' : ''}${eqIds.length ? ' · ' + eqIds.length + ' equipo(s)' : ''}${cobro ? ' · cobro ' + cobro : ''}` });
    return obtener(i.id);
  }
}
// Precio del plan elegido (para mostrar en la venta)
function precioDe(i) {
  const p = i.plan_id ? db.prepare('SELECT * FROM planes WHERE id = ?').get(i.plan_id) : null;
  return p ? precioPlan(p, i.zona_id) : null;
}

// Una sola vez por empresa: los roles que atienden tickets (técnicos) reciben "instalar"
function permisoTecnicos() {
  const { config } = require('./db');
  if (config().ins_permiso_tecnicos === '1') return;
  for (const r of db.prepare('SELECT id, permisos FROM roles WHERE sistema = 0').all()) {
    let p = []; try { p = JSON.parse(r.permisos || '[]'); } catch { continue; }
    if (p.includes('tickets.atender') && !p.includes('instalaciones.instalar')) db.prepare('UPDATE roles SET permisos = ? WHERE id = ?').run(JSON.stringify([...p, 'instalaciones.instalar']), r.id);
  }
  db.prepare("INSERT INTO config (clave, valor) VALUES ('ins_permiso_tecnicos', '1') ON CONFLICT(clave) DO UPDATE SET valor = '1'").run();
}
// Una sola vez por empresa: los que cobran (cobradores de la calle, oficina) pueden registrar ventas
function permisoCobradores() {
  const { config } = require('./db');
  if (config().ins_permiso_cobradores === '1') return;
  for (const r of db.prepare('SELECT id, permisos FROM roles WHERE sistema = 0').all()) {
    let p = []; try { p = JSON.parse(r.permisos || '[]'); } catch { continue; }
    if (p.includes('pagos.registrar') && !p.includes('instalaciones.vender')) db.prepare('UPDATE roles SET permisos = ? WHERE id = ?').run(JSON.stringify([...p, 'instalaciones.vender']), r.id);
  }
  db.prepare("INSERT INTO config (clave, valor) VALUES ('ins_permiso_cobradores', '1') ON CONFLICT(clave) DO UPDATE SET valor = '1'").run();
}

module.exports = { avisarOficina, permisoTecnicos, permisoCobradores, ESTADOS, ABIERTAS, leer, obtener, lista, conteo, crear, editar, agendar, cancelar, reabrir, vincular, prellenado, cerrar, precioDe };
