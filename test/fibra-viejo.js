// Copia del cálculo de potencia anterior, para comparar en las pruebas
const PERDIDA = { fusion: 0.1, splitter: { 2: 3.7, 4: 7.3, 8: 10.5, 16: 13.7, 32: 17.1, 64: 20.5 } };
const num = (x) => { if (x == null || String(x).trim() === '') return null; const n = Number(String(x).replace(',', '.')); return Number.isFinite(n) ? n : null; };
function distancia(a, b) { const R = 6371000, r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r; const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
module.exports = (perdidaSplitter) => { 
function posEnCable(pts, lugar) {
  let mejor = { d: Infinity, pos: 0 }, acum = 0;
  const k = Math.cos(lugar[0] * Math.PI / 180);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], seg = distancia(a, b);
    const ax = (a[1] - lugar[1]) * k, ay = a[0] - lugar[0], bx = (b[1] - lugar[1]) * k, by = b[0] - lugar[0];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], d = distancia(p, lugar);
    if (d < mejor.d) mejor = { d, pos: acum + seg * t };
    acum += seg;
  }
  return mejor.pos;
}
function potencias(elementos, cables, fusiones, tipos) {
  const E = new Map(elementos.map((e) => [e.id, e])), C = new Map(cables.map((c) => [c.id, c])), T = new Map(tipos.map((t) => [t.id, t]));
  const aten = (c) => { const t = T.get(c.tipo_fibra_id); return t ? t.atenuacion : 0.35; };
  const pos = (c, e) => posEnCable(c.puntos, [e.lat, e.lng]);
  const r2 = (x) => Math.round(x * 100) / 100;
  const hilos = {}, naps = {}, enElemento = {}, cola = [];
  const llegar = (cab, h, dbm, eId, origen) => {
    const k = cab + ':' + h, ant = hilos[k];
    if (ant && ant.entrada >= dbm - 0.01) return;
    const c = C.get(cab), e = E.get(eId); if (!c || !e) return;
    const p0 = pos(c, e), lejos = Math.abs(c.metros - p0) >= p0 ? c.metros : 0;
    hilos[k] = { entrada: r2(dbm), salida: r2(dbm - aten(c) * Math.abs(lejos - p0) / 1000), elemento: eId, origen, pos: p0 };
    cola.push(k);
  };
  // salidas de cada OLT
  for (const f of fusiones) {
    const e = E.get(f.elemento_id);
    if (!e || e.tipo !== 'olt' || f.cable_a) continue;
    const d = e.datos || {}, base = num((d.potencias || [])[f.hilo_a - 1]) ?? num(d.potencia) ?? 5;
    llegar(f.cable_b, f.hilo_b, base - PERDIDA.fusion - perdidaSplitter(f.splitter), e.id, `${e.nombre || 'OLT'} · PON ${f.hilo_a}`);
  }
  for (let vuelta = 0; cola.length && vuelta < 20000; vuelta++) {
    const k = cola.shift(), [cab, h] = k.split(':').map(Number), H = hilos[k], c = C.get(cab);
    for (const f of fusiones) {
      let lado = null;
      if (f.cable_a === cab && f.hilo_a === h) lado = 'a'; else if (f.cable_b === cab && f.hilo_b === h) lado = 'b'; else continue;
      if (f.elemento_id === H.elemento && lado === 'b' && !f.cable_a) continue; // es la salida de la OLT por donde entró
      const e = E.get(f.elemento_id); if (!e) continue;
      const aqui = H.entrada - aten(c) * Math.abs(pos(c, e) - H.pos) / 1000;
      (enElemento[e.id] = enElemento[e.id] || []).push({ cable: cab, hilo: h, dbm: r2(aqui) });
      const otroCab = lado === 'a' ? f.cable_b : f.cable_a, otroH = lado === 'a' ? f.hilo_b : f.hilo_a;
      if (!otroCab) { // entra al splitter de la NAP
        if (e.tipo === 'nap') { const sal = aqui - PERDIDA.fusion - perdidaSplitter((e.datos || {}).splitter); if (!naps[e.id] || naps[e.id].entrada < aqui) naps[e.id] = { entrada: r2(aqui), salida: r2(sal), origen: H.origen }; }
        continue;
      }
      llegar(otroCab, otroH, aqui - PERDIDA.fusion - perdidaSplitter(f.splitter), e.id, H.origen);
    }
  }
  for (const k of Object.keys(hilos)) delete hilos[k].pos;
  return { hilos, naps, enElemento };
}

return potencias; };
