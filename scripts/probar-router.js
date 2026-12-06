// Diagnóstico: node scripts/probar-router.js <id del router>
// Habla con la API del MikroTik "a mano" y muestra lo que responde.
const net = require('net');
const crypto = require('crypto');
const { db } = require('../src/db');
const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(Number(process.argv[2]));
if (!r) { console.log('No existe el router'); process.exit(1); }
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const lenc = (n) => (n < 0x80 ? Buffer.from([n]) : Buffer.from([(n >> 8) | 0x80, n & 0xff]));
const frase = (palabras) => Buffer.concat([...palabras.flatMap((w) => [lenc(Buffer.byteLength(w)), Buffer.from(w)]), Buffer.from([0])]);
let buf = Buffer.alloc(0);
function leer() {
  const out = [];
  while (buf.length) {
    let n = buf[0], off = 1;
    if (n & 0x80) { n = ((n & 0x3f) << 8) | buf[1]; off = 2; }
    if (buf.length < off + n) break;
    if (n === 0) { out.push('—'); buf = buf.slice(1); continue; }
    out.push(buf.slice(off, off + n).toString()); buf = buf.slice(off + n);
  }
  return out;
}
log(`Router ${r.nombre}: ${r.host}:${r.puerto} usuario ${r.usuario}`);
const s = net.connect({ host: r.host, port: r.puerto }, () => {
  log('TCP conectado; enviando /login (método nuevo)');
  s.write(frase(['/login', `=name=${r.usuario}`, `=password=${r.password}`]));
});
let paso = 0;
s.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  const p = leer();
  log(`respuesta: ${p.map((x) => (x.startsWith('=ret=') ? x : x)).join(' | ')}`);
  const ret = p.find((x) => x.startsWith('=ret='));
  if (ret && paso === 0) {
    paso = 1;
    const ch = Buffer.from(ret.slice(5), 'hex');
    const md5 = crypto.createHash('md5').update(Buffer.concat([Buffer.from([0]), Buffer.from(r.password), ch])).digest('hex');
    log('router viejo (antes de 6.43): enviando login con desafío');
    s.write(frase(['/login', `=name=${r.usuario}`, `=response=00${md5}`]));
    return;
  }
  if (p.includes('!done') && paso < 2) { paso = 2; s.write(frase(['/system/identity/print'])); return; }
  if (paso === 2) { log('API funcionando'); s.end(); }
  if (p.includes('!trap') || p.includes('!fatal')) s.end();
});
s.setTimeout(8000, () => { log('8 s sin respuesta del router'); s.destroy(); });
s.on('error', (e) => log(`error: ${e.message}`));
s.on('close', () => { log('conexión cerrada'); process.exit(0); });
