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

function normalizar(st, estaciones, version) {
  const h = st.host || {}, w = st.wireless || {};
  const modo = String(w.mode || '');
  const esAp = /^ap/i.test(modo) || modo === 'master';
  const sta0 = Array.isArray(w.sta) && w.sta[0] ? w.sta[0] : null;
  const lista = (estaciones && estaciones.length ? estaciones : (Array.isArray(w.sta) ? w.sta : [])).map((s) => ({
    mac: s.mac, nombre: (s.remote && s.remote.hostname) || s.name || '', ip: s.lastip || '',
    senal: num(s.signal), ruido: num(s.noisefloor) || null, ccq: s.ccq != null ? num(s.ccq) : null,
    calidad: s.airmax ? num(s.airmax.quality) : null, capacidad: s.airmax ? num(s.airmax.capacity) : null,
    distancia: num(s.distance), tx: num(s.tx_rate ?? (s.tx_idx != null ? null : s.txrate)), rx: num(s.rx_rate ?? s.rxrate),
    senal_remota: s.remote ? num(s.remote.signal) : null, uptime: num(s.uptime),
    lan: s.remote ? puertos(s.remote.ethlist) : [], modelo: (s.remote && s.remote.platform) || '',
  })).map((e, i, todos) => {
    const s = (estaciones && estaciones.length ? estaciones : w.sta || [])[i] || {};
    const r = s.remote || {};
    if ((!e.ip || e.ip === '0.0.0.0') && arr(r.ipaddr)[0]) e.ip = arr(r.ipaddr)[0];
    // Algunos AP mandan en "distance" la distancia configurada (igual para todos); la del equipo remoto es la medida.
    if (num(r.distance)) e.distancia = num(r.distance);
    return e;
  });
  // Señal del enlace: en estación es la del AP (sta[0]); en airOS 6 viene en wireless.signal.
  const senal = num(w.signal) ?? (sta0 ? num(sta0.signal) : null) ?? (esAp && lista.length ? Math.round(lista.reduce((a, s) => a + (s.senal || 0), 0) / lista.length) : null);
  const ccq = w.ccq != null ? (num(w.ccq) > 100 ? num(w.ccq) / 10 : num(w.ccq)) : null;
  const pol = w.polling || (sta0 && sta0.airmax) || {};
  return {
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
    potencia: num(w.txpower),
    distancia: num(w.distance) ?? (sta0 ? num(sta0.distance) : null),
    senal,
    ruido: (num(w.noisef) || null) ?? (sta0 ? num(sta0.noisefloor) || null : null),
    ccq,
    calidad: num(pol.quality),
    capacidad: num(pol.capacity),
    tx: num(w.txrate) ?? (sta0 ? num(sta0.tx_rate) : null),
    rx: num(w.rxrate) ?? (sta0 ? num(sta0.rx_rate) : null),
    estaciones: esAp ? lista : [],
    lan: puertos(st.interfaces),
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

// Calificación de la señal (dBm)
function calificar(s) {
  if (s == null) return { txt: 'Sin datos', clase: 'retirado' };
  if (s >= -60) return { txt: 'Excelente', clase: 'activo' };
  if (s >= -67) return { txt: 'Buena', clase: 'activo' };
  if (s >= -75) return { txt: 'Regular', clase: 'atraso' };
  return { txt: 'Mala', clase: 'suspendido' };
}

module.exports = { leer, normalizar, calificar };
