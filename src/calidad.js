// Calidad de la red: avisa de clientes con mala señal (señal o CCQ malos un buen rato) y de AP saturados
// (su tráfico cerca de la capacidad del enlace varias lecturas seguidas). Guarda un historial corto por equipo.
const { db, config, permisosDeRol, registrar, paraCadaEmpresa } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS estacion_lecturas (
  mac TEXT NOT NULL, ts INTEGER NOT NULL,
  senal INTEGER, ccq REAL, calidad INTEGER, bps_bajada INTEGER, cap_bajada REAL,
  PRIMARY KEY (mac, ts)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS ap_carga (
  antena_id INTEGER NOT NULL, ts INTEGER NOT NULL,
  trafico INTEGER, capacidad INTEGER, uso REAL, estaciones INTEGER,
  PRIMARY KEY (antena_id, ts)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS alertas_calidad (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL,                 -- senal | saturado
  antena_id INTEGER, mac TEXT, cliente_id INTEGER,
  inicio INTEGER NOT NULL, fin INTEGER,
  valor TEXT,                         -- lo que se vio (ej. "-79 dBm · CCQ 54%")
  peor REAL                           -- el peor valor visto (para ordenar)
);
CREATE INDEX IF NOT EXISTS ix_alertas_abiertas ON alertas_calidad (tipo, fin);
`);
if (!db.prepare('PRAGMA table_info(estacion_lecturas)').all().some((c) => c.name === 'lan')) db.exec('ALTER TABLE estacion_lecturas ADD COLUMN lan TEXT');
if (!db.prepare('PRAGMA table_info(alertas_calidad)').all().some((c) => c.name === 'ticket_id')) db.exec('ALTER TABLE alertas_calidad ADD COLUMN ticket_id INTEGER');

const ahora = () => Math.floor(Date.now() / 1000);
// Arreglo: la primera versión calculaba la capacidad 1000 veces más baja (todos los AP salían saturados).
if (!config().calidad_arreglo_capacidad) {
  db.exec("DELETE FROM ap_carga; UPDATE alertas_calidad SET fin = strftime('%s','now') WHERE tipo = 'saturado' AND fin IS NULL;");
  db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('calidad_arreglo_capacidad', '1')").run();
}
const DEF = { calidad_senal: '-75', calidad_ccq: '70', calidad_uso: '80', calidad_avisar: '1' };
function umbrales() {
  const c = config();
  const n = (k) => Number(c[k] != null && c[k] !== '' ? c[k] : DEF[k]);
  return { senal: n('calidad_senal'), ccq: n('calidad_ccq'), uso: n('calidad_uso'), avisar: (c.calidad_avisar ?? DEF.calidad_avisar) !== '0' };
}
const VENTANA = 30 * 60;     // mala señal sostenida 30 min
const LAN_SEGUIDAS = 5;      // puerto LAN malo 5 lecturas seguidas (~10 min)
// Estado del puerto LAN de la antena del cliente: 'desconectado' (ningún puerto con cable), '10' (enlazado a 10 Mbps: cable o conector malo), o null si está bien / no se sabe.
function estadoLan(lanTxt) {
  let l = []; try { l = typeof lanTxt === 'string' ? JSON.parse(lanTxt || '[]') : (lanTxt || []); } catch { return null; }
  if (!l.length) return null;
  const con = l.filter((p) => p.conectado);
  if (!con.length) return 'desconectado';
  if (con.some((p) => p.velocidad && p.velocidad <= 10)) return '10';
  return null;
}
const LAN_TXT = { desconectado: 'puerto LAN desconectado (sin cable o el router del cliente apagado)', 10: 'puerto LAN a 10 Mbps (cable o conector dañado)' };
const MIN_LECT = 3;          // y al menos 3 lecturas
const SAT_SEGUIDAS = 3;      // AP saturado 3 lecturas seguidas (~6 min)
const GUARDAR_DIAS = 7;

// Se llama después de cada lectura buena de un AP, con sus estaciones ya guardadas.
function trasLectura(ap) {
  const t = ahora(), u = umbrales();
  const est = db.prepare('SELECT * FROM estaciones WHERE antena_id = ? AND conectada = 1').all(ap.id);
  const ins = db.prepare('INSERT OR REPLACE INTO estacion_lecturas (mac, ts, senal, ccq, calidad, bps_bajada, cap_bajada, lan) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const e of est) ins.run(e.mac, t, e.senal, e.ccq, e.calidad, e.bps_bajada, e.cap_bajada, estadoLan(e.lan) || 'ok');

  // --- carga del AP: tráfico hacia los clientes contra la capacidad típica de sus enlaces ---
  const caps = est.map((e) => e.cap_bajada).filter((x) => x > 0).sort((a, b) => a - b);
  const trafico = est.reduce((a, e) => a + (e.bps_bajada || 0), 0);
  const capacidad = caps.length ? Math.round(caps[Math.floor(caps.length / 2)] * 1e6) : null; // mediana (viene en Mbps → bps)
  const uso = capacidad ? Math.min(100, (trafico / capacidad) * 100) : null;
  db.prepare('INSERT OR REPLACE INTO ap_carga (antena_id, ts, trafico, capacidad, uso, estaciones) VALUES (?, ?, ?, ?, ?, ?)').run(ap.id, t, trafico, capacidad, uso, est.length);

  const nuevas = [];
  // --- mala señal por cliente ---
  const desde = t - VENTANA;
  const hist = db.prepare('SELECT senal, ccq FROM estacion_lecturas WHERE mac = ? AND ts >= ? ORDER BY ts');
  const abiertaSenal = db.prepare("SELECT * FROM alertas_calidad WHERE tipo = 'senal' AND mac = ? AND fin IS NULL");
  for (const e of est) {
    const h = hist.all(e.mac, desde);
    if (h.length < MIN_LECT) continue;
    const prom = (k) => { const v = h.map((x) => x[k]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const s = prom('senal'), q = prom('ccq');
    const malaS = s != null && s < u.senal, malaQ = q != null && q > 0 && q < u.ccq;
    const buena = (s == null || s >= u.senal + 2) && (q == null || q === 0 || q >= u.ccq + 5);
    const a = abiertaSenal.get(e.mac);
    const txt = [s != null ? `${Math.round(s)} dBm` : null, q ? `CCQ ${Math.round(q)}%` : null].filter(Boolean).join(' · ');
    if (!a && (malaS || malaQ)) {
      const id = Number(db.prepare("INSERT INTO alertas_calidad (tipo, antena_id, mac, cliente_id, inicio, valor, peor) VALUES ('senal', ?, ?, ?, ?, ?, ?)")
        .run(ap.id, e.mac, e.cliente_id || null, t, txt, s != null ? s : -q).lastInsertRowid);
      nuevas.push({ id, e, txt });
    } else if (a && buena) {
      db.prepare('UPDATE alertas_calidad SET fin = ? WHERE id = ?').run(t, a.id);
    } else if (a) {
      db.prepare('UPDATE alertas_calidad SET valor = ?, peor = MIN(COALESCE(peor, 0), ?) WHERE id = ?').run(txt, s != null ? s : -q, a.id);
      // Cerraron su ticket pero el problema sigue 12 h después: ticket nuevo que cita el anterior.
      if (a.ticket_id && e.cliente_id) {
        const tq = db.prepare('SELECT estado, resuelto FROM tickets WHERE id = ?').get(a.ticket_id);
        if (tq && !['abierto', 'en_proceso', 'en_espera'].includes(tq.estado) && tq.resuelto && t - tq.resuelto > 12 * 3600) nuevas.push({ id: a.id, e, txt });
      }
    }
  }
  // --- puerto LAN de la antena del cliente: 10 Mbps o desconectado varias lecturas seguidas ---
  const ultLan = db.prepare('SELECT lan FROM estacion_lecturas WHERE mac = ? AND lan IS NOT NULL ORDER BY ts DESC LIMIT ?');
  const abiertaLan = db.prepare("SELECT * FROM alertas_calidad WHERE tipo = 'lan' AND mac = ? AND fin IS NULL");
  for (const e of est) {
    const h = ultLan.all(e.mac, LAN_SEGUIDAS).map((x) => x.lan);
    const a = abiertaLan.get(e.mac);
    // Solo los 10 Mbps son avería. "Desconectado" suele ser el router del cliente apagado o sin luz: eso se sigue aparte (apagados), sin ticket.
    const malo = h.length >= LAN_SEGUIDAS && h.every((x) => x === '10') ? '10' : null;
    if (!a && malo) {
      const txt = LAN_TXT[malo] || malo;
      const id = Number(db.prepare("INSERT INTO alertas_calidad (tipo, antena_id, mac, cliente_id, inicio, valor, peor) VALUES ('lan', ?, ?, ?, ?, ?, ?)")
        .run(ap.id, e.mac, e.cliente_id || null, t, txt, malo === 'desconectado' ? 0 : 10).lastInsertRowid);
      nuevas.push({ id, e, txt, tipo: 'lan' });
    } else if (a && h.length && h[0] !== '10' && h[1] !== '10') {
      db.prepare('UPDATE alertas_calidad SET fin = ? WHERE id = ?').run(t, a.id);
      // Se anota en su ticket (sin avisar) que el puerto ya está bien, para que el técnico lo sepa antes de ir.
      const tq = a.ticket_id && db.prepare("SELECT id FROM tickets WHERE id = ? AND estado IN ('abierto','en_proceso','en_espera')").get(a.ticket_id);
      if (tq) db.prepare("INSERT INTO ticket_eventos (ticket_id, usuario_id, tipo, texto, fecha) VALUES (?, NULL, 'nota', ?, ?)").run(tq.id, 'El puerto LAN ya no está a 10 Mbps. Revisa con el cliente si ya se puede cerrar.', t);
    } else if (a && h[0] === '10') {
      if (a.ticket_id && e.cliente_id) {
        const tq = db.prepare('SELECT estado, resuelto FROM tickets WHERE id = ?').get(a.ticket_id);
        if (tq && !['abierto', 'en_proceso', 'en_espera'].includes(tq.estado) && tq.resuelto && t - tq.resuelto > 12 * 3600) nuevas.push({ id: a.id, e, txt: LAN_TXT['10'], tipo: 'lan' });
      }
    }
  }
  try { seguirApagados(ap, t); } catch (err) { console.error('Apagados:', err.message); }
  // Las de equipos que ya no están conectados a este AP se cierran.
  db.prepare(`UPDATE alertas_calidad SET fin = ? WHERE tipo = 'lan' AND fin IS NULL AND antena_id = ? AND mac NOT IN (${est.map(() => '?').join(',') || "''"})`).run(t, ap.id, ...est.map((e) => e.mac));
  db.prepare(`UPDATE alertas_calidad SET fin = ? WHERE tipo = 'senal' AND fin IS NULL AND antena_id = ? AND mac NOT IN (${est.map(() => '?').join(',') || "''"})`).run(t, ap.id, ...est.map((e) => e.mac));

  // --- AP saturado ---
  const ult = db.prepare('SELECT uso FROM ap_carga WHERE antena_id = ? ORDER BY ts DESC LIMIT ?').all(ap.id, SAT_SEGUIDAS);
  const abiertaSat = db.prepare("SELECT * FROM alertas_calidad WHERE tipo = 'saturado' AND antena_id = ? AND fin IS NULL").get(ap.id);
  const saturado = ult.length >= SAT_SEGUIDAS && ult.every((x) => x.uso != null && x.uso >= u.uso);
  const txtSat = uso != null ? `${Math.round(uso)}% de uso · ${(trafico / 1e6).toFixed(1)} de ~${(capacidad / 1e6).toFixed(0)} Mbps · ${est.length} clientes` : '';
  let satNueva = null;
  if (!abiertaSat && saturado) {
    db.prepare("INSERT INTO alertas_calidad (tipo, antena_id, inicio, valor, peor) VALUES ('saturado', ?, ?, ?, ?)").run(ap.id, t, txtSat, uso);
    satNueva = txtSat;
  } else if (abiertaSat && ult.length && ult[0].uso != null && ult[0].uso < u.uso - 10) {
    db.prepare('UPDATE alertas_calidad SET fin = ? WHERE id = ?').run(t, abiertaSat.id);
  } else if (abiertaSat && uso != null) {
    db.prepare('UPDATE alertas_calidad SET valor = ?, peor = MAX(COALESCE(peor, 0), ?) WHERE id = ?').run(txtSat, uso, abiertaSat.id);
  }

  // --- avisos (uno por AP y por lectura, agrupado) ---
  // Solo se avisa de los equipos que son de un cliente (los sin vincular se ven en la página).
  const deClientes = nuevas.filter((n) => n.e.cliente_id);
  nuevas.length = 0; nuevas.push(...deClientes);
  if (u.avisar && (nuevas.length || satNueva)) {
    try {
      const tk = require('./tickets');
      const quien = interesados(ap.router_id);
      // Un aviso de saturación por AP cada 6 horas como mucho.
      const clave = `calidad_aviso_sat_${ap.id}`, ult = Number(config()[clave] || 0);
      if (satNueva && Date.now() - ult > 6 * 3600e3) {
        tk.avisar(quien, { titulo: `🟠 AP ${ap.nombre} saturado`, texto: satNueva, url: `/calidad?ap=${ap.id}` });
        db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run(clave, String(Date.now()));
      }
      // La mala señal de un cliente no manda avisos sueltos: abre (o actualiza) su ticket; el ticket avisa una sola vez.
      for (const n of nuevas) { try { ticketSenal(ap, n); } catch (e) { console.error('Ticket de calidad:', e.message); } }
    } catch (e) { console.error('Avisos de calidad:', e.message); }
  }
}

// ---------- equipos de clientes apagados ----------
// No abre tickets: solo lleva la cuenta de cuándo y cuánto se apagan, y si se apagan varios del mismo AP o sector a la vez
// (corte de luz probable) o uno solo (puede ser avería o que lo apagaron). Más adelante la IA de WhatsApp usará esto para escribirle al cliente.
db.exec(`CREATE TABLE IF NOT EXISTS apagados (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mac TEXT NOT NULL, cliente_id INTEGER, antena_id INTEGER, sector TEXT, zona_id INTEGER,
  como TEXT NOT NULL,                 -- antena (la antena se fue del AP) | lan (antena encendida, router del cliente apagado/desconectado)
  inicio INTEGER NOT NULL, fin INTEGER,
  grupo INTEGER,                      -- id del primer apagado del grupo si se fueron varios a la vez
  causa TEXT,                         -- luz (varios a la vez) | solo (solo este equipo)
  consultar INTEGER NOT NULL DEFAULT 0, consultado INTEGER
);
CREATE INDEX IF NOT EXISTS ix_apagados_abiertos ON apagados (fin, mac);
CREATE INDEX IF NOT EXISTS ix_apagados_inicio ON apagados (inicio);`);
const JUNTOS = 5 * 60;          // se fueron con menos de 5 min de diferencia
const MIN_GRUPO = 3;            // al menos 3 equipos del mismo AP o sector
const APAGADO_MIN = 5 * 60;     // 5 min o menos apagado no cuenta (un reinicio)
function seguirApagados(ap, t) {
  const est = db.prepare(`SELECT e.*, c.sector, c.zona_id FROM estaciones e JOIN clientes c ON c.id = e.cliente_id AND c.estado = 'activo' WHERE e.antena_id = ?`).all(ap.id);
  const abierto = db.prepare('SELECT * FROM apagados WHERE mac = ? AND fin IS NULL');
  for (const e of est) {
    const como = !e.conectada ? 'antena' : estadoLan(e.lan) === 'desconectado' ? 'lan' : null;
    const a = abierto.get(e.mac);
    if (como && !a) {
      // Se apagó: el momento real es la última vez que se vio bien (si fue hace poco), si no ahora.
      const desde = !e.conectada && e.visto && t - e.visto < 15 * 60 ? e.visto : t;
      const id = Number(db.prepare('INSERT INTO apagados (mac, cliente_id, antena_id, sector, zona_id, como, inicio) VALUES (?,?,?,?,?,?,?)')
        .run(e.mac, e.cliente_id, ap.id, e.sector || null, e.zona_id || null, como, desde).lastInsertRowid);
      agrupar(id);
    } else if (a && !como) {
      if (t - a.inicio <= APAGADO_MIN) db.prepare('DELETE FROM apagados WHERE id = ?').run(a.id);   // fue un reinicio
      else db.prepare('UPDATE apagados SET fin = ? WHERE id = ?').run(t, a.id);
    } else if (a && como && a.como !== como) {
      db.prepare('UPDATE apagados SET como = ? WHERE id = ?').run(como, a.id);
    }
  }
  // Volvió la luz al resto del grupo hace más de 20 min y este sigue apagado: ya no es la luz, es solo este equipo.
  for (const a of db.prepare("SELECT * FROM apagados WHERE fin IS NULL AND antena_id = ? AND causa = 'luz'").all(ap.id)) {
    const otros = db.prepare('SELECT COUNT(*) n, SUM(fin IS NULL) abiertos, MAX(fin) ult FROM apagados WHERE grupo = ? AND id != ?').get(a.grupo, a.id);
    if (otros.n && !otros.abiertos && t - otros.ult > 20 * 60) db.prepare("UPDATE apagados SET causa = 'solo' WHERE id = ?").run(a.id);
  }
  // Uno solo, apagado más de 30 min y no es su costumbre (apagarlo de noche): queda para que la IA le pregunte.
  for (const a of db.prepare("SELECT * FROM apagados WHERE fin IS NULL AND antena_id = ? AND causa = 'solo' AND consultar = 0 AND ? - inicio > 1800").all(ap.id, t)) {
    if (!costumbreNocturna(a.cliente_id, a.inicio)) db.prepare('UPDATE apagados SET consultar = 1 WHERE id = ?').run(a.id);
  }
}
// ¿Se fueron otros del mismo AP o sector casi a la vez? Entonces es un grupo (corte de luz probable).
function agrupar(id) {
  const a = db.prepare('SELECT * FROM apagados WHERE id = ?').get(id);
  const juntos = db.prepare(`SELECT * FROM apagados WHERE id != ? AND ABS(inicio - ?) <= ? AND (antena_id = ? OR (? IS NOT NULL AND sector = ?) OR (? IS NOT NULL AND zona_id = ? AND ? IS NULL))`)
    .all(a.id, a.inicio, JUNTOS, a.antena_id, a.sector, a.sector, a.zona_id, a.zona_id, a.sector);
  if (juntos.length + 1 >= MIN_GRUPO) {
    const g = Math.min(a.id, ...juntos.map((x) => x.grupo || x.id));
    const ids = [a.id, ...juntos.map((x) => x.id)];
    db.prepare(`UPDATE apagados SET grupo = ?, causa = 'luz', consultar = 0 WHERE id IN (${ids.map(() => '?').join(',')}) OR grupo IN (${ids.map(() => '?').join(',')})`).run(g, ...ids, ...ids);
  } else {
    db.prepare("UPDATE apagados SET causa = 'solo' WHERE id = ?").run(a.id);
  }
}
// Hora de RD (0-23) de un momento
const horaRD = (ts) => Number(new Date(ts * 1000).toLocaleString('en-US', { timeZone: 'America/Santo_Domingo', hour: 'numeric', hourCycle: 'h23' }));
const esNoche = (ts) => { const h = horaRD(ts); return h >= 21 || h < 7; };
// El cliente suele apagar de noche: la mayoría de sus apagados sueltos de los últimos 30 días empezaron de noche.
function costumbreNocturna(clienteId, inicio) {
  if (!esNoche(inicio)) return false;
  const h = db.prepare("SELECT inicio FROM apagados WHERE cliente_id = ? AND causa = 'solo' AND fin IS NOT NULL AND inicio > ?").all(clienteId, inicio - 30 * 86400);
  return h.length >= 3 && h.filter((x) => esNoche(x.inicio)).length / h.length >= 0.7;
}
// Para la página: apagados ahora (agrupados) e historial corto con lo aprendido de cada cliente.
function apagadosAhora() {
  return db.prepare(`SELECT p.*, c.nombre cliente, c.codigo, c.telefono, an.nombre ap, e.nombre equipo, e.ip FROM apagados p LEFT JOIN clientes c ON c.id = p.cliente_id
    LEFT JOIN antenas an ON an.id = p.antena_id LEFT JOIN estaciones e ON e.mac = p.mac WHERE p.fin IS NULL ORDER BY p.causa = 'solo', p.grupo, p.inicio`).all();
}
function apagadosResumen(dias = 30) {
  const desde = ahora() - dias * 86400;
  const grupos = db.prepare(`SELECT g.*, an.nombre ap FROM (SELECT grupo, MIN(inicio) inicio, MAX(COALESCE(fin, 0)) fin, SUM(fin IS NULL) abiertos, COUNT(*) n,
      GROUP_CONCAT(DISTINCT sector) sectores, MIN(antena_id) antena_id FROM apagados WHERE grupo IS NOT NULL AND inicio > ? GROUP BY grupo) g
    LEFT JOIN antenas an ON an.id = g.antena_id ORDER BY g.inicio DESC LIMIT 15`).all(desde);
  const clientes = db.prepare(`SELECT p.cliente_id, c.nombre cliente, c.codigo, COUNT(*) veces, SUM(causa = 'solo') solos, SUM(causa = 'luz') luz,
      ROUND(AVG(COALESCE(fin, strftime('%s','now')) - inicio)) dur_media, MAX(inicio) ultimo
    FROM apagados p JOIN clientes c ON c.id = p.cliente_id WHERE inicio > ? GROUP BY p.cliente_id HAVING solos >= 1 ORDER BY solos DESC, veces DESC LIMIT 20`).all(desde)
    .map((x) => ({ ...x, deNoche: (() => { const h = db.prepare("SELECT inicio FROM apagados WHERE cliente_id = ? AND causa = 'solo' AND inicio > ?").all(x.cliente_id, desde); return h.length >= 3 && h.filter((y) => esNoche(y.inicio)).length / h.length >= 0.7; })() }));
  return { grupos, clientes };
}
// Para la IA de WhatsApp (cuando exista): clientes apagados solos que conviene consultar.
function paraConsultar() {
  return db.prepare(`SELECT p.*, c.nombre cliente, c.telefono FROM apagados p JOIN clientes c ON c.id = p.cliente_id WHERE p.fin IS NULL AND p.consultar = 1 AND p.consultado IS NULL`).all();
}

// Ticket de mala señal de un cliente:
//  - si ya tiene uno abierto, solo se anota (sin avisar) que sigue con el problema, como mucho una vez al día;
//  - si no, se crea uno (eso avisa a los técnicos una vez). Si tuvo uno parecido cerrado en los últimos 60 días,
//    el nuevo lo menciona y cita lo que se hizo entonces y su última nota.
function ticketSenal(ap, n) {
  const tk = require('./tickets'), e = n.e, t = ahora(), cat = n.tipo === 'lan' ? 'lan' : 'senal';
  const abierto = db.prepare(`SELECT id, numero FROM tickets WHERE cliente_id = ? AND categoria = ? AND estado IN ('abierto','en_proceso','en_espera') ORDER BY id DESC LIMIT 1`).get(e.cliente_id, cat);
  if (abierto) {
    const ultNota = db.prepare("SELECT MAX(fecha) f FROM ticket_eventos WHERE ticket_id = ? AND tipo = 'nota' AND usuario_id IS NULL").get(abierto.id).f || 0;
    if (t - ultNota > 86400) db.prepare("INSERT INTO ticket_eventos (ticket_id, usuario_id, tipo, texto, fecha) VALUES (?, NULL, 'nota', ?, ?)").run(abierto.id, `${cat === 'lan' ? 'Sigue con el' : 'Sigue con mala señal:'} ${n.txt} (en ${ap.nombre}).`, t);
    db.prepare('UPDATE alertas_calidad SET ticket_id = ? WHERE id = ?').run(abierto.id, n.id);
    return abierto.id;
  }
  const previo = db.prepare(`SELECT id, numero, estado, solucion, resuelto FROM tickets WHERE cliente_id = ? AND categoria = ? AND estado NOT IN ('abierto','en_proceso','en_espera')
    AND COALESCE(resuelto, actualizado, creado) > ? ORDER BY COALESCE(resuelto, actualizado, creado) DESC LIMIT 1`).get(e.cliente_id, cat, t - 60 * 86400);
  let desc = cat === 'lan'
    ? `Detectado automáticamente: la antena del cliente tiene el ${n.txt}, en ${ap.nombre}${e.ip ? ', equipo ' + e.ip : ''}.`
    : `Detectado automáticamente: mala señal sostenida (${n.txt}) en ${ap.nombre}${e.ip ? ', equipo ' + e.ip : ''}.`;
  if (previo) {
    const nota = db.prepare("SELECT texto FROM ticket_eventos WHERE ticket_id = ? AND tipo = 'nota' ORDER BY fecha DESC LIMIT 1").get(previo.id);
    const fecha = previo.resuelto ? new Date(previo.resuelto * 1000).toLocaleDateString('es-DO', { timeZone: 'America/Santo_Domingo', day: 'numeric', month: 'short' }) : '';
    desc += `\n\n⚠ Avería reciente con el mismo problema: ${previo.numero} (${previo.estado}${fecha ? ' el ' + fecha : ''}).`;
    if (previo.solucion) desc += `\nLo que se hizo: «${previo.solucion.slice(0, 400)}»`;
    if (nota && nota.texto && nota.texto !== previo.solucion) desc += `\nÚltima nota: «${nota.texto.slice(0, 400)}»`;
  }
  const nuevo = tk.crear({ cliente_id: e.cliente_id, categoria: cat, prioridad: previo ? 'alta' : 'normal', antena_id: ap.id, descripcion: desc }, null);
  db.prepare('UPDATE alertas_calidad SET ticket_id = ? WHERE id = ?').run(nuevo.id, n.id);
  return nuevo.id;
}

function interesados(routerId) {
  return db.prepare('SELECT u.*, r.permisos rol_permisos, r.sistema FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.activo = 1').all()
    .filter((u) => {
      if (u.sistema) return true;
      let p = permisosDeRol({ permisos: u.rol_permisos, sistema: u.sistema });
      if (u.permisos_propios) { try { p = JSON.parse(u.permisos_propios); } catch { /* rol */ } }
      if (!p.includes('antenas.ver') && !p.includes('tickets.atender')) return false;
      let rs = null; try { rs = u.routers ? JSON.parse(u.routers) : null; } catch { /* todos */ }
      return !routerId || !rs || !rs.length || rs.map(Number).includes(Number(routerId));
    }).map((u) => u.id);
}

function limpiar() {
  const corte = ahora() - GUARDAR_DIAS * 86400;
  db.prepare('DELETE FROM estacion_lecturas WHERE ts < ?').run(corte);
  db.prepare('DELETE FROM ap_carga WHERE ts < ?').run(corte);
  db.prepare('DELETE FROM alertas_calidad WHERE fin IS NOT NULL AND fin < ?').run(ahora() - 60 * 86400);
  db.prepare('DELETE FROM apagados WHERE fin IS NOT NULL AND fin < ?').run(ahora() - 90 * 86400);
}
setInterval(() => paraCadaEmpresa(async () => limpiar()), 6 * 3600 * 1000).unref();

// ---------- para la página ----------
function malaSenal() {
  return db.prepare(`SELECT a.*, e.nombre equipo, e.senal, e.ccq, e.calidad, e.ip, e.id estacion_id, an.nombre ap, an.router_id, c.nombre cliente, c.codigo, c.zona_id
    FROM alertas_calidad a JOIN estaciones e ON e.mac = a.mac JOIN antenas an ON an.id = a.antena_id LEFT JOIN clientes c ON c.id = a.cliente_id
    WHERE a.tipo = 'senal' AND a.fin IS NULL ORDER BY a.peor`).all();
}
function lanMala() {
  return db.prepare(`SELECT a.*, e.nombre equipo, e.ip, e.lan, an.nombre ap, an.router_id, c.nombre cliente, c.codigo, c.zona_id
    FROM alertas_calidad a JOIN estaciones e ON e.mac = a.mac JOIN antenas an ON an.id = a.antena_id LEFT JOIN clientes c ON c.id = a.cliente_id
    WHERE a.tipo = 'lan' AND a.fin IS NULL ORDER BY a.inicio`).all();
}
function cargaAPs() {
  const t = ahora();
  return db.prepare(`SELECT an.id, an.nombre, an.router_id, an.zona_id, an.zonas_extra,
      (SELECT uso FROM ap_carga WHERE antena_id = an.id ORDER BY ts DESC LIMIT 1) uso,
      (SELECT trafico FROM ap_carga WHERE antena_id = an.id ORDER BY ts DESC LIMIT 1) trafico,
      (SELECT capacidad FROM ap_carga WHERE antena_id = an.id ORDER BY ts DESC LIMIT 1) capacidad,
      (SELECT MAX(uso) FROM ap_carga WHERE antena_id = an.id AND ts > ?) pico,
      (SELECT AVG(uso) FROM ap_carga WHERE antena_id = an.id AND ts > ?) promedio,
      (SELECT COUNT(*) FROM estaciones WHERE antena_id = an.id AND conectada = 1) conectados,
      (SELECT COUNT(*) FROM alertas_calidad WHERE tipo = 'senal' AND fin IS NULL AND antena_id = an.id) mala_senal,
      (SELECT inicio FROM alertas_calidad WHERE tipo = 'saturado' AND fin IS NULL AND antena_id = an.id) saturado_desde,
      (SELECT AVG(senal) FROM estaciones WHERE antena_id = an.id AND conectada = 1) senal_prom
    FROM antenas an WHERE an.tipo = 'ap' ORDER BY uso DESC NULLS LAST, an.nombre`).all(t - 86400, t - 86400);
}
function historialAP(antenaId, horas = 24) {
  return db.prepare('SELECT ts, uso, trafico, estaciones FROM ap_carga WHERE antena_id = ? AND ts > ? ORDER BY ts').all(antenaId, ahora() - horas * 3600);
}
function resumen() {
  return {
    senal: db.prepare("SELECT COUNT(*) n FROM alertas_calidad WHERE tipo = 'senal' AND fin IS NULL").get().n,
    saturados: db.prepare("SELECT COUNT(*) n FROM alertas_calidad WHERE tipo = 'saturado' AND fin IS NULL").get().n,
  };
}

// ---------- frecuencias: choques entre tus AP y canal sugerido ----------
const BANDA_5 = [5150, 5850];
function distKm(a, b) {
  if (a.lat == null || b.lat == null) return null;
  const R = 6371, r = (x) => (x * Math.PI) / 180, dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng);
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
// Dos AP "se oyen" si están en la misma torre/router o a menos de 5 km.
const cerca = (a, b) => { const d = distKm(a, b); return d != null ? d < 5 : a.router_id && a.router_id === b.router_id; };
function rango(a) { const c = a.centro || a.frecuencia, w = a.ancho || 20; return [c - w / 2, c + w / 2]; }
// Separación en MHz entre los bordes de dos canales (negativa = se pisan)
const separacion = (a, b) => { const [a1, a2] = rango(a), [b1, b2] = rango(b); return Math.max(a1, b1) > Math.min(a2, b2) ? Math.max(a1, b1) - Math.min(a2, b2) : -(Math.min(a2, b2) - Math.max(a1, b1)); };

function frecuencias() {
  const lista = db.prepare("SELECT id, nombre, tipo, router_id, zona_id, zonas_extra, lat, lng, ultima, enlace_id FROM antenas WHERE tipo IN ('ap', 'ptp')").all()
    .map((a) => { let d = {}; try { d = JSON.parse(a.ultima || '{}'); } catch { /* nada */ } return { ...a, ultima: undefined, frecuencia: d.frecuencia, centro: d.centro, ancho: d.ancho, ruido: d.ruido, potencia: d.potencia, modo: d.modo }; })
    .filter((a) => a.frecuencia > 2000);
  for (const a of lista) {
    a.choques = [];
    for (const b of lista) {
      if (a === b || !cerca(a, b) || Math.abs((a.centro || a.frecuencia) - (b.centro || b.frecuencia)) > 200) continue;
      if (a.enlace_id === b.id || b.enlace_id === a.id) continue; // las dos puntas del mismo enlace van en la misma frecuencia
      const sep = separacion(a, b);
      if (sep < 10) a.choques.push({ id: b.id, nombre: b.nombre, sep, km: distKm(a, b) });
    }
    a.choques.sort((x, y) => x.sep - y.sep);
    a.ruidoAlto = a.ruido != null && a.ruido > -85;
  }
  // Sugerencias de una en una: cada canal sugerido cuenta para el siguiente, así no se vuelven a pisar.
  const plan = new Map(lista.map((a) => [a, { ...a }]));
  const pendientes = lista.filter((a) => a.choques.some((c) => c.sep < 0) || a.ruidoAlto)
    // primero el que más choca (y los AP antes que los enlaces, que son más difíciles de mover)
    .sort((x, y) => (x.tipo === 'ptp') - (y.tipo === 'ptp') || y.choques.filter((c) => c.sep < 0).length - x.choques.filter((c) => c.sep < 0).length);
  for (const a of pendientes) {
    if (a.tipo === 'ptp' && a.enlace_id && pendientes.some((p) => p.id === a.enlace_id && p.sugerida)) continue; // la otra punta ya tiene
    // Si con lo ya sugerido este equipo quedó libre (y no tiene ruido alto), no hace falta moverlo.
    const yo = plan.get(a), aun = [...plan.values()].some((b) => b.id !== a.id && cerca(yo, b) && a.enlace_id !== b.id && b.enlace_id !== a.id && separacion(yo, b) < 0);
    if (!aun && !a.ruidoAlto) continue;
    a.sugerida = sugerir(a, [...plan.values()].filter((p) => p.id !== a.id));
    if (a.sugerida) {
      plan.set(a, { ...a, frecuencia: a.sugerida.frecuencia, centro: a.sugerida.frecuencia });
      const otra = a.enlace_id ? lista.find((x) => x.id === a.enlace_id) : lista.find((x) => x.enlace_id === a.id);
      if (otra) plan.set(otra, { ...otra, frecuencia: a.sugerida.frecuencia, centro: a.sugerida.frecuencia });
    }
  }
  // A los que chocan pero no hace falta moverlos: con qué cambio se arreglan.
  for (const a of lista) {
    if (a.sugerida || !a.choques.some((c) => c.sep < 0)) continue;
    const otro = a.choques.filter((c) => c.sep < 0).map((c) => lista.find((x) => x.id === c.id)).find((x) => x && x.sugerida);
    if (otro) a.seArreglaCon = { id: otro.id, nombre: otro.nombre, frecuencia: otro.sugerida.frecuencia };
  }
  return lista.sort((x, y) => (x.frecuencia || 0) - (y.frecuencia || 0));
}
// Canal que queda más lejos de los AP vecinos, en la misma parte de la banda si se puede
// (las antenas de los clientes suelen tener la lista de búsqueda limitada a esa parte).
const SEGMENTOS = [[5150, 5250], [5250, 5350], [5470, 5725], [5725, 5850]]; // UNII-1, 2, 2C, 3
function sugerir(a, otros) {
  const w = a.ancho || 20, actual = a.centro || a.frecuencia;
  const seg = SEGMENTOS.find(([x, y]) => actual >= x && actual <= y) || [actual - 100, actual + 100];
  const vecinos = otros.filter((b) => cerca(a, b) && a.enlace_id !== b.id && b.enlace_id !== a.id);
  let mejor = null;
  for (let c = seg[0] + w / 2; c <= seg[1] - w / 2; c += 5) {
    if (c + w / 2 > 5600 && c - w / 2 < 5650) continue;      // franja de radares del tiempo: no
    const prueba = { ...a, centro: c, frecuencia: c };
    const sep = vecinos.length ? Math.min(...vecinos.map((b) => separacion(prueba, b))) : 999;
    const puntos = Math.min(sep, 40) - Math.abs(c - actual) / 100;
    if (!mejor || puntos > mejor.puntos) mejor = { frecuencia: c, sep, puntos };
  }
  return mejor && mejor.sep >= 0 && mejor.frecuencia !== actual ? { frecuencia: mejor.frecuencia, sep: mejor.sep } : null;
}

module.exports = { frecuencias, trasLectura, umbrales, malaSenal, lanMala, estadoLan, apagadosAhora, apagadosResumen, paraConsultar, cargaAPs, historialAP, resumen, DEF };
