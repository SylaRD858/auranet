// Planes: tipo (PPPoE o cola simple), ráfagas, y planes de prueba temporales por cliente.
//
// Un plan de prueba cambia SOLO la velocidad en el router por unas horas o días.
// La facturación no cambia: el cliente se sigue facturando con su plan (clientes.plan_id).
const { db, registrar, paraCadaEmpresa } = require('./db');
const mk = require('./mikrotik');

const cols = db.prepare('PRAGMA table_info(planes)').all().map((c) => c.name);
for (const [c, t] of [['tipo', "TEXT NOT NULL DEFAULT 'pppoe'"], ['rafaga', 'INTEGER NOT NULL DEFAULT 0'], ['rafaga_bajada', 'TEXT'],
  ['rafaga_subida', 'TEXT'], ['rafaga_duracion', 'INTEGER NOT NULL DEFAULT 5'], ['rafaga_umbral', 'INTEGER NOT NULL DEFAULT 75']]) {
  if (!cols.includes(c)) db.exec(`ALTER TABLE planes ADD COLUMN ${c} ${t}`);
}
db.exec(`
CREATE TABLE IF NOT EXISTS pruebas_plan (
  id INTEGER PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  plan_id INTEGER NOT NULL REFERENCES planes(id),
  plan_original_id INTEGER REFERENCES planes(id),
  inicio TEXT NOT NULL,
  fin TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'activa',      -- activa | terminada | aceptada | cancelada
  usuario_id INTEGER REFERENCES usuarios(id),
  nota TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS pruebas_activas ON pruebas_plan (estado, fin);
`);

const ahora = () => new Date();
const iso = (d) => d.toISOString();

function pruebaActiva(clienteId) {
  return db.prepare(`SELECT pr.*, p.nombre plan, p.bajada, p.subida, o.nombre plan_original FROM pruebas_plan pr
    JOIN planes p ON p.id = pr.plan_id LEFT JOIN planes o ON o.id = pr.plan_original_id
    WHERE pr.cliente_id = ? AND pr.estado = 'activa' ORDER BY pr.id DESC LIMIT 1`).get(clienteId);
}

// Plan que manda en el router ahora (el de prueba si hay una activa).
function planEfectivo(c) {
  const pr = pruebaActiva(c.id);
  const id = pr ? pr.plan_id : c.plan_id;
  return id ? db.prepare('SELECT * FROM planes WHERE id = ?').get(id) : null;
}

function datos(clienteId) {
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(clienteId);
  if (!c) throw new Error('Cliente no encontrado');
  const router = c.router_id ? db.prepare('SELECT * FROM routers WHERE id = ?').get(c.router_id) : null;
  return { c, router };
}

