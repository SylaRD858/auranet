// Facturación: métodos (día de factura, día de corte, cuántas facturas para cortar), zonas y facturas.
//
// Cada cliente usa el método de su zona, o uno propio si se lo asignan.
// Ejemplo del método "General": el 25 se generan las facturas del mes siguiente y el 6 se corta
// a quien tenga 1 factura vencida sin pagar.
const { db, precioPlan } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS metodos_facturacion (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL UNIQUE,
  dia_factura INTEGER NOT NULL DEFAULT 25,
  dia_corte INTEGER NOT NULL DEFAULT 6,
  facturas_corte INTEGER NOT NULL DEFAULT 1,
  activo INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS zonas (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL UNIQUE,
  router_id INTEGER REFERENCES routers(id),
  metodo_id INTEGER REFERENCES metodos_facturacion(id)
);
CREATE TABLE IF NOT EXISTS facturas (
  id INTEGER PRIMARY KEY,
  numero TEXT NOT NULL UNIQUE,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  periodo TEXT NOT NULL,
  descripcion TEXT NOT NULL,
  monto REAL NOT NULL,
  pagado REAL NOT NULL DEFAULT 0,
  emision TEXT NOT NULL,
  vence TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendiente',   -- pendiente | pagada | anulada
  creada TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS facturas_cliente_periodo ON facturas (cliente_id, periodo) WHERE estado != 'anulada';
CREATE INDEX IF NOT EXISTS facturas_estado ON facturas (estado, vence);
CREATE TABLE IF NOT EXISTS pago_factura (
  pago_id INTEGER NOT NULL REFERENCES pagos(id),
  factura_id INTEGER NOT NULL REFERENCES facturas(id),
  monto REAL NOT NULL
);
`);
const colsCli = db.prepare('PRAGMA table_info(clientes)').all().map((c) => c.name);
if (!colsCli.includes('zona_id')) db.exec('ALTER TABLE clientes ADD COLUMN zona_id INTEGER REFERENCES zonas(id)');
if (!colsCli.includes('metodo_id')) db.exec('ALTER TABLE clientes ADD COLUMN metodo_id INTEGER REFERENCES metodos_facturacion(id)');
const colsZona = db.prepare('PRAGMA table_info(zonas)').all().map((c) => c.name);
if (!colsZona.includes('rango_ip')) db.exec('ALTER TABLE zonas ADD COLUMN rango_ip TEXT');
if (!colsZona.includes('pool')) db.exec('ALTER TABLE zonas ADD COLUMN pool TEXT');
const colsMet = db.prepare('PRAGMA table_info(metodos_facturacion)').all().map((c) => c.name);
if (!colsMet.includes('modalidad')) db.exec("ALTER TABLE metodos_facturacion ADD COLUMN modalidad TEXT NOT NULL DEFAULT 'prepago'");
if (!colsCli.includes('saldo_favor')) db.exec('ALTER TABLE clientes ADD COLUMN saldo_favor REAL NOT NULL DEFAULT 0');

if (!db.prepare('SELECT COUNT(*) n FROM metodos_facturacion').get().n) {
  db.prepare("INSERT INTO metodos_facturacion (nombre, dia_factura, dia_corte, facturas_corte) VALUES ('General', 25, 6, 1)").run();
}
// Las zonas que antes eran texto libre pasan a ser zonas de verdad.
for (const { zona } of db.prepare("SELECT DISTINCT zona FROM clientes WHERE zona IS NOT NULL AND zona != '' AND zona_id IS NULL").all()) {
  db.prepare('INSERT OR IGNORE INTO zonas (nombre, metodo_id) VALUES (?, (SELECT MIN(id) FROM metodos_facturacion))').run(zona);
  const z = db.prepare('SELECT id FROM zonas WHERE nombre = ?').get(zona);
  db.prepare('UPDATE clientes SET zona_id = ? WHERE zona = ? AND zona_id IS NULL').run(z.id, zona);
}

// ---------- fechas ----------
const hoy = () => new Date().toLocaleDateString('en-CA');
const dos = (n) => String(n).padStart(2, '0');
const ultimoDia = (y, m) => new Date(y, m, 0).getDate(); // m: 1-12
const fechaEn = (y, m, dia) => `${y}-${dos(m)}-${dos(Math.min(dia, ultimoDia(y, m)))}`;
const mover = (y, m, delta) => { const t = y * 12 + (m - 1) + delta; return [Math.floor(t / 12), (t % 12) + 1]; };
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const nombrePeriodo = (p) => `${MESES[Number(p.slice(5)) - 1]} ${p.slice(0, 4)}`;

// El ciclo vigente de un método en una fecha: la última fecha de facturación (<= fecha)
// y el corte que le sigue. El período es el mes de ese corte.
function ciclo(metodo, fecha = hoy()) {
  let [y, m] = fecha.split('-').map(Number);
  let emision = fechaEn(y, m, metodo.dia_factura);
  if (emision > fecha) { [y, m] = mover(y, m, -1); emision = fechaEn(y, m, metodo.dia_factura); }
  let [vy, vm] = [y, m];
  let vence = fechaEn(vy, vm, metodo.dia_corte);
  if (vence <= emision) { [vy, vm] = mover(y, m, 1); vence = fechaEn(vy, vm, metodo.dia_corte); }
  // Prepago: la factura cobra el mes en que vence (se paga al empezar el mes que se usa).
  // Pospago: cobra el mes anterior al vencimiento (se paga el mes que ya se usó).
  const [py, pm] = metodo.modalidad === 'pospago' ? mover(vy, vm, -1) : [vy, vm];
  const limite = new Date(vence + 'T12:00:00'); limite.setDate(limite.getDate() - 1);
  return { emision, vence, limite: limite.toLocaleDateString('en-CA'), periodo: `${py}-${dos(pm)}` };
}
const rangoPeriodo = (p) => { const [y, m] = p.split('-').map(Number); return `1 al ${ultimoDia(y, m)} de ${MESES[m - 1]}`; };

// ---------- métodos de cada cliente ----------
function metodoGeneral() {
  const m = db.prepare('SELECT * FROM metodos_facturacion ORDER BY id LIMIT 1').get();
  if (m) return m;
  // empresa nueva sin métodos todavía: se le crea el General (factura el 25, corta el 6)
  db.prepare("INSERT OR IGNORE INTO metodos_facturacion (nombre, dia_factura, dia_corte, facturas_corte) VALUES ('General', 25, 6, 1)").run();
  return db.prepare('SELECT * FROM metodos_facturacion ORDER BY id LIMIT 1').get();
}
function metodoDe(c) {
  if (c.metodo_id) { const m = db.prepare('SELECT * FROM metodos_facturacion WHERE id = ?').get(c.metodo_id); if (m) return m; }
  if (c.zona_id) {
    const m = db.prepare('SELECT m.* FROM zonas z JOIN metodos_facturacion m ON m.id = z.metodo_id WHERE z.id = ?').get(c.zona_id);
    if (m) return m;
  }
  return metodoGeneral();
}

function siguienteNumero() {
  const u = db.prepare("SELECT numero FROM facturas ORDER BY id DESC LIMIT 1").get();
  const n = u ? parseInt(u.numero.replace(/\D/g, ''), 10) + 1 : 1;
  return `F${String(n).padStart(6, '0')}`;
}

function transaccion(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------- Renglones de la factura y cargos extra ----------
db.exec(`CREATE TABLE IF NOT EXISTS factura_lineas (
  id INTEGER PRIMARY KEY AUTOINCREMENT, factura_id INTEGER NOT NULL REFERENCES facturas(id),
  concepto TEXT NOT NULL, monto REAL NOT NULL, tipo TEXT NOT NULL, ref_id INTEGER, orden INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_factura_lineas ON factura_lineas (factura_id);
CREATE TABLE IF NOT EXISTS cargos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  concepto TEXT NOT NULL,
  monto REAL NOT NULL,                 -- negativo = descuento
  tipo TEXT NOT NULL,                  -- mensual (cada mes hasta quitarlo) | cuotas (N meses) | una_vez (la próxima factura)
  cuotas INTEGER, cobradas INTEGER NOT NULL DEFAULT 0,
  financia INTEGER NOT NULL DEFAULT 0, -- 1 = es el financiamiento de una deuda
  activo INTEGER NOT NULL DEFAULT 1, nota TEXT,
  creado TEXT NOT NULL DEFAULT (datetime('now','localtime')), creado_por INTEGER
);`);

const plataDe = (n) => Math.round(Number(n || 0) * 100) / 100;
// Lo que se le cobra al cliente en un ciclo: su plan, sus conexiones adicionales y sus cargos/descuentos.
function lineasDe(c) {
  require('./conexiones'); // crea su tabla si hace falta
  const l = [];
  const plan = c.plan_id ? db.prepare('SELECT * FROM planes WHERE id = ?').get(c.plan_id) : null;
  if (plan && !c.gratis) { const p = precioPlan(plan, c.zona_id); if (p > 0) l.push({ concepto: `Internet ${plan.nombre}`, detalle: plan.bajada ? `${plan.bajada}/${plan.subida}` : '', monto: p, tipo: 'plan', ref_id: plan.id }); }
  for (const x of db.prepare("SELECT x.*, p.nombre plan, p.bajada, p.subida FROM cliente_conexiones x LEFT JOIN planes p ON p.id = x.plan_id WHERE x.cliente_id = ? AND x.estado != 'retirado' AND x.gratis = 0 ORDER BY x.numero").all(c.id)) {
    const pl = x.plan_id && db.prepare('SELECT * FROM planes WHERE id = ?').get(x.plan_id);
    const p = pl ? precioPlan(pl, c.zona_id) : 0;
    if (p > 0) l.push({ concepto: `Internet ${x.plan} · ${x.nombre} (${c.codigo}-${x.numero})`, detalle: x.bajada ? `${x.bajada}/${x.subida}` : '', monto: p, tipo: 'conexion', ref_id: x.id });
  }
  for (const k of db.prepare('SELECT * FROM cargos WHERE cliente_id = ? AND activo = 1 ORDER BY monto < 0, id').all(c.id)) {
    if (k.tipo === 'cuotas' && k.cobradas >= k.cuotas) continue;
    const concepto = k.tipo === 'cuotas' ? `${k.concepto} (cuota ${k.cobradas + 1} de ${k.cuotas})` : k.concepto;
    l.push({ concepto, monto: plataDe(k.monto), tipo: k.monto < 0 ? 'descuento' : 'cargo', ref_id: k.id });
  }
  return l;
}
const totalDe = (l) => Math.max(0, plataDe(l.reduce((s, x) => s + x.monto, 0)));
// Los descuentos no pasan del total: si cubren toda la factura, sale en cero (pagada) y lo que sobra
// de un descuento queda en x.sobra (el de una sola vez se guarda para la próxima factura).
function topeDescuentos(lineas) {
  let queda = plataDe(lineas.filter((x) => x.monto > 0).reduce((t, x) => t + x.monto, 0));
  return lineas.map((x) => ({ ...x })).filter((x) => {
    if (x.monto >= 0) return true;
    const usa = plataDe(Math.min(-x.monto, queda));
    if (usa <= 0) return false; // no cabe en esta factura: queda para la próxima
    x.sobra = plataDe(-x.monto - usa); x.monto = -usa; queda = plataDe(queda - usa);
    return true;
  });
}

// ---------- Días de uso ----------
// Al cliente nuevo, su primera mensualidad se le rebaja por los días de ese mes que todavía no tenía el servicio:
// precio del mes ÷ días del mes = precio del día, por los días antes de instalarle.
const diasDeUsoActivo = () => { try { return require('./db').config().fac_dias_uso === '1'; } catch { return false; } };
function inicioServicio(c) {
  let i = null; try { i = db.prepare('SELECT MIN(substr(instalada, 1, 10)) d FROM instalaciones WHERE cliente_id = ? AND instalada IS NOT NULL').get(c.id); } catch { /* sin tabla */ }
  return (i && i.d) || (c.creado ? String(c.creado).slice(0, 10) : null);
}
function diasDeUso(c, cic, lineas) {
  if (!diasDeUsoActivo() || !cic || !/^\d{4}-\d{2}$/.test(cic.periodo)) return null;
  // solo la primera mensualidad (las de instalación u otros servicios no cuentan)
  if (c.id && db.prepare("SELECT 1 FROM facturas WHERE cliente_id = ? AND estado != 'anulada' AND periodo NOT LIKE '0%' LIMIT 1").get(c.id)) return null;
  const ini = inicioServicio(c); if (!ini) return null;
  const [y, m] = cic.periodo.split('-').map(Number), dias = ultimoDia(y, m);
  if (ini <= `${cic.periodo}-01` || ini > `${cic.periodo}-${dos(dias)}`) return null;
  // los que se instalan hasta el día que diga la configuración (10 si no dice) pagan el mes entero
  let desde = 10; try { const v = parseInt(require('./db').config().fac_dias_uso_desde, 10); if (v >= 0 && v <= 28) desde = v; } catch { /* 10 */ }
  if (Number(ini.slice(8)) <= desde) return null;
  const sinUso = Number(ini.slice(8)) - 1, base = plataDe(lineas.filter((x) => x.tipo === 'plan' || x.tipo === 'conexion').reduce((t, x) => t + x.monto, 0));
  if (sinUso <= 0 || base <= 0) return null;
  const porDia = base / dias, monto = plataDe(porDia * sinUso);
  return { concepto: `Días sin uso: se instaló el ${Number(ini.slice(8))} de ${MESES[m - 1].toLowerCase()}, usa ${dias - sinUso} de ${dias} días (${sinUso} × ${porDia.toFixed(2)} por día)`,
    monto: -monto, tipo: 'dias', ref_id: null, usados: dias - sinUso, sinUso, dias, porDia: plataDe(porDia), desde: ini };
}
const conDiasDeUso = (c, cic, lineas) => { const d = diasDeUso(c, cic, lineas); return d ? [...lineas, d] : lineas; };

// Crea la factura del ciclo vigente para un cliente si no la tiene. Devuelve la factura o null.
function facturarCliente(c, fecha = hoy()) {
  if (c.estado === 'retirado') return null;
  const met = metodoDe(c);
  const cic = ciclo(met, fecha);
  let lineas = lineasDe(c);  // un cliente gratis solo paga sus otras conexiones y cargos, si tiene
  if (!lineas.some((x) => x.monto > 0)) return null;
  lineas = topeDescuentos(conDiasDeUso(c, cic, lineas));
  const monto = totalDe(lineas);
  if (db.prepare("SELECT 1 FROM facturas WHERE cliente_id = ? AND periodo = ? AND estado != 'anulada'").get(c.id, cic.periodo)) return null;
  // Cliente traído de otro sistema sin facturas todavía: si ya tiene pagado ese período, no se le factura.
  const tieneFacturas = db.prepare("SELECT 1 FROM facturas WHERE cliente_id = ? AND estado != 'anulada'").get(c.id);
  if (!tieneFacturas && c.pagado_hasta && c.pagado_hasta > cic.vence) return null;
  const principal = lineas.find((x) => x.tipo === 'plan') || lineas.find((x) => x.tipo === 'conexion') || lineas[0];
  const mas = lineas.length - 1;
  const desc = `${principal.concepto} · ${nombrePeriodo(cic.periodo)} (${rangoPeriodo(cic.periodo)})${mas > 0 ? ` + ${mas} más` : ''}`;
  const info = db.prepare(`INSERT INTO facturas (numero, cliente_id, periodo, descripcion, monto, emision, vence, estado)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(siguienteNumero(), c.id, cic.periodo, desc, monto, cic.emision, cic.vence, monto > 0.001 ? 'pendiente' : 'pagada');
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(info.lastInsertRowid);
  const insL = db.prepare('INSERT INTO factura_lineas (factura_id, concepto, monto, tipo, ref_id, orden) VALUES (?, ?, ?, ?, ?, ?)');
  // a la mensualidad no se le pone la velocidad entre paréntesis: el nombre del plan ya lo dice
  lineas.forEach((x, i) => insL.run(f.id, x.concepto + (x.detalle && x.tipo !== 'plan' && x.tipo !== 'conexion' ? ` (${x.detalle})` : ''), x.monto, x.tipo, x.ref_id || null, i));
  try { require('./fiscal').asignar(f.id); } catch (e) { console.error('NCF:', e.message); } // NCF si la empresa factura con comprobantes
  // Cuotas y cargos de una sola vez: se cuentan como cobrados
  for (const x of lineas) if (x.tipo === 'cargo' || x.tipo === 'descuento') {
    const k = db.prepare('SELECT * FROM cargos WHERE id = ?').get(x.ref_id);
    if (!k) continue;
    if (k.tipo === 'cuotas') db.prepare('UPDATE cargos SET cobradas = cobradas + 1, activo = CASE WHEN cobradas + 1 >= cuotas THEN 0 ELSE 1 END WHERE id = ?').run(k.id);
    if (k.tipo === 'una_vez' && x.sobra > 0.001) db.prepare('UPDATE cargos SET monto = ?, nota = trim(coalesce(nota, \'\') || ?) WHERE id = ?')
      .run(-x.sobra, ` · se usaron ${x.monto * -1} en ${f.numero}`, k.id); // sigue el resto para la próxima
    else if (k.tipo === 'una_vez') db.prepare('UPDATE cargos SET cobradas = 1, activo = 0 WHERE id = ?').run(k.id);
  }
  // Saldo a favor del cliente
  const saldo = db.prepare('SELECT saldo_favor FROM clientes WHERE id = ?').get(c.id).saldo_favor || 0;
  if (saldo > 0 && f.monto > 0.001) {
    const usa = Math.min(saldo, f.monto);
    db.prepare("UPDATE facturas SET pagado = ?, estado = CASE WHEN ? >= monto - 0.001 THEN 'pagada' ELSE 'pendiente' END WHERE id = ?").run(usa, usa, f.id);
    db.prepare('UPDATE clientes SET saldo_favor = saldo_favor - ? WHERE id = ?').run(usa, c.id);
  }
  actualizarPagadoHasta(c.id);
  try { require('./correo').factura(f); } catch (e) { console.error('Correo de la factura:', e.message); }
  return f;
}

// Genera las facturas del ciclo vigente de todos (o de una zona). Se puede correr las veces que sea:
// no repite facturas.
function generar({ zonaId = null, fecha = hoy() } = {}) {
  const clientes = db.prepare(`SELECT * FROM clientes WHERE estado != 'retirado' ${zonaId ? 'AND zona_id = ?' : ''}`).all(...(zonaId ? [zonaId] : []));
  return transaccion(() => clientes.map((c) => facturarCliente(c, fecha)).filter(Boolean));
}

// Generación automática: solo para clientes cuyo método ya llegó a su día de facturación en el ciclo vigente.
// Con `hora` (0-23), el mismo día de facturación espera a esa hora; si ya pasó el día, factura igual.
function generarAutomatico(fecha = hoy(), hora = null, horaActual = new Date().getHours()) {
  const clientes = db.prepare("SELECT * FROM clientes WHERE estado != 'retirado' AND plan_id IS NOT NULL").all();
  return transaccion(() => clientes.map((c) => {
    const cic = ciclo(metodoDe(c), fecha);
    if (cic.emision > fecha) return null;
    if (cic.emision === fecha && hora != null && horaActual < hora) return null;
    return facturarCliente(c, fecha);
  }).filter(Boolean));
}

// "Pagado hasta": vencimiento de la primera factura sin pagar, o el próximo corte si está al día.
function actualizarPagadoHasta(clienteId) {
  const pend = db.prepare("SELECT MIN(vence) v FROM facturas WHERE cliente_id = ? AND estado = 'pendiente'").get(clienteId).v;
  let valor = pend;
  if (!valor) {
    const ult = db.prepare("SELECT MAX(periodo) p FROM facturas WHERE cliente_id = ? AND estado = 'pagada'").get(clienteId).p;
    if (ult) {
      const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(clienteId);
      const [y, m] = mover(...ult.split('-').map(Number), 1);
      valor = fechaEn(y, m, metodoDe(c).dia_corte);
    }
  }
  if (valor) db.prepare('UPDATE clientes SET pagado_hasta = ? WHERE id = ?').run(valor, clienteId);
}

// Cómo se dice a qué se fue un pago: si paga su factura (una sola, completa) es "Pagó la factura";
// si es parte de una factura, o se reparte entre varias que debía, es "Abonado".
function textoAplicado(apl, dinero = (n) => Number(n).toFixed(2)) {
  if (!apl || !apl.length) return '';
  const tot = apl.reduce((t, a) => t + a.monto, 0), nums = apl.map((a) => a.numero).join(', ');
  if (apl.length === 1) return apl[0].completa ? `Pagó la factura ${nums}.` : `Abonado a la factura ${nums}: ${dinero(tot)}.`;
  return `Abonado a lo pendiente: ${dinero(tot)} (${nums}).`;
}
// Aplica un pago a las facturas pendientes (la más vieja primero). Lo que sobra queda como saldo a favor.
function aplicarPago(pagoId, clienteId, monto, primeroId = null) {
  let resta = Number(monto);
  const pend = db.prepare("SELECT * FROM facturas WHERE cliente_id = ? AND estado = 'pendiente' ORDER BY vence, id").all(clienteId);
  if (primeroId) pend.sort((a, b) => (b.id === Number(primeroId)) - (a.id === Number(primeroId))); // la factura elegida primero
  const aplicadas = [];
  for (const f of pend) {
    if (resta <= 0.001) break;
    const falta = f.monto - f.pagado;
    const usa = Math.min(falta, resta);
    db.prepare("UPDATE facturas SET pagado = pagado + ?, estado = CASE WHEN pagado + ? >= monto - 0.001 THEN 'pagada' ELSE 'pendiente' END WHERE id = ?").run(usa, usa, f.id);
    db.prepare('INSERT INTO pago_factura (pago_id, factura_id, monto) VALUES (?, ?, ?)').run(pagoId, f.id, usa);
    aplicadas.push({ numero: f.numero, monto: usa, completa: usa >= falta - 0.001 });
    resta -= usa;
  }
  if (resta > 0.001) db.prepare('UPDATE clientes SET saldo_favor = saldo_favor + ? WHERE id = ?').run(resta, clienteId);
  actualizarPagadoHasta(clienteId);
  return { aplicadas, saldo: resta > 0.001 ? resta : 0 };
}

function revertirPago(pagoId, clienteId, monto) {
  const ap = db.prepare('SELECT * FROM pago_factura WHERE pago_id = ?').all(pagoId);
  let usado = 0;
  for (const a of ap) {
    db.prepare("UPDATE facturas SET pagado = max(0, pagado - ?), estado = CASE WHEN estado = 'anulada' THEN 'anulada' ELSE 'pendiente' END WHERE id = ?").run(a.monto, a.factura_id);
    usado += a.monto;
  }
  db.prepare('DELETE FROM pago_factura WHERE pago_id = ?').run(pagoId);
  const sobrante = Number(monto) - usado;
  if (sobrante > 0.001) db.prepare('UPDATE clientes SET saldo_favor = max(0, saldo_favor - ?) WHERE id = ?').run(sobrante, clienteId);
  actualizarPagadoHasta(clienteId);
}

function anularFactura(facturaId) {
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(facturaId);
  if (!f || f.estado === 'anulada') throw new Error('Factura no encontrada');
  if (f.pagado > 0) {
    db.prepare('UPDATE clientes SET saldo_favor = saldo_favor + ? WHERE id = ?').run(f.pagado, f.cliente_id); // lo pagado pasa a saldo
  }
  db.prepare("UPDATE facturas SET estado = 'anulada' WHERE id = ?").run(facturaId);
  // Las cuotas y cargos de una vez de esa factura se vuelven a cobrar en la próxima
  for (const x of db.prepare("SELECT ref_id FROM factura_lineas WHERE factura_id = ? AND tipo IN ('cargo','descuento')").all(facturaId)) {
    db.prepare("UPDATE cargos SET cobradas = MAX(0, cobradas - 1), activo = 1 WHERE id = ? AND tipo IN ('cuotas','una_vez')").run(x.ref_id);
  }
  db.prepare('DELETE FROM pago_factura WHERE factura_id = ?').run(facturaId);
  actualizarPagadoHasta(f.cliente_id);
  return f;
}

// Facturas vencidas sin pagar (vence <= fecha)
function vencidas(clienteId, fecha = hoy()) {
  return db.prepare("SELECT * FROM facturas WHERE cliente_id = ? AND estado = 'pendiente' AND vence <= ? AND COALESCE(corte, 1) = 1 ORDER BY vence").all(clienteId, fecha);
}

// Clientes activos que cumplen la regla de corte de su método.
// Cuántas facturas vencidas hacen falta para suspender a este cliente: la suya (si se la pusieron) o la de su método.
// 0 = a este cliente no se le suspende (sigue facturando normal).
if (!db.prepare('PRAGMA table_info(clientes)').all().some((x) => x.name === 'corte_facturas')) db.exec('ALTER TABLE clientes ADD COLUMN corte_facturas INTEGER');
const facturasParaCorte = (c) => (c.corte_facturas != null && c.corte_facturas !== '' ? Number(c.corte_facturas) : metodoDe(c).facturas_corte);
function paraCorte(fecha = hoy()) {
  const cands = db.prepare(`SELECT DISTINCT c.* FROM clientes c JOIN facturas f ON f.cliente_id = c.id
    WHERE c.estado = 'activo' AND c.gratis = 0 AND f.estado = 'pendiente' AND f.vence <= ? AND COALESCE(f.corte, 1) = 1`).all(fecha);
  const prom = require('./cobros').conPromesa(); // con promesa de pago vigente no se cortan
  return cands.filter((c) => { const n = facturasParaCorte(c); return n > 0 && !prom.has(c.id) && vencidas(c.id, fecha).length >= n; });
}

function cumpleCorte(c, fecha = hoy()) {
  if (require('./cobros').promesaActiva(c.id)) return false;
  // Cortado con la reconexión sin pagar: sigue cortado hasta que la pague (o se la exoneren)
  if (c.estado === 'suspendido' && reconexionPendiente(c.id)) return true;
  const n = facturasParaCorte(c);
  return n > 0 && vencidas(c.id, fecha).length >= n;
}

// ---------- Factura de otros servicios (instalación, venta de equipos, visitas…) ----------
// Con artículos, cantidad y precio. No es la del mes de internet; si no la paga, solo cuenta para el corte si se marca.
for (const [t, c, d] of [['facturas', 'corte', 'INTEGER NOT NULL DEFAULT 1'], ['facturas', 'nota', 'TEXT'], ['factura_lineas', 'cantidad', 'REAL'], ['factura_lineas', 'precio', 'REAL']])
  if (!db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`);
const esOtros = (f) => /^0OS-/.test(f.periodo || '');
function facturaOtros(clienteId, d) {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(Number(clienteId));
  if (!c) throw new Error('Cliente no encontrado');
  const n = (x) => Number(String(x ?? '').replace(/,/g, '')) || 0;
  let l = d.lineas; if (typeof l === 'string') { try { l = JSON.parse(l); } catch { l = []; } }
  const lineas = (Array.isArray(l) ? l : []).map((x) => ({ concepto: String(x.concepto || '').trim().slice(0, 120), cantidad: n(x.cantidad) || 1, precio: n(x.precio) }))
    .filter((x) => x.concepto && x.precio > 0 && x.cantidad > 0).map((x) => ({ ...x, monto: plataDe(x.cantidad * x.precio) }));
  if (!lineas.length) throw new Error('Agrega al menos un artículo con su precio');
  const sub = plataDe(lineas.reduce((s, x) => s + x.monto, 0)), desc = Math.min(sub, Math.max(0, n(d.descuento)));
  const itbis = d.itbis ? plataDe((sub - desc) * 0.18) : 0, total = plataDe(sub - desc + itbis);
  if (!(total > 0)) throw new Error('El total tiene que ser mayor que cero');
  const f0 = hoy(), vence = /^\d{4}-\d{2}-\d{2}$/.test(d.vence || '') && d.vence >= f0 ? d.vence : f0;
  const titulo = String(d.titulo || '').trim().slice(0, 80) || (lineas.length === 1 ? lineas[0].concepto : `${lineas[0].concepto} + ${lineas.length - 1} más`);
  return transaccion(() => {
    const info = db.prepare('INSERT INTO facturas (numero, cliente_id, periodo, descripcion, monto, emision, vence, corte, nota) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(siguienteNumero(), c.id, `0OS-${Date.now()}`, titulo, total, f0, vence, d.corte ? 1 : 0, String(d.nota || '').trim().slice(0, 300) || null);
    const id = Number(info.lastInsertRowid), ins = db.prepare('INSERT INTO factura_lineas (factura_id, concepto, monto, tipo, orden, cantidad, precio) VALUES (?, ?, ?, ?, ?, ?, ?)');
    lineas.forEach((x, i) => ins.run(id, x.concepto, x.monto, 'otro', i, x.cantidad, x.precio));
    if (desc) ins.run(id, 'Descuento', -desc, 'descuento', 900, 1, -desc);
    if (itbis) ins.run(id, 'ITBIS 18%', itbis, 'itbis', 950, 1, itbis);
    try { require('./fiscal').asignar(id); } catch (e) { console.error('NCF:', e.message); }
    // Saldo a favor del cliente: se usa aquí también
    const saldo = db.prepare('SELECT saldo_favor FROM clientes WHERE id = ?').get(c.id).saldo_favor || 0;
    if (saldo > 0) {
      const usa = Math.min(saldo, total);
      db.prepare("UPDATE facturas SET pagado = ?, estado = CASE WHEN ? >= monto THEN 'pagada' ELSE estado END WHERE id = ?").run(usa, usa, id);
      db.prepare('UPDATE clientes SET saldo_favor = saldo_favor - ? WHERE id = ?').run(usa, c.id);
    }
    actualizarPagadoHasta(c.id);
    return db.prepare('SELECT * FROM facturas WHERE id = ?').get(id);
  });
}

// ---------- Cobro de reconexión ----------
// Al cortar por falta de pago se le suma a lo que debe; para volver paga la deuda más la reconexión.
if (!db.prepare('PRAGMA table_info(zonas)').all().some((x) => x.name === 'reconexion_monto')) db.exec('ALTER TABLE zonas ADD COLUMN reconexion_monto REAL'); // vacío = el monto general
const reconexionPendiente = (clienteId) => db.prepare("SELECT * FROM facturas WHERE cliente_id = ? AND estado = 'pendiente' AND periodo LIKE '0RX-%' ORDER BY id DESC LIMIT 1").get(clienteId) || null;
function montoReconexion(c) {
  const cfg = require('./db').config();
  if (cfg.reconexion_activo !== '1') return 0;
  const z = c.zona_id ? db.prepare('SELECT reconexion_monto FROM zonas WHERE id = ?').get(c.zona_id) : null;
  return plataDe(z && z.reconexion_monto != null ? z.reconexion_monto : cfg.reconexion_monto);
}
function cobrarReconexion(c) {
  if (c.gratis || reconexionPendiente(c.id)) return null;
  const monto = montoReconexion(c);
  if (!(monto > 0)) return null;
  const f = hoy();
  const info = db.prepare(`INSERT INTO facturas (numero, cliente_id, periodo, descripcion, monto, emision, vence) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(siguienteNumero(), c.id, `0RX-${Date.now()}`, 'Cargo por reconexión', monto, f, f);
  db.prepare("INSERT INTO factura_lineas (factura_id, concepto, monto, tipo, orden) VALUES (?, 'Cargo por reconexión', ?, 'reconexion', 0)").run(info.lastInsertRowid, monto);
  try { require('./fiscal').asignar(Number(info.lastInsertRowid)); } catch (e) { console.error('NCF:', e.message); }
  actualizarPagadoHasta(c.id);
  return db.prepare('SELECT * FROM facturas WHERE id = ?').get(info.lastInsertRowid);
}

function deuda(clienteId) {
  return db.prepare("SELECT COALESCE(SUM(monto - pagado), 0) t, COUNT(*) n FROM facturas WHERE cliente_id = ? AND estado = 'pendiente'").get(clienteId);
}

// Financiar la deuda: las facturas pendientes quedan "financiadas" (ya no cuentan para el corte)
// y lo que se debe, con su recargo, se cobra en N cuotas en las próximas facturas.
function financiar(clienteId, { cuotas, recargo = 0, usuarioId = null } = {}) {
  cuotas = Math.round(Number(cuotas)); recargo = Number(recargo) || 0;
  if (!(cuotas >= 1 && cuotas <= 36)) throw new Error('Elige entre 1 y 36 cuotas');
  if (!(recargo >= 0 && recargo <= 100)) throw new Error('El recargo va de 0 a 100 %');
  return transaccion(() => {
    const pend = db.prepare("SELECT * FROM facturas WHERE cliente_id = ? AND estado = 'pendiente'").all(clienteId);
    const debe = plataDe(pend.reduce((s, f) => s + f.monto - f.pagado, 0));
    if (!(debe > 0)) throw new Error('El cliente no tiene deuda pendiente');
    const total = plataDe(debe * (1 + recargo / 100)), cuota = plataDe(total / cuotas);
    for (const f of pend) db.prepare("UPDATE facturas SET estado = 'financiada' WHERE id = ?").run(f.id);
    const concepto = `Financiamiento de deuda (${pend.map((f) => f.numero).join(', ')}${recargo ? ` + ${recargo} %` : ''})`;
    const id = Number(db.prepare("INSERT INTO cargos (cliente_id, concepto, monto, tipo, cuotas, financia, creado_por, nota) VALUES (?, ?, ?, 'cuotas', ?, 1, ?, ?)")
      .run(clienteId, concepto, cuota, cuotas, usuarioId, `Debía ${debe.toLocaleString('en-US', { minimumFractionDigits: 2 })}; total con recargo ${total.toLocaleString('en-US', { minimumFractionDigits: 2 })}`).lastInsertRowid);
    actualizarPagadoHasta(clienteId);
    return { id, debe, total, cuota, cuotas, facturas: pend.map((f) => f.numero) };
  });
}

// Recargo por financiar según cuántas cuotas (Configuración → Cobros). Fuera de la tabla, lo aprueba un supervisor.
const RECARGOS_DEFECTO = '1:0, 2-3:5, 4-6:10, 7-9:15, 10-12:20';
function tablaRecargos(texto) {
  const t = texto != null ? texto : (db.prepare("SELECT valor FROM config WHERE clave = 'fin_recargos'").get() || {}).valor;
  const filas = [];
  for (const parte of String(t == null || t === '' ? RECARGOS_DEFECTO : t).split(/[,;\n]+/)) {
    const m = parte.trim().match(/^(\d+)\s*(?:-|a)\s*(\d+)\s*:\s*(\d+(?:\.\d+)?)\s*%?$/i) || parte.trim().match(/^(\d+)()\s*:\s*(\d+(?:\.\d+)?)\s*%?$/);
    if (m) filas.push({ desde: Number(m[1]), hasta: Number(m[2] || m[1]), recargo: Number(m[3]) });
  }
  return filas.sort((a, b) => a.desde - b.desde);
}
function recargoSugerido(cuotas, tabla = tablaRecargos()) {
  const f = tabla.find((x) => cuotas >= x.desde && cuotas <= x.hasta);
  return f ? f.recargo : null;
}
db.exec(`CREATE TABLE IF NOT EXISTS fin_solicitudes (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL, cuotas INTEGER NOT NULL, recargo REAL NOT NULL, sugerido REAL,
  debe REAL, motivo TEXT, pedido_por INTEGER, estado TEXT NOT NULL DEFAULT 'pendiente', resuelto_por INTEGER, nota_resuelve TEXT, creado INTEGER, resuelto INTEGER)`);
const solicitudesDe = (clienteId) => db.prepare("SELECT s.*, u.nombre pedido FROM fin_solicitudes s LEFT JOIN usuarios u ON u.id = s.pedido_por WHERE s.cliente_id = ? AND s.estado = 'pendiente' ORDER BY s.id DESC").all(clienteId);

// Descuento a una factura que todavía se debe: se rebaja de lo que falta pagar (no se devuelve nada de lo ya pagado)
function descontarFactura(facturaId, monto, concepto) {
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(Number(facturaId));
  if (!f || f.estado !== 'pendiente') throw new Error('Esa factura no está pendiente');
  const debe = plataDe(f.monto - f.pagado), m = plataDe(monto);
  if (!(m > 0)) throw new Error('Pon el monto del descuento');
  if (m > debe + 0.001) throw new Error(`El descuento no puede pasar de lo que debe esa factura (${debe.toFixed(2)})`);
  const orden = (db.prepare('SELECT max(orden) o FROM factura_lineas WHERE factura_id = ?').get(f.id).o || 0) + 1;
  db.prepare("INSERT INTO factura_lineas (factura_id, concepto, monto, tipo, orden) VALUES (?, ?, ?, 'descuento', ?)").run(f.id, String(concepto || 'Descuento').slice(0, 80), -m, orden);
  const nuevo = plataDe(f.monto - m);
  db.prepare('UPDATE facturas SET monto = ?, estado = ? WHERE id = ?').run(nuevo, f.pagado >= nuevo - 0.001 ? 'pagada' : 'pendiente', f.id);
  actualizarPagadoHasta(f.cliente_id);
  return { ...db.prepare('SELECT * FROM facturas WHERE id = ?').get(f.id), descuento: m };
}
module.exports = { tablaRecargos, recargoSugerido, RECARGOS_DEFECTO, solicitudesDe, descontarFactura, facturaOtros, esOtros, reconexionPendiente, montoReconexion, cobrarReconexion,
  facturasParaCorte, lineasDe, totalDe, financiar, textoAplicado, diasDeUso, conDiasDeUso, inicioServicio,
  topeDescuentos, ciclo, metodoDe, metodoGeneral, generar, generarAutomatico, facturarCliente, aplicarPago, revertirPago, anularFactura,
  vencidas, paraCorte, cumpleCorte, deuda, actualizarPagadoHasta, nombrePeriodo, rangoPeriodo, hoy,
};
