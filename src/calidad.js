// Calidad de la red: avisa de clientes con mala señal (señal o CCQ malos un buen rato) y de AP saturados
// (su tráfico cerca de la capacidad del enlace varias lecturas seguidas). Guarda un historial corto por equipo.
const { db, config, permisosDeRol, registrar } = require('./db');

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

const ahora = () => Math.floor(Date.now() / 1000);
const DEF = { calidad_senal: '-75', calidad_ccq: '70', calidad_uso: '80', calidad_avisar: '1' };
function umbrales() {
  const c = config();
  const n = (k) => Number(c[k] != null && c[k] !== '' ? c[k] : DEF[k]);
  return { senal: n('calidad_senal'), ccq: n('calidad_ccq'), uso: n('calidad_uso'), avisar: (c.calidad_avisar ?? DEF.calidad_avisar) !== '0' };
}
const VENTANA = 30 * 60;     // mala señal sostenida 30 min
const MIN_LECT = 3;          // y al menos 3 lecturas
const SAT_SEGUIDAS = 3;      // AP saturado 3 lecturas seguidas (~6 min)
const GUARDAR_DIAS = 7;

// Se llama después de cada lectura buena de un AP, con sus estaciones ya guardadas.
function trasLectura(ap) {
  const t = ahora(), u = umbrales();
  const est = db.prepare('SELECT * FROM estaciones WHERE antena_id = ? AND conectada = 1').all(ap.id);
  const ins = db.prepare('INSERT OR REPLACE INTO estacion_lecturas (mac, ts, senal, ccq, calidad, bps_bajada, cap_bajada) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const e of est) ins.run(e.mac, t, e.senal, e.ccq, e.calidad, e.bps_bajada, e.cap_bajada);

  // --- carga del AP: tráfico hacia los clientes contra la capacidad típica de sus enlaces ---
  const caps = est.map((e) => e.cap_bajada).filter((x) => x > 0).sort((a, b) => a - b);
  const trafico = est.reduce((a, e) => a + (e.bps_bajada || 0), 0);
  const capacidad = caps.length ? caps[Math.floor(caps.length / 2)] * 1000 : null; // mediana (kbps → bps)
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
    }
  }
  // Las de equipos que ya no están conectados a este AP se cierran.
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
      if (satNueva) tk.avisar(quien, { titulo: `🟠 AP ${ap.nombre} saturado`, texto: satNueva, url: `/calidad?ap=${ap.id}` });
      if (nuevas.length) {
        const nombres = nuevas.map((n) => (n.e.cliente_id ? (db.prepare('SELECT nombre FROM clientes WHERE id = ?').get(n.e.cliente_id) || {}).nombre : null) || n.e.nombre || n.e.mac);
        tk.avisar(quien, {
          titulo: `🟡 ${nuevas.length === 1 ? 'Mala señal' : nuevas.length + ' clientes con mala señal'} en ${ap.nombre}`,
          texto: nuevas.length === 1 ? `${nombres[0]}: ${nuevas[0].txt}` : nombres.slice(0, 5).join(', ') + (nombres.length > 5 ? '…' : ''),
          url: `/calidad?ap=${ap.id}`,
        });
      }
    } catch (e) { console.error('Avisos de calidad:', e.message); }
  }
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
}
setInterval(() => { try { limpiar(); } catch { /* nada */ } }, 6 * 3600 * 1000).unref();

// ---------- para la página ----------
function malaSenal() {
  return db.prepare(`SELECT a.*, e.nombre equipo, e.senal, e.ccq, e.calidad, e.ip, e.id estacion_id, an.nombre ap, an.router_id, c.nombre cliente, c.codigo, c.zona_id
    FROM alertas_calidad a JOIN estaciones e ON e.mac = a.mac JOIN antenas an ON an.id = a.antena_id LEFT JOIN clientes c ON c.id = a.cliente_id
    WHERE a.tipo = 'senal' AND a.fin IS NULL ORDER BY a.peor`).all();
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

module.exports = { trasLectura, umbrales, malaSenal, cargaAPs, historialAP, resumen, DEF };
