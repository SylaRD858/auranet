// Lógica del negocio: activar, suspender, pagos y corte automático.
const { db, config, registrar } = require('./db');
const mk = require('./mikrotik');

const hoy = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD en hora local

function sumarMeses(fecha, meses, diaPago) {
  const [y, m] = fecha.split('-').map(Number);
  const total = y * 12 + (m - 1) + meses;
  const ny = Math.floor(total / 12), nm = total % 12;
  const ultimo = new Date(ny, nm + 1, 0).getDate();
  const d = Math.min(diaPago || Number(fecha.split('-')[2]), ultimo);
  return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function datosCliente(id) {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(id);
  if (!c) throw new Error('Cliente no encontrado');
  const router = c.router_id ? db.prepare('SELECT * FROM routers WHERE id = ?').get(c.router_id) : null;
  const plan = c.plan_id ? db.prepare('SELECT * FROM planes WHERE id = ?').get(c.plan_id) : null;
  return { c, router, plan };
}

async function suspenderCliente(id, usuario_id, motivo = 'manual') {
  const { c, router } = datosCliente(id);
  const r = await mk.suspender(router, c);
  db.prepare("UPDATE clientes SET estado = 'suspendido' WHERE id = ?").run(id);
  registrar('Servicio suspendido', { cliente_id: id, usuario_id, detalle: `${motivo}. ${r.pasos.join('. ')}` });
  return r;
}

async function activarCliente(id, usuario_id, motivo = 'manual') {
  const { c, router, plan } = datosCliente(id);
  const r = await mk.activar(router, c, plan);
  db.prepare("UPDATE clientes SET estado = 'activo' WHERE id = ?").run(id);
  registrar('Servicio activado', { cliente_id: id, usuario_id, detalle: `${motivo}. ${r.pasos.join('. ')}` });
  return r;
}

async function sincronizarCliente(id, usuario_id) {
  const { c, router, plan } = datosCliente(id);
  if (!router || !c.pppoe_usuario) return null;
  const r = await mk.sincronizarSecret(router, c, plan);
  registrar('PPPoE sincronizado', { cliente_id: id, usuario_id, detalle: r.pasos.join('. ') });
  return r;
}

async function registrarPago(cliente_id, { monto, meses, metodo, referencia, nota }, usuario_id) {
  const { c } = datosCliente(cliente_id);
  meses = Math.max(1, parseInt(meses, 10) || 1);
  const desde = c.pagado_hasta || hoy();
  const nuevo = sumarMeses(desde, meses, c.dia_pago);
  const info = db.prepare('INSERT INTO pagos (cliente_id, monto, meses, metodo, referencia, nota, usuario_id) VALUES (?,?,?,?,?,?,?)')
    .run(cliente_id, Number(monto), meses, metodo || 'efectivo', referencia || null, nota || null, usuario_id);
  db.prepare('UPDATE clientes SET pagado_hasta = ? WHERE id = ?').run(nuevo, cliente_id);
  registrar('Pago registrado', { cliente_id, usuario_id, detalle: `${monto} por ${meses} mes(es). Pagado hasta ${nuevo}` });

  let reconexion = null;
  if (c.estado === 'suspendido' && config().reconectar_al_pagar === '1' && nuevo >= hoy()) {
    try {
      reconexion = await activarCliente(cliente_id, usuario_id, 'Reconexión por pago');
    } catch (e) {
      reconexion = { error: e.message };
    }
  }
  return { pago_id: info.lastInsertRowid, pagado_hasta: nuevo, reconexion };
}

function anularPago(pago_id, usuario_id) {
  const p = db.prepare('SELECT * FROM pagos WHERE id = ? AND anulado = 0').get(pago_id);
  if (!p) throw new Error('Pago no encontrado');
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(p.cliente_id);
  db.prepare('UPDATE pagos SET anulado = 1 WHERE id = ?').run(pago_id);
  if (c.pagado_hasta) {
    const atras = sumarMeses(c.pagado_hasta, -p.meses, c.dia_pago);
    db.prepare('UPDATE clientes SET pagado_hasta = ? WHERE id = ?').run(atras, c.id);
  }
  registrar('Pago anulado', { cliente_id: c.id, usuario_id, detalle: `Pago #${pago_id} de ${p.monto}` });
}

// Clientes activos cuya fecha pagada + días de gracia ya pasó.
function morososParaCorte() {
  const dias = parseInt(config().dias_gracia, 10) || 0;
  return db.prepare(`SELECT * FROM clientes WHERE estado = 'activo' AND pagado_hasta IS NOT NULL
    AND date(pagado_hasta, '+' || ? || ' days') < date('now','localtime')`).all(dias);
}

async function corteAutomatico() {
  if (config().corte_automatico !== '1') return [];
  const res = [];
  for (const c of morososParaCorte()) {
    try {
      await suspenderCliente(c.id, null, 'Corte automático por falta de pago');
      res.push({ cliente: c.codigo, ok: true });
    } catch (e) {
      registrar('Error en corte automático', { cliente_id: c.id, detalle: e.message });
      res.push({ cliente: c.codigo, ok: false, error: e.message });
    }
  }
  return res;
}

module.exports = { hoy, sumarMeses, suspenderCliente, activarCliente, sincronizarCliente, registrarPago, anularPago, morososParaCorte, corteAutomatico };
