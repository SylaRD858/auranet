// Asistente "Instalar OLT": lee el router, propone el puerto de clientes (PPPoE, con o sin VLAN) y el de gestión,
// arma la lista de cambios que faltan (nada se aplica sin el Sí del usuario), prueba la OLT y la deja leyendo.
const { db, registrar } = require('./db');
const mk = require('./mikrotik');

const ips = (a) => String(a || '').split('/')[0];
const red24 = (ip) => String(ip || '').split('.').slice(0, 3).join('.');
const dentro = (cidr, ip) => { // ¿ip está en la red de "192.168.0.1/24"?
  const [base, bits] = String(cidr).split('/'); const b = Number(bits || 32);
  const n = (x) => x.split('.').reduce((a, o) => a * 256 + Number(o), 0);
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(base || '') || !/^\d+\.\d+\.\d+\.\d+$/.test(ip || '')) return false;
  const m = b === 0 ? 0 : (2 ** 32 - 2 ** (32 - b));
  return (Math.floor(n(base) / 2 ** (32 - b)) === Math.floor(n(ip) / 2 ** (32 - b))) && m >= 0;
};

// Lo que hay en el router, ya ordenado por puerto
function analizar(d, oltIp = '192.168.0.88') {
  const bridgeDe = new Map((d.puertosBridge || []).map((x) => [x.interface, x.bridge]));
  const callers = new Set((d.activos || []).map((x) => String(x['caller-id'] || '').toUpperCase()).filter(Boolean));
  const fisicos = (d.interfaces || []).filter((i) => i.type === 'ether' && i.disabled !== 'true');
  const puertos = fisicos.map((i) => {
    const p = i.name, br = bridgeDe.get(p) || null;
    const vlans = (d.vlans || []).filter((v) => v.interface === p || (br && v.interface === br)).map((v) => ({ nombre: v.name, id: Number(v['vlan-id']) }));
    const sobre = [p, br, ...vlans.map((v) => v.nombre)].filter(Boolean);
    const pppoe = (d.servidores || []).filter((s) => s.disabled !== 'true' && sobre.includes(s.interface)).map((s) => s.interface);
    const direcciones = (d.direcciones || []).filter((a) => a.interface === p || (br && a.interface === br)).map((a) => ({ ip: a.address, en: a.interface, comentario: a.comment || '' }));
    const equipos = (d.hosts || []).filter((h) => (h['on-interface'] || h.interface) === p && h.local !== 'true');
    return { nombre: p, cable: i.running === 'true', bridge: br, vlans, pppoe, direcciones, equipos: equipos.length,
      clientesPppoe: equipos.filter((h) => callers.has(String(h['mac-address'] || '').toUpperCase())).length,
      arp: (d.arp || []).filter((a) => a.interface === p || (br && a.interface === br)).map((a) => a.address).filter(Boolean) };
  });
  // Clientes: donde se ven las MAC de los PPPoE conectados; si no hay sesiones, donde hay servidor PPPoE con más equipos
  const porClientes = [...puertos].sort((a, b) => b.clientesPppoe - a.clientesPppoe || (b.pppoe.length > 0) - (a.pppoe.length > 0) || b.equipos - a.equipos);
  const clientes = porClientes[0] && (porClientes[0].clientesPppoe > 0 || porClientes[0].pppoe.length) ? porClientes[0].nombre : null;
  // Gestión: el que ya tiene una IP en la red de la OLT (o con comentario de OLT); si no, uno con cable fuera del bridge de clientes
  const cl = puertos.find((x) => x.nombre === clientes);
  const enRedOlt = puertos.find((x) => x.nombre !== clientes && x.direcciones.some((a) => dentro(a.ip, oltIp) || /olt|gesti/i.test(a.comentario)));
  const suelto = puertos.find((x) => x.nombre !== clientes && x.cable && !x.pppoe.length && (!x.bridge || !cl || x.bridge !== cl.bridge) && x.arp.some((a) => red24(a) === red24(oltIp)));
  const gestion = (enRedOlt || suelto || {}).nombre || null;
  // ¿Dónde contesta la OLT? por ARP en el puerto de gestión
  const g = puertos.find((x) => x.nombre === gestion);
  const oltVista = g ? (g.arp.includes(oltIp) ? oltIp : g.arp.find((a) => red24(a) === red24(oltIp)) || null) : null;
  return { puertos, sugerido: { clientes, gestion, vlan: cl && cl.vlans.find((v) => cl.pppoe.includes(v.nombre)) ? cl.vlans.find((v) => cl.pppoe.includes(v.nombre)).id : null, oltIp: oltVista || oltIp } };
}

