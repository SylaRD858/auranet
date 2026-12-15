// VPN entre el servidor y cada MikroTik (OpenVPN, funciona en RouterOS 6 y 7).
// El servidor da a cada router una IP fija 10.99.0.X y el sistema le habla a la API por ahí.
// Los cambios en el servidor los hace /usr/local/sbin/auranet-vpn (con sudo, solo ese programa).
const crypto = require('crypto');
const { execFile } = require('child_process');
const { db, dbPrincipal, empresas, baseDe, empresaActual, paraCadaEmpresa } = require('./db');

// Columnas nuevas en routers (para bases ya creadas)
const cols = db.prepare('PRAGMA table_info(routers)').all().map((c) => c.name);
for (const [col, tipo] of [['conexion', "TEXT NOT NULL DEFAULT 'directa'"], ['vpn_usuario', 'TEXT'], ['vpn_clave', 'TEXT'], ['vpn_ip', 'TEXT'], ['rango_ip', 'TEXT'], ['pool', 'TEXT'], ['red', "TEXT NOT NULL DEFAULT 'fibra'"]]) {
  if (!cols.includes(col)) db.exec(`ALTER TABLE routers ADD COLUMN ${col} ${tipo}`);
}

const HELPER = '/usr/local/sbin/auranet-vpn';
const SERVIDOR = () => process.env.VPN_SERVIDOR || '';
const PUERTO = () => process.env.VPN_PUERTO || '1194';
const disponible = () => !!SERVIDOR();

// Claves sin caracteres que den problema dentro de comillas en RouterOS
const clave = (n = 20) => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomBytes(n), (b) => abc[b % abc.length]).join('');
};

function ayudante(args, entrada) {
  return new Promise((ok, mal) => {
    // VPN_AYUDANTE solo para pruebas locales (corre el ayudante sin sudo)
    const [cmd, pre] = process.env.VPN_AYUDANTE ? ['bash', [process.env.VPN_AYUDANTE]] : ['sudo', ['-n', HELPER]];
    const p = execFile(cmd, [...pre, ...args], { timeout: 15000 }, (e, out, err) => {
      if (e) return mal(new Error((err || e.message).trim()));
      ok(out);
    });
    if (entrada) p.stdin.end(entrada);
  });
}

// Usuario de VPN que no use ningún router de ninguna empresa
function usuarioLibre(base) {
  const usados = new Set();
  for (const b of [dbPrincipal, ...empresas().map((e) => baseDe(e.id))]) for (const r of b.prepare('SELECT vpn_usuario FROM routers WHERE vpn_usuario IS NOT NULL').all()) usados.add(r.vpn_usuario);
  let u = base, n = 2;
  while (usados.has(u)) u = `${base}x${n++}`;
  return u;
}
function ipLibre() {
  // Las IPs de la VPN son una sola red para todas las empresas: no se pueden repetir entre ellas
  const usadas = new Set();
  for (const b of [dbPrincipal, ...empresas().map((e) => baseDe(e.id))]) for (const r of b.prepare('SELECT vpn_ip FROM routers WHERE vpn_ip IS NOT NULL').all()) usadas.add(r.vpn_ip);
  for (let i = 10; i < 250; i++) if (!usadas.has(`10.99.0.${i}`)) return `10.99.0.${i}`;
  throw new Error('No quedan IPs libres en la VPN');
}

// Prepara el router para VPN: usuario y clave de la VPN, IP fija y clave del usuario de API.
async function preparar(routerId) {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(routerId);
  const datos = {
    vpn_usuario: r.vpn_usuario || usuarioLibre(empresaActual() ? `e${empresaActual().id}r${r.id}` : `r${r.id}`), // único entre empresas
    vpn_clave: r.vpn_clave || clave(),
    vpn_ip: r.vpn_ip || ipLibre(),
    password: r.conexion === 'vpn' && r.password ? r.password : clave(),
  };
  db.prepare(`UPDATE routers SET conexion = 'vpn', vpn_usuario = @vpn_usuario, vpn_clave = @vpn_clave, vpn_ip = @vpn_ip,
    host = @vpn_ip, puerto = 8728, usuario = 'auranet', password = @password WHERE id = @id`).run({ ...datos, id: r.id });
  await ayudante(['agregar', datos.vpn_usuario, datos.vpn_ip], datos.vpn_clave + '\n');
  return db.prepare('SELECT * FROM routers WHERE id = ?').get(routerId);
}

async function quitar(router) {
  if (router.vpn_usuario) await ayudante(['quitar', router.vpn_usuario]).catch(() => {});
}

