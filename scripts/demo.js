// Carga datos de prueba (planes, un router en simulación, clientes, pagos y usuarios de cada rol).
// Uso: npm run demo   — solo para probar; no lo corras en la base real.
const bcrypt = require('bcryptjs');
const { db } = require('../src/db');
const { sumarMeses, hoy } = require('../src/servicios');

if (db.prepare('SELECT COUNT(*) n FROM clientes').get().n) {
  console.log('Ya hay clientes; no se cargan datos de prueba.');
  process.exit(0);
}

const rol = (n) => db.prepare('SELECT id FROM roles WHERE nombre = ?').get(n).id;
const insU = db.prepare('INSERT OR IGNORE INTO usuarios (nombre, usuario, password_hash, rol_id) VALUES (?,?,?,?)');
insU.run('Administrador', 'admin', bcrypt.hashSync('admin123', 10), db.prepare('SELECT id FROM roles WHERE sistema = 1').get().id);
insU.run('María (Finanzas)', 'finanzas', bcrypt.hashSync('finanzas123', 10), rol('Finanzas'));
insU.run('José (Técnico)', 'tecnico', bcrypt.hashSync('tecnico123', 10), rol('Técnico'));
insU.run('Ana (Secretaria)', 'secretaria', bcrypt.hashSync('secretaria123', 10), rol('Secretaria'));

const insP = db.prepare('INSERT INTO planes (nombre, bajada, subida, precio, perfil_pppoe) VALUES (?,?,?,?,?)');
const planes = [
  insP.run('Básico 5 Mb', '5M', '2M', 900, 'PLAN-5M').lastInsertRowid,
  insP.run('Hogar 10 Mb', '10M', '5M', 1300, 'PLAN-10M').lastInsertRowid,
  insP.run('Plus 20 Mb', '20M', '10M', 1800, 'PLAN-20M').lastInsertRowid,
  insP.run('Negocio 50 Mb', '50M', '25M', 3500, 'PLAN-50M').lastInsertRowid,
];
const router = db.prepare(`INSERT INTO routers (nombre, host, usuario, password, simulacion) VALUES ('Torre principal', '10.0.0.1', 'api', '', 1)`).run().lastInsertRowid;

const nombres = ['Juan Pérez', 'Rosa Martínez', 'Pedro Gómez', 'Carmen Díaz', 'Luis Rodríguez', 'Ana Santos', 'Miguel Reyes', 'Yolanda Cruz',
  'Ramón Peña', 'Altagracia Núñez', 'Francisco Jiménez', 'Mercedes Castillo', 'Rafael Vargas', 'Juana Rosario', 'Manuel Herrera',
  'Colmado La Esquina', 'Teresa Medina', 'Julio Báez', 'Diana Familia', 'Ferretería El Progreso'];
