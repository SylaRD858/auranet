// Conexión con MikroTik por la API de RouterOS (puerto 8728, o 8729 con SSL).
// Si el router está en "modo simulación", no se conecta: solo registra lo que haría.
const { RouterOSAPI } = require('node-routeros');

async function conectar(router) {
  const api = new RouterOSAPI({
    host: router.host,
    port: router.puerto || 8728,
    user: router.usuario,
    password: router.password,
    timeout: 10,
  });
  await api.connect();
  return api;
}

// Algunas versiones de RouterOS responden "!empty" cuando no hay resultados.
async function consultar(api, cmd, params = []) {
  try {
    return await api.write(cmd, params);
  } catch (e) {
    if (String(e && (e.message || e.errno)).includes('empty')) return [];
    throw e;
  }
}

async function conRouter(router, pasosSimulados, fn) {
  if (!router) throw new Error('El cliente no tiene router asignado');
  if (router.simulacion) return { simulado: true, pasos: pasosSimulados };
  const api = await conectar(router);
  try {
    const pasos = await fn(api);
    return { simulado: false, pasos };
  } finally {
    api.close().catch(() => {});
  }
}

async function buscarSecret(api, usuario) {
  const r = await consultar(api, '/ppp/secret/print', [`?name=${usuario}`]);
  return r[0];
}

async function sacarSesion(api, usuario, pasos) {
  const act = await consultar(api, '/ppp/active/print', [`?name=${usuario}`]);
  for (const a of act) {
    await api.write('/ppp/active/remove', [`=.id=${a['.id']}`]);
    pasos.push(`Sesión PPPoE de ${usuario} reiniciada`);
  }
  return act[0] && act[0].address;
}

async function probar(router) {
  return conRouter(router, ['Simulación: conexión correcta'], async (api) => {
    const id = await consultar(api, '/system/identity/print');
    const res = await consultar(api, '/system/resource/print');
    return [`Conectado a ${id[0] && id[0].name}`, `RouterOS ${res[0] && res[0].version}`];
  });
}

// Cola simple o PPPoE: lo decide la conexión del cliente (si no tiene, el plan o si tiene usuario PPPoE).
function esColaC(cliente, plan) {
  if (cliente && cliente.conexion) return cliente.conexion === 'cola';
  return (plan && plan.tipo === 'cola_simple') || !(cliente && cliente.pppoe_usuario);
}
// Amarre de MAC que aplica al cliente: el suyo o el del router.
// El amarre puede ser varios a la vez (como en WispHub): "binding,arp,dhcp", o "ninguno".
const AMARRES = { binding: 'IP Binding', arp: 'ARP fijo', dhcp: 'Reserva DHCP' };
function amarreLimpio(v) {
  const l = (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim()).filter((x) => AMARRES[x]);
  return l.length ? Object.keys(AMARRES).filter((k) => l.includes(k)).join(',') : 'ninguno';
}
const amarreTexto = (a) => (a && a !== 'ninguno' ? a.split(',').map((k) => AMARRES[k] || k).join(' + ') : 'sin amarre');
// El amarre lo manda el router (se configura al agregarlo). En PPPoE no se amarra: la IP la da el perfil del usuario.
function amarreDe(router, cliente) {
  if (!cliente.mac || !esColaC(cliente, null)) return 'ninguno';
  return (router && router.amarre) || 'ninguno';
}
// Cola simple: ARP estático o reserva DHCP con la MAC del cliente (se marcan "AuraNet <código>").
async function amarreEn(api, router, cliente) {
  const tipos = amarreDe(router, cliente).split(','), com = `AuraNet ${cliente.codigo}`, pasos = [];
  for (const r of await consultar(api, '/ip/arp/print')) if (r.comment === com) await api.write('/ip/arp/remove', [`=.id=${r['.id']}`]);
  for (const r of await consultar(api, '/ip/dhcp-server/lease/print')) if (r.comment === com) await api.write('/ip/dhcp-server/lease/remove', [`=.id=${r['.id']}`]);
  let bindings = [];
  try { bindings = await consultar(api, '/ip/hotspot/ip-binding/print'); } catch { /* sin hotspot */ }
  for (const r of bindings) if (r.comment === com) await api.write('/ip/hotspot/ip-binding/remove', [`=.id=${r['.id']}`]);
  if (tipos.includes('ninguno') || !cliente.ip) return pasos;
  const mac = cliente.mac.toUpperCase();
  if (tipos.includes('binding')) {
    // IP Binding del hotspot: la MAC queda pegada a su IP y "bypassed" hace que navegue sin la página de login del hotspot.
    for (const r of bindings) if (r.comment !== com && (String(r['mac-address'] || '').toUpperCase() === mac || r.address === cliente.ip)) await api.write('/ip/hotspot/ip-binding/remove', [`=.id=${r['.id']}`]);
    await api.write('/ip/hotspot/ip-binding/add', [`=mac-address=${mac}`, `=address=${cliente.ip}`, `=to-address=${cliente.ip}`, '=type=bypassed', `=comment=${com}`]);
    pasos.push(`IP Binding ${cliente.ip} → ${mac}`);
  }
  if (tipos.includes('arp')) {
    // La interfaz es la que tiene la red de la IP del cliente.
    const ipNum = (x) => x.split('.').reduce((a, b) => a * 256 + Number(b), 0);
    let interfaz = null;
    for (const a of await consultar(api, '/ip/address/print')) {
      const [red, bits] = String(a.address || '').split('/'); const m = 2 ** 32 - 2 ** (32 - Number(bits));
      if (bits && Math.floor(ipNum(red) / 2 ** (32 - bits)) === Math.floor(ipNum(cliente.ip) / 2 ** (32 - bits)) && m) { interfaz = a.interface; break; }
    }
    if (!interfaz) throw new Error(`No encontré en ${router.nombre} la interfaz de la red ${cliente.ip} para el ARP`);
    for (const r of await consultar(api, '/ip/arp/print', [`?address=${cliente.ip}`])) if (r.dynamic !== 'true') await api.write('/ip/arp/remove', [`=.id=${r['.id']}`]);
    await api.write('/ip/arp/add', [`=address=${cliente.ip}`, `=mac-address=${mac}`, `=interface=${interfaz}`, `=comment=${com}`]);
    pasos.push(`ARP fijo ${cliente.ip} → ${mac} en ${interfaz}`);
  }
  if (tipos.includes('dhcp')) {
    for (const r of await consultar(api, '/ip/dhcp-server/lease/print', [`?address=${cliente.ip}`])) if (r.comment !== com) await api.write('/ip/dhcp-server/lease/remove', [`=.id=${r['.id']}`]);
    await api.write('/ip/dhcp-server/lease/add', [`=address=${cliente.ip}`, `=mac-address=${mac}`, `=comment=${com}`]);
    pasos.push(`Reserva DHCP ${cliente.ip} → ${mac}`);
  }
  return pasos;
}
async function sincronizarCola(router, cliente, plan) {
  return conRouter(router, [`Simulación: cola de ${cliente.codigo} → ${plan.bajada}/${plan.subida}${amarreDe(router, cliente) !== 'ninguno' ? ' + amarre ' + amarreDe(router, cliente) + ' ' + cliente.mac : ''}`],
    async (api) => [...(await colaEn(api, cliente, plan)), ...(await amarreEn(api, router, cliente))]);
}

