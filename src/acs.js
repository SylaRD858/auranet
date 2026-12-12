// Servidor TR-069 (ACS) dentro de AuraNet: las ONU con WiFi se reportan aquí y desde AuraNet
// se les cambia el WiFi, se reinician, se ven los equipos conectados y se les devuelve su
// configuración cuando se resetean (en cuanto se les vuelve a poner la dirección del servidor).
// Todo vive en la base principal; cada equipo queda enlazado a un cliente (de la principal o de una empresa).
const http = require('http');
const crypto = require('crypto');
const { dbPrincipal, baseDe, empresas } = require('./db');

dbPrincipal.exec(`
CREATE TABLE IF NOT EXISTS acs_equipos (
  id INTEGER PRIMARY KEY, llave TEXT NOT NULL UNIQUE, serie TEXT, oui TEXT, clase TEXT, fabricante TEXT, modelo TEXT, firmware TEXT,
  raiz TEXT, ip TEXT, url_conexion TEXT, parametros TEXT, ultimo INTEGER, primero INTEGER, eventos TEXT,
  empresa_id INTEGER, cliente_id INTEGER, ajustado INTEGER NOT NULL DEFAULT 0,
  wifi_deseado TEXT, -- {"ssid24":..,"clave24":..,"ssid5":..,"clave5":..} lo último que se puso desde AuraNet
  error TEXT);
CREATE TABLE IF NOT EXISTS acs_tareas (
  id INTEGER PRIMARY KEY, equipo_id INTEGER NOT NULL, tipo TEXT NOT NULL, datos TEXT, estado TEXT NOT NULL DEFAULT 'pendiente',
  resultado TEXT, quien TEXT, creada INTEGER NOT NULL, hecha INTEGER);
`);
if (!dbPrincipal.prepare('PRAGMA table_info(acs_equipos)').all().some((c) => c.name === 'ultima_lectura')) dbPrincipal.exec('ALTER TABLE acs_equipos ADD COLUMN ultima_lectura INTEGER');
// La ONU pasa cada minuto a ver si hay órdenes (visita corta); la lectura completa se hace cada 5 minutos
const INTERVALO = 60, LECTURA = 300, AJUSTE = 2; // AJUSTE sube cuando cambia lo que se le pone a todas las ONU

const ahora = () => Math.floor(Date.now() / 1000);
const cfg = (k) => (dbPrincipal.prepare('SELECT valor FROM config WHERE clave = ?').get(k) || {}).valor || '';
const ponCfg = (k, v) => dbPrincipal.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run(k, v);
// Usuario y clave que se ponen en las ONU (se crean al azar la primera vez; se ven en la página ONU remotas)
function credenciales() {
  if (!cfg('acs_usuario')) ponCfg('acs_usuario', 'auranet');
  if (!cfg('acs_clave')) ponCfg('acs_clave', crypto.randomBytes(9).toString('base64url'));
  if (!cfg('acs_cr_clave')) ponCfg('acs_cr_clave', crypto.randomBytes(9).toString('base64url'));
  return { usuario: cfg('acs_usuario'), clave: cfg('acs_clave'), crUsuario: 'auranet-cr', crClave: cfg('acs_cr_clave') };
}