async function iniciarPrueba(clienteId, planId, horas, usuarioId, nota) {
  const { c, router } = datos(clienteId);
  if (!router) throw new Error('El cliente no tiene router');
  if (pruebaActiva(c.id)) throw new Error('Ya tiene una prueba activa: termínala primero');
  const plan = db.prepare('SELECT * FROM planes WHERE id = ?').get(planId);
  if (!plan) throw new Error('Plan no encontrado');
  if (plan.id === c.plan_id) throw new Error('Ese ya es su plan');
  const actual = c.plan_id ? db.prepare('SELECT tipo FROM planes WHERE id = ?').get(c.plan_id) : null;
  if ((actual ? actual.tipo : 'pppoe') !== plan.tipo) throw new Error('El plan de prueba tiene que ser del mismo tipo (PPPoE o cola simple) que el suyo');
  horas = Math.min(24 * 30, Math.max(1, Number(horas) || 24));
  const r = await mk.cambiarVelocidad(router, c, plan);
  const fin = new Date(Date.now() + horas * 3600 * 1000);
  const id = db.prepare(`INSERT INTO pruebas_plan (cliente_id, plan_id, plan_original_id, inicio, fin, usuario_id, nota)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(c.id, plan.id, c.plan_id, iso(ahora()), iso(fin), usuarioId, nota || null).lastInsertRowid;
  registrar('Prueba de plan iniciada', { cliente_id: c.id, usuario_id: usuarioId,
    detalle: `${plan.nombre} por ${horas} h (hasta ${fin.toLocaleString('es-DO')}). La facturación no cambia. ${r.pasos.join('. ')}` });
  return { id, fin, pasos: r.pasos, simulado: r.simulado };
}

// Termina la prueba y devuelve la velocidad del plan que paga.
async function terminarPrueba(pruebaId, usuarioId, motivo = 'manual') {
  const pr = db.prepare('SELECT * FROM pruebas_plan WHERE id = ? AND estado = ?').get(pruebaId, 'activa');
  if (!pr) throw new Error('La prueba ya no está activa');
  const { c, router } = datos(pr.cliente_id);
  const plan = c.plan_id ? db.prepare('SELECT * FROM planes WHERE id = ?').get(c.plan_id) : null;
  let pasos = [];
  if (plan && router) pasos = (await mk.cambiarVelocidad(router, c, plan)).pasos;
  db.prepare("UPDATE pruebas_plan SET estado = 'terminada', fin = ?, error = NULL WHERE id = ?").run(iso(ahora()), pr.id);
  registrar('Prueba de plan terminada', { cliente_id: c.id, usuario_id: usuarioId,
    detalle: `${motivo}. Vuelve a ${plan ? plan.nombre : 'su plan'}. ${pasos.join('. ')}` });
  return { pasos };
}

// El cliente se queda con el plan probado: pasa a ser su plan (y su facturación desde la próxima factura).
function aceptarPrueba(pruebaId, usuarioId) {
  const pr = db.prepare('SELECT * FROM pruebas_plan WHERE id = ? AND estado = ?').get(pruebaId, 'activa');
  if (!pr) throw new Error('La prueba ya no está activa');
  const plan = db.prepare('SELECT * FROM planes WHERE id = ?').get(pr.plan_id);
  db.prepare('UPDATE clientes SET plan_id = ? WHERE id = ?').run(pr.plan_id, pr.cliente_id);
  db.prepare("UPDATE pruebas_plan SET estado = 'aceptada', fin = ? WHERE id = ?").run(iso(ahora()), pr.id);
  registrar('Cambio de plan por prueba', { cliente_id: pr.cliente_id, usuario_id: usuarioId,
    detalle: `Se queda con ${plan.nombre}. Se factura así desde la próxima factura.` });
  return plan;
}

// Revisa las pruebas vencidas y devuelve la velocidad normal. Si el router no responde, reintenta luego.
async function revisarPruebas() {
  const vencidas = db.prepare("SELECT * FROM pruebas_plan WHERE estado = 'activa' AND fin <= ?").all(iso(ahora()));
  for (const pr of vencidas) {
    try { await terminarPrueba(pr.id, null, 'Terminó el tiempo de prueba'); }
    catch (e) { db.prepare('UPDATE pruebas_plan SET error = ? WHERE id = ?').run(String(e.message || e), pr.id); }
  }
  return vencidas.length;
}

function iniciar() {
  setTimeout(() => paraCadaEmpresa(revisarPruebas), 8000);
  setInterval(() => paraCadaEmpresa(revisarPruebas), 5 * 60 * 1000);
}

// Aplica un plan editado en los routers reales: perfil PPPoE o colas de sus clientes.
async function aplicarPlan(planId) {
  const plan = db.prepare('SELECT * FROM planes WHERE id = ?').get(planId);
  const res = [];
  // Clientes por cola simple con este plan (o probándolo): se actualiza su cola.
  const clientes = db.prepare(`SELECT * FROM clientes WHERE estado != 'retirado' AND router_id IS NOT NULL AND
    (plan_id = ? AND id NOT IN (SELECT cliente_id FROM pruebas_plan WHERE estado = 'activa')
     OR id IN (SELECT cliente_id FROM pruebas_plan WHERE estado = 'activa' AND plan_id = ?))`).all(plan.id, plan.id).filter((c) => mk.esColaC(c, plan));
  for (const c of clientes) {
    const router = db.prepare('SELECT * FROM routers WHERE id = ?').get(c.router_id);
    try { const r = await mk.aplicarCola(router, c, plan); res.push({ ok: true, txt: `${c.codigo}: ${r.pasos.join(', ')}` }); }
    catch (e) { res.push({ ok: false, txt: `${c.codigo}: ${e.message}` }); }
  }
  // Routers con PPPoE: se actualiza el perfil del plan.
  if (plan.perfil_pppoe) {
    for (const router of db.prepare("SELECT * FROM routers WHERE servicio != 'cola'").all()) {
      try { const r = await mk.aplicarPerfil(router, plan); res.push({ ok: true, txt: `${router.nombre}: ${r.pasos.join(', ')}` }); }
      catch (e) { res.push({ ok: false, txt: `${router.nombre}: ${e.message}` }); }
    }
  }
  return res;
}

module.exports = { pruebaActiva, planEfectivo, iniciarPrueba, terminarPrueba, aceptarPrueba, revisarPruebas, iniciar, aplicarPlan };