// Crea o actualiza el usuario PPPoE del cliente con el perfil de su plan.
async function sincronizarSecret(router, cliente, plan) {
  const perfil = plan ? plan.perfil_pppoe : 'default';
  return conRouter(router, [`Simulación: secret ${cliente.pppoe_usuario} con perfil ${perfil}`], async (api) => {
    const pasos = [];
    const s = await buscarSecret(api, cliente.pppoe_usuario);
    // Si en AuraNet no tiene clave, no se toca la que ya tiene en el MikroTik (antes se le borraba y el cliente no podía entrar).
    const datos = [`=service=pppoe`,
      `=comment=${cliente.codigo} ${cliente.nombre}`,
    ];
    // Si está suspendido por perfil, no le devolvemos el perfil del plan al editar.
    if (!(cliente.estado === 'suspendido' && router.metodo_corte === 'perfil')) datos.push(`=profile=${perfil}`);
    if (cliente.ip) datos.push(`=remote-address=${cliente.ip}`);
    // Amarre de MAC en PPPoE: solo entra desde ese equipo (caller-id).
    datos.push(`=caller-id=${amarreDe(router, cliente) !== 'ninguno' ? cliente.mac.toUpperCase() : ''}`);
    if (cliente.pppoe_password) datos.push(`=password=${cliente.pppoe_password}`);
    else if (!s) throw new Error('El cliente no tiene clave PPPoE: ponle una antes de crearlo en el MikroTik');
    if (s) {
      await api.write('/ppp/secret/set', [`=.id=${s['.id']}`, ...datos]);
      pasos.push(`Secret ${cliente.pppoe_usuario} actualizado`);
    } else {
      await api.write('/ppp/secret/add', [`=name=${cliente.pppoe_usuario}`, ...datos]);
      pasos.push(`Secret ${cliente.pppoe_usuario} creado`);
    }
    return pasos;
  });
}

async function suspender(router, cliente, plan) {
  const esCola = esColaC(cliente, plan);
  const sim = [`Simulación: cortar ${cliente.pppoe_usuario || cliente.ip} (método: ${esCola ? 'address_list' : router && router.metodo_corte})`];
  return conRouter(router, sim, async (api) => {
    const pasos = [];
    const s = esCola ? null : await buscarSecret(api, cliente.pppoe_usuario);
    if (!esCola && !s) throw new Error(`No existe el usuario PPPoE "${cliente.pppoe_usuario}" en ${router.nombre}`);

    if (!esCola && router.metodo_corte === 'deshabilitar') {
      await api.write('/ppp/secret/set', [`=.id=${s['.id']}`, '=disabled=yes']);
      pasos.push('Usuario PPPoE deshabilitado');
      await sacarSesion(api, cliente.pppoe_usuario, pasos);
    } else if (!esCola && router.metodo_corte === 'perfil') {
      await api.write('/ppp/secret/set', [`=.id=${s['.id']}`, `=profile=${router.perfil_corte}`]);
      pasos.push(`Perfil cambiado a ${router.perfil_corte}`);
      await sacarSesion(api, cliente.pppoe_usuario, pasos);
    } else {
      // address_list: el cliente sigue conectado, pero el firewall lo bloquea / redirige al aviso.
      let ip = cliente.ip;
      if (!ip && cliente.pppoe_usuario) {
        const act = await consultar(api, '/ppp/active/print', [`?name=${cliente.pppoe_usuario}`]);
        ip = act[0] && act[0].address;
      }
      if (!ip) throw new Error('El cliente no tiene IP fija y no está conectado ahora; no se puede poner en la lista');
      const ya = await consultar(api, '/ip/firewall/address-list/print', [`?list=${router.lista_corte}`, `?address=${ip}`]);
      if (!ya.length) {
        await api.write('/ip/firewall/address-list/add', [`=list=${router.lista_corte}`, `=address=${ip}`, `=comment=${cliente.codigo}`]);
      }
      pasos.push(`IP ${ip} agregada a la lista "${router.lista_corte}"`);
    }
    return pasos;
  });
}

// Activar revisa las tres formas de corte, así también reconecta clientes que cortó WispHub.
async function activar(router, cliente, plan) {
  const esCola = esColaC(cliente, plan);
  const sim = [`Simulación: activar ${cliente.pppoe_usuario || cliente.ip}`];
  return conRouter(router, sim, async (api) => {
    const pasos = [];
    const s = esCola ? null : await buscarSecret(api, cliente.pppoe_usuario);
    if (!esCola && !s) throw new Error(`No existe el usuario PPPoE "${cliente.pppoe_usuario}" en ${router.nombre}`);
    let reiniciar = false;
    if (esCola && plan) { pasos.push(...(await colaEn(api, cliente, plan))); }

    if (s && s.disabled === 'true') {
      await api.write('/ppp/secret/set', [`=.id=${s['.id']}`, '=disabled=no']);
      pasos.push('Usuario PPPoE habilitado');
      reiniciar = true;
    }
    if (s && plan && s.profile !== plan.perfil_pppoe) {
      await api.write('/ppp/secret/set', [`=.id=${s['.id']}`, `=profile=${plan.perfil_pppoe}`]);
      pasos.push(`Perfil devuelto a ${plan.perfil_pppoe}`);
      reiniciar = true;
    }

    // Quitar de cualquier lista de corte (la nuestra y las típicas de WispHub).
    const act = cliente.pppoe_usuario ? await consultar(api, '/ppp/active/print', [`?name=${cliente.pppoe_usuario}`]) : [];
    const ips = new Set([cliente.ip, act[0] && act[0].address].filter(Boolean));
    const listas = await consultar(api, '/ip/firewall/address-list/print');
    for (const e of listas) {
      const esCorte = e.list === router.lista_corte || /moros|cort|suspend/i.test(e.list);
      if (esCorte && (ips.has(e.address) || e.comment === cliente.codigo)) {
        await api.write('/ip/firewall/address-list/remove', [`=.id=${e['.id']}`]);
        pasos.push(`IP ${e.address} quitada de la lista "${e.list}"`);
      }
    }
    if (reiniciar && cliente.pppoe_usuario) await sacarSesion(api, cliente.pppoe_usuario, pasos);
    if (!pasos.length) pasos.push('No tenía ningún corte en el router');
    return pasos;
  });
}

// Estado real del cliente en el router (para la ficha del cliente).
async function estadoEnRouter(router, cliente) {
  if (!router || router.simulacion) return null;
  const api = await conectar(router);
  try {
    if (esColaC(cliente, null)) {
      // Cola simple: la cola, si está en la lista de corte y el amarre de MAC.
      if (!cliente.ip) return { cola: true, existe: false, motivo: 'El cliente no tiene IP' };
      const q = (await consultar(api, '/queue/simple/print')).find((x) => x.comment === `AuraNet ${cliente.codigo}` || String(x.target || '').split(',')[0] === `${cliente.ip}/32`);
      const lista = router.lista_corte ? await consultar(api, '/ip/firewall/address-list/print', [`?address=${cliente.ip}`, `?list=${router.lista_corte}`]) : [];
      const arp = (await consultar(api, '/ip/arp/print', [`?address=${cliente.ip}`]))[0];
      const [up, down] = String((q && q.rate) || '0/0').split('/').map(Number);
      const arpFijo = !!(arp && arp.dynamic !== 'true');
      // Con ARP fijo la entrada está siempre, aunque el equipo esté apagado: no prueba nada.
      // Ahí solo vale el tráfico o un ping desde el router.
      let conectado = up + down > 0 || (!arpFijo && !!(arp && arp['mac-address'] && arp.complete !== 'false'));
      if (!conectado && arpFijo) { try { conectado = (await pingDesde(api, cliente.ip, 2)).recibidos > 0; } catch { /* sin ping: queda desconectado */ } }
      return {
        cola: true, existe: !!q, nombre: q && q.name, maxLimit: q && q['max-limit'], deshabilitado: q && q.disabled === 'true',
        cortado: lista.length > 0, arpMac: arp && arp['mac-address'], arpFijo,
        conectado, bajada: down, subida: up,
      };
    }
    const s = await buscarSecret(api, cliente.pppoe_usuario);
    const act = await consultar(api, '/ppp/active/print', [`?name=${cliente.pppoe_usuario}`]);
    return {
      existe: !!s,
      deshabilitado: s && s.disabled === 'true',
      perfil: s && s.profile,
      conectado: !!act.length,
      ip: act[0] && act[0].address,
      uptime: act[0] && act[0].uptime,
    };
  } finally {
    api.close().catch(() => {});
  }
}

