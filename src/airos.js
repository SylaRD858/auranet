// Lectura de antenas Ubiquiti airMAX (airOS 6 y airOS 8) por su página web: inicia sesión,
// lee /status.cgi y /sta.cgi, y devuelve los datos ya normalizados.
const http = require('http');
const https = require('https');
const crypto = require('crypto');

function pedir({ proto, host, port, path, method = 'GET', headers = {}, body = null, timeout = 8000 }) {
  const mod = proto === 'https' ? https : http;
  return new Promise((ok, mal) => {
    const req = mod.request({ host, port, path, method, headers, rejectUnauthorized: false, timeout }, (res) => {
      const partes = [];
      res.on('data', (c) => partes.push(c));
      res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(partes).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('La antena no respondió a tiempo')));
    req.on('error', (e) => mal(new Error(e.code === 'ECONNREFUSED' ? 'La antena rechazó la conexión' : e.code === 'EHOSTUNREACH' ? 'No se llega a la antena' : e.message)));
    if (body) req.write(body);
    req.end();
  });
}

class Galletas {
  constructor() { this.c = {}; }
  tomar(res) { for (const s of [].concat(res.headers['set-cookie'] || [])) { const [kv] = s.split(';'); const i = kv.indexOf('='); this.c[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); } }
  get texto() { return Object.entries(this.c).map(([k, v]) => `${k}=${v}`).join('; '); }
}

const jsonSeguro = (t) => { try { return JSON.parse(t); } catch { return null; } };
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[^\d.-]/g, '')); return Number.isFinite(n) ? n : null; };

