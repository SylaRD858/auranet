// Archivos de configuración de ONU (el que se baja en "Configuration File" de la ONU, tipo Huawei hw_ctree.xml).
// Se sube uno de modelo por cada tipo de ONU; AuraNet arma el de cada cliente con su usuario PPPoE, el nombre de su
// WiFi y la dirección de AuraNet. Las claves van cifradas dentro del archivo: se copian del modelo tal cual
// (por eso la ONU modelo debe tener la clave PPPoE de siempre). La clave del WiFi se pone por TR-069 cuando la ONU llama.
const fs = require('fs');
const path = require('path');
const { db, DATA_DIR, empresaActual } = require('./db');

const DIR = path.join(DATA_DIR, 'plantillas-onu');
// Formatos conocidos: 'huawei' (hw_ctree.xml en texto, claves cifradas) y 'rtk' (backup de ONU Realtek: cada byte corrido +1, todo en claro)
const rtkLeer = (buf) => Buffer.from(buf.map((b) => (b - 1) & 0xff)).toString('latin1');
const rtkEscribir = (txt) => Buffer.from(Buffer.from(txt, 'latin1').map((b) => (b + 1) & 0xff));
function formato(buf) {
  const t = buf.toString('latin1');
  if (/^\s*(<\?xml[^>]*>\s*)?<InternetGatewayDevice[\s>]/.test(t)) return { tipo: 'huawei', texto: t };
  const r = rtkLeer(buf);
  if (/^\s*<Config Name="ROOT">/.test(r)) return { tipo: 'rtk', texto: r };
  throw new Error('No reconozco ese archivo. Debe ser el que baja la ONU en "Download Configuration File" o "Backup".');
}
const valorRtk = (t, n) => (t.match(new RegExp(`<Value Name="${n}" Value="([^"]*)"`)) || [])[1];
function ponRtk(t, n, v, todas = false) {
  const re = new RegExp(`(<Value Name="${n}" Value=")[^"]*(")`, todas ? 'g' : '');
  return t.replace(re, (_, a, b) => a + esc(v) + b);
}
const asegurar = () => {
  db.exec(`CREATE TABLE IF NOT EXISTS onu_plantillas (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, archivo TEXT NOT NULL,
  tamano INTEGER, acs_url TEXT, servicio TEXT, creada TEXT NOT NULL DEFAULT (datetime('now','localtime')), quien TEXT)`);
  if (!db.prepare('PRAGMA table_info(onu_plantillas)').all().some((c) => c.name === 'formato')) db.exec("ALTER TABLE onu_plantillas ADD COLUMN formato TEXT NOT NULL DEFAULT 'huawei'");
};
const ruta = (p) => path.join(DIR, p.archivo);
const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const attr = (tag, nombre) => { const m = tag.match(new RegExp(`\\s${nombre}="([^"]*)"`)); return m ? m[1] : null; };
// Ojo: los reemplazos van con función, porque las claves cifradas traen "$&" y otros que String.replace interpretaría
const ponAttr = (tag, nombre, valor) => (new RegExp(`\\s${nombre}="[^"]*"`).test(tag) ? tag.replace(new RegExp(`(\\s${nombre}=")[^"]*(")`), (_, a, b) => a + esc(valor) + b) : tag);
const cambiar = (xml, viejo, nuevo) => xml.replace(viejo, () => nuevo);

// Lo que se puede revisar del archivo antes de guardarlo
function revisar(buf) {
  const f = formato(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'latin1'));
  if (f.tipo === 'rtk') {
    if (valorRtk(f.texto, 'pppUser') == null) throw new Error('El archivo no tiene conexión PPPoE. Configura la ONU modelo con PPPoE antes de bajarlo.');
    const app = valorRtk(f.texto, 'applicationtype');
    return { tipo: 'rtk', acsUrl: valorRtk(f.texto, 'CWMP_ACS_URL') || '', servicio: app === '3' ? 'TR069_INTERNET' : `tipo ${app}`, redes: (f.texto.match(/Name="ssid"/g) || []).length };
  }
  const xml = f.texto;
  const ppp = [...xml.matchAll(/<WANPPPConnectionInstance\s[^>]*>/g)].map((m) => m[0]);
  if (!ppp.length) throw new Error('El archivo no tiene una conexión PPPoE. Configura la ONU modelo con PPPoE antes de bajar el archivo.');
  const ms = (xml.match(/<ManagementServer\s[^>]*>/) || [])[0] || '';
  return { tipo: 'huawei', acsUrl: attr(ms, 'URL') || '', cwmp: attr(ms, 'EnableCWMP') !== '0', servicio: ppp.map((t) => attr(t, 'X_HW_SERVICELIST')).filter(Boolean).join(', '), redes: [...xml.matchAll(/<WLANConfigurationInstance\s[^>]*>/g)].length };
}

// Quita lo que es de la casa donde estaba la ONU modelo (lista de equipos conectados)
function limpiar(xml) {
  return xml
    .replace(/<X_HW_UserDev NumberOfInstances="\d+">[\s\S]*?<\/X_HW_UserDev>/g, '<X_HW_UserDev NumberOfInstances="0"/>')
    .replace(/<hosts NumberOfInstances="\d+">[\s\S]*?<\/hosts>/g, '<hosts NumberOfInstances="0"/>');
}