async function leerRouter(router) {
  if (router.simulacion) return DEMO;
  const api = await mk.conectar(router);
  try {
    const q = (p) => mk.consultar(api, p).catch(() => []);
    const [interfaces, puertosBridge, vlans, servidores, direcciones, hosts, activos, arp] = await Promise.all([
      q('/interface/print'), q('/interface/bridge/port/print'), q('/interface/vlan/print'), q('/interface/pppoe-server/server/print'),
      q('/ip/address/print'), q('/interface/bridge/host/print'), q('/ppp/active/print'), q('/ip/arp/print')]);
    return { interfaces, puertosBridge, vlans, servidores, direcciones, hosts, activos, arp };
  } finally { api.close().catch(() => {}); }
}
// Router en simulación: un ejemplo parecido a una red real
const DEMO = {
  interfaces: ['ether1', 'ether2', 'ether3', 'ether4', 'ether5'].map((n, i) => ({ name: n, type: 'ether', running: i < 4 ? 'true' : 'false' })).concat([{ name: 'bridge1', type: 'bridge', running: 'true' }]),
  puertosBridge: [{ interface: 'ether2', bridge: 'bridge1' }, { interface: 'ether3', bridge: 'bridge1' }],
  vlans: [], servidores: [{ interface: 'bridge1', 'service-name': 'pppoe' }],
  direcciones: [{ address: '10.0.0.2/30', interface: 'ether1' }, { address: '192.168.0.1/24', interface: 'ether4', comment: 'Gestion OLT' }],
  hosts: [{ 'mac-address': 'AA:00:00:00:00:01', 'on-interface': 'ether2' }, { 'mac-address': 'AA:00:00:00:00:02', 'on-interface': 'ether2' }],
  activos: [{ 'caller-id': 'AA:00:00:00:00:01' }, { 'caller-id': 'AA:00:00:00:00:02' }], arp: [{ address: '192.168.0.88', interface: 'ether4' }],
};

async function detectar(routerId, oltIp) {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(Number(routerId));
  if (!r) throw new Error('Elige el router');
  return { simulacion: !!r.simulacion, ...analizar(await leerRouter(r), oltIp || '192.168.0.88') };
}