// Inicia sesión probando airOS 8 (/api/auth) y luego airOS 6 (/login.cgi).
async function sesion(base, usuario, clave) {
  const g = new Galletas();
  // airOS 8
  const cuerpo = new URLSearchParams({ username: usuario, password: clave }).toString();
  try {
    const r = await pedir({ ...base, path: '/api/auth', method: 'POST', body: cuerpo,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(cuerpo) } });
    if (r.status === 200) { g.tomar(r); return { g, version: 8, csrf: r.headers['x-csrf-id'] }; }
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error('Usuario o clave de la antena incorrectos'), { auth: true });
  } catch (e) { if (e.auth) throw e; if (/no respondió|rechazó|No se llega/.test(e.message)) throw e; }
  // airOS 6: primero se pide la página para recibir la galleta, después se envía el formulario.
  const r0 = await pedir({ ...base, path: '/login.cgi' });
  g.tomar(r0);
  const limite = '----AuraNet' + crypto.randomBytes(8).toString('hex');
  const campo = (k, v) => `--${limite}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
  const form = campo('uri', '/status.cgi') + campo('username', usuario) + campo('password', clave) + `--${limite}--\r\n`;
  const r1 = await pedir({ ...base, path: '/login.cgi', method: 'POST', body: form,
    headers: { 'Content-Type': `multipart/form-data; boundary=${limite}`, 'Content-Length': Buffer.byteLength(form), Cookie: g.texto } });
  g.tomar(r1);
  if (r1.status !== 302 && r1.status !== 200) throw new Error(`La antena respondió ${r1.status} al iniciar sesión`);
  if (r1.status === 200 && /login/i.test(r1.body) && /password/i.test(r1.body)) throw new Error('Usuario o clave de la antena incorrectos');
  return { g, version: 6 };
}

// Puertos LAN: velocidad 10/100/1000, dúplex y largo del cable (airOS 8; en airOS 6 sin largo).
const arr = (v) => { if (Array.isArray(v)) return v; if (typeof v === 'string') { try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch { return []; } } return []; };
function puertos(lista) {
  return arr(lista).filter((i) => /^eth/i.test(i.ifname || '')).map((i) => {
    const st = i.status || i;
    return { nombre: i.ifname, conectado: !!st.plugged, velocidad: num(st.speed) || null, duplex: st.duplex == null ? null : !!st.duplex, cable: num(st.cable_len) > 0 ? num(st.cable_len) : null };
  });
}

// Velocidad PHY (Mbps) de airMAX AC a partir del índice MCS, flujos y ancho de canal.
const VHT = { 20: [6.5, 13, 19.5, 26, 39, 52, 58.5, 65, 78, 86.7], 40: [13.5, 27, 40.5, 54, 81, 108, 121.5, 135, 162, 180], 80: [29.3, 58.5, 87.8, 117, 175.5, 234, 263.3, 292.5, 351, 390] };
function tasa(idx, nss, ancho) {
  if (idx == null || idx < 0) return null;
  const bw = Number(ancho) || 20;
  const t = VHT[bw] || VHT[20].map((v) => v * bw / 20);
  const r = t[Math.min(Number(idx), 9)];
  return r ? Math.round(r * (Number(nss) || 1)) : null;
}
// Calidad del enlace para los equipos AC (airOS 8 ya no da CCQ): qué tan cerca va su velocidad real de la máxima posible
// para ese ancho de canal con 2 cadenas (como medía el CCQ). 100% = va a lo máximo.
function calidadEnlace(tx, rx, ancho) {
  const max = tasa(9, 2, ancho), v = [tx, rx].map(Number).filter((x) => x > 0);
  if (!max || !v.length) return null;
  return Math.min(100, Math.round(v.reduce((a, b) => a + b, 0) / v.length / max * 100));
}
const kbpsAMbps = (v) => (num(v) ? Math.round(num(v) / 100) / 10 : null);

function normalizar(st, estaciones, version) {
  const h = st.host || {}, w = st.wireless || {};
  const modo = String(w.mode || '');
  const esAp = /^ap/i.test(modo) || modo === 'master';
  const sta0 = Array.isArray(w.sta) && w.sta[0] ? w.sta[0] : null;
  const lista = (estaciones && estaciones.length ? estaciones : (Array.isArray(w.sta) ? w.sta : [])).map((s) => ({
    mac: s.mac, nombre: (s.remote && s.remote.hostname) || s.name || '', ip: s.lastip || '',
    senal: num(s.signal), ruido: num(s.noisefloor) || null, ccq: s.ccq != null ? (num(s.ccq) > 100 ? num(s.ccq) / 10 : num(s.ccq)) : null,
    calidad: s.airmax ? num(s.airmax.quality) : null, capacidad: s.airmax ? num(s.airmax.capacity) : null,
    distancia: num(s.distance), tx: num(s.tx_rate ?? (s.tx_idx != null ? null : s.txrate)), rx: num(s.rx_rate ?? s.rxrate),
    senal_remota: s.remote ? num(s.remote.signal) : null, uptime: num(s.uptime),
    lan: s.remote ? puertos(s.remote.ethlist) : [], modelo: (s.remote && s.remote.platform) || '',
    cap_bajada: s.airmax ? kbpsAMbps(s.airmax.downlink_capacity) : null, cap_subida: s.airmax ? kbpsAMbps(s.airmax.uplink_capacity) : null,
    bytes_bajada: s.stats ? num(s.stats.tx_bytes) : null, bytes_subida: s.stats ? num(s.stats.rx_bytes) : null,
  })).map((e, i, todos) => {
    const s = (estaciones && estaciones.length ? estaciones : w.sta || [])[i] || {};
    const r = s.remote || {};
    if ((!e.ip || e.ip === '0.0.0.0') && arr(r.ipaddr)[0]) e.ip = arr(r.ipaddr)[0];
    // Algunos AP mandan en "distance" la distancia configurada (igual para todos); la del equipo remoto es la medida.
    if (num(r.distance)) e.distancia = num(r.distance);
    if (e.tx == null && s.tx_idx != null) e.tx = tasa(s.tx_idx, s.tx_nss, w.chanbw);
    if (e.rx == null && s.rx_idx != null) e.rx = tasa(s.rx_idx, s.rx_nss, w.chanbw);
    e.enlace = e.ccq == null ? calidadEnlace(e.tx, e.rx, w.chanbw) : null;
    return e;
  });
  // Señal del enlace: en estación es la del AP (sta[0]); en airOS 6 viene en wireless.signal.
  const senal = num(w.signal) ?? (sta0 ? num(sta0.signal) : null) ?? (esAp && lista.length ? Math.round(lista.reduce((a, s) => a + (s.senal || 0), 0) / lista.length) : null);
  // CCQ del enlace; en un AP sin CCQ general se usa el promedio de sus equipos.
  const conCcq = lista.filter((e) => e.ccq != null);
  const ccq = w.ccq != null && num(w.ccq) ? (num(w.ccq) > 100 ? num(w.ccq) / 10 : num(w.ccq))
    : sta0 && !esAp && sta0.ccq != null ? (num(sta0.ccq) > 100 ? num(sta0.ccq) / 10 : num(sta0.ccq))
    : esAp && conCcq.length ? Math.round(conCcq.reduce((a, e) => a + e.ccq, 0) / conCcq.length) : null;
  const pol = w.polling || (sta0 && sta0.airmax) || {};
  const conEnl = lista.filter((e) => e.enlace != null);
  const txL = num(w.txrate) ?? (sta0 ? num(sta0.tx_rate) ?? tasa(sta0.tx_idx, sta0.tx_nss, w.chanbw) : null), rxL = num(w.rxrate) ?? (sta0 ? num(sta0.rx_rate) ?? tasa(sta0.rx_idx, sta0.rx_nss, w.chanbw) : null);
  const enlace = ccq != null ? null : !esAp ? calidadEnlace(txL, rxL, w.chanbw) : conEnl.length ? Math.round(conEnl.reduce((a, e) => a + e.enlace, 0) / conEnl.length) : null;
  return {
    enlace,
    version,
    nombre_equipo: h.hostname || '',
    modelo: h.devmodel || h.model || '',
    firmware: h.fwversion || '',
    uptime: num(h.uptime),
    modo: esAp ? 'ap' : 'estacion',
    modo_texto: modo,
    ssid: w.essid || '',
    frecuencia: num(w.frequency),
    ancho: num(w.chanbw),
    // Centro real del canal (en 40/80 MHz no es la frecuencia principal)
    centro: num(w.center1_freq) || null,
    potencia: num(w.txpower),
    distancia: num(w.distance) ?? (sta0 ? num(sta0.distance) : null),
    senal,
    ruido: (num(w.noisef) || null) ?? (sta0 ? num(sta0.noisefloor) || null : null),
    ccq,
    calidad: num(pol.quality),
    capacidad: num(pol.capacity),
    tx: num(w.txrate) ?? (sta0 ? num(sta0.tx_rate) ?? tasa(sta0.tx_idx, sta0.tx_nss, w.chanbw) : null),
    rx: num(w.rxrate) ?? (sta0 ? num(sta0.rx_rate) ?? tasa(sta0.rx_idx, sta0.rx_nss, w.chanbw) : null),
    cap_bajada: sta0 && sta0.airmax ? kbpsAMbps(esAp ? sta0.airmax.downlink_capacity : sta0.airmax.uplink_capacity) : null,
    cap_subida: sta0 && sta0.airmax ? kbpsAMbps(esAp ? sta0.airmax.uplink_capacity : sta0.airmax.downlink_capacity) : null,
    bytes_inal: (() => { const a = arr(st.interfaces).find((i) => /^(ath|wlan)/.test(i.ifname || '')); return a && a.status ? { tx: num(a.status.tx_bytes), rx: num(a.status.rx_bytes) } : null; })(),
    estaciones: esAp ? lista : [],
    lan: puertos(st.interfaces),
    // MAC de todas sus interfaces (para reconocer la antena en el router aunque tenga otra IP)
    macs: [...new Set(arr(st.interfaces).map((i) => String(i.hwaddr || '').toUpperCase()).filter((m) => /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(m) && m !== '00:00:00:00:00:00'))],
    remoto: !esAp && lista[0] ? lista[0] : null,
  };
}

// Lee una antena. destino: { host, port, proto? } (proto se prueba https y luego http si no se indica)
async function leer(destino, usuario, clave) {
  const intentos = destino.proto ? [destino.proto] : ['https', 'http'];
  let ultimo;
  for (const proto of intentos) {
    const base = { proto, host: destino.host, port: destino.port || (proto === 'https' ? 443 : 80) };
    try {
      const { g, version, csrf } = await sesion(base, usuario, clave);
      const headers = { Cookie: g.texto, ...(csrf ? { 'X-CSRF-ID': csrf } : {}) };
      const r = await pedir({ ...base, path: '/status.cgi', headers });
      const st = jsonSeguro(r.body.replace(/^Content-Type:[^\n]*\n\n/i, ''));
      if (!st) throw new Error(r.status === 403 || r.status === 302 ? 'La antena no aceptó la sesión' : 'La antena no devolvió datos de estado');
      let est = [];
      try { const s = await pedir({ ...base, path: '/sta.cgi', headers }); est = jsonSeguro(s.body.replace(/^Content-Type:[^\n]*\n\n/i, '')) || []; } catch { /* opcional */ }
      return { ...normalizar(st, Array.isArray(est) ? est : [], version), proto, crudo: { status: st, sta: est } };
    } catch (e) {
      ultimo = e;
      if (e.auth || /incorrectos/.test(e.message)) throw e;
    }
  }
  throw ultimo || new Error('No se pudo leer la antena');
}

// Muestra en vivo: lee el estado dos veces con unos segundos de diferencia y calcula el tráfico (bps).
async function muestrear(destino, usuario, clave, segundos = 3) {
  const proto = destino.proto || 'https';
  const base = { proto, host: destino.host, port: destino.port || (proto === 'https' ? 443 : 80) };
  const { g, version, csrf } = await sesion(base, usuario, clave);
  const headers = { Cookie: g.texto, ...(csrf ? { 'X-CSRF-ID': csrf } : {}) };
  const leerSt = async () => { const r = await pedir({ ...base, path: '/status.cgi', headers }); return { t: Date.now(), d: normalizar(jsonSeguro(r.body.replace(/^Content-Type:[^\n]*\n\n/i, '')) || {}, [], version) }; };
  const a = await leerSt();
  await new Promise((ok) => setTimeout(ok, segundos * 1000));
  const b = await leerSt();
  const dt = (b.t - a.t) / 1000;
  const bps = (x, y) => (x != null && y != null && y >= x ? Math.round((y - x) * 8 / dt) : null);
  const ant = a.d.estaciones.reduce((m, e) => (m[e.mac] = e, m), {});
  const ai = a.d.bytes_inal, bi = b.d.bytes_inal;
  const esAp = b.d.modo === 'ap';
  return {
    antena: ai && bi ? { bajada: bps(esAp ? ai.tx : ai.rx, esAp ? bi.tx : bi.rx), subida: bps(esAp ? ai.rx : ai.tx, esAp ? bi.rx : bi.tx) } : null,
    estaciones: b.d.estaciones.map((e) => ({ mac: e.mac, senal: e.senal, tx: e.tx, rx: e.rx, cap_bajada: e.cap_bajada, cap_subida: e.cap_subida,
      bajada: ant[e.mac] ? bps(ant[e.mac].bytes_bajada, e.bytes_bajada) : null, subida: ant[e.mac] ? bps(ant[e.mac].bytes_subida, e.bytes_subida) : null })),
    tx: b.d.tx, rx: b.d.rx, cap_bajada: b.d.cap_bajada, cap_subida: b.d.cap_subida, senal: b.d.senal,
  };
}

// Reinicia la antena (airOS 6 y 8): POST /reboot.cgi con reboot=yes dentro de la sesión.
async function reiniciar(destino, usuario, clave) {
  const proto = destino.proto || 'https';
  const base = { proto, host: destino.host, port: destino.port || (proto === 'https' ? 443 : 80) };
  const { g, csrf } = await sesion(base, usuario, clave);
  const cuerpo = 'reboot=yes';
  try {
    const r = await pedir({ ...base, path: '/reboot.cgi', method: 'POST', body: cuerpo, timeout: 10000,
      headers: { Cookie: g.texto, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(cuerpo), ...(csrf ? { 'X-CSRF-ID': csrf } : {}) } });
    if (r.status === 403 || r.status === 401) throw new Error('La antena no aceptó la orden (sesión o permisos)');
    if (r.status >= 400) throw new Error(`La antena respondió ${r.status}`);
    return true;
  } catch (e) {
    // Al reiniciar, a veces corta la conexión antes de contestar: eso también es éxito.
    if (/socket hang up|ECONNRESET|no respondió/.test(e.message)) return true;
    throw e;
  }
}

// Calificación de la señal (dBm)
function calificar(s) {
  if (s == null) return { txt: 'Sin datos', clase: 'retirado' };
  if (s >= -60) return { txt: 'Excelente', clase: 'activo' };
  if (s >= -67) return { txt: 'Buena', clase: 'activo' };
  if (s >= -75) return { txt: 'Regular', clase: 'atraso' };
  return { txt: 'Mala', clase: 'suspendido' };
}

module.exports = { leer, normalizar, calificar, muestrear, tasa, calidadEnlace, reiniciar };
