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

// Crea o actualiza el usuario PPPoE del cliente con el perfil de su plan.
async function sincronizarSecret(router, cliente, plan) {
  const perfil = plan ? plan.perfil_pppoe : 'default';
  return conRouter(router, [`Simulación: secret ${cliente.pppoe_usuario} con perfil ${perfil}`], async (api) => {
    const pasos = [];
    const s = await buscarSecret(api, cliente.pppoe_usuario);
    const datos = [
      `=password=${cliente.pppoe_password || ''}`,
      `=service=pppoe`,
      `=comment=${cliente.codigo} ${cliente.nombre}`,
    ];
    // Si está suspendido por perfil, no le devolvemos el perfil del plan al editar.
    if (!(cliente.estado === 'suspendido' && router.metodo_corte === 'perfil')) datos.push(`=profile=${perfil}`);
    if (cliente.ip) datos.push(`=remote-address=${cliente.ip}`);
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

async function suspender(router, cliente) {
  const sim = [`Simulación: cortar ${cliente.pppoe_usuario} (método: ${router && router.metodo_corte})`];
  return conRouter(router, sim, async (api) => {
    const pasos = [];
    const s = await buscarSecret(api, cliente.pppoe_usuario);
    if (!s) throw new Error(`No existe el usuario PPPoE "${cliente.pppoe_usuario}" en ${router.nombre}`);

    if (router.metodo_corte === 'deshabilitar') {
      await api.write('/ppp/secret/set', [`=.id=${s['.id']}`, '=disabled=yes']);
      pasos.push('Usuario PPPoE deshabilitado');
      await sacarSesion(api, cliente.pppoe_usuario, pasos);
    } else if (router.metodo_corte === 'perfil') {
      await api.write('/ppp/secret/set', [`=.id=${s['.id']}`, `=profile=${router.perfil_corte}`]);
      pasos.push(`Perfil cambiado a ${router.perfil_corte}`);
      await sacarSesion(api, cliente.pppoe_usuario, pasos);
    } else {
      // address_list: el cliente sigue conectado, pero el firewall lo bloquea / redirige al aviso.
      let ip = cliente.ip;
      if (!ip) {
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
  const sim = [`Simulación: activar ${cliente.pppoe_usuario}`];
  return conRouter(router, sim, async (api) => {
    const pasos = [];
    const s = await buscarSecret(api, cliente.pppoe_usuario);
    if (!s) throw new Error(`No existe el usuario PPPoE "${cliente.pppoe_usuario}" en ${router.nombre}`);
    let reiniciar = false;

    if (s.disabled === 'true') {
      await api.write('/ppp/secret/set', [`=.id=${s['.id']}`, '=disabled=no']);
      pasos.push('Usuario PPPoE habilitado');
      reiniciar = true;
    }
    if (plan && s.profile !== plan.perfil_pppoe) {
      await api.write('/ppp/secret/set', [`=.id=${s['.id']}`, `=profile=${plan.perfil_pppoe}`]);
      pasos.push(`Perfil devuelto a ${plan.perfil_pppoe}`);
      reiniciar = true;
    }

    // Quitar de cualquier lista de corte (la nuestra y las típicas de WispHub).
    const act = await consultar(api, '/ppp/active/print', [`?name=${cliente.pppoe_usuario}`]);
    const ips = new Set([cliente.ip, act[0] && act[0].address].filter(Boolean));
    const listas = await consultar(api, '/ip/firewall/address-list/print');
    for (const e of listas) {
      const esCorte = e.list === router.lista_corte || /moros|cort|suspend/i.test(e.list);
      if (esCorte && (ips.has(e.address) || e.comment === cliente.codigo)) {
        await api.write('/ip/firewall/address-list/remove', [`=.id=${e['.id']}`]);
        pasos.push(`IP ${e.address} quitada de la lista "${e.list}"`);
      }
    }
    if (reiniciar) await sacarSesion(api, cliente.pppoe_usuario, pasos);
    if (!pasos.length) pasos.push('No tenía ningún corte en el router');
    return pasos;
  });
}

// Estado real del cliente en el router (para la ficha del cliente).
async function estadoEnRouter(router, cliente) {
  if (!router || router.simulacion) return null;
  const api = await conectar(router);
  try {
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
async function leerTodo(router) {
  const api = await conectar(router);
  try {
    let interfaces = await consultar(api, '/interface/print');
    if (interfaces.length && interfaces[0]['rx-byte'] === undefined) interfaces = await consultar(api, '/interface/print', ['=stats=']);
    const activos = await consultar(api, '/ppp/active/print');
    const recursos = (await consultar(api, '/system/resource/print'))[0];
    return { interfaces, activos, recursos };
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

module.exports = { tocarPuerto, leerTodo, velocidadAhora, probar, sincronizarSecret, suspender, activar, estadoEnRouter };
