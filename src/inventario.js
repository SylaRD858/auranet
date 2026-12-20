// Inventario: equipos con serie (ONU, routers, antenas), materiales por cantidad (cable, conectores),
// proveedores y compras con la foto de la factura, y lo que se le entrega a cada técnico.
// Los equipos instalados se registran solos con lo que AuraNet ve en la red (ONU remotas, OLT y antenas de clientes).
const fs = require('fs');
const path = require('path');
const { db, dbPrincipal, DATA_DIR, empresaActual } = require('./db');

const FOTOS = path.join(DATA_DIR, 'inventario-fotos');

db.exec(`
CREATE TABLE IF NOT EXISTS inv_proveedores (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, telefono TEXT, contacto TEXT, notas TEXT,
  creado TEXT NOT NULL DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS inv_compras (id INTEGER PRIMARY KEY, fecha TEXT NOT NULL, proveedor_id INTEGER REFERENCES inv_proveedores(id), numero TEXT,
  total REAL, nota TEXT, foto TEXT, foto_drive TEXT, foto_error TEXT, quien TEXT, creada TEXT NOT NULL DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS inv_equipos (id INTEGER PRIMARY KEY, tipo TEXT NOT NULL DEFAULT 'onu', marca TEXT, modelo TEXT, serie TEXT, mac TEXT,
  estado TEXT NOT NULL DEFAULT 'disponible', -- disponible | tecnico | instalado | revision | baja
  cliente_id INTEGER, conexion_id INTEGER, tecnico_id INTEGER, compra_id INTEGER REFERENCES inv_compras(id), proveedor_id INTEGER, costo REAL,
  origen TEXT NOT NULL DEFAULT 'manual', notas TEXT, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')), actualizado TEXT);
CREATE TABLE IF NOT EXISTS inv_materiales (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, unidad TEXT NOT NULL DEFAULT 'unidades', minimo REAL, costo REAL, notas TEXT,
  creado TEXT NOT NULL DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS inv_movimientos (id INTEGER PRIMARY KEY, fecha TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  tipo TEXT NOT NULL, -- entrada | entrega | devolucion | instalado | retiro | uso | ajuste | revision | baja | disponible
  equipo_id INTEGER, material_id INTEGER, cantidad REAL, costo REAL, tecnico_id INTEGER, cliente_id INTEGER, compra_id INTEGER, quien TEXT, nota TEXT);
CREATE INDEX IF NOT EXISTS inv_equipos_serie ON inv_equipos(serie);
CREATE INDEX IF NOT EXISTS inv_mov_material ON inv_movimientos(material_id);
`);
// Copia de la factura (lo que se leyó de la foto o del PDF) y gastos sin factura
for (const [col, def] of [['tipo', "TEXT NOT NULL DEFAULT 'compra'"], ['categoria', 'TEXT'], ['lugar', 'TEXT'], ['rnc', 'TEXT'], ['ncf', 'TEXT'], ['itbis', 'REAL'], ['subtotal', 'REAL'],
  ['archivo_tipo', 'TEXT'], ['texto', 'TEXT'], ['lineas', 'TEXT']]) if (!db.prepare('PRAGMA table_info(inv_compras)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE inv_compras ADD COLUMN ${col} ${def}`);
if (!db.prepare('PRAGMA table_info(inv_proveedores)').all().some((c) => c.name === 'rnc')) db.exec('ALTER TABLE inv_proveedores ADD COLUMN rnc TEXT');
const CATEGORIAS = { comida: 'Comida', combustible: 'Combustible', transporte: 'Transporte', materiales: 'Materiales', herramientas: 'Herramientas', pago: 'Pago a alguien', fijo: 'Gasto fijo', otro: 'Otro' };

const TIPOS = { onu: 'ONU', router: 'Router', antena: 'Antena', switch: 'Switch', otro: 'Otro' };
const ESTADOS = { disponible: 'En almacén', tecnico: 'Con técnico', instalado: 'Instalado', revision: 'En revisión', baja: 'Dado de baja' };

// La serie de una ONU puede venir como "ECOM08596F9B" (etiqueta, OLT) o "45434F4D08596F9B" (TR-069): se deja igual que la etiqueta
function normSerie(s) {
  s = String(s || '').trim().toUpperCase().replace(/\s+/g, '');
  if (/^[0-9A-F]{16}$/.test(s)) {
    const pre = Buffer.from(s.slice(0, 8), 'hex').toString('latin1');
    if (/^[A-Z]{4}$/.test(pre)) return pre + s.slice(8);
  }
  return s;
}
function normMac(s) {
  const h = String(s || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
  return h.length === 12 ? h.match(/../g).join(':') : null;
}
const ahora = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Santo_Domingo' });
function mover(m) {
  db.prepare(`INSERT INTO inv_movimientos (fecha, tipo, equipo_id, material_id, cantidad, costo, tecnico_id, cliente_id, compra_id, quien, nota)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(ahora(), m.tipo, m.equipo_id || null, m.material_id || null, m.cantidad == null ? null : m.cantidad, m.costo == null ? null : m.costo,
    m.tecnico_id || null, m.cliente_id || null, m.compra_id || null, m.quien || null, m.nota || null);
}
function ponerEstado(id, d, mov) {
  const sets = Object.keys(d).map((k) => `${k} = @${k}`).join(', ');
  db.prepare(`UPDATE inv_equipos SET ${sets}, actualizado = @_t WHERE id = @_id`).run({ ...d, _t: ahora(), _id: id });
  if (mov) mover({ ...mov, equipo_id: id });
}

// ---------- registro con lo que se ve en la red ----------
function buscar({ serie, mac }) {
  if (serie) { const e = db.prepare('SELECT * FROM inv_equipos WHERE serie = ?').get(serie); if (e) return e; }
  if (mac) { const e = db.prepare('SELECT * FROM inv_equipos WHERE mac = ?').get(mac); if (e) return e; }
  return null;
}
function instalarDesdeRed(x, nota) {
  // x: { tipo, marca, modelo, serie, mac, cliente_id, conexion_id }
  let e = buscar(x);
  // La misma ONU puede salir por TR-069 (con serie) y por la OLT (con MAC): se junta en un solo equipo
  if (!e && x.tipo === 'onu') e = db.prepare(`SELECT * FROM inv_equipos WHERE tipo = 'onu' AND estado = 'instalado' AND cliente_id = ? AND COALESCE(conexion_id, 0) = ?
    AND ${x.serie ? 'serie IS NULL' : 'mac IS NULL'} AND origen != 'manual'`).get(x.cliente_id, x.conexion_id || 0);
  if (!e) {
    const id = Number(db.prepare(`INSERT INTO inv_equipos (tipo, marca, modelo, serie, mac, estado, cliente_id, conexion_id, origen, actualizado)
      VALUES (?, ?, ?, ?, ?, 'instalado', ?, ?, 'red', ?)`).run(x.tipo, x.marca || null, x.modelo || null, x.serie || null, x.mac || null, x.cliente_id, x.conexion_id || null, ahora()).lastInsertRowid);
    mover({ tipo: 'instalado', equipo_id: id, cliente_id: x.cliente_id, nota: nota || 'Registrado con lo que se ve en la red' });
    return 1;
  }
  const falta = {};
  if (x.serie && !e.serie) falta.serie = x.serie;
  if (x.mac && !e.mac) falta.mac = x.mac;
  if (x.modelo && !e.modelo) falta.modelo = x.modelo;
  if (x.marca && !e.marca) falta.marca = x.marca;
  if (e.estado !== 'instalado' || e.cliente_id !== x.cliente_id || (e.conexion_id || null) !== (x.conexion_id || null)) {
    const tec = e.estado === 'tecnico' && e.tecnico_id ? (db.prepare('SELECT nombre FROM usuarios WHERE id = ?').get(e.tecnico_id) || {}).nombre : null;
    ponerEstado(e.id, { ...falta, estado: 'instalado', cliente_id: x.cliente_id, conexion_id: x.conexion_id || null, tecnico_id: null },
      { tipo: 'instalado', cliente_id: x.cliente_id, tecnico_id: e.tecnico_id, nota: tec ? `Instalado (lo tenía ${tec})` : 'Instalado: se conectó en la casa del cliente' });
    return 1;
  }
  if (Object.keys(falta).length) ponerEstado(e.id, falta);
  return 0;
}
function sincronizar() {
  const emp = (empresaActual() || {}).id || null;
  let n = 0;
  const cx = (id) => (id ? db.prepare('SELECT id FROM cliente_conexiones WHERE id = ?').get(id) : null);
  // ONU que se reportan por TR-069
  for (const a of dbPrincipal.prepare('SELECT * FROM acs_equipos').all()) {
    if ((a.empresa_id || null) !== emp && (a.cliente_id || a.revision)) continue;
    const serie = normSerie(a.serie);
    if (a.cliente_id) {
      if (a.destino_retiro) continue; // ya se reemplazó en la ficha: se retira cuando la ONU nueva llame
      if (!db.prepare('SELECT id FROM clientes WHERE id = ?').get(a.cliente_id)) continue;
      n += instalarDesdeRed({ tipo: 'onu', marca: a.fabricante, modelo: a.modelo || a.clase, serie, cliente_id: a.cliente_id, conexion_id: cx(a.conexion_id) ? a.conexion_id : null });
      continue;
    }
    const e = serie ? buscar({ serie }) : null;
    if (a.revision === 'revision') {
      if (!e) {
        db.prepare("INSERT INTO inv_equipos (tipo, marca, modelo, serie, estado, origen, notas, actualizado) VALUES ('onu', ?, ?, ?, 'revision', 'red', ?, ?)").run(a.fabricante, a.modelo || a.clase, serie, a.revision_nota, ahora());
        n++;
      } else if (e.estado === 'instalado') { ponerEstado(e.id, { estado: 'revision', cliente_id: null, conexion_id: null, notas: a.revision_nota || null }, { tipo: 'retiro', cliente_id: e.cliente_id, nota: a.revision_nota || 'Retirada en un cambio de ONU: a revisión' }); n++; }
    } else if (a.revision === 'baja' && e && e.estado !== 'baja') { ponerEstado(e.id, { estado: 'baja', cliente_id: null, conexion_id: null }, { tipo: 'baja', nota: 'Dañada (marcada en ONU remotas)' }); quitarDeOlt(equipo(e.id)); n++; }
    else if (a.revision === 'reparada' && e && e.estado === 'revision') { ponerEstado(e.id, { estado: 'disponible' }, { tipo: 'disponible', nota: 'Revisada: sirve (marcada en ONU remotas)' }); n++; }
  }
  // ONU de la OLT enlazadas a clientes
  try {
    for (const o of db.prepare('SELECT * FROM onus WHERE cliente_id IS NOT NULL').all()) {
      const mac = normMac(o.mac), serie = mac ? null : normSerie(o.mac);
      if (!mac && !serie) continue;
      n += instalarDesdeRed({ tipo: 'onu', mac, serie, cliente_id: o.cliente_id });
    }
  } catch { /* sin OLT */ }
  // Antenas de los clientes (estaciones)
  try {
    for (const s of db.prepare('SELECT * FROM estaciones WHERE cliente_id IS NOT NULL').all()) {
      const mac = normMac(s.mac); if (!mac) continue;
      n += instalarDesdeRed({ tipo: 'antena', modelo: s.modelo, mac, cliente_id: s.cliente_id });
    }
  } catch { /* sin antenas */ }
  // Antena reemplazada: el cliente ya tiene otra antena enlazada y la vieja ya no está con él → a revisión (para repararla o darla de baja)
  try {
    const enlazadas = db.prepare('SELECT mac, cliente_id FROM estaciones WHERE cliente_id IS NOT NULL').all().map((x) => ({ mac: normMac(x.mac), cliente_id: x.cliente_id }));
    for (const e of db.prepare("SELECT * FROM inv_equipos WHERE tipo = 'antena' AND estado = 'instalado' AND cliente_id IS NOT NULL AND mac IS NOT NULL").all()) {
      if (enlazadas.some((x) => x.mac === e.mac && x.cliente_id === e.cliente_id)) continue; // sigue con su cliente
      const nueva = enlazadas.find((x) => x.cliente_id === e.cliente_id && x.mac !== e.mac);
      if (!nueva) continue; // sin otra antena enlazada no se sabe si fue un cambio
      ponerEstado(e.id, { estado: 'revision', cliente_id: null, conexion_id: null }, { tipo: 'retiro', cliente_id: e.cliente_id, nota: `Reemplazada por la antena ${nueva.mac}: a revisión` });
      n++;
    }
  } catch { /* sin antenas */ }
  return n;
}

// ---------- consultas ----------
const nombreUsuario = (id) => (id ? (db.prepare('SELECT nombre FROM usuarios WHERE id = ?').get(id) || {}).nombre || '?' : null);
function equipos({ estado, tipo, q, tecnico } = {}) {
  const w = [], p = [];
  if (estado) { w.push('e.estado = ?'); p.push(estado); } else w.push("e.estado != 'baja'");
  if (tipo) { w.push('e.tipo = ?'); p.push(tipo); }
  if (tecnico) { w.push('e.tecnico_id = ?'); p.push(tecnico); }
  if (q) { w.push("(e.serie LIKE ? OR e.mac LIKE ? OR e.modelo LIKE ? OR e.marca LIKE ? OR c.nombre LIKE ? OR c.codigo = ?)"); const l = `%${q}%`; p.push(l, l, l, l, l, q); }
  return db.prepare(`SELECT e.*, c.nombre cliente, c.codigo cliente_codigo, x.nombre conexion, x.numero conexion_numero, u.nombre tecnico, pv.nombre proveedor
    FROM inv_equipos e LEFT JOIN clientes c ON c.id = e.cliente_id LEFT JOIN cliente_conexiones x ON x.id = e.conexion_id
    LEFT JOIN usuarios u ON u.id = e.tecnico_id LEFT JOIN inv_proveedores pv ON pv.id = e.proveedor_id
    WHERE ${w.join(' AND ')} ORDER BY e.actualizado DESC, e.id DESC LIMIT 500`).all(...p);
}
const equipo = (id) => db.prepare('SELECT * FROM inv_equipos WHERE id = ?').get(Number(id)) || null;
function conteo() {
  const r = {}; for (const x of db.prepare("SELECT tipo, estado, COUNT(*) n FROM inv_equipos GROUP BY tipo, estado").all()) { r[x.tipo] = r[x.tipo] || {}; r[x.tipo][x.estado] = x.n; }
  return r;
}
// Existencia de cada material: en almacén y en manos de cada técnico
function materiales() {
  const lista = db.prepare('SELECT * FROM inv_materiales ORDER BY nombre').all();
  const movs = db.prepare('SELECT material_id, tipo, cantidad, tecnico_id FROM inv_movimientos WHERE material_id IS NOT NULL').all();
  for (const m of lista) { m.almacen = 0; m.tecnicos = {}; m.usado = 0; }
  const porId = Object.fromEntries(lista.map((m) => [m.id, m]));
  for (const v of movs) {
    const m = porId[v.material_id]; if (!m) continue;
    const q = Number(v.cantidad) || 0, t = v.tecnico_id;
    if (v.tipo === 'entrada' || v.tipo === 'ajuste') m.almacen += q;
    else if (v.tipo === 'entrega') { m.almacen -= q; m.tecnicos[t] = (m.tecnicos[t] || 0) + q; }
    else if (v.tipo === 'devolucion') { m.almacen += q; m.tecnicos[t] = (m.tecnicos[t] || 0) - q; }
    else if (v.tipo === 'uso') { if (t) m.tecnicos[t] = (m.tecnicos[t] || 0) - q; else m.almacen -= q; m.usado += q; }
  }
  for (const m of lista) { m.almacen = Math.round(m.almacen * 100) / 100; m.enTecnicos = Object.values(m.tecnicos).reduce((a, b) => a + b, 0); m.bajo = m.minimo != null && m.almacen <= m.minimo; }
  return lista;
}
// Lo que tiene cada técnico ahora
function porTecnico() {
  const usuarios = db.prepare('SELECT id, nombre FROM usuarios WHERE activo = 1 ORDER BY nombre').all();
  const mats = materiales();
  return usuarios.map((u) => ({
    ...u,
    equipos: equipos({ estado: 'tecnico', tecnico: u.id }),
    materiales: mats.map((m) => ({ id: m.id, nombre: m.nombre, unidad: m.unidad, cantidad: Math.round((m.tecnicos[u.id] || 0) * 100) / 100 })).filter((m) => m.cantidad > 0),
    ultima: db.prepare("SELECT MAX(fecha) f FROM inv_movimientos WHERE tecnico_id = ? AND tipo = 'entrega'").get(u.id).f,
  }));
}
function movimientos({ equipo_id, material_id, tecnico_id, limite = 100 } = {}) {
  const w = ['1'], p = [];
  if (equipo_id) { w.push('m.equipo_id = ?'); p.push(equipo_id); }
  if (material_id) { w.push('m.material_id = ?'); p.push(material_id); }
  if (tecnico_id) { w.push('m.tecnico_id = ?'); p.push(tecnico_id); }
  return db.prepare(`SELECT m.*, e.tipo eq_tipo, e.modelo eq_modelo, e.serie eq_serie, e.mac eq_mac, mt.nombre material, mt.unidad, u.nombre tecnico, c.nombre cliente, c.codigo cliente_codigo
    FROM inv_movimientos m LEFT JOIN inv_equipos e ON e.id = m.equipo_id LEFT JOIN inv_materiales mt ON mt.id = m.material_id
    LEFT JOIN usuarios u ON u.id = m.tecnico_id LEFT JOIN clientes c ON c.id = m.cliente_id
    WHERE ${w.join(' AND ')} ORDER BY m.fecha DESC, m.id DESC LIMIT ${Number(limite) || 100}`).all(...p);
}
const proveedores = () => db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM inv_compras c WHERE c.proveedor_id = p.id) compras,
  (SELECT SUM(total) FROM inv_compras c WHERE c.proveedor_id = p.id) gastado, (SELECT MAX(fecha) FROM inv_compras c WHERE c.proveedor_id = p.id) ultima FROM inv_proveedores p ORDER BY p.nombre`).all();
function compras({ q, mes, tipo } = {}) {
  const w = ['1'], p = [];
  if (mes) { w.push("substr(c.fecha, 1, 7) = ?"); p.push(mes); }
  if (tipo) { w.push('c.tipo = ?'); p.push(tipo); }
  if (q) { const l = `%${q}%`; w.push('(p.nombre LIKE ? OR c.numero LIKE ? OR c.ncf LIKE ? OR c.rnc LIKE ? OR c.lugar LIKE ? OR c.nota LIKE ? OR c.texto LIKE ? OR c.lineas LIKE ?)'); p.push(l, l, l, l, l, l, l, l); }
  return db.prepare(`SELECT c.*, p.nombre proveedor, (SELECT COUNT(*) FROM inv_equipos e WHERE e.compra_id = c.id) equipos,
    (SELECT COUNT(*) FROM inv_movimientos m WHERE m.compra_id = c.id AND m.material_id IS NOT NULL) materiales FROM inv_compras c LEFT JOIN inv_proveedores p ON p.id = c.proveedor_id
    WHERE ${w.join(' AND ')} ORDER BY c.fecha DESC, c.id DESC LIMIT 300`).all(...p);
}
function gasto(d, quien, usuarioId = null) {
  const monto = Number(String(d.monto || '').replace(/,/g, ''));
  if (!(monto > 0)) throw new Error('Pon cuánto se gastó');
  const lugar = String(d.lugar || '').trim().slice(0, 80);
  if (!lugar) throw new Error('Pon dónde se gastó (ej.: Colmado La Esquina)');
  const id = Number(db.prepare("INSERT INTO inv_compras (tipo, fecha, total, lugar, categoria, nota, quien) VALUES ('gasto', ?, ?, ?, ?, ?, ?)")
    .run(String(d.fecha || ahora().slice(0, 10)).slice(0, 10), monto, lugar, CATEGORIAS[d.categoria] ? d.categoria : 'otro', String(d.nota || '').trim().slice(0, 200) || null, quien).lastInsertRowid);
  // Pagado con lo cobrado: se descuenta de su cuadre de caja
  if (usuarioId && d.de_caja) { try { db.prepare('UPDATE inv_compras SET usuario_id = ? WHERE id = ?').run(usuarioId, id); } catch { /* sin columna */ } }
  return id;
}
const totalesMes = (mes) => db.prepare("SELECT tipo, SUM(total) total, COUNT(*) n FROM inv_compras WHERE substr(fecha, 1, 7) = ? GROUP BY tipo").all(mes);
const compra = (id) => db.prepare('SELECT c.*, p.nombre proveedor FROM inv_compras c LEFT JOIN inv_proveedores p ON p.id = c.proveedor_id WHERE c.id = ?').get(Number(id)) || null;
// Último precio de cada modelo y material, por proveedor (para comparar)
function precios() {
  const eq = db.prepare(`SELECT e.tipo, e.marca, e.modelo, p.nombre proveedor, e.costo, MAX(COALESCE(c.fecha, e.creado)) fecha, COUNT(*) n FROM inv_equipos e
    LEFT JOIN inv_proveedores p ON p.id = e.proveedor_id LEFT JOIN inv_compras c ON c.id = e.compra_id WHERE e.costo IS NOT NULL GROUP BY e.tipo, e.marca, e.modelo, e.proveedor_id ORDER BY e.modelo`).all();
  const mt = db.prepare(`SELECT mt.nombre, mt.unidad, p.nombre proveedor, m.costo, MAX(m.fecha) fecha FROM inv_movimientos m JOIN inv_materiales mt ON mt.id = m.material_id
    LEFT JOIN inv_compras c ON c.id = m.compra_id LEFT JOIN inv_proveedores p ON p.id = c.proveedor_id WHERE m.tipo = 'entrada' AND m.costo IS NOT NULL GROUP BY m.material_id, c.proveedor_id ORDER BY mt.nombre`).all();
  return { eq, mt };
}

// ---------- entrada de mercancía ----------
// d: { proveedor_id | proveedor_nuevo, numero, fecha, total, nota, foto (base64 jpg), equipos: [{tipo, marca, modelo, costo, series: [{serie, mac}]}], materiales: [{id | nombre, unidad, cantidad, costo}] }
function entrada(d, quien) {
  const series = [];
  for (const g of d.equipos || []) for (const s of g.series || []) {
    const serie = normSerie(s.serie) || null, mac = normMac(s.mac);
    if (!serie && !mac) continue;
    if (series.some((x) => (serie && x.serie === serie) || (mac && x.mac === mac))) throw new Error(`La serie ${serie || mac} está repetida en la lista`);
    const ya = buscar({ serie, mac });
    if (ya) throw new Error(`${serie || mac} ya está en el inventario (${ESTADOS[ya.estado].toLowerCase()})`);
    series.push({ serie, mac, g });
  }
  const mats = (d.materiales || []).filter((m) => Number(m.cantidad) > 0);
  if (!series.length && !mats.length && !d.foto && !(d.lineas || []).length) throw new Error('No hay nada que agregar: escanea al menos una serie o pon un material con su cantidad');
  let compraId = null, provId = Number(d.proveedor_id) || null;
  db.exec('BEGIN');
    try {
      const rnc = String(d.rnc || '').replace(/\D/g, '') || null;
      if (!provId && rnc) provId = (db.prepare('SELECT id FROM inv_proveedores WHERE rnc = ?').get(rnc) || {}).id || null;
      if (!provId && String(d.proveedor_nuevo || '').trim()) provId = Number(db.prepare('INSERT INTO inv_proveedores (nombre, telefono, rnc) VALUES (?, ?, ?)').run(String(d.proveedor_nuevo).trim().slice(0, 80), String(d.proveedor_telefono || '').trim() || null, rnc).lastInsertRowid);
      if (provId && rnc) db.prepare('UPDATE inv_proveedores SET rnc = COALESCE(rnc, ?) WHERE id = ?').run(rnc, provId);
      const lineas = (Array.isArray(d.lineas) ? d.lineas : []).slice(0, 200).map((l) => ({ cantidad: Number(l.cantidad) || null, descripcion: String(l.descripcion || '').slice(0, 120), precio: Number(l.precio) || null, importe: Number(l.importe) || null }));
      if (provId || d.numero || d.foto || Number(d.total) || lineas.length) {
        compraId = Number(db.prepare('INSERT INTO inv_compras (fecha, proveedor_id, numero, total, nota, quien, rnc, ncf, itbis, subtotal, texto, lineas) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(String(d.fecha || ahora().slice(0, 10)).slice(0, 10), provId, String(d.numero || '').trim() || null, Number(d.total) || null, String(d.nota || '').trim() || null, quien,
            rnc, String(d.ncf || '').trim().toUpperCase() || null, Number(d.itbis) || null, Number(d.subtotal) || null, String(d.texto || '').slice(0, 50000) || null, lineas.length ? JSON.stringify(lineas) : null).lastInsertRowid);
      }
      for (const s of series) {
        const id = Number(db.prepare(`INSERT INTO inv_equipos (tipo, marca, modelo, serie, mac, estado, compra_id, proveedor_id, costo, origen, actualizado)
          VALUES (?, ?, ?, ?, ?, 'disponible', ?, ?, ?, 'manual', ?)`).run(TIPOS[s.g.tipo] ? s.g.tipo : 'otro', String(s.g.marca || '').trim() || null, String(s.g.modelo || '').trim() || null,
          s.serie, s.mac, compraId, provId, Number(s.g.costo) || null, ahora()).lastInsertRowid);
        mover({ tipo: 'entrada', equipo_id: id, costo: Number(s.g.costo) || null, compra_id: compraId, quien, nota: 'Agregado al almacén' });
      }
      for (const m of mats) {
        let mid = Number(m.id) || null;
        if (!mid) {
          const nom = String(m.nombre || '').trim(); if (!nom) continue;
          const ya = db.prepare('SELECT id FROM inv_materiales WHERE lower(nombre) = lower(?)').get(nom);
          mid = ya ? ya.id : Number(db.prepare('INSERT INTO inv_materiales (nombre, unidad) VALUES (?, ?)').run(nom.slice(0, 60), m.unidad === 'metros' ? 'metros' : 'unidades').lastInsertRowid);
        }
        if (Number(m.costo)) db.prepare('UPDATE inv_materiales SET costo = ? WHERE id = ?').run(Number(m.costo), mid);
        mover({ tipo: 'entrada', material_id: mid, cantidad: Number(m.cantidad), costo: Number(m.costo) || null, compra_id: compraId, quien, nota: 'Compra' });
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { compraId, equipos: series.length, materiales: mats.length };
}
function guardarFoto(compraId, base64) {
  const tipo = (String(base64).match(/^data:([^;,]+)/) || [])[1] || 'image/jpeg';
  const buf = Buffer.from(String(base64).replace(/^data:[^,]+,/, ''), 'base64');
  const pdf = buf.slice(0, 5).toString('latin1') === '%PDF-';
  if (buf.length < 100 || buf.length > 15 * 1024 * 1024) throw new Error('El archivo de la factura no es válido o pasa de 15 MB');
  if (!pdf && !/^image\//.test(tipo)) throw new Error('La factura debe ser una foto o un PDF');
  fs.mkdirSync(FOTOS, { recursive: true });
  const nombre = `e${(empresaActual() || {}).id || 0}-compra${compraId}-${Date.now()}.${pdf ? 'pdf' : 'jpg'}`;
  fs.writeFileSync(path.join(FOTOS, nombre), buf, { mode: 0o600 });
  db.prepare('UPDATE inv_compras SET foto = ?, archivo_tipo = ? WHERE id = ?').run(nombre, pdf ? 'application/pdf' : 'image/jpeg', compraId);
  return { nombre, buf };
}
const rutaFoto = (c) => (c && c.foto ? path.join(FOTOS, path.basename(c.foto)) : null);

// ---------- entregas, devoluciones, uso ----------
function entregar({ tecnico_id, equipos: ids = [], materiales: mats = [], nota }, quien) {
  const tec = db.prepare('SELECT id, nombre FROM usuarios WHERE id = ? AND activo = 1').get(Number(tecnico_id));
  if (!tec) throw new Error('Elige el técnico');
  const stock = Object.fromEntries(materiales().map((m) => [m.id, m]));
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const id of ids) {
      const e = equipo(id);
      if (!e) continue;
      if (e.estado !== 'disponible') throw new Error(`${e.serie || e.mac} no está en el almacén (${ESTADOS[e.estado].toLowerCase()})`);
      ponerEstado(e.id, { estado: 'tecnico', tecnico_id: tec.id }, { tipo: 'entrega', tecnico_id: tec.id, quien, nota });
      n++;
    }
    for (const m of mats) {
      const q = Number(m.cantidad); if (!(q > 0)) continue;
      const s = stock[m.id]; if (!s) continue;
      if (q > s.almacen) throw new Error(`Solo hay ${s.almacen} ${s.unidad} de ${s.nombre} en el almacén`);
      mover({ tipo: 'entrega', material_id: s.id, cantidad: q, tecnico_id: tec.id, quien, nota });
      n++;
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  if (!n) throw new Error('Elige al menos un equipo o pon la cantidad de un material');
  return { tecnico: tec.nombre, n };
}
function devolverMaterial(materialId, tecnicoId, cantidad, quien, usoCliente) {
  const m = materiales().find((x) => x.id === Number(materialId));
  if (!m) throw new Error('Material no encontrado');
  const tiene = m.tecnicos[Number(tecnicoId)] || 0, q = Number(cantidad);
  if (!(q > 0)) throw new Error('Pon la cantidad');
  if (q > tiene + 1e-9) throw new Error(`Ese técnico solo tiene ${tiene} ${m.unidad} de ${m.nombre}`);
  mover({ tipo: usoCliente === undefined ? 'devolucion' : 'uso', material_id: m.id, cantidad: q, tecnico_id: Number(tecnicoId), cliente_id: usoCliente || null, quien });
  return m;
}
function accionEquipo(id, accion, { tecnico_id, cliente_id, conexion_id, nota } = {}, quien) {
  const e = equipo(id);
  if (!e) throw new Error('Equipo no encontrado');
  const A = {
    devolver: () => { if (e.estado !== 'tecnico') throw new Error('Ese equipo no lo tiene un técnico'); ponerEstado(e.id, { estado: 'disponible', tecnico_id: null }, { tipo: 'devolucion', tecnico_id: e.tecnico_id, quien, nota }); },
    entregar: () => entregar({ tecnico_id, equipos: [e.id], nota }, quien),
    instalar: () => { if (!cliente_id) throw new Error('Elige el cliente'); ponerEstado(e.id, { estado: 'instalado', cliente_id, conexion_id: conexion_id || null, tecnico_id: null }, { tipo: 'instalado', cliente_id, tecnico_id: e.tecnico_id, quien, nota: nota || 'Instalado (a mano)' }); },
    retirar: () => { if (e.estado !== 'instalado') throw new Error('Ese equipo no está instalado'); ponerEstado(e.id, { estado: 'revision', cliente_id: null, conexion_id: null }, { tipo: 'retiro', cliente_id: e.cliente_id, quien, nota: nota || 'Retirado del cliente: a revisión' }); },
    sirve: () => { ponerEstado(e.id, { estado: 'disponible', cliente_id: null, conexion_id: null, tecnico_id: null }, { tipo: 'disponible', quien, nota: nota || 'Revisado: sirve' }); marcarAcs(e, 'reparada'); },
    baja: () => { ponerEstado(e.id, { estado: 'baja', cliente_id: null, conexion_id: null, tecnico_id: null }, { tipo: 'baja', quien, nota: nota || 'Dañado: dado de baja' }); marcarAcs(e, 'baja'); quitarDeOlt(equipo(e.id)); },
  };
  if (!A[accion]) throw new Error('Acción no válida');
  A[accion]();
  return equipo(e.id);
}
// Material usado en un cliente (factura de otros servicios, instalaciones). salida: 'almacen' o el id del técnico que lo tiene.
// Primero revisa que alcance todo; si algo no alcanza, no se rebaja nada.
function usarMateriales(items, salida, clienteId, quien, nota) {
  const lista = materiales(), tec = salida && salida !== 'almacen' ? Number(salida) : null;
  const usar = [];
  for (const it of items || []) {
    const m = it.material_id ? lista.find((x) => x.id === Number(it.material_id)) : lista.find((x) => x.nombre.trim().toLowerCase() === String(it.concepto || it.nombre || '').trim().toLowerCase());
    const q = Number(String(it.cantidad ?? '').replace(/,/g, '')) || 0;
    if (!m || !(q > 0)) continue;
    const tiene = tec ? m.tecnicos[tec] || 0 : m.almacen;
    if (q > tiene + 1e-9) throw new Error(`No alcanza ${m.nombre}: ${tec ? 'el técnico tiene' : 'en el almacén hay'} ${Math.round(tiene * 100) / 100} ${m.unidad} y pusiste ${q}`);
    usar.push({ m, q });
  }
  for (const { m, q } of usar) mover({ tipo: 'uso', material_id: m.id, cantidad: q, tecnico_id: tec, cliente_id: clienteId || null, quien, nota: nota || null });
  return usar.map(({ m, q }) => ({ id: m.id, nombre: m.nombre, unidad: m.unidad, cantidad: q }));
}
// Una ONU dada de baja (dañada) ya no está en la red: sale de la lista de la OLT. Si vuelve a estar en línea, la OLT la muestra otra vez.
function quitarDeOlt(e) {
  if (e.tipo !== 'onu') return 0;
  try {
    const m = normMac(e.mac), s = e.serie;
    let n = 0;
    for (const o of db.prepare("SELECT id, mac FROM onus WHERE estado NOT IN ('en_linea', 'eliminada')").all()) {
      if ((m && normMac(o.mac) === m) || (s && normSerie(o.mac) === s)) { db.prepare("UPDATE onus SET estado = 'eliminada', cliente_id = NULL, conexion_id = NULL WHERE id = ?").run(o.id); n++; }
    }
    return n;
  } catch { return 0; } // sin OLT
}
// Lo marcado en el inventario se refleja en ONU remotas (y al revés lo trae sincronizar)
function marcarAcs(e, revision) {
  if (e.tipo !== 'onu' || !e.serie) return;
  for (const a of dbPrincipal.prepare('SELECT id, serie, cliente_id FROM acs_equipos WHERE cliente_id IS NULL').all()) {
    if (normSerie(a.serie) === e.serie) dbPrincipal.prepare('UPDATE acs_equipos SET revision = ? WHERE id = ?').run(revision, a.id);
  }
}

// ONU de la OLT que se le quita a un cliente al reemplazarla: a revisión o dada de baja (si no estaba en el inventario, se anota)
function retirarOnuOlt(o, destino, quien, nota) {
  const mac = normMac(o.mac), serie = mac ? null : normSerie(o.mac);
  if (!mac && !serie) return null;
  let e = buscar({ serie, mac });
  if (!e) {
    const id = Number(db.prepare("INSERT INTO inv_equipos (tipo, serie, mac, estado, origen, notas, actualizado) VALUES ('onu', ?, ?, 'instalado', 'red', ?, ?)").run(serie, mac, nota || null, ahora()).lastInsertRowid);
    e = equipo(id);
  }
  const est = destino === 'baja' ? 'baja' : 'revision';
  ponerEstado(e.id, { estado: est, cliente_id: null, conexion_id: null, tecnico_id: null, notas: nota || e.notas || null }, { tipo: est === 'baja' ? 'baja' : 'retiro', cliente_id: o.cliente_id || e.cliente_id || null, quien, nota });
  return equipo(e.id);
}
module.exports = { quitarDeOlt, retirarOnuOlt, usarMateriales, CATEGORIAS, gasto, totalesMes, TIPOS, ESTADOS, normSerie, normMac, sincronizar, equipos, equipo, conteo, materiales, porTecnico, movimientos, proveedores, compras, compra, precios,
  entrada, guardarFoto, rutaFoto, entregar, devolverMaterial, accionEquipo, mover };