// La lista de cambios que faltan en el router (no aplica nada)
function plan(a, { gestion, clientes, vlan, oltIp = '192.168.0.88', crearPppoe = false, rango = '10.20.0.2-10.20.15.254', puerta = '10.20.0.1', perfiles = [] }) {
  const pasos = [];
  const pg = a.puertos.find((x) => x.nombre === gestion), pc = a.puertos.find((x) => x.nombre === clientes);
  if (!pg) throw new Error('Elige el puerto de gestión (donde está conectada la gestión de la OLT)');
  if (crearPppoe && !pc) throw new Error('Elige el puerto de clientes');
  // 1) IP de gestión en la red de la OLT
  if (!pg.direcciones.some((d) => dentro(d.ip, oltIp))) {
    const fin = Number(oltIp.split('.')[3]) === 1 ? 254 : 1, en = pg.bridge && pg.bridge !== (pc && pc.bridge) ? pg.bridge : pg.nombre;
    pasos.push({ texto: `Poner la IP ${red24(oltIp)}.${fin}/24 en ${en} para llegar a la OLT (${oltIp})`, cmd: '/ip/address/add', args: [`=address=${red24(oltIp)}.${fin}/24`, `=interface=${en}`, '=comment=AuraNet gestion OLT'] });
  }
  // 2) PPPoE de los clientes (solo router nuevo, o si ese puerto no tiene)
  if (crearPppoe && pc) {
    const tienePppoe = vlan ? pc.vlans.some((v) => v.id === Number(vlan) && pc.pppoe.includes(v.nombre)) : pc.pppoe.length > 0;
    if (tienePppoe) pasos.push({ texto: `El puerto ${pc.nombre} ya tiene servidor PPPoE${vlan ? ' en la VLAN ' + vlan : ''}: no se toca`, cmd: null });
    else {
      let sobre = pc.bridge;
      if (!sobre) {
        sobre = 'bridge-fibra';
        pasos.push({ texto: `Crear el bridge "bridge-fibra"`, cmd: '/interface/bridge/add', args: ['=name=bridge-fibra', '=comment=AuraNet fibra'] });
        pasos.push({ texto: `Meter ${pc.nombre} en bridge-fibra`, cmd: '/interface/bridge/port/add', args: ['=bridge=bridge-fibra', `=interface=${pc.nombre}`, '=comment=AuraNet fibra'] });
      }
      if (vlan) {
        const nv = `vlan${Number(vlan)}-fibra`;
        if (!pc.vlans.some((v) => v.id === Number(vlan))) pasos.push({ texto: `Crear la VLAN ${vlan} sobre ${sobre}`, cmd: '/interface/vlan/add', args: [`=name=${nv}`, `=vlan-id=${Number(vlan)}`, `=interface=${sobre}`, '=comment=AuraNet fibra'] });
        sobre = (pc.vlans.find((v) => v.id === Number(vlan)) || { nombre: nv }).nombre;
      }
      pasos.push({ texto: `Crear el rango de IP de los clientes ${rango}`, cmd: '/ip/pool/add', args: ['=name=AuraNet-fibra', `=ranges=${rango}`, '=comment=AuraNet fibra'] });
      pasos.push({ texto: `Crear el perfil base "AuraNet-fibra" (puerta de enlace ${puerta})`, cmd: '/ppp/profile/add', args: ['=name=AuraNet-fibra', `=local-address=${puerta}`, '=remote-address=AuraNet-fibra', '=dns-server=8.8.8.8,1.1.1.1', '=comment=AuraNet fibra'] });
      for (const p of perfiles) pasos.push({ texto: `Darle a tu perfil de plan "${p}" la misma puerta y rango`, cmd: 'perfil', args: [p, puerta] });
      pasos.push({ texto: `Crear el servidor PPPoE en ${sobre}`, cmd: '/interface/pppoe-server/server/add', args: [`=interface=${sobre}`, '=service-name=fibra', '=default-profile=AuraNet-fibra', '=one-session-per-host=yes', '=authentication=pap,chap,mschap1,mschap2', '=disabled=no'] });
    }
  }
  return pasos;
}

async function aplicar(routerId, pasos, usuario) {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(Number(routerId));
  if (!r) throw new Error('Elige el router');
  const hechos = [];
  if (r.simulacion) return { simulado: true, hechos: pasos.filter((p) => p.cmd).map((p) => 'Simulación: ' + p.texto) };
  const api = await mk.conectar(r);
  try {
    for (const p of pasos) {
      if (!p.cmd) continue;
      try {
        if (p.cmd === 'perfil') { // perfiles de plan sin dirección: se les pone la misma puerta y rango
          const [nombre, puerta] = p.args; const ex = (await mk.consultar(api, '/ppp/profile/print', [`?name=${nombre}`]))[0];
          if (ex && !ex['local-address']) await api.write('/ppp/profile/set', [`=.id=${ex['.id']}`, `=local-address=${puerta}`, '=remote-address=AuraNet-fibra']);
        } else await api.write(p.cmd, p.args);
        hechos.push('✓ ' + p.texto);
      } catch (e) { hechos.push('✗ ' + p.texto + ': ' + (e.message || e)); throw Object.assign(new Error(`Se paró en: ${p.texto} (${e.message || e})`), { hechos }); }
    }
  } finally { api.close().catch(() => {}); }
  registrar('Router preparado para OLT', { usuario_id: usuario, detalle: `${r.nombre}: ${hechos.join(' · ')}`.slice(0, 900) });
  return { simulado: false, hechos };
}

async function probar(routerId, ip) {
  const r = db.prepare('SELECT * FROM routers WHERE id = ?').get(Number(routerId));
  if (!r) throw new Error('Elige el router');
  if (r.simulacion) return { ok: true, simulado: true, ms: 1 };
  const api = await mk.conectar(r);
  try { const p = await mk.pingDesde(api, ip, 3); return { ok: p.recibidos > 0, ms: p.ms }; }
  finally { api.close().catch(() => {}); }
}