// Lectura para estadísticas: interfaces con contadores, sesiones PPPoE activas y recursos.
async function leerTodo(router, { ping = [] } = {}) {
  const api = await conectar(router);
  try {
    let interfaces = await consultar(api, '/interface/print');
    if (interfaces.length && interfaces[0]['rx-byte'] === undefined) interfaces = await consultar(api, '/interface/print', ['=stats=']);
    const activos = await consultar(api, '/ppp/active/print');
    const recursos = (await consultar(api, '/system/resource/print'))[0];
    let colas = [];
    try { colas = await consultar(api, '/queue/simple/print'); } catch { /* sin colas */ }
    let arp = [];
    try { arp = await consultar(api, '/ip/arp/print'); } catch { /* sin ARP */ }
    // Antes de dar a alguien por desconectado: un ping desde el router (2 intentos, pocos clientes por lectura)
    const pings = {};
    for (const ip of ping.slice(0, 8)) { try { const r = await pingDesde(api, ip, 2); pings[ip] = r.recibidos > 0; } catch { pings[ip] = null; } }
    return { interfaces, activos, recursos, colas, arp, pings };
  } finally {
    api.close().catch(() => {});
  }
}

// Velocidad en este momento de una interfaz (para un cliente: "<pppoe-usuario>").
async function velocidadAhora(router, interfaz) {
  const api = await conectar(router);
  try {
    const r = await consultar(api, '/interface/monitor-traffic', [`=interface=${interfaz}`, '=once=']);
    const x = r[0] || {};
    return { rx: Number(x['rx-bits-per-second'] || 0), tx: Number(x['tx-bits-per-second'] || 0) };
  } finally {
    api.close().catch(() => {});
  }
}

// Estado en vivo del router: recursos, interfaces físicas con su velocidad ahora y clientes conectados.
async function vivoRouter(router) {
  const api = await conectar(router);
  try {
    const rec = (await consultar(api, '/system/resource/print'))[0] || {};
    let salud = {};
    try { for (const h of await consultar(api, '/system/health/print')) { if (h.name) salud[h.name] = h.value; else Object.assign(salud, h); } } catch { /* no todos tienen */ }
    const ifs = (await consultar(api, '/interface/print')).filter((i) => !/^(pppoe-in|ovpn-in|l2tp-in|pptp-in|sstp-in)$/.test(i.type || '') && i.disabled !== 'true');
    const nombres = ifs.map((i) => i.name);
    const trafico = nombres.length ? await consultar(api, '/interface/monitor-traffic', [`=interface=${nombres.join(',')}`, '=once=']) : [];
    const porNombre = new Map(trafico.map((t) => [t.name, t]));
    const activos = await consultar(api, '/ppp/active/print');
    let colas = 0;
    try { colas = (await consultar(api, '/queue/simple/print')).filter((q) => q.disabled !== 'true').length; } catch { /* nada */ }
    const tot = Number(rec['total-memory'] || 0), libre = Number(rec['free-memory'] || 0);
    return {
      cpu: Number(rec['cpu-load'] || 0), mem: tot ? Math.round(((tot - libre) / tot) * 100) : null, memTotal: tot,
      uptime: rec.uptime || '', version: rec.version || '', modelo: rec['board-name'] || '', arquitectura: rec['architecture-name'] || '',
      temperatura: Number(salud.temperature || salud['cpu-temperature'] || 0) || null, voltaje: Number(salud.voltage || 0) || null,
      pppoe: activos.length, colas,
      interfaces: ifs.map((i) => { const t = porNombre.get(i.name) || {}; return { nombre: i.name, tipo: i.type, activa: i.running === 'true', comentario: i.comment || '',
        rx: Number(t['rx-bits-per-second'] || 0), tx: Number(t['tx-bits-per-second'] || 0) }; }),
    };
  } finally {
    api.close().catch(() => {});
  }
}

// Velocidad en este momento de la cola simple de una IP (upload/download desde el cliente).
async function velocidadCola(router, cliente) {
  const api = await conectar(router);
  try {
    const q = (await consultar(api, '/queue/simple/print')).find((x) => x.comment === `AuraNet ${cliente.codigo}` || String(x.target || '').split(',')[0] === `${cliente.ip}/32`);
    if (!q) throw new Error('No existe la cola del cliente en el router');
    const [up, down] = String(q.rate || '0/0').split('/').map(Number);
    return { rx: up || 0, tx: down || 0 };
  } finally {
    api.close().catch(() => {});
  }
}

