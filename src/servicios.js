// Lógica del negocio: activar, suspender, pagos y corte automático.
const { db, config, registrar } = require('./db');
const mk = require('./mikrotik');
const fac = require('./facturacion');
const planes = require('./planes');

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
  const plan = planes.planEfectivo(c); // el de prueba si tiene una activa
  return { c, router, plan };
}

async function suspenderCliente(id, usuario_id, motivo = 'manual') {
  const { c, router, plan } = datosCliente(id);
  const r = await mk.suspender(router, c, plan);
  db.prepare("UPDATE clientes SET estado = 'suspendido' WHERE id = ?").run(id);
  registrar('Servicio suspendido', { cliente_id: id, usuario_id, detalle: `${motivo}. ${r.pasos.join('. ')}` });
  r.pasos.push(...(await require('./conexiones').conCliente(id, 'suspender', usuario_id, motivo)));
  return r;
}

async function activarCliente(id, usuario_id, motivo = 'manual') {
  const { c, router, plan } = datosCliente(id);
  const r = await mk.activar(router, c, plan);
  db.prepare("UPDATE clientes SET estado = 'activo' WHERE id = ?").run(id);
  registrar('Servicio activado', { cliente_id: id, usuario_id, detalle: `${motivo}. ${r.pasos.join('. ')}` });
  r.pasos.push(...(await require('./conexiones').conCliente(id, 'activar', usuario_id, motivo)));
  return r;
}

async function sincronizarCliente(id, usuario_id) {
  const { c, router, plan } = datosCliente(id);
  if (!router) return null;
  if (mk.esColaC(c, plan)) {
    if (!plan || !c.ip) return null;
    const r = await mk.sincronizarCola(router, c, plan);
    registrar('Cola simple sincronizada', { cliente_id: id, usuario_id, detalle: r.pasos.join('. ') });
    return r;
  }
  const pasos = [];
  if (plan) pasos.push(...(await mk.aplicarPerfil(router, plan)).pasos);
  const r = await mk.sincronizarSecret(router, c, plan);
  r.pasos = [...pasos, ...r.pasos];
  registrar('PPPoE sincronizado', { cliente_id: id, usuario_id, detalle: r.pasos.join('. ') });
  return r;
}

// Registra un pago y lo aplica a las facturas pendientes (la más vieja primero).
async function registrarPago(cliente_id, { monto, metodo, referencia, nota, factura_id }, usuario_id) {
  datosCliente(cliente_id);
  monto = Math.round(Number(monto) * 100) / 100;
  if (!(monto > 0)) throw new Error('Monto inválido');
  const { pago_id, res } = (() => {
    db.exec('BEGIN');
    try {
      const info = db.prepare('INSERT INTO pagos (cliente_id, monto, meses, metodo, referencia, nota, usuario_id) VALUES (?,?,?,?,?,?,?)')
        .run(cliente_id, monto, 0, metodo || 'efectivo', referencia || null, nota || null, usuario_id);
      const r = fac.aplicarPago(info.lastInsertRowid, cliente_id, monto, factura_id);
      db.exec('COMMIT');
      return { pago_id: info.lastInsertRowid, res: r };
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  })();
  const detalle = res.aplicadas.map((a) => `${a.numero}: ${a.monto}`).join(', ') + (res.saldo ? ` · saldo a favor ${res.saldo}` : '');
  registrar('Pago registrado', { cliente_id, usuario_id, detalle: `${monto}. ${detalle}` });

  let promesa = null;
  try { promesa = require('./cobros').revisarTrasPago(cliente_id); } catch { /* nada */ }
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(cliente_id);
  let reconexion = null;
  if (c.estado === 'suspendido' && config().reconectar_al_pagar === '1' && !fac.cumpleCorte(c)) {
    try {
      reconexion = await activarCliente(cliente_id, usuario_id, 'Reconexión por pago');
    } catch (e) {
      reconexion = { error: e.message };
    }
  }
  try { require('./correo').recibo(pago_id); } catch (e) { console.error('Correo del recibo:', e.message); }
  return { pago_id, pagado_hasta: c.pagado_hasta, aplicadas: res.aplicadas, saldo: res.saldo, deuda: fac.deuda(cliente_id), reconexion, promesa };
}

function anularPago(pago_id, usuario_id, motivo = '') {
  const p = db.prepare('SELECT * FROM pagos WHERE id = ? AND anulado = 0').get(pago_id);
  if (!p) throw new Error('Pago no encontrado (o ya estaba anulado)');
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE pagos SET anulado = 1 WHERE id = ?').run(pago_id);
    fac.revertirPago(pago_id, p.cliente_id, p.monto);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  registrar('Pago anulado', { cliente_id: p.cliente_id, usuario_id, detalle: `Pago #${pago_id} de ${p.monto}${motivo ? ` · ${String(motivo).slice(0, 120)}` : ''}` });
  return p;
}

// Un pago igual (mismo cliente y monto) hecho hace poco: suele ser el mismo cobro registrado dos veces
function pagoRepetido(cliente_id, monto, minutos = 30) {
  return db.prepare(`SELECT pg.*, u.nombre cobrador FROM pagos pg LEFT JOIN usuarios u ON u.id = pg.usuario_id
    WHERE pg.cliente_id = ? AND pg.anulado = 0 AND abs(pg.monto - ?) < 0.01 AND pg.fecha >= datetime('now', 'localtime', ?)
    ORDER BY pg.id DESC LIMIT 1`).get(cliente_id, Math.round(Number(monto) * 100) / 100, `-${minutos} minutes`);
}

// Clientes activos que cumplen la regla de corte de su método (facturas vencidas sin pagar).
function morososParaCorte() {
  return fac.paraCorte();
}

// Facturas automáticas: el día de facturación de cada método, a partir de la hora puesta (0 = medianoche).
function horaFacturar() {
  const h = parseInt(config().facturacion_hora, 10);
  return h >= 0 && h <= 23 ? h : 0;
}
function facturarAutomatico() {
  if (config().facturacion_automatica !== '1') return;
  try {
    const nuevas = fac.generarAutomatico(undefined, horaFacturar());
    if (nuevas.length) registrar('Facturas generadas', { detalle: `${nuevas.length} facturas automáticas` });
  } catch (e) { registrar('Error generando facturas', { detalle: e.message }); }
}

async function corteAutomatico() {
  facturarAutomatico();
  try { require('./cobros').vencerPromesas(); } catch { /* nada */ }
  if (config().corte_automatico !== '1') return [];
  const res = [];
  for (const c of morososParaCorte()) {
    try {
      await suspenderCliente(c.id, null, 'Corte automático por falta de pago');
      try { require('./correo').corte(c.id); } catch (e) { console.error('Correo de corte:', e.message); }
      // Cobro de reconexión (solo en los cortes por falta de pago, no en los manuales)
      try { const rx = fac.cobrarReconexion(c); if (rx) registrar('Cargo por reconexión', { cliente_id: c.id, detalle: `${rx.numero} · ${rx.monto}` }); } catch (e) { registrar('Error en cargo de reconexión', { cliente_id: c.id, detalle: e.message }); }
      res.push({ cliente: c.codigo, ok: true });
    } catch (e) {
      registrar('Error en corte automático', { cliente_id: c.id, detalle: e.message });
      res.push({ cliente: c.codigo, ok: false, error: e.message });
    }
  }
  return res;
}

module.exports = { pagoRepetido, hoy, sumarMeses, suspenderCliente, activarCliente, sincronizarCliente, registrarPago, anularPago, morososParaCorte, corteAutomatico, facturarAutomatico, horaFacturar };
