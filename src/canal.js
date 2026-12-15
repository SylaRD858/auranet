// Cambiar la frecuencia de un AP o enlace Ubiquiti (airOS) desde AuraNet, con vuelta atrás automática.
// Entra por SSH con el usuario y la clave de la antena, guarda la configuración actual, cambia solo
// radio.1.freq, aplica sin reiniciar el equipo completo y comprueba el resultado. Si el AP no vuelve,
// queda en otra frecuencia o pierde la mayoría de sus clientes, regresa solo al canal anterior.
const { Client } = require('ssh2');
const { db, registrar, llaveBase } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS cambios_canal (
  id INTEGER PRIMARY KEY AUTOINCREMENT, antena_id INTEGER NOT NULL, usuario_id INTEGER,
  antes INTEGER, despues INTEGER, inicio INTEGER, fin INTEGER,
  clientes_antes INTEGER, clientes_despues INTEGER,
  resultado TEXT,          -- en_curso | aplicado | revertido | error
  detalle TEXT
)`);
{ const c = db.prepare('PRAGMA table_info(cambios_canal)').all().map((x) => x.name);
  if (!c.includes('ancho_antes')) db.exec('ALTER TABLE cambios_canal ADD COLUMN ancho_antes INTEGER');
  if (!c.includes('ancho_despues')) db.exec('ALTER TABLE cambios_canal ADD COLUMN ancho_despues INTEGER'); }

const SEGMENTOS = [[5150, 5250], [5250, 5350], [5470, 5725], [5725, 5850]];
// Centro del canal: con 20 MHz es la misma frecuencia. Con 40/80 MHz la principal es uno de los 20 MHz del canal;
// si no cambia el ancho se conserva la separación que ya tenía, y si cambia se pone el canal hacia arriba
// de la principal, salvo que se salga de su parte de la banda.
function centroPara(freq, ancho, { freqAntes, centroAntes, anchoAntes }) {
  if (ancho <= 20) return freq;
  if (ancho === anchoAntes && centroAntes && freqAntes) return freq + (centroAntes - freqAntes);
  const seg = SEGMENTOS.find(([x, y]) => freq >= x && freq <= y);
  const arriba = freq + (ancho / 2 - 10), abajo = freq - (ancho / 2 - 10);
  if (seg && arriba + ancho / 2 > seg[1] && abajo - ancho / 2 >= seg[0]) return abajo;
  return arriba;
}


const ESPERA_SEG = Number(process.env.AURANET_CANAL_ESPERA) || 75;          // tiempo para que el radio vuelva y los clientes se reconecten
const MIN_RECONECTADOS = 0.5;   // si vuelven menos de la mitad, se regresa al canal anterior
const trabajos = new Map();     // antena_id -> { pasos: [], fin, resultado }
const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const ahora = () => Math.floor(Date.now() / 1000);

function ssh(host, port, usuario, clave, comando, ms = 20000) {
  return new Promise((ok, no) => {
    const c = new Client(); let salida = '', listo = false;
    const fin = (e, r) => { if (listo) return; listo = true; clearTimeout(t); try { c.end(); } catch { /* nada */ } e ? no(e) : ok(r); };
    const t = setTimeout(() => fin(new Error('La antena no respondió por SSH a tiempo')), ms);
    c.on('ready', () => c.exec(comando, (e, s) => {
      if (e) return fin(e);
      s.on('data', (d) => { salida += d; }).stderr.on('data', (d) => { salida += d; });
      s.on('close', (codigo) => fin(null, { codigo, salida }));
    }))
      .on('error', (e) => fin(new Error(/authentication/i.test(e.message) ? 'Usuario o clave incorrectos para SSH' : /ECONNREFUSED/.test(e.code || e.message) ? 'La antena no acepta SSH (actívalo en Servicios → SSH)' : e.message)))
      .connect({ host, port, username: usuario, password: clave, readyTimeout: 15000, algorithms: { serverHostKey: ['ssh-rsa', 'ssh-dss', 'ecdsa-sha2-nistp256', 'ssh-ed25519', 'rsa-sha2-256', 'rsa-sha2-512'], kex: ['diffie-hellman-group14-sha1', 'diffie-hellman-group1-sha1', 'ecdh-sha2-nistp256', 'curve25519-sha256', 'diffie-hellman-group-exchange-sha256', 'diffie-hellman-group14-sha256'] } });
  });
}

// Acceso SSH: directo a la IP de la antena, o por un NAT temporal en su router (puerto 22).
async function abrirAcceso(a) {
  if (a.acceso === 'directa') return { host: a.ip, port: Number(process.env.AURANET_SSH_PUERTO) || 22, cerrar: async () => {} };
  const r = a.router_id ? db.prepare('SELECT * FROM routers WHERE id = ?').get(a.router_id) : null;
  if (!r || r.conexion !== 'vpn' || !r.vpn_ip) throw new Error('Para entrar por el router, el router tiene que estar conectado por VPN');
  if (r.simulacion) throw new Error(`${r.nombre} está en modo simulación`);
  const mk = require('./mikrotik');
  const comentario = `AuraNet ssh ${a.id}`, puerto_nat = 38000 + (a.id % 1000);
  await mk.natAcceso(r, { comentario, ip: a.ip, puerto: 22, puerto_nat });
  return { host: r.vpn_ip, port: puerto_nat, cerrar: () => mk.quitarNat(r, comentario).catch(() => {}) };
}

const leerCfg = (salida) => Object.fromEntries(String(salida).split('\n').map((l) => l.trim().split('=')).filter((p) => p.length >= 2 && /^radio\.1\./.test(p[0])).map(([k, ...v]) => [k, v.join('=')]));
// Aplica /tmp/system.cfg sin reiniciar el equipo (la sesión SSH se corta al reiniciar el radio).
const APLICAR = 'cfgmtd -w -p /etc/ >/dev/null 2>&1; (sleep 2; /usr/etc/rc.d/rc.softrestart save >/dev/null 2>&1) </dev/null >/dev/null 2>&1 &';

async function leerEstado(a) {
  const ant = require('./antenas');
  const x = await ant.leerAntena(a.id, { reintentos: 1 }).catch(() => null);
  const fila = db.prepare('SELECT ultima FROM antenas WHERE id = ?').get(a.id);
  let d = {}; try { d = JSON.parse((fila && fila.ultima) || '{}'); } catch { /* nada */ }
  return x === null ? null : { frecuencia: d.frecuencia, ancho: d.ancho, clientes: (d.estaciones || []).length };
}

function cambiar(antenaId, nueva, usuarioId, anchoNuevo) {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(antenaId);
  if (!a) throw new Error('Antena no encontrada');
  if (!['ap', 'ptp'].includes(a.tipo)) throw new Error('Solo se cambia la frecuencia de AP y enlaces');
  nueva = Number(nueva);
  if (!(nueva >= 4900 && nueva <= 6200) || nueva % 5) throw new Error('Escribe una frecuencia válida en MHz (múltiplo de 5, ej. 5735)');
  let dAct = {}; try { dAct = JSON.parse(a.ultima || '{}'); } catch { /* nada */ }
  anchoNuevo = Number(anchoNuevo) || dAct.ancho || 20;
  const anchos = a.tipo === 'ptp' ? [20, 40, 80] : [20, 40];   // 80 MHz solo en enlaces punto a punto
  if (!anchos.includes(anchoNuevo)) throw new Error(a.tipo === 'ptp' ? 'El ancho debe ser 20, 40 u 80 MHz' : 'En un AP el ancho puede ser 20 o 40 MHz (80 MHz es solo para enlaces PTP)');
  const cPrev = centroPara(nueva, anchoNuevo, { freqAntes: dAct.frecuencia, centroAntes: dAct.centro, anchoAntes: dAct.ancho });
  if (cPrev + anchoNuevo / 2 > 5600 && cPrev - anchoNuevo / 2 < 5650) throw new Error(`Con ${anchoNuevo} MHz de ancho, el canal en ${nueva} MHz ocupa parte de 5600–5650 MHz (radares del tiempo): los equipos no lo permiten o tardan 10 minutos en arrancar. Elige otra frecuencia o un ancho menor.`);
  if (nueva === dAct.frecuencia && anchoNuevo === dAct.ancho) throw new Error('Ya está en esa frecuencia y ese ancho');
  const t = trabajos.get(llaveBase(antenaId));
  if (t && !t.fin) throw new Error('Ya hay un cambio en curso en esta antena');
  let d0 = {}; try { d0 = JSON.parse(a.ultima || '{}'); } catch { /* nada */ }
  const trabajo = { pasos: [], fin: null, resultado: 'en_curso', antes: d0.frecuencia, despues: nueva, ancho: anchoNuevo };
  trabajos.set(llaveBase(antenaId), trabajo);
  const paso = (txt) => { trabajo.pasos.push({ ts: Date.now(), txt }); };
  const id = Number(db.prepare('INSERT INTO cambios_canal (antena_id, usuario_id, antes, despues, inicio, clientes_antes, resultado, ancho_antes, ancho_despues) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(a.id, usuarioId || null, d0.frecuencia || null, nueva, ahora(), (d0.estaciones || []).length, 'en_curso', d0.ancho || null, anchoNuevo).lastInsertRowid);
  trabajo.id = id;

  (async () => {
    let acceso = null, antes = null, clientesAntes = (d0.estaciones || []).length, resultado = 'error', detalle = '';
    const cerrarTodo = async () => { if (acceso) await acceso.cerrar(); };
    try {
      paso('Conectando con la antena por SSH…');
      acceso = await abrirAcceso(a);
      const s = (cmd, ms) => ssh(acceso.host, acceso.port, a.usuario, a.clave, cmd, ms);
      const cfg = leerCfg((await s("grep '^radio\\.1\\.' /tmp/system.cfg")).salida);
      if (!cfg['radio.1.freq']) throw new Error('No se encontró la frecuencia en la configuración de la antena (¿es airOS?)');
      antes = Number(cfg['radio.1.freq']);
      paso(`Frecuencia configurada ahora: ${antes} MHz${cfg['radio.1.chanbw'] ? ' · ancho ' + cfg['radio.1.chanbw'] + ' MHz' : ''}${cfg['radio.1.countrycode'] ? ' · país ' + cfg['radio.1.countrycode'] : ''}`);
      const anchoAntes = Number(cfg['radio.1.chanbw']) || null, modo = cfg['radio.1.ieee_mode'] || '';
      if (antes === nueva && anchoAntes === anchoNuevo) throw new Error(`La antena ya está en ${nueva} MHz con ${anchoNuevo} MHz de ancho`);
      const cambiaAncho = anchoAntes && anchoNuevo !== anchoAntes;
      let sedModo = '';
      if (cambiaAncho) {
        if (!/^11acvht(20|40|80)$/.test(modo)) throw new Error(`Cambiar el ancho desde el sistema por ahora es solo para equipos airOS 8 (AC). Este tiene el modo "${modo || 'desconocido'}": cambia el ancho en la antena.`);
        sedModo = ` -e 's/^radio\\.1\\.chanbw=.*/radio.1.chanbw=${anchoNuevo}/' -e 's/^radio\\.1\\.ieee_mode=.*/radio.1.ieee_mode=11acvht${anchoNuevo}/'`;
      }
      paso('Guardando una copia de la configuración actual…');
      await s('cp /tmp/system.cfg /tmp/system.cfg.auranet && cp /tmp/system.cfg /etc/persistent/system.cfg.auranet 2>/dev/null; echo ok');
      paso(`Cambiando a ${nueva} MHz${cambiaAncho ? ` con ${anchoNuevo} MHz de ancho (antes ${anchoAntes})` : ''} y aplicando (los clientes se desconectan unos segundos)…`);
      // airOS 8 guarda también el centro del canal (radio.1.center.1.freq).
      const centroAntes = Number(cfg['radio.1.center.1.freq']) || null;
      const centroNuevo = centroAntes || cambiaAncho ? centroPara(nueva, anchoNuevo, { freqAntes: antes, centroAntes, anchoAntes }) : null;
      const sedCentro = centroNuevo ? (centroAntes ? ` -e 's/^radio\\.1\\.center\\.1\\.freq=.*/radio.1.center.1.freq=${centroNuevo}/'` : ` -e '$a radio.1.center.1.freq=${centroNuevo}'`) : '';
      if (centroNuevo && centroNuevo !== nueva) paso(`El canal queda centrado en ${centroNuevo} MHz (ocupa ${centroNuevo - anchoNuevo / 2}–${centroNuevo + anchoNuevo / 2} MHz).`);
      await s(`sed -i -e 's/^radio\\.1\\.freq=.*/radio.1.freq=${nueva}/'${sedCentro}${sedModo} /tmp/system.cfg && grep -E '^radio.1.(center.1.freq|freq|chanbw|ieee_mode)=' /tmp/system.cfg && ${APLICAR}`, 15000).catch(() => {});
      const cFin = centroNuevo || nueva, dfs = cFin + anchoNuevo / 2 > 5250 && cFin - anchoNuevo / 2 < 5730;
      const espera = dfs ? Math.max(ESPERA_SEG, 150) : ESPERA_SEG;
      paso(dfs ? `Es un canal DFS: el AP escucha 1 minuto si hay radar antes de transmitir. Esperando ${espera} s…` : `Esperando ${espera} s a que el radio vuelva y los clientes se reconecten…`);
      await dormir(espera * 1000);
      let est = await leerEstado(a);
      if (!est) { await dormir(30000); est = await leerEstado(a); }
      // Según la versión, la antena reporta la frecuencia principal o el centro del canal: vale cualquiera.
      const ok = est && [nueva, centroNuevo].includes(Number(est.frecuencia)) && (!cambiaAncho || !est.ancho || Number(est.ancho) === anchoNuevo);
      const pocos = est && clientesAntes >= 2 && est.clientes < Math.ceil(clientesAntes * MIN_RECONECTADOS);
      if (ok && !pocos) {
        resultado = 'aplicado';
        detalle = `Quedó en ${nueva} MHz${cambiaAncho ? ' con ' + anchoNuevo + ' MHz de ancho' : ''} y ${est.clientes} de ${clientesAntes} clientes conectados.`;
        paso(`✔ ${detalle}`);
        await s('rm -f /tmp/system.cfg.auranet; echo ok').catch(() => {});
        db.prepare('UPDATE cambios_canal SET clientes_despues = ? WHERE id = ?').run(est.clientes, id);
      } else {
        const motivo = !est ? 'la antena no respondió después del cambio' : !ok ? `quedó en ${est.frecuencia} MHz${est.ancho ? ' / ' + est.ancho + ' MHz de ancho' : ''} en vez de ${nueva}${cambiaAncho ? ' / ' + anchoNuevo : ''} (el equipo no la aceptó: puede que no esté permitida con su código de país${dfs ? ' o que detectó radar en ese canal DFS' : ''})` : `solo volvieron ${est.clientes} de ${clientesAntes} clientes`;
        paso(`⚠ No salió bien: ${motivo}. Volviendo a ${antes} MHz…`);
        await s(`cp /tmp/system.cfg.auranet /tmp/system.cfg 2>/dev/null || cp /etc/persistent/system.cfg.auranet /tmp/system.cfg; ${APLICAR}`, 15000).catch(() => {});
        await dormir(ESPERA_SEG * 1000);
        const de = await leerEstado(a);
        resultado = 'revertido';
        detalle = `Se regresó a ${antes} MHz porque ${motivo}.` + (de ? ` Ahora: ${de.frecuencia} MHz con ${de.clientes} clientes.` : ' La antena todavía no responde: revísala.');
        paso(detalle);
        if (de) db.prepare('UPDATE cambios_canal SET clientes_despues = ? WHERE id = ?').run(de.clientes, id);
      }
    } catch (e) {
      resultado = 'error'; detalle = e.message;
      paso(`✖ ${e.message}`);
    } finally {
      await cerrarTodo();
      trabajo.fin = Date.now(); trabajo.resultado = resultado; trabajo.antes = antes || trabajo.antes;
      db.prepare('UPDATE cambios_canal SET fin = ?, resultado = ?, detalle = ?, antes = COALESCE(?, antes) WHERE id = ?').run(ahora(), resultado, detalle, antes, id);
      registrar(`Cambio de frecuencia ${resultado === 'aplicado' ? 'aplicado' : resultado === 'revertido' ? 'revertido' : 'con error'}`, { usuario_id: usuarioId, detalle: `${a.nombre}: ${antes || '?'} → ${nueva} MHz. ${detalle}` });
      try {
        const tk = require('./tickets');
        if (usuarioId) tk.avisar([usuarioId], { titulo: resultado === 'aplicado' ? `✔ ${a.nombre} ahora en ${nueva} MHz` : `⚠ ${a.nombre}: cambio de frecuencia ${resultado === 'revertido' ? 'revertido' : 'falló'}`, texto: detalle, url: `/antenas/${a.id}/canal` });
      } catch { /* sin aviso */ }
    }
  })();
  return id;
}

// Solo lectura: versión, ajustes de radio (sin claves) y comandos disponibles para aplicar cambios.
async function diagnostico(antenaId) {
  const a = db.prepare('SELECT * FROM antenas WHERE id = ?').get(antenaId);
  if (!a) throw new Error('Antena no encontrada');
  const acceso = await abrirAcceso(a);
  try {
    const cmd = [
      'echo "== VERSION"; cat /etc/version 2>/dev/null; uname -a 2>/dev/null',
      "echo \"== CONFIG radio/wireless\"; grep -E '^(radio|wireless|netmode|board)' /tmp/system.cfg 2>/dev/null | grep -v -i -E 'psk|passw|secret|key|wpa'",
      "echo \"== EN USO (running.cfg)\"; grep -E '^radio\\.1\\.' /tmp/running.cfg 2>/dev/null",
      'echo "== rc.d"; ls /usr/etc/rc.d/ /etc/rc.d/ 2>&1',
      "echo \"== COMANDOS\"; ls /bin /sbin /usr/bin /usr/sbin /usr/etc 2>/dev/null | grep -i -E 'apply|soft|cfg|restart|reload|ubntbox|mca|wl'",
      "echo \"== RADIO AHORA\"; iwconfig 2>/dev/null | grep -i -E 'frequency|essid|mode'; iw dev 2>/dev/null | grep -i -E 'channel|width'",
    ].join('; ');
    const r = await ssh(acceso.host, acceso.port, a.usuario, a.clave, cmd, 25000);
    return r.salida.slice(0, 20000);
  } finally { await acceso.cerrar(); }
}

const estado = (antenaId) => trabajos.get(llaveBase(antenaId)) || null;
const historial = (antenaId) => db.prepare('SELECT c.*, u.nombre usuario FROM cambios_canal c LEFT JOIN usuarios u ON u.id = c.usuario_id WHERE c.antena_id = ? ORDER BY c.id DESC LIMIT 10').all(antenaId);

module.exports = { diagnostico, cambiar, estado, historial, leerCfg, ESPERA_SEG };
