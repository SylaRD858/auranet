// Altura del terreno (metros sobre el mar) de un punto, con el servicio gratis de Open-Meteo. Se guarda para no preguntar dos veces.
const { db } = require('./db');
db.exec('CREATE TABLE IF NOT EXISTS altitudes (clave TEXT PRIMARY KEY, metros REAL NOT NULL)');
const clave = (lat, lng) => Number(lat).toFixed(4) + ',' + Number(lng).toFixed(4); // ~11 m

async function de(puntos) {
  const out = puntos.map(() => null), faltan = [];
  puntos.forEach(([lat, lng], i) => {
    if (!isFinite(lat) || !isFinite(lng)) return;
    const r = db.prepare('SELECT metros FROM altitudes WHERE clave = ?').get(clave(lat, lng));
    if (r) out[i] = r.metros; else faltan.push(i);
  });
  for (let k = 0; k < faltan.length; k += 100) {
    const grupo = faltan.slice(k, k + 100);
    const url = 'https://api.open-meteo.com/v1/elevation?latitude=' + grupo.map((i) => Number(puntos[i][0]).toFixed(5)).join(',') + '&longitude=' + grupo.map((i) => Number(puntos[i][1]).toFixed(5)).join(',');
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      (j.elevation || []).forEach((m, n) => {
        const i = grupo[n];
        if (typeof m === 'number' && isFinite(m)) { out[i] = m; db.prepare('INSERT OR REPLACE INTO altitudes (clave, metros) VALUES (?, ?)').run(clave(...puntos[i]), m); }
      });
    } catch (e) { console.error('Altura del terreno:', e.message); }
  }
  return out;
}
module.exports = { de };