// "3w2d5h10m4s" -> segundos (RouterOS); "never" -> null
function segundos(t) {
  if (!t || t === 'never') return null;
  const u = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 };
  let n = 0, ok = false;
  for (const [, v, k] of String(t).matchAll(/(\d+)([wdhms])/g)) { n += Number(v) * u[k]; ok = true; }
  if (!ok && /^\d+:\d+:\d+$/.test(t)) { const [h, m, x] = t.split(':').map(Number); return h * 3600 + m * 60 + x; }
  return ok ? n : null;
}
// Equipos que el router conoce (DHCP + ARP), para elegir el del cliente nuevo.
// amarrado: ya tiene reserva DHCP fija, ARP fijo o IP Binding (de AuraNet o puesto a mano).
async function equiposEnRouter(router) {
  const api = await conectar(router);
  try {
    const [leases, arps, propias] = await Promise.all([
      consultar(api, '/ip/dhcp-server/lease/print').catch(() => []),
      consultar(api, '/ip/arp/print').catch(() => []),
      consultar(api, '/ip/address/print').catch(() => []),
    ]);
    let bindings = [];
    try { bindings = await consultar(api, '/ip/hotspot/ip-binding/print'); } catch { /* sin hotspot */ }
    const mias = new Set(propias.map((a) => String(a.address || '').split('/')[0]));
    // Lado WAN (por donde entra internet): interfaz de la ruta por defecto y de los clientes DHCP del router.
    const [rutas, dhcpCli] = await Promise.all([
      consultar(api, '/ip/route/print').catch(() => []),
      consultar(api, '/ip/dhcp-client/print').catch(() => []),
    ]);
    const aNum = (ip) => String(ip).split('.').reduce((a, x) => a * 256 + Number(x), 0) >>> 0;
    const red = (cidr) => { const [ip, b] = String(cidr).split('/'); const bits = Number(b); if (!ip || !(bits >= 0)) return null; const m = bits ? (0xffffffff << (32 - bits)) >>> 0 : 0; return { base: (aNum(ip) & m) >>> 0, m }; };
    const enRed = (ip, n) => n && ((aNum(ip) & n.m) >>> 0) === n.base;
    const pasarelas = new Set(), wanIf = new Set(dhcpCli.filter((d) => d.disabled !== 'true').map((d) => d.interface).filter(Boolean));
    for (const r of rutas) {
      if (r['dst-address'] !== '0.0.0.0/0' || r.disabled === 'true') continue;
      for (const g of String(r.gateway || '').split(',')) if (/^\d+\.\d+\.\d+\.\d+$/.test(g.trim())) pasarelas.add(g.trim()); else if (g.trim()) wanIf.add(g.trim());
      const inm = String(r['immediate-gw'] || '');
      if (inm.includes('%')) wanIf.add(inm.split('%')[1]);
    }
    const wanRedes = propias.filter((a) => wanIf.has(a.interface) || [...pasarelas].some((g) => enRed(g, red(a.address)))).map((a) => red(a.address)).filter(Boolean);
    for (const a of propias) if ([...pasarelas].some((g) => enRed(g, red(a.address)))) wanIf.add(a.interface);
    const esWan = (ip, intf) => pasarelas.has(ip) || (intf && wanIf.has(intf)) || wanRedes.some((n) => enRed(ip, n));
    const porMac = new Map();
    const de = (mac) => { const k = String(mac || '').toUpperCase(); if (!porMac.has(k)) porMac.set(k, { mac: k, amarres: [] }); return porMac.get(k); };
    // Conectado de verdad: préstamo DHCP activo ("bound") o entrada ARP dinámica completa.
    // Las ARP fijas y los préstamos fijos se quedan en el router aunque el equipo lleve meses apagado.
    for (const l of leases) {
      if (!l['mac-address'] || !l.address) continue;
      const e = de(l['mac-address']);
      e.ip = e.ip || l.address; e.nombre = e.nombre || l['host-name'] || l.comment || '';
      if (l.comment && !e.comentario) e.comentario = l.comment;
      if (l['host-name'] && !e.host) e.host = l['host-name'];
      e.interfaz = e.interfaz || l.server;
      if (l.status === 'bound') e.activo = true;
      const v = segundos(l['last-seen']);
      if (v != null && (e.vistoHace == null || v < e.vistoHace)) e.vistoHace = v;
      if (l.dynamic !== 'true') e.amarres.push('DHCP');
      e.lease = { estado: l.status || '', fijo: l.dynamic !== 'true', expira: l['expires-after'] || '', servidor: l.server || '', bloqueado: l['block-access'] === 'true', desactivado: l.disabled === 'true' };
    }
    for (const a of arps) {
      if (!a['mac-address'] || !a.address || mias.has(a.address)) continue;
      const e = de(a['mac-address']);
      e.ip = e.ip || a.address; e.interfaz = e.interfaz || a.interface;
      if (a.comment && !e.comentario) e.comentario = a.comment;
      const dinamica = a.dynamic === 'true';
      if (dinamica && a.complete !== 'false' && a.invalid !== 'true' && !/failed|incomplete/.test(a.status || '')) { e.activo = true; e.vistoHace = 0; }
      if (!dinamica) e.amarres.push('ARP');
    }
    for (const b of bindings) if (b['mac-address'] && porMac.has(String(b['mac-address']).toUpperCase())) de(b['mac-address']).amarres.push('Binding');
    const lista = [...porMac.values()].filter((e) => e.ip && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(e.mac) && !esWan(e.ip, e.interfaz));
    // Equipos con IP fija (ARP fija / préstamo reservado sin renovar): el router no crea ARP dinámica para ellos,
    // así que se mira el tráfico de su cola simple y, si no hay, se les hace ping desde el router.
    const dudosos = lista.filter((e) => !e.activo);
    if (dudosos.length) {
      const colas = await consultar(api, '/queue/simple/print').catch(() => []);
      const ipDe = (x) => String(x || '').split('/')[0];
      const rate = new Map();
      for (const q of colas) {
        const r = String(q.rate || '0/0').split('/').map(Number);
        for (const t of String(q.target || '').split(',')) rate.set(ipDe(t), (r[0] || 0) + (r[1] || 0));
      }
      const sinTrafico = [];
      for (const e of dudosos) {
        if ((rate.get(e.ip) || 0) > 2000) { e.activo = true; e.vistoHace = 0; e.por = 'tráfico'; } else sinTrafico.push(e);
      }
      // Ping (1 paquete) en tandas de 10, como mucho 80 equipos.
      const ping = async (e) => {
        try {
          const r = await Promise.race([api.write('/ping', [`=address=${e.ip}`, '=count=1', '=interval=1']), new Promise((_, no) => setTimeout(() => no(new Error('t')), 2500))]);
          if ((r || []).some((x) => Number(x.received) > 0 || (x.time && !x.status))) { e.activo = true; e.vistoHace = 0; e.por = 'ping'; }
        } catch { /* sin respuesta */ }
      };
      const cola = sinTrafico.slice(0, 80);
      for (let i = 0; i < cola.length; i += 10) await Promise.all(cola.slice(i, i + 10).map(ping));
      for (const e of sinTrafico) if (!e.activo) e.sinRespuesta = cola.includes(e);
    }
    return lista;
  } finally {
    api.close().catch(() => {});
  }
}

// Borrar del router equipos que ya no existen, sin dejar rastro: préstamo DHCP, ARP (fija y dinámica), IP Binding,
// cola simple y entradas de address-list con su IP. Con probar=true solo dice lo que borraría.
async function borrarEquipos(router, equipos, probar) {
  const lista = equipos.map((e) => ({ mac: String(e.mac || '').toUpperCase(), ip: String(e.ip || '').trim() })).filter((e) => e.mac || e.ip);
  const pasosSim = lista.map((e) => `Simulación: borrar ${e.mac} (${e.ip})`);
  if (router.simulacion) return { simulado: true, porEquipo: lista.map((e) => ({ ...e, cosas: [] })), pasos: pasosSim };
  const api = await conectar(router);
  try {
    const leer = (ruta) => consultar(api, `${ruta}/print`).catch(() => null);
    const [leases, arps, binds, colas, listas] = await Promise.all(['/ip/dhcp-server/lease', '/ip/arp', '/ip/hotspot/ip-binding', '/queue/simple', '/ip/firewall/address-list'].map(leer));
    const ipDe = (x) => String(x || '').split('/')[0];
    const porEquipo = [];
    for (const e of lista) {
      const es = (x) => (e.mac && String(x['mac-address'] || '').toUpperCase() === e.mac) || (e.ip && ipDe(x.address) === e.ip);
      const cosas = [];
      for (const x of leases || []) if (es(x)) cosas.push({ ruta: '/ip/dhcp-server/lease', id: x['.id'], txt: `Préstamo DHCP ${x.address || ''}${x.dynamic === 'true' ? '' : ' (reservado)'}` });
      for (const x of arps || []) if (es(x)) cosas.push({ ruta: '/ip/arp', id: x['.id'], txt: `ARP ${x.address || ''}${x.dynamic === 'true' ? ' (dinámica)' : ' (fija)'}` });
      for (const x of binds || []) if (es(x)) cosas.push({ ruta: '/ip/hotspot/ip-binding', id: x['.id'], txt: `IP Binding ${x.address || x['mac-address'] || ''}` });
      if (e.ip) for (const q of colas || []) if (String(q.target || '').split(',').some((t) => ipDe(t) === e.ip)) cosas.push({ ruta: '/queue/simple', id: q['.id'], txt: `Cola simple "${q.name}"` });
      if (e.ip) for (const l of listas || []) if (ipDe(l.address) === e.ip && l.dynamic !== 'true') cosas.push({ ruta: '/ip/firewall/address-list', id: l['.id'], txt: `Lista "${l.list}" (${l.address})` });
      porEquipo.push({ ...e, cosas });
    }
    if (!probar) {
      const hechos = new Set();
      for (const e of porEquipo) for (const c of e.cosas) {
        if (hechos.has(c.ruta + c.id)) continue;
        hechos.add(c.ruta + c.id);
        try { await api.write(`${c.ruta}/remove`, [`=.id=${c.id}`]); c.ok = true; } catch (err) { c.error = err.message || 'no se pudo'; }
      }
    }
    return { simulado: false, porEquipo: porEquipo.map((e) => ({ mac: e.mac, ip: e.ip, cosas: e.cosas.map((c) => ({ txt: c.txt, ok: c.ok, error: c.error })) })) };
  } finally {
    api.close().catch(() => {});
  }
}

