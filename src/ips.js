// Rangos de IP de las zonas: "10.20.1.0/24", "10.20.1.2-10.20.1.254" o varios separados por coma.
const aNum = (ip) => {
  const p = String(ip).trim().split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
};
const aIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

// Devuelve [{desde, hasta, cidr}] o lanza error si el texto no es válido.
function partes(rango) {
  const out = [];
  for (const trozo of String(rango || '').split(/[,;\s]+/).filter(Boolean)) {
    let m = trozo.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/);
    if (m) {
      const base = aNum(m[1]), bits = Number(m[2]);
      if (base === null || bits < 8 || bits > 32) throw new Error(`Rango no válido: ${trozo}`);
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      const red = (base & mask) >>> 0, bcast = (red | (~mask >>> 0)) >>> 0;
      // En /24 y similares: sin red, sin broadcast y sin la primera (puerta de enlace del router).
      out.push(bits >= 31 ? { desde: red, hasta: bcast, cidr: true } : { desde: red + 2, hasta: bcast - 1, cidr: true });
      continue;
    }
    m = trozo.match(/^(\d+\.\d+\.\d+\.\d+)-(\d+\.\d+\.\d+\.\d+)$/);
    if (m) {
      const a = aNum(m[1]), b = aNum(m[2]);
      if (a === null || b === null || b < a) throw new Error(`Rango no válido: ${trozo}`);
      out.push({ desde: a, hasta: b, cidr: false });
      continue;
    }
    if (aNum(trozo) !== null) { out.push({ desde: aNum(trozo), hasta: aNum(trozo), cidr: false }); continue; }
    throw new Error(`Rango no válido: ${trozo}. Usa 10.20.1.0/24 o 10.20.1.2-10.20.1.254`);
  }
  return out;
}

function valido(rango) { try { return partes(rango).length > 0; } catch { return false; } }
function total(rango) { try { return partes(rango).reduce((s, p) => s + (p.hasta - p.desde + 1), 0); } catch { return 0; } }
function contiene(rango, ip) {
  const n = aNum(ip);
  if (n === null) return false;
  try { return partes(rango).some((p) => n >= p.desde && n <= p.hasta); } catch { return false; }
}
// Primera IP del rango que no esté en "usadas" (Set de strings).
function siguienteLibre(rango, usadas) {
  for (const p of partes(rango)) {
    for (let n = p.desde, i = 0; n <= p.hasta && i < 65536; n++, i++) {
      const ip = aIp(n);
      if (!usadas.has(ip)) return ip;
    }
  }
  return null;
}
const esIp = (ip) => aNum(ip) !== null;

module.exports = { partes, valido, total, contiene, siguienteLibre, esIp };