// ---------- XML (los mensajes de TR-069 son siempre los mismos, basta con leerlos por nombre) ----------
const des = (t) => String(t ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, '&');
const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const etiqueta = (xml, n) => { const m = xml.match(new RegExp(`<(?:[\\w-]+:)?${n}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${n}>`)); return m ? m[1] : null; };
const todas = (xml, n) => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${n}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${n}>`, 'g'))].map((m) => m[1]);
function valores(xml) {
  return todas(xml, 'ParameterValueStruct').map((p) => {
    const v = p.match(/<(?:[\w-]+:)?Value(\s[^>]*)?>([\s\S]*?)<\/(?:[\w-]+:)?Value>/) || p.match(/<(?:[\w-]+:)?Value(\s[^>]*)?\/>/);
    const tipo = v && v[1] && (v[1].match(/type="(?:\w+:)?(\w+)"/) || [])[1];
    return { nombre: des(etiqueta(p, 'Name')).trim(), valor: v ? des(v[2] || '') : '', tipo: tipo || 'string' };
  });
}
function metodo(xml) {
  const body = etiqueta(xml, 'Body') || '';
  const m = body.match(/<(?:[\w-]+:)?(\w+)[\s>/]/);
  return m ? m[1] : null;
}
const sobre = (id, ns, cuerpo) => `<?xml version="1.0" encoding="UTF-8"?>
<soap-env:Envelope xmlns:soap-env="http://schemas.xmlsoap.org/soap/envelope/" xmlns:soap-enc="http://schemas.xmlsoap.org/soap/encoding/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:cwmp="${ns}">
<soap-env:Header><cwmp:ID soap-env:mustUnderstand="1">${esc(id)}</cwmp:ID></soap-env:Header>
<soap-env:Body>${cuerpo}</soap-env:Body></soap-env:Envelope>`;
const rpcXml = (r) => {
  if (r.tipo === 'gpv') return `<cwmp:GetParameterValues><ParameterNames soap-enc:arrayType="xsd:string[${r.nombres.length}]">${r.nombres.map((n) => `<string>${esc(n)}</string>`).join('')}</ParameterNames></cwmp:GetParameterValues>`;
  if (r.tipo === 'spv') return `<cwmp:SetParameterValues><ParameterList soap-enc:arrayType="cwmp:ParameterValueStruct[${r.valores.length}]">${r.valores.map(([n, v, t]) => `<ParameterValueStruct><Name>${esc(n)}</Name><Value xsi:type="xsd:${t || 'string'}">${esc(v)}</Value></ParameterValueStruct>`).join('')}</ParameterList><ParameterKey>auranet-${ahora()}</ParameterKey></cwmp:SetParameterValues>`;
  if (r.tipo === 'reboot') return `<cwmp:Reboot><CommandKey>auranet-${ahora()}</CommandKey></cwmp:Reboot>`;
  throw new Error('RPC desconocido');
};

// ---------- lo que se lee de cada equipo ----------
const esTr181 = (raiz) => raiz === 'Device';
function rutasLectura(raiz) {
  if (esTr181(raiz)) return ['Device.DeviceInfo.', 'Device.PPP.Interface.', 'Device.WiFi.SSID.', 'Device.WiFi.AccessPoint.', 'Device.WiFi.Radio.', 'Device.Hosts.'];
  const r = 'InternetGatewayDevice.';
  return [r + 'DeviceInfo.', r + 'WANDevice.1.WANConnectionDevice.', r + 'LANDevice.1.WLANConfiguration.', r + 'LANDevice.1.Hosts.', r + 'LANDevice.1.WiFi.'];
}
const esFalso = (x) => x === 'false' || x === '0' || x === false;
const leerParams = (e) => { try { return JSON.parse(e.parametros || '{}'); } catch { return {}; } };

// Resumen entendible: WiFi (2.4 y 5 GHz), PPPoE y equipos conectados, para TR-098 (InternetGatewayDevice) y TR-181 (Device)
function resumen(e) {
  const p = leerParams(e), v = (k) => (p[k] ? p[k].v : undefined);
  const out = { wifi: [], pppoe: null, hosts: [] };
  if (esTr181(e.raiz)) {
    for (const k of Object.keys(p)) {
      const m = k.match(/^Device\.WiFi\.SSID\.(\d+)\.SSID$/); if (!m) continue;
      const i = m[1], radio = String(v(`Device.WiFi.SSID.${i}.LowerLayers`) || '').match(/Radio\.(\d+)/);
      const banda = radio ? v(`Device.WiFi.Radio.${radio[1]}.OperatingFrequencyBand`) : '';
      const ap = Object.keys(p).map((x) => x.match(/^Device\.WiFi\.AccessPoint\.(\d+)\.SSIDReference$/)).find((x) => x && String(v(x[0])).replace(/\.$/, '') === `Device.WiFi.SSID.${i}`);
      const base = ap ? `Device.WiFi.AccessPoint.${ap[1]}.` : null;
      const rutasEnable = [`Device.WiFi.SSID.${i}.Enable`, radio ? `Device.WiFi.Radio.${radio[1]}.Enable` : null, base ? base + 'Enable' : null].filter((x) => x && p[x]);
      out.wifi.push({ i, ssid: v(k), banda: /5/.test(banda || '') ? '5' : '2.4', activo: !rutasEnable.some((x) => esFalso(v(x))) && !/down|error|disabled/i.test(String(v(`Device.WiFi.SSID.${i}.Status`) || '')), rutasEnable,
        rutaSsid: k, rutaClave: base && (p[base + 'Security.KeyPassphrase'] ? base + 'Security.KeyPassphrase' : base + 'Security.PreSharedKey'), conectados: base ? Number(v(base + 'AssociatedDeviceNumberOfEntries') || 0) : null });
    }
    const pi = Object.keys(p).map((k) => k.match(/^Device\.PPP\.Interface\.(\d+)\.Username$/)).filter(Boolean).find((m) => v(m[0])) || null;
    if (pi) { const b = `Device.PPP.Interface.${pi[1]}.`; out.pppoe = { usuario: v(b + 'Username'), estado: v(b + 'ConnectionStatus'), ip: v(`${b}IPCP.LocalIPAddress`), rutaUsuario: b + 'Username', rutaClave: b + 'Password' }; }
    for (const k of Object.keys(p)) { const m = k.match(/^Device\.Hosts\.Host\.(\d+)\.PhysAddress$/); if (m) { const b = `Device.Hosts.Host.${m[1]}.`; out.hosts.push({ nombre: v(b + 'HostName'), mac: v(k), ip: v(b + 'IPAddress'), activo: v(b + 'Active') !== 'false' && v(b + 'Active') !== '0' }); } }
  } else {
    const r = 'InternetGatewayDevice.';
    for (const k of Object.keys(p)) {
      const m = k.match(/^InternetGatewayDevice\.LANDevice\.1\.WLANConfiguration\.(\d+)\.SSID$/); if (!m) continue;
      const b = `${r}LANDevice.1.WLANConfiguration.${m[1]}.`;
      const canal = Number(v(b + 'Channel') || 0), std = String(v(b + 'Standard') || '') + String(v(b + 'OperatingFrequencyBand') || '') + String(v(b + 'X_HW_RFBand') || '');
      const cinco = canal > 14 || /5\s?G|ac|ax|^a$|5GHz/i.test(std) || /5g/i.test(v(k) || '');
      // La clave del WiFi según el fabricante: KeyPassphrase (Realtek y otros) o PreSharedKey.1.* (Huawei y clones)
      const rutaClave = [b + 'KeyPassphrase', b + 'PreSharedKey.1.KeyPassphrase', b + 'PreSharedKey.1.PreSharedKey'].find((x) => p[x]) || b + 'KeyPassphrase';
      // Encendido: depende del fabricante (Enable de la red, RadioEnabled del radio, Status, o uno propio X_..._WlanEnable)
      const ext = Object.keys(p).filter((x) => x.startsWith(b) && /^X_\w+_(Wlan|Radio|WiFi)?Enable$/i.test(x.slice(b.length)));
      const radios = Object.keys(p).map((x) => x.match(/^(InternetGatewayDevice\.LANDevice\.1\.WiFi\.Radio\.\d+\.)Enable$/)).filter(Boolean)
        .filter((x) => (/5/.test(String(v(x[1] + 'OperatingFrequencyBand') || '')) === cinco)).map((x) => x[0]);
      const rutasEnable = [b + 'Enable', b + 'RadioEnabled', ...ext, ...radios].filter((x) => p[x]);
      const apagado = rutasEnable.some((x) => esFalso(v(x))) || /disabled|down|error/i.test(String(v(b + 'Status') || ''));
      out.wifi.push({ i: m[1], ssid: v(k), banda: cinco ? '5' : '2.4', activo: !apagado, rutasEnable, rutaSsid: k, rutaClave,
        conectados: v(b + 'TotalAssociations') != null ? Number(v(b + 'TotalAssociations')) : null });
    }
    const pp = Object.keys(p).map((k) => k.match(/^(InternetGatewayDevice\.WANDevice\.1\.WANConnectionDevice\.\d+\.WANPPPConnection\.\d+\.)Username$/)).filter(Boolean)
      .sort((a, b) => (v(b[0]) ? 1 : 0) - (v(a[0]) ? 1 : 0))[0];
    if (pp) { const b = pp[1]; out.pppoe = { usuario: v(b + 'Username'), estado: v(b + 'ConnectionStatus'), ip: v(b + 'ExternalIPAddress'), rutaUsuario: b + 'Username', rutaClave: b + 'Password' }; }
    for (const k of Object.keys(p)) { const m = k.match(/^InternetGatewayDevice\.LANDevice\.1\.Hosts\.Host\.(\d+)\.MACAddress$/); if (m) { const b = `${r}LANDevice.1.Hosts.Host.${m[1]}.`; out.hosts.push({ nombre: v(b + 'HostName'), mac: v(k), ip: v(b + 'IPAddress'), activo: v(b + 'Active') !== 'false' && v(b + 'Active') !== '0', tipo: v(b + 'InterfaceType') }); } }
  }
  // Primero los activos; en un equipo normal se usan las primeras redes (las demás suelen ser de invitados apagadas)
  out.wifi.sort((a, b) => (a.banda === b.banda ? Number(a.i) - Number(b.i) : a.banda === '2.4' ? -1 : 1)); // la primera red de cada banda es la principal
  out.wifi24 = out.wifi.find((w) => w.banda === '2.4') || null;
  out.wifi5 = out.wifi.find((w) => w.banda === '5') || null;
  const mgmt = esTr181(e.raiz) ? 'Device.' : 'InternetGatewayDevice.';
  out.subida = v(mgmt + 'DeviceInfo.UpTime') ? Number(v(mgmt + 'DeviceInfo.UpTime')) : null;
  return out;
}

// ---------- enlazar equipo ↔ cliente (en la principal o en cualquier empresa) ----------
function buscarClientePorPppoe(usuario) {
  if (!usuario) return null;
  for (const id of [null, ...empresas().map((e) => e.id)]) {
    try { const c = baseDe(id).prepare("SELECT id FROM clientes WHERE pppoe_usuario = ? AND estado != 'retirado'").get(usuario); if (c) return { empresa_id: id, cliente_id: c.id }; } catch { /* base no disponible */ }
  }
  return null;
}
function clienteDe(e) {
  if (!e.cliente_id) return null;
  try { return baseDe(e.empresa_id || null).prepare('SELECT * FROM clientes WHERE id = ?').get(e.cliente_id) || null; } catch { return null; }
}
function enlazar(equipoId, empresaId, clienteId) {
  dbPrincipal.prepare('UPDATE acs_equipos SET empresa_id = ?, cliente_id = ? WHERE id = ?').run(empresaId || null, clienteId || null, equipoId);
}
const equipoDeCliente = (empresaId, clienteId) => dbPrincipal.prepare('SELECT * FROM acs_equipos WHERE COALESCE(empresa_id, 0) = ? AND cliente_id = ? ORDER BY ultimo DESC LIMIT 1').get(empresaId || 0, clienteId) || null;
const equipo = (id) => dbPrincipal.prepare('SELECT * FROM acs_equipos WHERE id = ?').get(Number(id)) || null;

// ---------- tareas que se le mandan al equipo en su próxima conexión ----------
function encolar(equipoId, tipo, datos, quien) {
  const r = dbPrincipal.prepare('INSERT INTO acs_tareas (equipo_id, tipo, datos, quien, creada) VALUES (?, ?, ?, ?, ?)').run(equipoId, tipo, JSON.stringify(datos || {}), quien || null, ahora());
  return Number(r.lastInsertRowid);
}
// Lo que pide la orden de WiFi que todavía espera a la ONU (para mostrarlo en la ficha y no perderlo al guardar otra vez)
function pendienteWifi(e) {
  const r = resumen(e), out = { b24: {}, b5: {} };
  const t = dbPrincipal.prepare("SELECT datos FROM acs_tareas WHERE equipo_id = ? AND tipo = 'spv' AND estado = 'pendiente' ORDER BY id DESC").all(e.id)
    .map((x) => { try { return JSON.parse(x.datos); } catch { return {}; } }).find((d) => d.grupo === 'wifi');
  if (!t) return null;
  for (const [w, o] of [[r.wifi24, out.b24], [r.wifi5, out.b5]]) {
    if (!w) continue;
    for (const [ruta, valor] of t.valores) {
      if (ruta === w.rutaSsid) o.ssid = valor;
      else if (ruta === w.rutaClave) o.clave = valor;
      else if (w.rutasEnable.includes(ruta)) o.on = valor === '1' || valor === 'true';
    }
  }
  return out;
}
// Cambios de WiFi en un solo paquete: encender/apagar, nombre y clave de cada red. Sale una sola orden;
// si había otra de WiFi esperando, esta la reemplaza.
function tareaWifi(e, { b24 = {}, b5 = {} }, quien) { // eslint-disable-line prefer-const
  const r = resumen(e), p = leerParams(e), valores = [], resumenTxt = [];
  // La clave de la orden que espera se conserva si ahora no se escribió otra
  const previa = pendienteWifi(e);
  if (previa) { if (!b24.clave && previa.b24.clave) b24 = { ...b24, clave: previa.b24.clave }; if (!b5.clave && previa.b5.clave) b5 = { ...b5, clave: previa.b5.clave }; }
  const valorOn = (ruta, on) => (/^[01]$/.test(String((p[ruta] || {}).v)) ? (on ? '1' : '0') : (on ? 'true' : 'false'));
  for (const [w, d, nb] of [[r.wifi24, b24, '2.4'], [r.wifi5, b5, '5G']]) {
    if (!w) continue;
    const ssid = String(d.ssid || '').trim(), clave = String(d.clave || '').trim(), cambios = [];
    if (ssid.length > 32) throw new Error(`El nombre del WiFi ${nb} puede tener hasta 32 letras`);
    if (clave && (clave.length < 8 || clave.length > 63)) throw new Error(`La clave del WiFi ${nb} debe tener de 8 a 63 letras o números`);
    if (typeof d.on === 'boolean' && d.on !== w.activo && w.rutasEnable.length) {
      for (const x of w.rutasEnable) if (String((p[x] || {}).v) !== valorOn(x, d.on) || !d.on) valores.push([x, valorOn(x, d.on), (p[x] || {}).t || 'boolean']);
      cambios.push(d.on ? 'encender' : 'apagar');
    }
    if (ssid && ssid !== w.ssid) { valores.push([w.rutaSsid, ssid, 'string']); cambios.push('nombre'); }
    if (clave) { valores.push([w.rutaClave, clave, 'string']); cambios.push('clave'); }
    if (cambios.length) resumenTxt.push(`${nb}: ${cambios.join(', ')}`);
  }
  if (!r.wifi.length) throw new Error('Todavía no se ha leído el WiFi de este equipo. Espera a que se reporte.');
  if (!valores.length) throw new Error('No cambiaste nada');
  const antes = (() => { try { return JSON.parse(e.wifi_deseado || '{}'); } catch { return {}; } })();
  const nuevo = { ssid24: b24.ssid, clave24: b24.clave, ssid5: b5.ssid, clave5: b5.clave };
  const deseado = { ...antes, ...Object.fromEntries(Object.entries(nuevo).filter(([, x]) => x)) };
  dbPrincipal.prepare('UPDATE acs_equipos SET wifi_deseado = ? WHERE id = ?').run(JSON.stringify(deseado), e.id);
  // La orden anterior de WiFi que no ha salido queda reemplazada por esta
  for (const t of dbPrincipal.prepare("SELECT id, datos FROM acs_tareas WHERE equipo_id = ? AND tipo = 'spv' AND estado = 'pendiente'").all(e.id)) {
    try { if (JSON.parse(t.datos).grupo === 'wifi') dbPrincipal.prepare("UPDATE acs_tareas SET estado = 'reemplazada', hecha = ? WHERE id = ?").run(ahora(), t.id); } catch { /* nada */ }
  }
  // Si la ONU no acepta todo junto, se prueba cada cambio por separado en la misma visita
  const intentos = [valores, ...(valores.length > 1 ? valores.map((x) => [x]) : [])];
  return encolar(e.id, 'spv', { valores, intentos, grupo: 'wifi', que: `WiFi (${resumenTxt.join(' · ')})` }, quien);
}
function tareaEncender(e, encender, quien, banda = null) {
  const r = resumen(e), p = leerParams(e), valores = [];
  // Cada ONU quiere el valor como lo reporta: unas 1/0 (Huawei y clones), otras true/false
  const valor = (ruta) => (/^[01]$/.test(String((p[ruta] || {}).v)) ? (encender ? '1' : '0') : (encender ? 'true' : 'false'));
  const tipo = (ruta) => ((p[ruta] || {}).t || 'boolean'); // el tipo tal como lo reporta la ONU
  const redes = banda === '5' ? [r.wifi5] : banda === '2.4' ? [r.wifi24] : [r.wifi24, r.wifi5];
  for (const w of redes) if (w && w.activo !== encender) for (const x of w.rutasEnable) if (String((p[x] || {}).v) !== valor(x) || !encender) valores.push([x, valor(x), tipo(x)]);
  if (!valores.length && redes.some(Boolean)) throw new Error(encender ? 'El WiFi ya está encendido' : 'El WiFi ya está apagado');
  // Si la ONU no acepta todo junto, se prueba cada dato por separado en la misma conexión
  const intentos = [valores, ...(valores.length > 1 ? valores.map((x) => [x]) : [])];
  return encolar(e.id, 'spv', { valores, intentos, que: `${encender ? 'Encender' : 'Apagar'} WiFi${banda ? ' ' + (banda === '5' ? '5 GHz' : '2.4 GHz') : ''}` }, quien);
  if (!valores.length) throw new Error('No se encontró cómo encender el WiFi en este equipo. Revisa sus datos en ONU remotas.');
}
function tareaPppoe(e, usuario, clave, quien) {
  const r = resumen(e);
  if (!r.pppoe) throw new Error('No se encontró la conexión PPPoE en este equipo');
  const valores = [[r.pppoe.rutaUsuario, usuario, 'string']];
  if (clave) valores.push([r.pppoe.rutaClave, clave, 'string']);
  return encolar(e.id, 'spv', { valores, que: 'PPPoE' }, quien);
}
const tareas = (equipoId, n = 10) => dbPrincipal.prepare('SELECT * FROM acs_tareas WHERE equipo_id = ? ORDER BY id DESC LIMIT ?').all(equipoId, n);

// Pedirle al equipo que se conecte ya (Connection Request). Si no se llega a él, la tarea sale en su próximo reporte (cada 5 min).
function pedirConexion(e) {
  return new Promise((ok) => {
    if (!e || !e.url_conexion) return ok(false);
    let url; try { url = new URL(e.url_conexion); } catch { return ok(false); }
    const { crUsuario, crClave } = credenciales();
    const intento = (auth) => {
      const q = http.request({ host: url.hostname, port: url.port || 80, path: url.pathname + url.search, method: 'GET', timeout: 4000, headers: auth ? { Authorization: auth } : {} }, (res) => {
        res.resume();
        if (res.statusCode === 401 && !auth) {
          const h = String(res.headers['www-authenticate'] || '');
          if (/^Digest/i.test(h)) {
            const g = (k) => (h.match(new RegExp(`${k}="?([^",]+)"?`, 'i')) || [])[1];
            const realm = g('realm'), nonce = g('nonce'), qop = g('qop'), md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
            const nc = '00000001', cnonce = crypto.randomBytes(8).toString('hex'), uri = url.pathname + url.search;
            const ha1 = md5(`${crUsuario}:${realm}:${crClave}`), ha2 = md5(`GET:${uri}`);
            const resp = qop ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`) : md5(`${ha1}:${nonce}:${ha2}`);
            return intento(`Digest username="${crUsuario}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${resp}"${qop ? `, qop=auth, nc=${nc}, cnonce="${cnonce}"` : ''}`);
          }
          return intento('Basic ' + Buffer.from(`${crUsuario}:${crClave}`).toString('base64'));
        }
        ok(res.statusCode >= 200 && res.statusCode < 300);
      });
      q.on('timeout', () => { q.destroy(); ok(false); });
      q.on('error', () => ok(false));
      q.end();
    };
    intento(null);
  });
}

// ---------- sesión TR-069 ----------
const sesiones = new Map(); // sid → { equipoId, ns, cola, enviada, eventos }
function guardarParams(e, lista, reemplazar = []) {
  const p = leerParams(e);
  // Lo leído de una rama completa la reemplaza (si una red o un equipo ya no existe, desaparece)
  for (const k of Object.keys(p)) if (reemplazar.some((r) => r.endsWith('.') && k.startsWith(r))) delete p[k];
  for (const x of lista) p[x.nombre] = { v: x.valor, t: x.tipo };
  dbPrincipal.prepare('UPDATE acs_equipos SET parametros = ? WHERE id = ?').run(JSON.stringify(p), e.id);
}

function alInform(xml, ip) {
  const dev = etiqueta(xml, 'DeviceId') || '';
  const d = { fabricante: des(etiqueta(dev, 'Manufacturer') || ''), oui: des(etiqueta(dev, 'OUI') || ''), clase: des(etiqueta(dev, 'ProductClass') || ''), serie: des(etiqueta(dev, 'SerialNumber') || '') };
  const eventos = todas(xml, 'EventCode').map((x) => des(x).trim());
  const params = valores(xml);
  const raiz = (params[0] && params[0].nombre.split('.')[0]) || 'InternetGatewayDevice';
  const llave = `${d.oui}-${d.serie}`;
  const t = ahora();
  let e = dbPrincipal.prepare('SELECT * FROM acs_equipos WHERE llave = ?').get(llave);
  const g = (suf) => (params.find((x) => x.nombre.endsWith(suf)) || {}).valor;
  if (!e) {
    dbPrincipal.prepare('INSERT INTO acs_equipos (llave, serie, oui, clase, fabricante, raiz, primero, ultimo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(llave, d.serie, d.oui, d.clase, d.fabricante, raiz, t, t);
    e = dbPrincipal.prepare('SELECT * FROM acs_equipos WHERE llave = ?').get(llave);
  }
  dbPrincipal.prepare(`UPDATE acs_equipos SET fabricante = ?, clase = ?, raiz = ?, ip = ?, ultimo = ?, eventos = ?, error = NULL,
    modelo = COALESCE(?, modelo), firmware = COALESCE(?, firmware), url_conexion = COALESCE(?, url_conexion) WHERE id = ?`)
    .run(d.fabricante, d.clase, raiz, ip, t, eventos.join(', '), g('DeviceInfo.ModelName') || null, g('DeviceInfo.SoftwareVersion') || null, g('ManagementServer.ConnectionRequestURL') || null, e.id);
  e = equipo(e.id);
  guardarParams(e, params);
  return { e: equipo(e.id), eventos };
}

// Lo que se le pide al equipo en cada conexión, en orden
function armarCola(e, eventos) {
  const cola = [];
  const mgmt = `${e.raiz}.ManagementServer.`;
  const reset = eventos.includes('0 BOOTSTRAP');
  if ((e.ajustado || 0) < AJUSTE || reset) {
    // Que se reporte cada 5 minutos y que acepte que AuraNet lo llame para conectarse al momento
    const { crUsuario, crClave } = credenciales();
    cola.push({ tipo: 'spv', valores: [[mgmt + 'PeriodicInformEnable', 'true', 'boolean'], [mgmt + 'PeriodicInformInterval', String(INTERVALO), 'unsignedInt'],
      [mgmt + 'ConnectionRequestUsername', crUsuario, 'string'], [mgmt + 'ConnectionRequestPassword', crClave, 'string']], ajuste: true, opcional: true });
  }
  // Lectura completa solo si toca (cada 5 min), si se pidió "Actualizar", o si la ONU acaba de encender o resetearse
  const pideLeer = dbPrincipal.prepare("SELECT 1 FROM acs_tareas WHERE equipo_id = ? AND tipo = 'leer' AND estado = 'pendiente'").get(e.id);
  const encendio = eventos.some((x) => /^(0 BOOTSTRAP|1 BOOT|4 VALUE CHANGE)$/.test(x));
  if (reset || encendio || pideLeer || !e.ultima_lectura || ahora() - e.ultima_lectura >= LECTURA) {
    dbPrincipal.prepare('UPDATE acs_equipos SET ultima_lectura = ? WHERE id = ?').run(ahora(), e.id);
    for (const r of rutasLectura(e.raiz)) cola.push({ tipo: 'gpv', nombres: [r], opcional: true });
  }
  cola.push({ tipo: 'fase2', reset });
  return cola;
}

// Después de leerlo: enlazar al cliente, devolver su configuración si se reseteó, y lo pendiente
function fase2(s, reset) {
  let e = equipo(s.equipoId);
  const r = resumen(e);
  if (!e.cliente_id && r.pppoe && r.pppoe.usuario) {
    const c = buscarClientePorPppoe(r.pppoe.usuario);
    if (c) { enlazar(e.id, c.empresa_id, c.cliente_id); e = equipo(e.id); }
  }
  const extra = [];
  if (reset && e.cliente_id) {
    // Equipo reseteado (o nuevo en AuraNet): se le pone el PPPoE de su cliente y el WiFi que tenía
    const c = clienteDe(e);
    if (c && c.pppoe_usuario && r.pppoe && (r.pppoe.usuario !== c.pppoe_usuario || c.pppoe_password)) {
      const v = [[r.pppoe.rutaUsuario, c.pppoe_usuario, 'string']];
      if (c.pppoe_password) v.push([r.pppoe.rutaClave, c.pppoe_password, 'string']);
      extra.push({ tipo: 'spv', valores: v, que: 'PPPoE de vuelta tras el reset' });
    }
    let w = {}; try { w = JSON.parse(e.wifi_deseado || '{}'); } catch { /* nada */ }
    const v = [];
    if (r.wifi24 && w.ssid24 && w.ssid24 !== r.wifi24.ssid) v.push([r.wifi24.rutaSsid, w.ssid24, 'string']);
    if (r.wifi24 && w.clave24) v.push([r.wifi24.rutaClave, w.clave24, 'string']);
    if (r.wifi5 && w.ssid5 && w.ssid5 !== r.wifi5.ssid) v.push([r.wifi5.rutaSsid, w.ssid5, 'string']);
    if (r.wifi5 && w.clave5) v.push([r.wifi5.rutaClave, w.clave5, 'string']);
    if (v.length) extra.push({ tipo: 'spv', valores: v, que: 'WiFi de vuelta tras el reset' });
  }
  for (const t of dbPrincipal.prepare("SELECT * FROM acs_tareas WHERE equipo_id = ? AND estado IN ('pendiente', 'enviada') ORDER BY id").all(e.id)) {
    const d = JSON.parse(t.datos || '{}');
    if (t.tipo === 'spv') extra.push({ tipo: 'spv', valores: (d.intentos || [d.valores])[0], resto: (d.intentos || []).slice(1), tareaId: t.id });
    else if (t.tipo === 'reboot') extra.push({ tipo: 'reboot', tareaId: t.id });
    else if (t.tipo === 'leer') { dbPrincipal.prepare("UPDATE acs_tareas SET estado = 'hecha', hecha = ?, resultado = 'Leído' WHERE id = ?").run(ahora(), t.id); }
  }
  // Después de cambiar algo, se vuelve a leer para que AuraNet muestre lo nuevo (el reinicio va al final)
  const cambios = extra.filter((x) => x.tipo === 'spv');
  if (cambios.length) for (const r2 of rutasLectura(e.raiz).slice(1)) extra.push({ tipo: 'gpv', nombres: [r2], opcional: true });
  extra.sort((a, b) => (a.tipo === 'reboot') - (b.tipo === 'reboot'));
  s.cola.unshift(...extra);
}

function terminarTarea(rpc, ok, txt) {
  if (rpc && rpc.tareaId) dbPrincipal.prepare('UPDATE acs_tareas SET estado = ?, resultado = ?, hecha = ? WHERE id = ?').run(ok ? 'hecha' : 'error', txt || null, ahora(), rpc.tareaId);
}

// Siguiente cosa que se le manda al equipo, o null para terminar
function siguiente(s) {
  while (s.cola.length) {
    const r = s.cola.shift();
    if (r.tipo === 'fase2') { fase2(s, r.reset); continue; }
    s.enviada = r;
    if (r.tareaId) dbPrincipal.prepare("UPDATE acs_tareas SET estado = 'enviada' WHERE id = ?").run(r.tareaId);
    return r;
  }
  return null;
}

function procesar(s, xml) {
  const m = metodo(xml), r = s.enviada;
  s.enviada = null;
  const e = equipo(s.equipoId);
  if (m === 'GetParameterValuesResponse') guardarParams(e, valores(xml), (r && r.nombres) || []);
  else if (m === 'SetParameterValuesResponse') {
    if (r && r.ajuste) dbPrincipal.prepare('UPDATE acs_equipos SET ajustado = ? WHERE id = ?').run(AJUSTE, e.id);
    if (r && r.valores) guardarParams(e, r.valores.filter(([n]) => !/Password|KeyPassphrase|PreSharedKey/.test(n)).map(([nombre, valor, tipo]) => ({ nombre, valor, tipo })));
    if (r && r.resto && r.resto.length && r.valores.length === 1) { // por separado: seguir con los demás datos
      s.cola.unshift({ tipo: 'spv', valores: r.resto[0], resto: r.resto.slice(1), tareaId: r.tareaId, parcial: true });
      return;
    }
    terminarTarea(r, true, Number(etiqueta(xml, 'Status')) === 1 ? 'Aplicado (el equipo dice que se aplica al reiniciar)' : 'Aplicado');
  } else if (m === 'RebootResponse') terminarTarea(r, true, 'Reiniciando');
  else if (m === 'Fault') {
    const det = todas(xml, 'SetParameterValuesFault').map((f) => `${des(etiqueta(f, 'ParameterName'))}: ${des(etiqueta(f, 'FaultString'))}`);
    const codigo = des(todas(xml, 'FaultCode').slice(-1)[0] || '');
    const txt = `${des(etiqueta(xml, 'FaultString') || 'Error')}${codigo ? ' ' + codigo : ''}${det.length ? ' (' + det.join('; ') + ')' : ''}`;
    if (r && r.resto && r.resto.length) { // probar la siguiente forma
      s.fallos = [...(s.fallos || []), txt];
      s.cola.unshift({ tipo: 'spv', valores: r.resto[0], resto: r.resto.slice(1), tareaId: r.tareaId, parcial: r.parcial });
      return;
    }
    if (r && r.parcial) { terminarTarea(r, true, 'Aplicado en parte'); return; }
    if (r && r.ajuste) dbPrincipal.prepare('UPDATE acs_equipos SET ajustado = ? WHERE id = ?').run(AJUSTE, e.id); // no insistir cada vez
    if (!(r && r.opcional)) dbPrincipal.prepare('UPDATE acs_equipos SET error = ? WHERE id = ?').run(txt, e.id);
    terminarTarea(r, false, txt);
  }
}

function manejar(req, res) {
  const { usuario, clave } = credenciales();
  const auth = String(req.headers.authorization || '');
  const [u, c] = /^Basic /i.test(auth) ? Buffer.from(auth.slice(6), 'base64').toString().split(/:(.*)/s) : [];
  if (u !== usuario || c !== clave) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="AuraNet"', 'Content-Length': 0 }); return res.end(); }
  const partes = []; let tam = 0;
  req.on('data', (x) => { tam += x.length; if (tam > 2e6) req.destroy(); else partes.push(x); });
  req.on('end', () => {
    try {
      const xml = Buffer.concat(partes).toString('utf8');
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
      // La sesión se reconoce por la cookie; si el equipo no la devuelve, por la misma conexión TCP y, por último, por su IP
      const sid = (String(req.headers.cookie || '').match(/auranet_acs=([\w-]+)/) || [])[1] || req.socket._acsSid || `ip-${ip}`;
      const enviar = (s, id, cuerpo, cookie) => {
        const txt = sobre(id, s.ns, cuerpo);
        res.writeHead(200, { 'Content-Type': 'text/xml; charset="utf-8"', 'Content-Length': Buffer.byteLength(txt), 'SOAPServer': 'AuraNet', ...(cookie ? { 'Set-Cookie': `auranet_acs=${cookie}; Path=/` } : {}) });
        res.end(txt);
      };
      const fin = () => { const x = sesiones.get(sid); for (const [k, v] of sesiones) if (v === x) sesiones.delete(k); res.writeHead(204, { 'Content-Length': 0 }); res.end(); };
      const m = xml.trim() ? metodo(xml) : null;
      if (m === 'Inform') {
        const ns = (xml.match(/xmlns:(\w+)="(urn:dslforum-org:cwmp-1-\d)"/) || [])[2] || 'urn:dslforum-org:cwmp-1-0';
        const { e, eventos } = alInform(xml, ip);
        const nuevo = crypto.randomBytes(12).toString('hex');
        const s = { equipoId: e.id, ns, cola: armarCola(e, eventos), enviada: null, t: Date.now() };
        sesiones.set(nuevo, s); sesiones.set(`ip-${ip}`, s); req.socket._acsSid = nuevo;
        return enviar(s, etiqueta(xml, 'ID') || '1', '<cwmp:InformResponse><MaxEnvelopes>1</MaxEnvelopes></cwmp:InformResponse>', nuevo);
      }
      const s = sesiones.get(sid);
      if (!s) return fin();
      if (m === 'TransferComplete') return enviar(s, etiqueta(xml, 'ID') || '1', '<cwmp:TransferCompleteResponse/>');
      if (m === 'GetRPCMethods') return enviar(s, etiqueta(xml, 'ID') || '1', '<cwmp:GetRPCMethodsResponse><MethodList soap-enc:arrayType="xsd:string[2]"><string>Inform</string><string>TransferComplete</string></MethodList></cwmp:GetRPCMethodsResponse>');
      if (m) procesar(s, xml);
      const r = siguiente(s);
      if (!r) return fin();
      enviar(s, `auranet-${Date.now()}`, rpcXml(r));
    } catch (er) {
      console.error('ACS:', er.message);
      res.writeHead(204, { 'Content-Length': 0 }); res.end();
    }
  });
}

let servidor = null;
function iniciar(puerto = Number(process.env.ACS_PORT) || 7547) {
  credenciales();
  servidor = http.createServer(manejar);
  servidor.on('error', (e) => console.error('ACS (TR-069) no pudo abrir el puerto', puerto, e.message));
  servidor.listen(puerto, () => console.log(`ACS (TR-069) escuchando en el puerto ${puerto}`));
  // Sesiones que quedaron a medias
  setInterval(() => { const lim = Date.now() - 10 * 60 * 1000; for (const [k, s] of sesiones) if (s.t < lim) sesiones.delete(k); }, 60 * 1000).unref();
  return servidor;
}

module.exports = { pendienteWifi, tareaEncender, leerParams, iniciar, credenciales, resumen, equipo, equipoDeCliente, clienteDe, enlazar, buscarClientePorPppoe, encolar, tareaWifi, tareaPppoe, tareas, pedirConexion, manejar };