// Colas simples a mano (las de clientes de AuraNet se manejan desde el cliente).
const limiteOk = (v) => /^\d+(\.\d+)?[kKmMgG]?$/.test(String(v || '').trim());
async function colaGuardar(router, id, d) {
  const nombre = String(d.nombre || '').trim().slice(0, 60), ip = String(d.ip || '').trim();
  if (!nombre) throw new Error('Ponle nombre a la cola');
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error('IP inválida');
  if (!limiteOk(d.subida) || !limiteOk(d.bajada)) throw new Error('Velocidad inválida: usa por ejemplo 8M o 512k');
  const datos = [`=name=${nombre}`, `=target=${ip}/32`, `=max-limit=${String(d.subida).trim()}/${String(d.bajada).trim()}`, `=comment=${String(d.comentario || '').trim().slice(0, 100)}`];
  return conRouter(router, [`Simulación: ${id ? 'editar' : 'crear'} cola ${nombre} (${ip})`], async (api) => {
    const todas = await consultar(api, '/queue/simple/print');
    if (todas.some((q) => q['.id'] !== id && q.name === nombre)) throw new Error(`Ya hay una cola llamada "${nombre}"`);
    if (todas.some((q) => q['.id'] !== id && String(q.target || '').split(',').some((t) => t.split('/')[0] === ip))) throw new Error(`Ya hay otra cola para la IP ${ip}`);
    if (id) { if (!todas.some((q) => q['.id'] === id)) throw new Error('Esa cola ya no existe en el router'); await api.write('/queue/simple/set', [`=.id=${id}`, ...datos]); return [`Cola ${nombre} guardada`]; }
    await api.write('/queue/simple/add', datos); return [`Cola ${nombre} creada`];
  });
}
async function colaAccionVarias(router, ids, accion) {
  return conRouter(router, ids.map(() => `Simulación: ${accion} cola`), async (api) => {
    const todas = await consultar(api, '/queue/simple/print'), pasos = [];
    for (const id of ids) {
      const q = todas.find((x) => x['.id'] === id);
      if (!q) { pasos.push('una cola ya no existía'); continue; }
      try {
        if (accion === 'borrar') await api.write('/queue/simple/remove', [`=.id=${id}`]);
        else await api.write(accion === 'apagar' ? '/queue/simple/disable' : '/queue/simple/enable', [`=.id=${id}`]);
        pasos.push(q.name);
      } catch (e) { pasos.push(`${q.name} (falló: ${e.message})`); }
    }
    return pasos;
  });
}
async function colaAccion(router, id, accion) {
  return conRouter(router, [`Simulación: ${accion} cola`], async (api) => {
    const q = (await consultar(api, '/queue/simple/print')).find((x) => x['.id'] === id);
    if (!q) throw new Error('Esa cola ya no existe en el router');
    if (accion === 'borrar') await api.write('/queue/simple/remove', [`=.id=${id}`]);
    else await api.write(accion === 'apagar' ? '/queue/simple/disable' : '/queue/simple/enable', [`=.id=${id}`]);
    return [`Cola ${q.name} ${accion === 'borrar' ? 'borrada' : accion === 'apagar' ? 'desactivada' : 'activada'}`];
  });
}

// Arregla los IP Binding de AuraNet que quedaron como "regular" (les salía la página del hotspot): los pasa a "bypassed".
async function arreglarBindings(router) {
  if (router.simulacion) return [];
  const api = await conectar(router);
  try {
    let bs = [];
    try { bs = await consultar(api, '/ip/hotspot/ip-binding/print'); } catch { return []; }
    const malos = bs.filter((b) => /^AuraNet C\d/.test(b.comment || '') && b.type === 'regular');
    for (const b of malos) await api.write('/ip/hotspot/ip-binding/set', [`=.id=${b['.id']}`, '=type=bypassed']);
    return malos.map((b) => `${b.comment.replace('AuraNet ', '')} (${b.address || b['mac-address']})`);
  } finally {
    api.close().catch(() => {});
  }
}

// Quién está conectado ahora: sesiones PPPoE activas y colas simples.
async function sesionesRouter(router) {
  const api = await conectar(router);
  try {
    const [ppp, colas] = await Promise.all([
      consultar(api, '/ppp/active/print').catch(() => []),
      consultar(api, '/queue/simple/print').catch(() => []),
    ]);
    return {
      pppoe: ppp.map((x) => ({ usuario: x.name || '', ip: x.address || '', mac: String(x['caller-id'] || '').toUpperCase(), activo: x.uptime || '' })),
      colas: colas.map((q) => ({ id: q['.id'], nombre: q.name || '', ip: String(q.target || '').split(',')[0].split('/')[0], limite: q['max-limit'] || '', apagada: q.disabled === 'true', comentario: q.comment || '' })),
    };
  } finally {
    api.close().catch(() => {});
  }
}

// Usuarios PPPoE del router: secrets + quién está conectado ahora. La contraseña no sale de aquí salvo que se pida.
async function usuariosPppoe(router, { conClave = false, usuario = null } = {}) {
  const api = await conectar(router);
  try {
    const [secrets, activos] = await Promise.all([
      consultar(api, '/ppp/secret/print', usuario ? [`?name=${usuario}`] : []).catch(() => []),
      consultar(api, '/ppp/active/print').catch(() => []),
    ]);
    const act = new Map(activos.map((x) => [x.name, x]));
    const lista = secrets.filter((x) => !x.service || ['pppoe', 'any'].includes(x.service)).map((x) => {
      const a = act.get(x.name);
      return { usuario: x.name || '', perfil: x.profile || '', ipFija: x['remote-address'] || '', deshabilitado: x.disabled === 'true', comentario: x.comment || '',
        ultimaSalida: x['last-logged-out'] || '', conectado: !!a, ip: a ? a.address || '' : '', mac: a ? String(a['caller-id'] || '').toUpperCase() : '', tiempo: a ? a.uptime || '' : '',
        ...(conClave ? { clave: x.password || '' } : {}) };
    });
    // Conectados sin secret local (RADIUS u otro): también se muestran
    if (!usuario) for (const a of activos) if (!secrets.some((x) => x.name === a.name) && (!a.service || a.service === 'pppoe'))
      lista.push({ usuario: a.name || '', perfil: '', ipFija: '', deshabilitado: false, comentario: '', ultimaSalida: '', conectado: true, ip: a.address || '', mac: String(a['caller-id'] || '').toUpperCase(), tiempo: a.uptime || '', sinSecret: true });
    return lista;
  } finally {
    api.close().catch(() => {});
  }
}

// Perfiles PPPoE con su velocidad (rate-limit "rx/tx": rx es lo que sube el cliente, tx lo que baja) y cuántos usuarios los usan
async function perfilesPppoe(router) {
  const api = await conectar(router);
  try {
    const [perfiles, secrets] = await Promise.all([consultar(api, '/ppp/profile/print').catch(() => []), consultar(api, '/ppp/secret/print').catch(() => [])]);
    return perfiles.map((p) => {
      const [rx, tx] = String(p['rate-limit'] || '').trim().split(/\s+/)[0].split('/');
      return { nombre: p.name || '', subida: rx || '', bajada: tx || rx || '', usuarios: secrets.filter((x) => x.profile === p.name).length, defecto: p.default === 'true' };
    });
  } finally { api.close().catch(() => {}); }
}

// Colas simples fijas (no las dinámicas del PPPoE): para importar clientes por IP
async function colasSimples(router) {
  const api = await conectar(router);
  try {
    const l = await consultar(api, '/queue/simple/print').catch(() => []);
    return l.filter((q) => q.dynamic !== 'true').map((q) => {
      const t = String(q.target || '').split(',')[0].trim(), m = /^(\d+\.\d+\.\d+\.\d+)(?:\/(\d+))?$/.exec(t);
      const [sube, baja] = String(q['max-limit'] || '').split('/');
      return { id: q['.id'], nombre: q.name || '', ip: m && (!m[2] || m[2] === '32') ? m[1] : '', target: t, subida: sube || '', bajada: baja || '',
        deshabilitado: q.disabled === 'true', comentario: q.comment || '' };
    });
  } finally { api.close().catch(() => {}); }
}

// MAC que el router ve para una IP (ARP o DHCP): es la que sirve para el amarre.
async function macPorIp(router, ip) {
  if (!router || router.simulacion || !ip) return null;
  const api = await conectar(router);
  try {
    const arp = (await consultar(api, '/ip/arp/print', [`?address=${ip}`])).find((x) => x['mac-address']);
    if (arp) return { mac: arp['mac-address'].toUpperCase(), fuente: 'ARP' };
    const lease = (await consultar(api, '/ip/dhcp-server/lease/print', [`?address=${ip}`])).find((x) => x['mac-address']);
    if (lease) return { mac: lease['mac-address'].toUpperCase(), fuente: 'DHCP' };
    return null;
  } finally {
    api.close().catch(() => {});
  }
}

