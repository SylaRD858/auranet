// Finanzas: lo que entra (pagos de clientes, mensualidades de empresas, otros ingresos) y lo que sale
// (compras, gastos, sueldos y gastos fijos), mes por mes; flujo de caja por día y lo que falta por cobrar.
const { db, dbPrincipal, empresaActual, registrar } = require('./db');
const inv = require('./inventario');

db.exec(`
CREATE TABLE IF NOT EXISTS fin_ingresos (id INTEGER PRIMARY KEY, fecha TEXT NOT NULL, monto REAL NOT NULL, concepto TEXT NOT NULL, metodo TEXT, nota TEXT,
  quien TEXT, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS fin_fijos (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, monto REAL NOT NULL, dia INTEGER NOT NULL DEFAULT 1, activo INTEGER NOT NULL DEFAULT 1,
  nota TEXT, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS fin_fijos_pagos (id INTEGER PRIMARY KEY, fijo_id INTEGER NOT NULL, mes TEXT NOT NULL, gasto_id INTEGER, monto REAL, fecha TEXT, quien TEXT,
  UNIQUE (fijo_id, mes));
`);

const hoy = () => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000); return d.toISOString().slice(0, 10); };
const mesValido = (m) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(m || '') ? m : hoy().slice(0, 7));
const mover = (mes, n) => { const [y, m] = mes.split('-').map(Number), d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const NOMBRE_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const nombreMes = (mes) => NOMBRE_MES[Number(mes.slice(5)) - 1] + ' ' + mes.slice(0, 4);
const num = (x) => Number(String(x ?? '').replace(/,/g, '')) || 0;
const existe = (base, t) => !!base.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
const deEmpresas = () => !empresaActual() && existe(dbPrincipal, 'empresa_pagos'); // la principal cobra mensualidades a las empresas

const CAT_GASTO = { compra: 'Compras (equipos y material)', pago: 'Sueldos y pagos a personas', fijo: 'Gastos fijos' };
const nombreGasto = (tipo, cat) => (tipo === 'compra' ? CAT_GASTO.compra : CAT_GASTO[cat] || inv.CATEGORIAS[cat] || 'Otro');

// ---------- movimientos de un rango ----------
function ingresos(desde, hasta) {
  const l = db.prepare(`SELECT pg.id, date(pg.fecha) fecha, pg.monto, pg.metodo, 'Pago de cliente' fuente, c.codigo || ' ' || c.nombre detalle, z.nombre zona, u.nombre quien
    FROM pagos pg LEFT JOIN clientes c ON c.id = pg.cliente_id LEFT JOIN zonas z ON z.id = c.zona_id LEFT JOIN usuarios u ON u.id = pg.usuario_id
    WHERE pg.anulado = 0 AND date(pg.fecha) BETWEEN ? AND ?`).all(desde, hasta);
  if (deEmpresas()) l.push(...dbPrincipal.prepare(`SELECT p.id, date(p.fecha) fecha, p.monto, p.metodo, 'Mensualidad de empresa' fuente, e.nombre detalle, NULL zona, NULL quien
    FROM empresa_pagos p LEFT JOIN empresas e ON e.id = p.empresa_id WHERE p.anulado = 0 AND date(p.fecha) BETWEEN ? AND ?`).all(desde, hasta));
  l.push(...db.prepare(`SELECT id, fecha, monto, metodo, 'Otro ingreso' fuente, concepto detalle, NULL zona, quien FROM fin_ingresos WHERE fecha BETWEEN ? AND ?`).all(desde, hasta));
  return l;
}
function gastos(desde, hasta) {
  return db.prepare(`SELECT c.id, c.fecha, c.total monto, c.tipo, c.categoria, COALESCE(p.nombre, c.lugar, c.numero, '—') detalle, c.nota, c.quien
    FROM inv_compras c LEFT JOIN inv_proveedores p ON p.id = c.proveedor_id WHERE COALESCE(c.total, 0) > 0 AND c.fecha BETWEEN ? AND ?`).all(desde, hasta)
    .map((g) => ({ ...g, grupo: nombreGasto(g.tipo, g.categoria) }));
}
const rango = (mes) => { const [y, m] = mes.split('-').map(Number); return [mes + '-01', `${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`]; };
const suma = (l) => Math.round(l.reduce((s, x) => s + (Number(x.monto) || 0), 0) * 100) / 100;
function agrupar(l, clave) {
  const m = new Map();
  for (const x of l) { const k = clave(x) || '—', v = m.get(k) || { nombre: k, total: 0, n: 0 }; v.total += Number(x.monto) || 0; v.n++; m.set(k, v); }
  return [...m.values()].sort((a, b) => b.total - a.total);
}

// ---------- resumen del mes ----------
function resumen(mesPedido) {
  const mes = mesValido(mesPedido), [desde, hasta] = rango(mes), ant = mover(mes, -1), [d0, h0] = rango(ant);
  const ent = ingresos(desde, hasta), sal = gastos(desde, hasta);
  const totalEnt = suma(ent), totalSal = suma(sal), antEnt = suma(ingresos(d0, h0)), antSal = suma(gastos(d0, h0));
  // flujo por día
  const dias = [], fin = Number(hasta.slice(8)); let saldo = 0;
  for (let d = 1; d <= fin; d++) {
    const f = `${mes}-${String(d).padStart(2, '0')}`, e = suma(ent.filter((x) => x.fecha === f)), s = suma(sal.filter((x) => x.fecha === f));
    saldo += e - s; dias.push({ fecha: f, entra: e, sale: s, saldo: Math.round(saldo * 100) / 100 });
  }
  // facturado del mes y lo cobrado de eso
  const fac = db.prepare("SELECT COALESCE(SUM(monto), 0) total, COALESCE(SUM(MIN(pagado, monto)), 0) cobrado, COUNT(*) n FROM facturas WHERE estado != 'anulada' AND date(emision) BETWEEN ? AND ?").get(desde, hasta);
  return {
    mes, nombre: nombreMes(mes), anterior: ant, siguiente: mover(mes, 1), esActual: mes === hoy().slice(0, 7), futuro: mes > hoy().slice(0, 7),
    entra: totalEnt, sale: totalSal, ganancia: Math.round((totalEnt - totalSal) * 100) / 100, margen: totalEnt ? (totalEnt - totalSal) / totalEnt : null,
    antes: { entra: antEnt, sale: antSal, ganancia: antEnt - antSal, nombre: nombreMes(ant) },
    porFuente: agrupar(ent, (x) => x.fuente), porMetodo: agrupar(ent.filter((x) => x.fuente !== 'Otro ingreso' || x.metodo), (x) => x.metodo || 'Sin decir'),
    porZona: agrupar(ent.filter((x) => x.fuente === 'Pago de cliente'), (x) => x.zona || 'Sin zona'), porCobrador: agrupar(ent.filter((x) => x.fuente === 'Pago de cliente'), (x) => x.quien || '—'),
    porGrupo: agrupar(sal, (x) => x.grupo), mayoresGastos: [...sal].sort((a, b) => b.monto - a.monto).slice(0, 8),
    dias, facturado: fac, otros: db.prepare('SELECT * FROM fin_ingresos WHERE fecha BETWEEN ? AND ? ORDER BY fecha DESC, id DESC').all(desde, hasta),
  };
}
// Los 12 meses que terminan en el mes elegido
function serie(mesPedido) {
  const mes = mesValido(mesPedido), out = [];
  for (let i = 11; i >= 0; i--) {
    const m = mover(mes, -i), [d, h] = rango(m), e = suma(ingresos(d, h)), s = suma(gastos(d, h));
    out.push({ mes: m, entra: e, sale: s, ganancia: Math.round((e - s) * 100) / 100 });
  }
  return out;
}
// Lo que falta por cobrar, por lo viejo que está
function porCobrar() {
  const f = hoy();
  const l = db.prepare(`SELECT f.monto - COALESCE(f.pagado, 0) debe, julianday(?) - julianday(COALESCE(f.vence, f.emision)) dias FROM facturas f JOIN clientes c ON c.id = f.cliente_id
    WHERE f.estado = 'pendiente' AND f.monto > COALESCE(f.pagado, 0)`).all(f);
  const tramos = [['Por vencer', -1e9, 0], ['1 a 30 días', 0, 30], ['31 a 60 días', 30, 60], ['61 a 90 días', 60, 90], ['Más de 90 días', 90, 1e9]]
    .map(([nombre, a, b]) => { const x = l.filter((y) => y.dias > a && y.dias <= b); return { nombre, n: x.length, total: Math.round(x.reduce((s, y) => s + y.debe, 0) * 100) / 100 }; });
  return { total: Math.round(l.reduce((s, y) => s + y.debe, 0) * 100) / 100, n: l.length, tramos };
}

// ---------- otros ingresos ----------
function nuevoIngreso(d, quien) {
  const monto = num(d.monto), concepto = String(d.concepto || '').trim().slice(0, 100);
  if (!(monto > 0)) throw new Error('Pon el monto');
  if (!concepto) throw new Error('Pon de qué es (ej.: venta de un router)');
  return Number(db.prepare('INSERT INTO fin_ingresos (fecha, monto, concepto, metodo, nota, quien) VALUES (?, ?, ?, ?, ?, ?)')
    .run(String(d.fecha || hoy()).slice(0, 10), monto, concepto, String(d.metodo || '').trim().slice(0, 40) || null, String(d.nota || '').trim().slice(0, 200) || null, quien || null).lastInsertRowid);
}
const borrarIngreso = (id) => db.prepare('DELETE FROM fin_ingresos WHERE id = ?').run(Number(id));

// ---------- gastos fijos (luz, el internet que compramos, alquiler…) ----------
function fijos(mesPedido) {
  const mes = mesValido(mesPedido);
  return db.prepare(`SELECT f.*, p.id pago_id, p.monto pagado, p.fecha pagado_fecha, p.quien pagado_quien FROM fin_fijos f
    LEFT JOIN fin_fijos_pagos p ON p.fijo_id = f.id AND p.mes = ? ORDER BY f.activo DESC, f.dia, f.nombre`).all(mes);
}
function guardarFijo(id, d) {
  const nombre = String(d.nombre || '').trim().slice(0, 80), monto = num(d.monto), dia = Math.max(1, Math.min(31, Math.round(num(d.dia) || 1)));
  if (!nombre) throw new Error('Pon el nombre del gasto fijo');
  if (!(monto > 0)) throw new Error('Pon cuánto se paga');
  const v = [nombre, monto, dia, d.activo === '0' || d.activo === false ? 0 : 1, String(d.nota || '').trim().slice(0, 200) || null];
  if (id) { db.prepare('UPDATE fin_fijos SET nombre = ?, monto = ?, dia = ?, activo = ?, nota = ? WHERE id = ?').run(...v, Number(id)); return Number(id); }
  return Number(db.prepare('INSERT INTO fin_fijos (nombre, monto, dia, activo, nota) VALUES (?, ?, ?, ?, ?)').run(...v).lastInsertRowid);
}
function borrarFijo(id) { db.prepare('DELETE FROM fin_fijos WHERE id = ?').run(Number(id)); }
// Pagar el fijo de un mes: queda como gasto (categoría Gasto fijo) y marcado como pagado ese mes
function pagarFijo(id, mesPedido, d, quien) {
  const f = db.prepare('SELECT * FROM fin_fijos WHERE id = ?').get(Number(id)), mes = mesValido(mesPedido);
  if (!f) throw new Error('Ese gasto fijo no existe');
  if (db.prepare('SELECT 1 FROM fin_fijos_pagos WHERE fijo_id = ? AND mes = ?').get(f.id, mes)) throw new Error(`${f.nombre} ya está pagado en ${nombreMes(mes)}`);
  const monto = num(d.monto) || f.monto, fecha = String(d.fecha || '').slice(0, 10) || (mes === hoy().slice(0, 7) ? hoy() : `${mes}-${String(Math.min(f.dia, 28)).padStart(2, '0')}`);
  const g = inv.gasto({ monto, lugar: f.nombre, categoria: 'fijo', fecha, nota: `Gasto fijo de ${nombreMes(mes)}` }, quien);
  db.prepare('INSERT INTO fin_fijos_pagos (fijo_id, mes, gasto_id, monto, fecha, quien) VALUES (?, ?, ?, ?, ?, ?)').run(f.id, mes, g, monto, fecha, quien || null);
  registrar('Gasto fijo pagado', { detalle: `${f.nombre} · ${nombreMes(mes)} · RD$ ${monto}` });
  return { nombre: f.nombre, monto };
}
function deshacerFijo(id, mesPedido) {
  const p = db.prepare('SELECT * FROM fin_fijos_pagos WHERE fijo_id = ? AND mes = ?').get(Number(id), mesValido(mesPedido));
  if (!p) return;
  if (p.gasto_id) db.prepare("DELETE FROM inv_compras WHERE id = ? AND tipo = 'gasto'").run(p.gasto_id);
  db.prepare('DELETE FROM fin_fijos_pagos WHERE id = ?').run(p.id);
}

// ---------- todos los movimientos del mes (para bajar en Excel/CSV) ----------
function csv(mesPedido) {
  const mes = mesValido(mesPedido), [d, h] = rango(mes), q = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
  const filas = [...ingresos(d, h).map((x) => [x.fecha, 'Entrada', x.fuente, x.detalle, x.metodo, x.monto]), ...gastos(d, h).map((x) => [x.fecha, 'Salida', x.grupo, x.detalle, x.nota, -x.monto])]
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return '﻿' + [['Fecha', 'Tipo', 'Categoría', 'Detalle', 'Método / nota', 'Monto'], ...filas].map((r) => r.map(q).join(',')).join('\r\n');
}

// ---------- facturas del mes: quién pagó y quién le cobró ----------
function facturasDelMes(mesPedido) {
  const mes = mesValido(mesPedido), [d, h] = rango(mes);
  const l = db.prepare(`SELECT f.id, f.numero, f.descripcion, f.monto, f.pagado, f.estado, f.emision, f.vence, f.periodo, c.id cid, c.codigo, c.nombre
    FROM facturas f JOIN clientes c ON c.id = f.cliente_id
    WHERE date(f.emision) BETWEEN ?1 AND ?2 OR f.id IN (SELECT pf.factura_id FROM pago_factura pf JOIN pagos pg ON pg.id = pf.pago_id WHERE pg.anulado = 0 AND date(pg.fecha) BETWEEN ?1 AND ?2)
    ORDER BY f.emision DESC, f.id DESC LIMIT 800`).all(d, h);
  if (!l.length) return l;
  const pagos = db.prepare(`SELECT pf.factura_id, pf.monto, pg.id pago_id, pg.monto pago_total, date(pg.fecha) fecha, pg.metodo, pg.referencia, COALESCE(u.nombre, '—') cobrador,
      (SELECT COUNT(*) FROM pago_factura x WHERE x.pago_id = pg.id) cubre
    FROM pago_factura pf JOIN pagos pg ON pg.id = pf.pago_id LEFT JOIN usuarios u ON u.id = pg.usuario_id
    WHERE pg.anulado = 0 AND pf.factura_id IN (${l.map(() => '?').join(',')}) ORDER BY pg.fecha`).all(...l.map((f) => f.id));
  for (const f of l) f.pagos = pagos.filter((p) => p.factura_id === f.id);
  return l;
}
// Volver a pendiente una factura anulada (si no choca con otra del mismo período)
function reactivarFactura(id) {
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(Number(id));
  if (!f || f.estado !== 'anulada') throw new Error('Esa factura no está anulada');
  if (db.prepare("SELECT 1 FROM facturas WHERE cliente_id = ? AND periodo = ? AND estado != 'anulada' AND id != ?").get(f.cliente_id, f.periodo, f.id)) throw new Error('El cliente ya tiene otra factura de ese mismo período');
  db.prepare("UPDATE facturas SET estado = 'pendiente', pagado = 0 WHERE id = ?").run(f.id);
  require('./facturacion').actualizarPagadoHasta(f.cliente_id);
  return f;
}

module.exports = { facturasDelMes, reactivarFactura, resumen, serie, porCobrar, fijos, guardarFijo, borrarFijo, pagarFijo, deshacerFijo, nuevoIngreso, borrarIngreso, csv, nombreMes, mesValido, hoy };