// Deja la OLT guardada y leyendo: prueba SNMP solo; si no responde, pide la web
async function guardar({ router_id, ip, nombre, usuario_web, clave_web, central_id, lat, lng }, usuario) {
  const olt = require('./olt');
  if (!nombre) throw new Error('Ponle un nombre a la OLT');
  let o = db.prepare('SELECT * FROM olts WHERE ip = ? AND router_id = ?').get(ip, Number(router_id));
  if (!o) {
    const id = Number(db.prepare("INSERT INTO olts (nombre, ip, comunidad, puerto_snmp, router_id, acceso, lectura, lat, lng) VALUES (?, ?, '', 161, ?, 'nat', 'snmp', ?, ?)")
      .run(String(nombre).slice(0, 80), ip, Number(router_id), lat ?? null, lng ?? null).lastInsertRowid);
    o = db.prepare('SELECT * FROM olts WHERE id = ?').get(id);
    registrar('OLT agregada (asistente)', { usuario_id: usuario, detalle: `${nombre} (${ip})` });
  }
  const intentar = async () => { await olt.prepararAcceso(o.id); return olt.leerOlt(o.id); };
  let modo = 'snmp', res = null, error = null;
  if (!usuario_web) { try { res = await intentar(); } catch (e) { error = e.message; } }
  if (!res) {
    if (!usuario_web || !clave_web) return { necesitaWeb: true, olt_id: o.id, error };
    await olt.quitarAcceso(o).catch(() => {});
    db.prepare("UPDATE olts SET lectura = 'web', usuario_web = ?, clave_web = ?, puerto_web = 80 WHERE id = ?").run(usuario_web, clave_web, o.id);
    modo = 'web';
    try { res = await intentar(); } catch (e) { return { error: 'No se pudo leer la OLT por la web: ' + e.message, olt_id: o.id, necesitaWeb: true }; }
  }
  if (central_id) ponerEnCentral(Number(central_id), o.id);
  const sug = sugeridas(o.id);
  return { ok: true, olt_id: o.id, modo, onus: db.prepare('SELECT COUNT(*) n FROM onus WHERE olt_id = ?').get(o.id).n, sugeridas: sug.length };
}

function ponerEnCentral(centralId, oltId) {
  const fib = require('./fibra');
  const e = db.prepare("SELECT * FROM fibra_elementos WHERE id = ? AND tipo = 'olt'").get(centralId);
  if (!e) return;
  let d = {}; try { d = JSON.parse(e.datos || '{}'); } catch { /* vacío */ }
  const l = fib.oltsDe(e).map((x) => ({ ...x }));
  if (l.some((x) => x.olt_id === oltId)) return;
  const pons = (db.prepare('SELECT MAX(pon) n FROM onus WHERE olt_id = ?').get(oltId) || {}).n || 4;
  const libre = l.find((x) => !x.olt_id);
  if (libre) libre.olt_id = oltId; else l.push({ slot: l.length ? Math.max(...l.map((x) => x.slot)) + 1 : 0, olt_id: oltId, puertos: Math.max(4, pons), potencia: 5, potencias: [] });
  d.olts = l; delete d.olt_id;
  db.prepare('UPDATE fibra_elementos SET datos = ? WHERE id = ?').run(JSON.stringify(d), centralId);
}

const sugeridas = (oltId) => db.prepare('SELECT * FROM onus WHERE olt_id = ? AND cliente_id IS NULL').all(Number(oltId))
  .map((u) => ({ u, s: require('./olt').sugerirCliente(u) })).filter((x) => x.s);
function enlazarSugeridas(oltId, usuario) {
  let n = 0;
  for (const { u, s } of sugeridas(oltId)) {
    if (db.prepare('SELECT 1 FROM onus WHERE cliente_id = ? AND id != ?').get(s.id, u.id)) continue; // ese cliente ya tiene su ONU
    db.prepare('UPDATE onus SET cliente_id = ? WHERE id = ?').run(s.id, u.id); n++;
  }
  if (n) registrar('ONU enlazadas con su cliente (sugeridas)', { usuario_id: usuario, detalle: `${n} ONU` });
  return n;
}

module.exports = { analizar, detectar, plan, aplicar, probar, guardar, ponerEnCentral, sugeridas, enlazarSugeridas, dentro };
