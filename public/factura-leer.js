// Saca los datos de una factura a partir de su texto (de un PDF o leído de una foto).
// Pensado para facturas dominicanas: RNC, NCF (B01…, E31…), ITBIS y montos como 1,234.56.
(function (raiz) {
  const MONTO = /(?:RD\$|\$)?\s*(\d{1,3}(?:[,.\s]\d{3})+(?:[.,]\d{1,2})?|\d+[.,]\d{1,2}|\d{1,3}(?:,\d{3})+)(?![\d%])/g;
  function numero(s) {
    s = String(s).replace(/[^\d.,]/g, '');
    if (!s) return null;
    const ultPunto = s.lastIndexOf('.'), ultComa = s.lastIndexOf(',');
    let dec = '';
    if (ultPunto > -1 && ultComa > -1) dec = ultPunto > ultComa ? '.' : ',';
    else if (ultPunto > -1) dec = s.length - ultPunto - 1 <= 2 ? '.' : '';
    else if (ultComa > -1) dec = s.length - ultComa - 1 <= 2 ? ',' : '';
    let ent = s, fr = '';
    if (dec) { const i = s.lastIndexOf(dec); ent = s.slice(0, i); fr = s.slice(i + 1); }
    const n = Number(ent.replace(/[.,]/g, '') + (fr ? '.' + fr : ''));
    return Number.isFinite(n) ? n : null;
  }
  const montos = (l) => [...l.matchAll(MONTO)].map((m) => ({ v: numero(m[1]), i: m.index, t: m[0] })).filter((x) => x.v != null);
  const NO_LINEA = /sub\s*-?\s*total|total|itbis|i\.t\.b\.i\.s|impuesto|descuento|desc\.|cambio|efectivo|tarjeta|pago|balance|devuelta|propina|ley|rnc|ncf|tel[eé]fono|tel\.|fecha|vence|cliente|factura|comprobante|direcci[oó]n|cajero|vendedor|p[aá]gina/i;
  function fecha(t) {
    let m = t.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4}|\d{2})\b/);
    if (m) { let [, d, mm, a] = m; if (a.length === 2) a = '20' + a; if (Number(mm) > 12 && Number(d) <= 12) [d, mm] = [mm, d]; if (Number(mm) <= 12 && Number(d) <= 31) return `${a}-${String(mm).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }
    m = t.match(/\b(20\d{2})[\/\-.](\d{1,2})[\/\-.](\d{1,2})\b/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    m = t.match(/\b(\d{1,2})\s*(?:de\s+)?(ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)[a-z]*\.?\s*(?:de\s+|del\s+)?(\d{4})\b/i);
    if (m) { const mi = MESES.indexOf(m[2].toLowerCase().replace('set', 'sep')) + 1; return `${m[3]}-${String(mi).padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
    return null;
  }
  function leer(texto) {
    const t = String(texto || '').replace(/\r/g, '');
    const lineas = t.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const r = { proveedor: null, rnc: null, ncf: null, numero: null, fecha: null, total: null, itbis: null, subtotal: null, lineas: [] };
    // RNC del que vende: el primero que aparece (el del cliente suele venir después)
    const rnc = t.match(/R\.?\s*N\.?\s*C\.?\s*[:.#]?\s*([\d][\d\s\-]{7,14}\d)/i);
    if (rnc) { const d = rnc[1].replace(/\D/g, ''); if (d.length === 9 || d.length === 11) r.rnc = d; }
    const ncf = t.toUpperCase().replace(/[O](?=\d{2}\d{8})/g, '0').match(/\b([BE]\s?\d{2}\s?\d{8,10})\b/);
    if (ncf) r.ncf = ncf[1].replace(/\s/g, '');
    const num = t.match(/(?:factura|fact\.?|invoice|recibo|orden)\s*(?:n[oº°.]*|#|num(?:ero|\.)?|número)?\s*[:#]?\s*([A-Z]{0,4}-?\d[\w\-]{1,20})/i);
    if (num) r.numero = num[1];
    r.fecha = fecha(t);
    // Totales
    for (const l of lineas) {
      const ms = montos(l); if (!ms.length) continue;
      const v = ms[ms.length - 1].v;
      if (/sub\s*-?\s*total/i.test(l)) r.subtotal = r.subtotal ?? v;
      else if (/itbis|i\.t\.b\.i\.s|impuesto/i.test(l) && !/total/i.test(l)) r.itbis = r.itbis ?? v;
      else if (/total/i.test(l) && !/sub/i.test(l)) r.total = Math.max(r.total || 0, v);
    }
    if (!r.total) { const todos = lineas.flatMap(montos).map((x) => x.v); if (todos.length) r.total = Math.max(...todos); }
    // Proveedor: la primera línea con letras de verdad, antes del RNC y que no sea un encabezado
    for (const l of lineas.slice(0, 8)) {
      if (/factura|comprobante|fecha|rnc|ncf|tel|cliente|direcci|^c\/|calle|av\.|www|@|^\W*$/i.test(l)) continue;
      const letras = (l.match(/[A-Za-zÁÉÍÓÚÑáéíóúñ]/g) || []).length;
      if (letras >= 4 && letras / l.length > 0.5) { r.proveedor = l.replace(/[^\wÁÉÍÓÚÑáéíóúñ&.,\- ]/g, '').trim(); break; }
    }
    // Líneas de artículos: cantidad + descripción + precio + importe (o parecido)
    for (const l of lineas) {
      if (NO_LINEA.test(l)) continue;
      const ms = montos(l); if (!ms.length) continue;
      const desc0 = l.slice(0, ms[0].i);
      const lead = desc0.match(/^\s*(\d+(?:[.,]\d+)?)\s*(?:x|und?s?\.?|uds?\.?|pzas?\.?|pies?|mts?\.?|metros?|rollos?)?\s+(.*)$/i);
      let cant = null, desc = desc0.trim();
      if (lead && /[A-Za-z]/.test(lead[2])) { cant = numero(lead[1]); desc = lead[2].trim(); }
      desc = desc.replace(/^[\W_]+|[\W_]+$/g, '');
      if (!/[A-Za-zÁÉÍÓÚÑáéíóúñ]{3}/.test(desc)) continue;
      let precio = null, importe = null;
      if (ms.length >= 2) { precio = ms[ms.length - 2].v; importe = ms[ms.length - 1].v; if (ms.length >= 3 && cant == null) cant = ms[0].v; }
      else importe = ms[0].v;
      if (cant == null && precio && importe) { const q = importe / precio; if (Math.abs(q - Math.round(q)) < 0.02 && q >= 1) cant = Math.round(q); }
      if (cant == null) cant = 1;
      if (precio == null) precio = importe / cant;
      r.lineas.push({ cantidad: cant, descripcion: desc.slice(0, 120), precio: Math.round(precio * 100) / 100, importe: Math.round((importe ?? precio * cant) * 100) / 100 });
    }
    return r;
  }
  raiz.leerFactura = leer;
  if (typeof module !== 'undefined') module.exports = { leer, numero };
})(typeof window !== 'undefined' ? window : globalThis);
