// Diagnóstico: node scripts/probar-router.js <id del router>
// Muestra paso a paso qué pasa al conectar con la API del MikroTik.
const net = require('net');
const { RouterOSAPI } = require('node-routeros');
const { db } = require('../src/db');
const id = Number(process.argv[2]);
const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(id);
if (!r) { console.log('No existe el router', id); process.exit(1); }
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
log(`Router ${r.nombre}: ${r.host}:${r.puerto} usuario ${r.usuario}`);
const s = net.connect({ host: r.host, port: r.puerto, timeout: 5000 }, () => {
  log('TCP conectado');
  s.once('data', (d) => log(`El router envió datos sin pedirlos (${d.length} bytes)`));
  setTimeout(() => { s.destroy(); api(); }, 1500);
});
s.on('timeout', () => { log('TCP: sin respuesta'); s.destroy(); });
s.on('error', (e) => log(`TCP error: ${e.message}`));
async function api() {
  const a = new RouterOSAPI({ host: r.host, port: r.puerto, user: r.usuario, password: r.password, timeout: 20 });
  a.on('error', (e) => log(`evento error: ${e.message}`));
  try {
    await a.connect();
    log('API: sesión iniciada');
    const idn = await a.write('/system/identity/print');
    log(`identidad: ${JSON.stringify(idn)}`);
    const res = await a.write('/system/resource/print');
    log(`versión: ${res[0] && res[0].version}`);
  } catch (e) {
    log(`API error: ${e && (e.message || e.errno || e)}`);
  }
  a.close().catch(() => {});
  setTimeout(() => process.exit(0), 300);
}