// ---------- reglas de suspensión (address-list) ----------
// Los clientes en la lista de corte solo pueden resolver DNS y abrir la página de aviso; todo lo demás se bloquea,
// y las páginas http se redirigen al aviso con el proxy del router.
const COM_CORTE = 'AuraNet corte';
function reglasCorte(router, { host, ip, puertoProxy = 8099 }) {
  const lista = router.lista_corte || 'morosos';
  return {
    proxy: { set: ['=enabled=yes', `=port=${puertoProxy}`] },
    // local-port: solo afectan lo que entra por nuestro puerto; lo de WispHub u otros (otro puerto) no se toca.
    acceso: [
      ['=action=allow', `=local-port=${puertoProxy}`, `=dst-host=${host}`, `=comment=${COM_CORTE}`],
      // Con la empresa en el enlace, el cliente cortado ve la página (nombre, logo, teléfono) de su empresa
      ['=action=deny', `=local-port=${puertoProxy}`, `=redirect-to=${host}/aviso${(() => { const e = require('./db').empresaActual(); return e ? `?e=${e.id}` : ''; })()}`, `=comment=${COM_CORTE}`],
    ],
    nat: [['=chain=dstnat', `=src-address-list=${lista}`, '=protocol=tcp', '=dst-port=80', `=dst-address=!${ip}`, '=action=redirect', `=to-ports=${puertoProxy}`, `=comment=${COM_CORTE}`]],
    filtro: [
      ['=chain=forward', `=src-address-list=${lista}`, '=protocol=udp', '=dst-port=53', '=action=accept', `=comment=${COM_CORTE}: DNS`],
      ['=chain=forward', `=src-address-list=${lista}`, '=protocol=tcp', '=dst-port=53', '=action=accept', `=comment=${COM_CORTE}: DNS`],
      ['=chain=forward', `=src-address-list=${lista}`, `=dst-address=${ip}`, '=action=accept', `=comment=${COM_CORTE}: pagina de aviso`],
      ['=chain=forward', `=src-address-list=${lista}`, '=action=drop', `=comment=${COM_CORTE}: bloquear lo demas`],
      // El proxy del router solo lo pueden usar los suspendidos (nunca desde internet).
      ['=chain=input', '=protocol=tcp', `=dst-port=${puertoProxy}`, `=src-address-list=!${lista}`, '=action=drop', `=comment=${COM_CORTE}: proteger proxy`],
    ],
  };
}
// Texto para Winbox (para verlas o pegarlas a mano).
function scriptCorte(router, opts) {
  const r = reglasCorte(router, opts);
  const l = (args) => args.map((a) => a.slice(1)).map((a) => (/\s|:/.test(a.split('=').slice(1).join('=')) ? a.replace(/=(.*)$/, '="$1"') : a)).join(' ');
  return [
    `# Si el proxy ya está activo con otro puerto (ej. 999), agrega el ${opts.puertoProxy || 8099} a la lista: port=999,${opts.puertoProxy || 8099}`,
    `/ip proxy set ${l(r.proxy.set)}`,
    ...r.acceso.slice().reverse().map((a) => `/ip proxy access add ${l(a)} place-before=0`),
    ...r.nat.map((a) => `/ip firewall nat add ${l(a)} place-before=0`),
    ...r.filtro.slice().reverse().map((a) => `/ip firewall filter add ${l(a)} place-before=0`),
  ].join('\n');
}
// Lo que ya hay en el router relacionado con cortes (reglas de WispHub u otras), para no chocar.
async function revisarCorte(router) {
  const api = await conectar(router);
  try {
    const lista = router.lista_corte || 'morosos';
    const filtro = await consultar(api, '/ip/firewall/filter/print');
    const nat = await consultar(api, '/ip/firewall/nat/print');
    const proxy = (await consultar(api, '/ip/proxy/print'))[0] || {};
    const listas = await consultar(api, '/ip/firewall/address-list/print');
    const relacionada = (x) => x['src-address-list'] || x['dst-address-list'];
    const res = (x, tabla) => ({ tabla, chain: x.chain, accion: x.action, lista: x['src-address-list'] || x['dst-address-list'], comentario: x.comment || '', deshabilitada: x.disabled === 'true', nuestra: String(x.comment || '').startsWith(COM_CORTE) });
    const porLista = {};
    for (const a of listas) porLista[a.list] = (porLista[a.list] || 0) + 1;
    return {
      instaladas: [...filtro, ...nat].filter((x) => String(x.comment || '').startsWith(COM_CORTE)).length,
      otras: [...filtro.filter(relacionada).map((x) => res(x, 'filter')), ...nat.filter(relacionada).map((x) => res(x, 'nat'))].filter((x) => !x.nuestra),
      proxy: { activo: proxy.enabled === 'true', puerto: proxy.port },
      enLista: porLista[lista] || 0, listas: porLista,
    };
  } finally {
    api.close().catch(() => {});
  }
}
async function quitarCorteEn(api) {
  let n = 0;
  for (const [ruta, lista] of [['/ip/firewall/filter', null], ['/ip/firewall/nat', null], ['/ip/proxy/access', null]]) {
    void lista;
    for (const x of await consultar(api, `${ruta}/print`)) if (String(x.comment || '').startsWith(COM_CORTE)) { await api.write(`${ruta}/remove`, [`=.id=${x['.id']}`]); n++; }
  }
  return n;
}
async function instalarCorte(router, opts) {
  return conRouter(router, ['Simulación: instalar reglas de suspensión'], async (api) => {
    const r = reglasCorte(router, opts), pasos = [];
    const viejas = await quitarCorteEn(api);
    if (viejas) pasos.push(`${viejas} regla(s) anteriores del sistema reemplazadas`);
    const puerto = String(opts.puertoProxy || 8099);
    const proxy = (await consultar(api, '/ip/proxy/print'))[0] || {};
    const puertos = proxy.enabled === 'true' ? String(proxy.port || '').split(',').map((x) => x.trim()).filter(Boolean) : [];
    if (!puertos.includes(puerto)) puertos.push(puerto);
    await api.write('/ip/proxy/set', ['=enabled=yes', `=port=${puertos.join(',')}`]);
    // Arriba de las reglas de acceso existentes, pero solo para nuestro puerto.
    const primeraAcc = (await consultar(api, '/ip/proxy/access/print'))[0];
    for (const a of r.acceso) await api.write('/ip/proxy/access/add', primeraAcc ? [...a, `=place-before=${primeraAcc['.id']}`] : a);
    pasos.push(`Proxy del router en ${puertos.length > 1 ? 'los puertos ' + puertos.join(', ') + ' (los que ya tenía se respetan)' : 'el puerto ' + puerto} → los suspendidos van a ${opts.host}/aviso`);
    const primeraNat = (await consultar(api, '/ip/firewall/nat/print')).find((x) => x.chain === 'dstnat');
    for (const a of r.nat) await api.write('/ip/firewall/nat/add', primeraNat ? [...a, `=place-before=${primeraNat['.id']}`] : a);
    pasos.push('Regla NAT: las páginas http de los suspendidos van al aviso');
    // Filtro: arriba del todo de su cadena, en orden.
    for (const a of r.filtro) {
      const cadena = a[0].split('=')[2];
      const ya = (await consultar(api, '/ip/firewall/filter/print')).filter((x) => x.chain === cadena);
      const nuestras = ya.filter((x) => String(x.comment || '').startsWith(COM_CORTE));
      const ancla = nuestras.length ? ya[ya.indexOf(nuestras[nuestras.length - 1]) + 1] : ya[0];
      await api.write('/ip/firewall/filter/add', ancla ? [...a, `=place-before=${ancla['.id']}`] : a);
    }
    pasos.push(`Reglas de filtro: los de la lista "${router.lista_corte || 'morosos'}" solo tienen DNS y la página de aviso`, 'Proxy protegido: nadie fuera de la lista puede usarlo');
    return pasos;
  });
}
async function quitarCorte(router) {
  return conRouter(router, ['Simulación: quitar reglas de suspensión'], async (api) => {
    const n = await quitarCorteEn(api);
    const proxy = (await consultar(api, '/ip/proxy/print'))[0] || {};
    const resto = String(proxy.port || '').split(',').map((x) => x.trim()).filter((x) => x && x !== '8099');
    if (resto.length && resto.length < String(proxy.port || '').split(',').length) await api.write('/ip/proxy/set', [`=port=${resto.join(',')}`]);
    return [`${n} regla(s) del sistema quitadas${resto.length ? '. El proxy queda con el puerto ' + resto.join(',') + ' como estaba' : ''}`];
  });
}