// Usuarios conectados ahora a la VPN: { r3: { ip, desde } }
async function estado() {
  try {
    const out = await ayudante(['estado']);
    const res = {};
    for (const l of out.split('\n')) {
      const [usuario, ip, desde] = l.trim().split(/\s+/);
      if (usuario) res[usuario] = { ip, desde };
    }
    return res;
  } catch {
    return null;
  }
}

// Código para pegar en la terminal de Winbox (RouterOS 6 y 7).
function script(r) {
  const q = (s) => String(s).replace(/(["\\$])/g, '\\$1');
  return [
    '# Sistema: conexion con el servidor',
    '/interface ovpn-client remove [find comment="AuraNet"]',
    // RouterOS 7 llama al cifrado "aes256-cbc"; RouterOS 6 (y algunos 7 viejos) "aes256". Va en variable:
    // escrito directo, un nombre que esa versión no conoce da "syntax error" y no se ejecuta nada de la línea.
    `:local c "aes256-cbc"; :if ([:pick [/system resource get version] 0 1] = "6") do={:set c "aes256"}; :do {/interface ovpn-client add name=auranet-vpn connect-to=${SERVIDOR()} port=${PUERTO()} mode=ip user="${q(r.vpn_usuario)}" password="${q(r.vpn_clave)}" cipher=$c auth=sha1 add-default-route=no comment="AuraNet"} on-error={:set c "aes256"; /interface ovpn-client add name=auranet-vpn connect-to=${SERVIDOR()} port=${PUERTO()} mode=ip user="${q(r.vpn_usuario)}" password="${q(r.vpn_clave)}" cipher=$c auth=sha1 add-default-route=no comment="AuraNet"}`,
    '/user remove [find comment="AuraNet"]',
    '/user group remove [find name="auranet"]',
    '/user group add name=auranet policy=read,write,api,test',
    `/user add name=auranet group=auranet password="${q(r.password)}" address=10.99.0.1/32 comment="AuraNet"`,
    '/ip service set api disabled=no',
    ':local aa [/ip service get [find name=api] address]; :if ([:len $aa] > 0) do={:local s ""; :foreach x in=$aa do={:if ($x != 10.99.0.1/32) do={:set s ($s . $x . ",")}}; /ip service set [find name=api] address=($s . "10.99.0.1/32")}',
    '/ip firewall filter remove [find comment="AuraNet"]',
    ':if ([:len [/ip firewall filter find]] > 0) do={/ip firewall filter add chain=input in-interface=auranet-vpn action=accept comment="AuraNet" place-before=[:pick [/ip firewall filter find] 0]} else={/ip firewall filter add chain=input in-interface=auranet-vpn action=accept comment="AuraNet"}',
    ':put "Sistema: listo"',
    '',
  ].join('\n');
}

// Para quitar todo lo de AuraNet del router.
function scriptQuitar() {
  return [
    '/interface ovpn-client remove [find comment="AuraNet"]',
    '/user remove [find comment="AuraNet"]',
    '/user group remove [find name="auranet"]',
    '/ip firewall filter remove [find comment="AuraNet"]',
    '',
  ].join('\n');
}

// Al arrancar, vuelve a dar de alta en la VPN a todos los routers con sus claves guardadas en la base de datos.
// En un servidor nuevo (restaurado desde una copia) así los routers entran solos, sin pegarles el código otra vez,
// siempre que el servidor tenga la misma IP pública (IP reservada en Oracle).
async function resincronizar() {
  if (!process.env.VPN_AYUDANTE && !require('fs').existsSync(HELPER)) return { omitido: true };
  const rs = [];
  await paraCadaEmpresa(async () => { rs.push(...db.prepare("SELECT id, nombre, vpn_usuario, vpn_clave, vpn_ip FROM routers WHERE conexion = 'vpn' AND vpn_usuario IS NOT NULL AND vpn_clave IS NOT NULL AND vpn_ip IS NOT NULL").all()); });
  let ok = 0; const fallos = [];
  for (const r of rs) {
    try { await ayudante(['agregar', r.vpn_usuario, r.vpn_ip], r.vpn_clave + '\n'); ok++; } catch (e) { fallos.push(`${r.nombre}: ${e.message}`); }
  }
  if (fallos.length) console.error('VPN: no se pudo dar de alta a', fallos.join('; '));
  return { ok, fallos };
}

module.exports = { disponible, preparar, quitar, estado, script, scriptQuitar, SERVIDOR, PUERTO, resincronizar };