const zonas = ['Centro', 'Los Mangos', 'El Cruce', 'Villa Sombrero', 'La Loma'];
const insC = db.prepare(`INSERT INTO clientes (codigo, nombre, cedula, telefono, direccion, zona, plan_id, router_id, pppoe_usuario,
  pppoe_password, ip, estado, dia_pago, pagado_hasta, portal_password_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
const insPago = db.prepare('INSERT INTO pagos (cliente_id, monto, meses, metodo, usuario_id, fecha) VALUES (?,?,?,?,?,?)');
const precio = (id) => db.prepare('SELECT precio FROM planes WHERE id = ?').get(id).precio;
const cajeros = db.prepare('SELECT id FROM usuarios').all().map((u) => u.id);

nombres.forEach((n, i) => {
  const plan = planes[n.includes('Colmado') || n.includes('Ferretería') ? 3 : i % 3];
  const cedula = `40${String(2000000 + i * 7919).slice(0, 7)}${i % 10}`;
  const dia = (i % 4) * 7 + 1;
  // Unos al día, otros atrasados y algunos suspendidos.
  const atraso = i % 5 === 0 ? -2 : i % 7 === 0 ? -1 : 0;
  const pagado = sumarMeses(hoy().slice(0, 8) + String(dia).padStart(2, '0'), atraso + (i % 3 === 0 ? 0 : 1), dia);
  const estado = i % 5 === 0 ? 'suspendido' : 'activo';
  const usuario = n.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]+/g, '.').replace(/\.$/, '');
  const id = insC.run(`C${String(i + 1).padStart(4, '0')}`, n, cedula, `809-555-${String(1000 + i * 37).slice(0, 4)}`, `Calle ${i + 1}`,
    zonas[i % zonas.length], plan, router, usuario, `pw${1000 + i}`, `10.20.0.${10 + i}`, estado, dia, null,
    bcrypt.hashSync(cedula, 8)).lastInsertRowid;
});
// ---------- zonas, métodos y facturas de prueba ----------
const fac = require('../src/facturacion');
const m15 = db.prepare("INSERT INTO metodos_facturacion (nombre, dia_factura, dia_corte, facturas_corte) VALUES ('Paga el 15', 10, 15, 1)").run().lastInsertRowid;
const m2 = db.prepare("INSERT INTO metodos_facturacion (nombre, dia_factura, dia_corte, facturas_corte) VALUES ('Corta con 2 facturas', 25, 6, 2)").run().lastInsertRowid;
const general = fac.metodoGeneral().id;
zonas.forEach((z, k) => db.prepare('INSERT OR IGNORE INTO zonas (nombre, router_id, metodo_id) VALUES (?, ?, ?)').run(z, router, k === 4 ? m15 : general));
db.prepare('UPDATE clientes SET zona_id = (SELECT id FROM zonas WHERE nombre = clientes.zona)').run();
db.prepare("UPDATE clientes SET metodo_id = ? WHERE codigo IN ('C0016', 'C0020')").run(m2);
const hoyD = new Date();
for (let k = 5; k >= 0; k--) {
  for (const dia of [11, 26]) {
    const d = new Date(hoyD.getFullYear(), hoyD.getMonth() - k, dia);
    if (d <= hoyD) fac.generar({ fecha: d.toLocaleDateString('en-CA') });
  }
}
const insPg = db.prepare('INSERT INTO pagos (cliente_id, monto, meses, metodo, usuario_id, fecha) VALUES (?,?,0,?,?,?)');
db.prepare('SELECT * FROM clientes ORDER BY id').all().forEach((c, i) => {
  const fs = db.prepare("SELECT * FROM facturas WHERE cliente_id = ? ORDER BY periodo").all(c.id);
  const sinPagar = c.estado === 'suspendido' ? 2 : i % 7 === 0 ? 1 : fs.length && fs[fs.length - 1].vence > hoy() ? 1 : 0;
  fs.slice(0, Math.max(0, fs.length - sinPagar)).forEach((f, k) => {
    const d = new Date(f.emision + 'T10:00:00'); d.setDate(d.getDate() + 2 + ((i + k) % 8));
    const fecha = (d > hoyD ? hoyD : d).toLocaleDateString('en-CA') + ' 10:' + String(10 + i).slice(-2) + ':00';
    const pid = insPg.run(c.id, f.monto, ['efectivo', 'transferencia', 'efectivo', 'deposito'][i % 4], cajeros[i % cajeros.length], fecha).lastInsertRowid;
    fac.aplicarPago(pid, c.id, f.monto);
  });
});

// ---------- tráfico de prueba (solo demo) ----------
const tr = require('../src/trafico');
const ahora = Math.floor(Date.now() / 1000);
const curva = (h) => [0.15, 0.1, 0.07, 0.05, 0.05, 0.07, 0.15, 0.25, 0.3, 0.32, 0.33, 0.35, 0.4, 0.38, 0.35, 0.36, 0.4, 0.5, 0.65, 0.8, 0.9, 0.85, 0.6, 0.3][h];
const ins = db.prepare('INSERT OR REPLACE INTO trafico (serie, nivel, ts, rx, tx, pico_rx, pico_tx) VALUES (?,?,?,?,?,?,?)');
const clientesT = db.prepare('SELECT c.id, p.bajada FROM clientes c JOIN planes p ON p.id = c.plan_id').all()
  .map((c, i) => ({ ...c, bps: parseFloat(c.bajada) * 1e6, gusto: 0.2 + ((i * 37) % 10) / 12 }));
let semilla = 7; const azar = () => (semilla = (semilla * 16807) % 2147483647) / 2147483647;
db.exec('BEGIN');
const red = new Map();
const acum = (k, rx, tx, prx, ptx) => { const x = red.get(k) || [0, 0, 0, 0]; red.set(k, [x[0] + rx, x[1] + tx, x[2] + prx, x[3] + ptx]); };
for (const c of clientesT) {
  const gen = (nivel, ts, seg) => {
    const h = new Date(ts * 1000).getHours();
    const u = Math.min(0.95, curva(h) * c.gusto * (0.6 + azar() * 0.8));
    const tx = Math.round((c.bps * u * seg) / 8), rx = Math.round(tx * (0.08 + azar() * 0.07));
    const ptx = Math.round(c.bps * Math.min(0.98, u * (1.3 + azar()))), prx = Math.round(ptx * 0.15);
    ins.run(`c:${c.id}`, nivel, ts, rx, tx, prx, ptx); acum(`${nivel}:${ts}`, rx, tx, prx, ptx);
  };
  for (let t = Math.floor((ahora - 86400) / 300) * 300; t <= ahora; t += 300) gen('m', t, 300);
  for (let t = Math.floor((ahora - 30 * 86400) / 3600) * 3600; t <= ahora; t += 3600) gen('h', t, 3600);
  const d = new Date(tr.inicioDia(ahora - 365 * 86400) * 1000);
  while (d.getTime() / 1000 <= ahora) {
    const ts = Math.floor(d.getTime() / 1000);
    const tx = Math.round((c.bps * 0.33 * c.gusto * (0.7 + azar() * 0.6) * 86400) / 8);
    ins.run(`c:${c.id}`, 'd', ts, Math.round(tx * 0.11), tx, Math.round(c.bps * 0.1), Math.round(c.bps * 0.8));
    acum(`d:${ts}`, Math.round(tx * 0.11), tx, Math.round(c.bps * 0.1), Math.round(c.bps * 0.8));
    d.setDate(d.getDate() + 1);
  }
}
for (const [k, [rx, tx, prx, ptx]] of red) {
  const [nivel, ts] = k.split(':');
  ins.run(`red:${router}`, nivel, Number(ts), rx, tx, prx, ptx);
  ins.run(`i:${router}:ether1-WAN`, nivel, Number(ts), Math.round(tx * 1.04), Math.round(rx * 1.06), ptx, prx);
  ins.run(`i:${router}:ether2-clientes`, nivel, Number(ts), Math.round(rx * 1.02), Math.round(tx * 1.01), prx, ptx);
}
const insS = db.prepare('INSERT OR REPLACE INTO router_salud (router_id, ts, cpu, mem_pct, conectados) VALUES (?,?,?,?,?)');
for (let t = Math.floor((ahora - 30 * 86400) / 300) * 300; t <= ahora; t += 300) {
  const h = new Date(t * 1000).getHours();
  insS.run(router, t, Math.round(8 + curva(h) * 40 + azar() * 6), Math.round(38 + curva(h) * 8), Math.max(0, clientesT.length - 4 - Math.round(azar() * 2 + (h < 6 ? 2 : 0))));
}
const insX = db.prepare('INSERT INTO conexiones (cliente_id, router_id, inicio, fin, ip, mac) VALUES (?,?,?,?,?,?)');
clientesT.forEach((c, i) => {
  const caidas = i % 6 === 2 ? 14 : i % 4 === 1 ? 4 : 1;
  let t = ahora - 8 * 86400;
  for (let k = 0; k < caidas; k++) {
    const dur = Math.floor((7 * 86400) / caidas * (0.5 + azar()));
    insX.run(c.id, router, t, Math.min(t + dur, ahora - 3600), `10.20.0.${10 + i}`, `D4:CA:6D:${(16 + i).toString(16).toUpperCase()}:0${k % 10}:4${i % 10}`);
    t = Math.min(t + dur + 60, ahora - 3000);
  }
  if (i % 5 !== 0) insX.run(c.id, router, t + 120, null, `10.20.0.${10 + i}`, `D4:CA:6D:${(16 + i).toString(16).toUpperCase()}:00:4${i % 10}`);
});
db.exec('COMMIT');

console.log('Datos de prueba cargados. Usuarios: admin/admin123, finanzas/finanzas123, tecnico/tecnico123, secretaria/secretaria123');
console.log('Cliente de prueba: usuario = su cédula, clave = su cédula');