// ---------- planes: velocidades, ráfagas, perfiles PPPoE y colas simples ----------
const bps = (v) => { const m = String(v || '').trim().match(/^([\d.]+)\s*([kKmMgG]?)/); return m ? Math.round(Number(m[1]) * ({ k: 1e3, m: 1e6, g: 1e9 }[m[2].toLowerCase()] || 1)) : 0; };
const k = (n) => `${Math.round(n / 1000)}k`;

// Devuelve los valores de MikroTik de un plan. Orden subida/bajada (desde el router: rx/tx del cliente).
function limites(plan) {
  const sub = bps(plan.subida), baj = bps(plan.bajada);
  const r = { max: `${k(sub)}/${k(baj)}` };
  if (plan.rafaga && bps(plan.rafaga_bajada) > baj) {
    // La ráfaga dura más o menos: tiempo × umbral ÷ ráfaga. Despejamos el "burst-time" a partir
    // de los segundos que el cliente quiere que dure la ráfaga.
    const rbaj = bps(plan.rafaga_bajada);
    const rsub = bps(plan.rafaga_subida) > sub ? bps(plan.rafaga_subida) : 0;
    const u = Math.min(95, Math.max(10, Number(plan.rafaga_umbral) || 75)) / 100;
    const dur = Math.min(60, Math.max(1, Number(plan.rafaga_duracion) || 5));
    const t = (r, base) => Math.max(1, Math.min(600, Math.round((dur * r) / (base * u))));
    r.burst = `${rsub ? k(rsub) : 0}/${k(rbaj)}`;
    r.umbral = `${rsub ? k(sub * u) : 0}/${k(baj * u)}`;
    r.tiempo = `${rsub ? t(rsub, sub) : 0}s/${t(rbaj, baj)}s`;
  }
  // PPP profile rate-limit: "rx/tx [rx-burst/tx-burst [rx-threshold/tx-threshold [rx-time/tx-time]]]"
  r.rateLimit = [r.max, r.burst, r.umbral, r.tiempo && r.tiempo.replace(/s/g, '')].filter(Boolean).join(' ');
  return r;
}

async function perfilEn(api, plan) {
  const l = limites(plan);
  const ex = await consultar(api, '/ppp/profile/print', [`?name=${plan.perfil_pppoe}`]);
  const datos = [`=rate-limit=${l.rateLimit}`, `=comment=AuraNet: ${plan.nombre}`];
  if (ex.length) { await api.write('/ppp/profile/set', [`=.id=${ex[0]['.id']}`, ...datos]); return [`Perfil ${plan.perfil_pppoe} actualizado (${l.rateLimit})`]; }
  await api.write('/ppp/profile/add', [`=name=${plan.perfil_pppoe}`, ...datos]);
  return [`Perfil ${plan.perfil_pppoe} creado (${l.rateLimit})`];
}

async function colaEn(api, cliente, plan) {
  if (!cliente.ip) throw new Error('Para cola simple el cliente necesita una IP');
  const l = limites(plan);
  const nombre = `${cliente.codigo} ${cliente.nombre}`.slice(0, 60);
  const todas = await consultar(api, '/queue/simple/print');
  const ex = todas.find((q) => q.comment === `AuraNet ${cliente.codigo}`) || todas.find((q) => String(q.target || '').split(',')[0] === `${cliente.ip}/32`);
  const datos = [`=name=${nombre}`, `=target=${cliente.ip}/32`, `=max-limit=${l.max}`, `=comment=AuraNet ${cliente.codigo}`,
    `=burst-limit=${l.burst || '0/0'}`, `=burst-threshold=${l.umbral || '0/0'}`, `=burst-time=${l.tiempo || '0s/0s'}`];
  if (ex) { await api.write('/queue/simple/set', [`=.id=${ex['.id']}`, ...datos]); return [`Cola ${nombre} actualizada a ${plan.bajada}/${plan.subida}`]; }
  await api.write('/queue/simple/add', datos);
  return [`Cola ${nombre} creada (${plan.bajada}/${plan.subida})`];
}

// Crea o actualiza el perfil PPPoE del plan en un router.
async function aplicarPerfil(router, plan) {
  return conRouter(router, [`Simulación: perfil ${plan.perfil_pppoe} → ${limites(plan).rateLimit}`], (api) => perfilEn(api, plan));
}
async function aplicarCola(router, cliente, plan) {
  return conRouter(router, [`Simulación: cola de ${cliente.codigo} → ${plan.bajada}/${plan.subida}`], (api) => colaEn(api, cliente, plan));
}
// Cambia la velocidad del cliente a otro plan (prueba de plan o cambio): perfil PPPoE o cola simple.
async function cambiarVelocidad(router, cliente, plan, { respetarCorte = true } = {}) {
  return conRouter(router, [`Simulación: ${cliente.codigo} pasa a ${plan.nombre}`], async (api) => {
    if (esColaC(cliente, plan)) return colaEn(api, cliente, plan);
    const pasos = await perfilEn(api, plan);
    const sec = await buscarSecret(api, cliente.pppoe_usuario);
    if (!sec) throw new Error(`No existe el usuario PPPoE "${cliente.pppoe_usuario}"`);
    if (respetarCorte && cliente.estado === 'suspendido' && router.metodo_corte === 'perfil') {
      pasos.push('Cliente suspendido por perfil: se aplicará al reconectar');
      return pasos;
    }
    if (sec.profile !== plan.perfil_pppoe) {
      await api.write('/ppp/secret/set', [`=.id=${sec['.id']}`, `=profile=${plan.perfil_pppoe}`]);
      pasos.push(`Usuario ${cliente.pppoe_usuario} pasa al perfil ${plan.perfil_pppoe}`);
      await sacarSesion(api, cliente.pppoe_usuario, pasos);
    }
    return pasos;
  });
}

// Pools de IP del router (IP → Pool) y redes (IP → Addresses), para elegir el rango de una zona.
async function leerPools(router) {
  // Solo lee: se hace aunque el router esté en simulación. En pruebas locales (DEMO_POOLS) da pools de ejemplo.
  if (process.env.DEMO_POOLS) {
    return { simulado: true, pools: [{ nombre: 'pool-clientes', rangos: '10.20.0.10-10.20.0.250' }, { nombre: 'pool-zona-2', rangos: '10.20.1.2-10.20.1.254' }], redes: [] };
  }
  const api = await conectar(router);
  try {
    const pools = (await consultar(api, '/ip/pool/print')).map((p) => ({ nombre: p.name, rangos: p.ranges }));
    const redes = (await consultar(api, '/ip/address/print')).map((a) => ({ interfaz: a.interface, direccion: a.address }));
    return { simulado: false, pools, redes };
  } finally {
    api.close().catch(() => {});
  }
}