function guardar(nombre, buf, quien) {
  asegurar();
  const r = revisar(buf);
  fs.mkdirSync(DIR, { recursive: true });
  const archivo = `e${(empresaActual() || {}).id || 0}-${Date.now()}.cfg`;
  const datos = r.tipo === 'huawei' ? Buffer.from(limpiar(buf.toString('latin1')), 'latin1') : buf; // el de Realtek se guarda tal cual
  fs.writeFileSync(path.join(DIR, archivo), datos, { mode: 0o600 });
  db.prepare('INSERT INTO onu_plantillas (nombre, archivo, tamano, acs_url, servicio, quien, formato) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(String(nombre || 'ONU').trim().slice(0, 60) || 'ONU', archivo, datos.length, r.acsUrl, r.servicio, quien || null, r.tipo);
  return r;
}
const lista = () => { asegurar(); return db.prepare('SELECT * FROM onu_plantillas ORDER BY nombre, id DESC').all().filter((p) => fs.existsSync(ruta(p))); };
function borrar(id) {
  asegurar();
  const p = db.prepare('SELECT * FROM onu_plantillas WHERE id = ?').get(Number(id));
  if (!p) return false;
  try { fs.unlinkSync(ruta(p)); } catch { /* ya no estaba */ }
  db.prepare('DELETE FROM onu_plantillas WHERE id = ?').run(p.id);
  return true;
}

// El archivo de un cliente: su usuario PPPoE, el nombre de su WiFi y la dirección de AuraNet
function paraCliente(id, cliente, { acsUrl, acsUsuario, acsClave, crUsuario, crClave }) {
  asegurar();
  const p = db.prepare('SELECT * FROM onu_plantillas WHERE id = ?').get(Number(id));
  if (!p || !fs.existsSync(ruta(p))) throw new Error('Ese archivo modelo ya no está');
  if (!cliente.pppoe_usuario) throw new Error('El cliente no tiene usuario PPPoE');
  // Sin su WiFi en la ficha, el archivo dejaría el nombre y la clave de la ONU modelo y el cliente perdería su red
  if (!cliente.wifi_nombre || !cliente.wifi_clave) throw new Error('Pon primero el nombre y la clave del WiFi del cliente en su ficha (Editar): los que tiene ahora o unos nuevos. Si no, el archivo le cambiaría su WiFi por el de la ONU modelo.');
  const buf = fs.readFileSync(ruta(p));
  if ((p.formato || formato(buf).tipo) === 'rtk') {
    // Realtek: todo va en claro, así que se escribe completo (PPPoE, WiFi con su clave y TR-069)
    let t = rtkLeer(buf);
    t = ponRtk(t, 'pppUser', cliente.pppoe_usuario);
    if (cliente.pppoe_password) t = ponRtk(t, 'pppPasswd', cliente.pppoe_password);
    t = ponRtk(t, 'SSID', cliente.wifi_nombre.slice(0, 32));
    t = ponRtk(t, 'ssid', cliente.wifi_nombre.slice(0, 32)); // la primera red (la principal)
    for (const n of ['WLAN_WPA_PSK', 'WSC_PSK', 'wpaPSK', 'wscPsk']) t = ponRtk(t, n, cliente.wifi_clave);
    t = ponRtk(t, 'CWMP_ACS_URL', acsUrl); t = ponRtk(t, 'CWMP_ACS_URL_OLD', acsUrl);
    t = ponRtk(t, 'CWMP_ACS_USERNAME', acsUsuario); t = ponRtk(t, 'CWMP_ACS_PASSWORD', acsClave);
    t = ponRtk(t, 'CWMP_CONREQ_USERNAME', crUsuario); t = ponRtk(t, 'CWMP_CONREQ_PASSWORD', crClave);
    t = ponRtk(t, 'CWMP_INFORM_ENABLE', '1'); t = ponRtk(t, 'CWMP_INFORM_INTERVAL', '60');
    return { datos: rtkEscribir(t), plantilla: p, ext: 'xml' };
  }
  let xml = buf.toString('latin1');
  // PPPoE: el usuario del cliente en la conexión de internet (la que lleva INTERNET en su servicio, o la primera)
  const ppp = [...xml.matchAll(/<WANPPPConnectionInstance\s[^>]*>/g)].map((m) => m[0]);
  const destino = ppp.filter((t) => /INTERNET/i.test(attr(t, 'X_HW_SERVICELIST') || '')).length ? ppp.filter((t) => /INTERNET/i.test(attr(t, 'X_HW_SERVICELIST') || '')) : ppp.slice(0, 1);
  for (const t of destino) xml = cambiar(xml, t, ponAttr(t, 'Username', cliente.pppoe_usuario));
  // WiFi: el nombre del cliente (la clave va cifrada en el archivo; se la pone AuraNet cuando la ONU llame)
  if (cliente.wifi_nombre) {
    for (const m of [...xml.matchAll(/<WLANConfigurationInstance\s[^>]*>/g)]) {
      const t = m[0], cinco = /5G/i.test(attr(t, 'X_HW_RFBand') || '') || /a|ac|ax/.test(attr(t, 'Standard') || '') && !/b|g|n/.test(attr(t, 'Standard') || '');
      xml = cambiar(xml, t, ponAttr(t, 'SSID', (cinco ? `${cliente.wifi_nombre} 5G` : cliente.wifi_nombre).slice(0, 32)));
    }
  }
  // La dirección de AuraNet, por si la ONU modelo tenía otra
  const ms = (xml.match(/<ManagementServer\s[^>]*>/) || [])[0];
  // y TR-069 encendido: si la ONU modelo lo tenía apagado, la del cliente nunca llamaría (y no recibiría la clave del WiFi)
  if (ms) xml = cambiar(xml, ms, ponAttr(ponAttr(ponAttr(ponAttr(ponAttr(ms, 'URL', acsUrl), 'Username', acsUsuario), 'PeriodicInformInterval', '60'), 'PeriodicInformEnable', '1'), 'EnableCWMP', '1'));
  return { datos: Buffer.from(xml, 'latin1'), plantilla: p, ext: 'xml' };
}

module.exports = { guardar, lista, borrar, paraCliente, revisar };