// ---------- antenas: acceso por NAT a través de la VPN ----------
// El servidor entra a <ip VPN del router>:<puerto> y el router lo pasa a la antena (<ip>:<puerto web>).
// Genérico: abre en el router <ip VPN>:<puerto_nat> hacia <ip>:<puerto> (tcp o udp). Se identifica por el comentario.
async function natAcceso(router, { comentario, ip, puerto, puerto_nat, protocolo = 'tcp' }) {
  return conRouter(router, [`Simulación: NAT ${router.vpn_ip}:${puerto_nat}/${protocolo} → ${ip}:${puerto}`], async (api) => {
    const reglas = await consultar(api, '/ip/firewall/nat/print');
    for (const r of reglas) if (r.comment === comentario) await api.write('/ip/firewall/nat/remove', [`=.id=${r['.id']}`]);
    const dst = ['=chain=dstnat', `=dst-address=${router.vpn_ip}`, `=protocol=${protocolo}`, `=dst-port=${puerto_nat}`,
      '=action=dst-nat', `=to-addresses=${ip}`, `=to-ports=${puerto}`, `=comment=${comentario}`];
    const src = ['=chain=srcnat', '=src-address=10.99.0.1', `=dst-address=${ip}`, `=protocol=${protocolo}`, `=dst-port=${puerto}`,
      '=action=masquerade', `=comment=${comentario}`];
    const primera = (await consultar(api, '/ip/firewall/nat/print')).find((r) => r.chain === 'dstnat');
    await api.write('/ip/firewall/nat/add', primera ? [...dst, `=place-before=${primera['.id']}`] : dst);
    const primeraSrc = (await consultar(api, '/ip/firewall/nat/print')).find((r) => r.chain === 'srcnat' && r.comment !== comentario);
    await api.write('/ip/firewall/nat/add', primeraSrc ? [...src, `=place-before=${primeraSrc['.id']}`] : src);
    return [`Acceso a ${ip}:${puerto}/${protocolo} por ${router.vpn_ip}:${puerto_nat}`];
  });
}
async function quitarNat(router, comentario) {
  return conRouter(router, ['Simulación: quitar NAT'], async (api) => {
    let n = 0;
    for (const r of await consultar(api, '/ip/firewall/nat/print')) if (r.comment === comentario) { await api.write('/ip/firewall/nat/remove', [`=.id=${r['.id']}`]); n++; }
    return [`${n} regla(s) NAT quitadas`];
  });
}
const natAntena = (router, a) => natAcceso(router, { comentario: `AuraNet antena ${a.id}`, ip: a.ip, puerto: a.puerto_web, puerto_nat: a.puerto_nat });
const quitarNatAntena = (router, id) => quitarNat(router, `AuraNet antena ${id}`);

// Prueba rápida del puerto: ¿acepta, rechaza de inmediato (Available From) o no responde?
function tocarPuerto(host, port) {
  const net = require('net');
  return new Promise((ok) => {
    const s = net.connect({ host, port });
    let fin = false;
    const listo = (r) => { if (!fin) { fin = true; s.destroy(); ok(r); } };
    s.setTimeout(5000, () => listo('sin_respuesta'));
    s.on('error', (e) => listo(e.code === 'ECONNREFUSED' ? 'rechazado' : 'sin_respuesta'));
    s.on('connect', () => setTimeout(() => listo('abierto'), 1500));
    s.on('close', () => listo('cerrado_por_router'));
  });
}

// Reinicia el router. La conexión se corta al reiniciar, así que no se espera respuesta.
async function reiniciar(router) {
  return conRouter(router, ['Simulación: reiniciar router'], async (api) => {
    const r = (await consultar(api, '/system/resource/print'))[0] || {};
    api.write('/system/reboot').catch(() => {});
    await new Promise((ok) => setTimeout(ok, 1500));
    return [`Orden de reinicio enviada (estaba encendido ${r.uptime || '—'})`];
  });
}

// Diagnóstico desde la ficha del cliente: ping desde el router y, si es PPPoE, sus intentos de conexión en el registro del MikroTik.
async function pingDesde(api, ip, veces = 4) {
  const r = await Promise.race([consultar(api, '/ping', [`=address=${ip}`, `=count=${veces}`, '=interval=1']),
    new Promise((_, no) => setTimeout(() => no(new Error('El ping tardó demasiado')), (veces + 4) * 1000))]);
  const resp = (r || []).filter((x) => x.time && !x.status);
  const ms = resp.map((x) => { const t = String(x.time); const m = t.match(/(?:(\d+)ms)?(?:(\d+)us)?$/); return m ? Number(m[1] || 0) + Number(m[2] || 0) / 1000 : Number(t) || 0; });
  return { ip, enviados: veces, recibidos: resp.length, ms: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length * 10) / 10 : null, max: ms.length ? Math.max(...ms) : null };
}
async function diagnostico(router, cliente) {
  if (!router) throw new Error('El cliente no tiene router asignado');
  if (router.simulacion) return { simulacion: true };
  const api = await conectar(router);
  try {
    const out = { pppoe: !esColaC(cliente, null) };
    if (!out.pppoe) {
      if (!cliente.ip) return { ...out, error: 'El cliente no tiene IP' };
      out.ping = await pingDesde(api, cliente.ip);
      return out;
    }
    const u = cliente.pppoe_usuario;
    const s = await buscarSecret(api, u);
    const act = await consultar(api, '/ppp/active/print', [`?name=${u}`]);
    out.existe = !!s; out.deshabilitado = !!(s && s.disabled === 'true'); out.conectado = !!act.length;
    if (s) { out.ultimaSalida = s['last-logged-out'] || null; out.ultimoMotivo = s['last-disconnect-reason'] || null; out.ultimoEquipo = s['last-caller-id'] || null; }
    if (act[0]) { out.ip = act[0].address; out.uptime = act[0].uptime; out.equipo = act[0]['caller-id']; }
    // Registro del router: líneas que mencionan al usuario (fallas de clave, conexiones y desconexiones)
    try {
      const log = await Promise.race([consultar(api, '/log/print'), new Promise((r) => setTimeout(() => r([]), 6000))]);
      out.registro = log.filter((l) => String(l.message || '').includes(u)).slice(-8).map((l) => ({ hora: l.time, texto: l.message }));
    } catch { out.registro = []; }
    if (out.ip) out.ping = await pingDesde(api, out.ip);
    return out;
  } finally {
    api.close().catch(() => {});
  }
}

// Pone la misma clave a varios usuarios PPPoE del router (sin sacar a nadie: la clave nueva cuenta al reconectar).
async function claveSecrets(router, usuarios, clave) {
  const api = await conectar(router);
  try {
    const todos = await consultar(api, '/ppp/secret/print');
    const porNombre = new Map(todos.map((x) => [x.name, x]));
    const out = { cambiados: [], yaEstaban: [], noExisten: [] };
    for (const u of usuarios) {
      const s = porNombre.get(u);
      if (!s) { out.noExisten.push(u); continue; }
      if (s.password === clave) { out.yaEstaban.push(u); continue; }
      await api.write('/ppp/secret/set', [`=.id=${s['.id']}`, `=password=${clave}`]);
      out.cambiados.push(u);
    }
    return out;
  } finally {
    api.close().catch(() => {});
  }
}

module.exports = { pingDesde, perfilesPppoe, colasSimples, claveSecrets, diagnostico, conectar, consultar, segundos, equiposEnRouter, sesionesRouter, usuariosPppoe, borrarEquipos, colaGuardar, colaAccion, colaAccionVarias, arreglarBindings, macPorIp, amarreEn, AMARRES, amarreLimpio, amarreTexto, reglasCorte, scriptCorte, revisarCorte, instalarCorte, quitarCorte, velocidadCola, esColaC, amarreDe, sincronizarCola, vivoRouter, reiniciar, natAcceso, quitarNat, natAntena, quitarNatAntena, leerPools, limites, aplicarPerfil, aplicarCola, cambiarVelocidad, tocarPuerto, leerTodo, velocidadAhora, probar, sincronizarSecret, suspender, activar, estadoEnRouter };
