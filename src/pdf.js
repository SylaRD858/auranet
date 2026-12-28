// Factura y recibo en PDF (para adjuntar al correo o descargar). Liviano: pdfkit, sin navegador.
const fs = require('fs');
const PDFDocument = require('pdfkit');
const { db, config, empresaActual } = require('./db');

const fecha = (f) => (f ? String(f).slice(0, 10).split('-').reverse().join('/') : '');
const dinero = (n) => `${config().moneda || 'RD$'} ${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const colorDe = (c) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#1f6feb');
const logo = () => { try { const f = require('./empresas').archivoLogo((empresaActual() || {}).id || 0, 'logo'); return fs.existsSync(f) ? f : null; } catch { return null; } };

function documento(armar) {
  return new Promise((ok, mal) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 48, info: { Producer: config().nombre_empresa || 'Sistema' } });
    // Helvetica solo tiene letras latinas: el \r de los saltos de línea salía como "Ð"
    const texto = doc.text.bind(doc);
    doc.text = (t, ...resto) => texto(typeof t === 'string' ? t.replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, '\n').replace(/[\t\u000b\u00a0]/g, ' ').replace(/[^\n\x20-\x7e\u00a1-\u00ff€•–—‘’“”…]/g, '') : t, ...resto);
    const partes = []; doc.on('data', (b) => partes.push(b)); doc.on('end', () => ok(Buffer.concat(partes))); doc.on('error', mal);
    try { armar(doc); doc.end(); } catch (e) { mal(e); }
  });
}
// Encabezado: logo y datos de la empresa a la izquierda, el título y el número a la derecha
function encabezado(doc, titulo, numero, filasDerecha) {
  const c = config(), color = colorDe(c.fac_color), L = logo();
  let y = 48;
  if (L) { try { doc.image(L, 48, y, { fit: [110, 60] }); } catch { /* logo dañado */ } }
  const x0 = L ? 170 : 48;
  doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(15).text(c.fac_razon_social || c.nombre_empresa || '', x0, y, { width: 230 });
  doc.font('Helvetica').fontSize(9).fillColor('#475569');
  for (const t of [c.fac_lema, c.fac_rnc && 'RNC: ' + c.fac_rnc, c.fac_telefono, c.fac_email, c.fac_web].filter(Boolean)) doc.text(t, x0, doc.y, { width: 230 });
  doc.font('Helvetica-Bold').fontSize(titulo.length > 14 ? 13 : 20).fillColor(color).text(titulo, 380, y, { width: 184, align: 'right' });
  doc.font('Helvetica').fontSize(10).fillColor('#0f172a').text(numero, 380, doc.y, { width: 184, align: 'right' });
  doc.fontSize(9).fillColor('#475569');
  for (const [a, b] of filasDerecha) doc.text(`${a}: ${b}`, 380, doc.y + 1, { width: 184, align: 'right' });
  doc.y = Math.max(doc.y, y + 70) + 14;
  doc.moveTo(48, doc.y).lineTo(564, doc.y).strokeColor(color).lineWidth(2).stroke();
  doc.moveDown(0.8);
}
function cliente(doc, cl) {
  const y = doc.y;
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#64748b').text('CLIENTE', 48, y);
  doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text(cl.nombre || '', 48, doc.y + 2, { width: 300 });
  doc.font('Helvetica').fontSize(9).fillColor('#334155');
  for (const t of [`Código: ${cl.codigo || ''}`, cl.cedula && 'Cédula/RNC: ' + cl.cedula, cl.telefono && 'Tel.: ' + cl.telefono, cl.email && config().fac_mostrar_email !== '0' && 'Correo: ' + cl.email, cl.direccion].filter(Boolean)) doc.text(t, 48, doc.y, { width: 300 });
  doc.moveDown(1);
}
function tabla(doc, cols, filas) {
  const color = colorDe(config().fac_color), anchos = cols.map((c) => c.w), xs = anchos.reduce((a, w, i) => (a.push(i ? a[i - 1] + anchos[i - 1] : 48), a), []);
  let y = doc.y;
  doc.rect(48, y, 516, 20).fill(color);
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#ffffff');
  cols.forEach((c, i) => doc.text(c.t, xs[i] + 6, y + 6, { width: c.w - 12, align: c.a || 'left' }));
  y += 20; doc.font('Helvetica').fontSize(9.5).fillColor('#0f172a');
  for (const f of filas) {
    const alto = Math.max(18, doc.heightOfString(String(f[0]), { width: cols[0].w - 12 }) + 8);
    if (y + alto > 720) { doc.addPage(); y = 48; }
    cols.forEach((c, i) => doc.text(String(f[i] ?? ''), xs[i] + 6, y + 5, { width: c.w - 12, align: c.a || 'left' }));
    y += alto; doc.moveTo(48, y).lineTo(564, y).strokeColor('#e2e8f0').lineWidth(0.7).stroke();
  }
  doc.y = y + 8;
}
function totales(doc, filas) {
  for (const [a, b, fuerte] of filas) {
    const y = doc.y;
    doc.font(fuerte ? 'Helvetica-Bold' : 'Helvetica').fontSize(fuerte ? 12 : 10).fillColor('#0f172a');
    doc.text(a, 330, y, { width: 120, align: 'right' }); doc.text(b, 452, y, { width: 112, align: 'right' });
    doc.y = y + (fuerte ? 18 : 15);
  }
  doc.moveDown(0.6);
}
function pie(doc) {
  const c = config(), formas = String(c.fac_formas_pago || '').split('\n').map((x) => x.trim()).filter(Boolean);
  if (formas.length || c.fac_oficina) {
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#0f172a').text(c.fac_titulo_pagos || 'FORMAS DE PAGO', 48, doc.y);
    doc.font('Helvetica').fontSize(9).fillColor('#334155');
    for (const f of formas) doc.text(f, 48, doc.y, { width: 516 });
    if (c.fac_oficina) doc.text('Oficina: ' + c.fac_oficina, 48, doc.y, { width: 516 });
    doc.moveDown(0.8);
  }
  if (c.fac_notas) { doc.font('Helvetica').fontSize(8.5).fillColor('#64748b').text(c.fac_notas, 48, doc.y, { width: 516 }); doc.moveDown(0.6); }
  if (c.fac_gracias) doc.font('Helvetica-Oblique').fontSize(10).fillColor(colorDe(c.fac_color)).text(c.fac_gracias, 48, doc.y, { width: 516, align: 'center' });
}

// Quita la velocidad entre paréntesis ("FO 20MB (25M/5M)" → "FO 20MB"): el nombre del plan ya lo dice
const sinVel = (t) => String(t || '').replace(/\s*\(\s*\d+(?:[.,]\d+)?\s*[kmg]?\s*\/\s*\d+(?:[.,]\d+)?\s*[kmg]?\s*\)/gi, '');
// La factura en PDF sale igual que la plantilla que se ve en pantalla (cajas, tabla, totales, formas de pago y notas)
function facturaPdf(id) {
  const f = db.prepare(`SELECT f.*, c.nombre, c.codigo, c.cedula, c.email, c.saldo_favor, c.telefono, z.nombre zona,
    TRIM(COALESCE(c.direccion,'') || CASE WHEN COALESCE(c.sector,'') != '' THEN CASE WHEN COALESCE(c.direccion,'') != '' THEN ', ' ELSE '' END || c.sector ELSE '' END) direccion
    FROM facturas f JOIN clientes c ON c.id = f.cliente_id LEFT JOIN zonas z ON z.id = c.zona_id WHERE f.id = ?`).get(Number(id));
  if (!f) return Promise.reject(new Error('Factura no encontrada'));
  const fac = require('./facturacion');
  const lineas = db.prepare('SELECT * FROM factura_lineas WHERE factura_id = ? ORDER BY orden, id').all(f.id);
  const otros = fac.esOtros ? fac.esOtros(f) : /^0/.test(f.periodo || '');
  const periodoTxt = /^\d{4}-\d{2}/.test(f.periodo || '') ? `${fac.nombrePeriodo(f.periodo)} (${fac.rangoPeriodo(f.periodo)})` : '';
  const limite = new Date(new Date(f.vence + 'T12:00:00').getTime() - 864e5).toLocaleDateString('en-CA');
  const fechaPago = `${String(f.vence).slice(0, 7)}-01`;
  const pagos = db.prepare(`SELECT pg.fecha, pf.monto, u.nombre cobrador FROM pago_factura pf JOIN pagos pg ON pg.id = pf.pago_id
    LEFT JOIN usuarios u ON u.id = pg.usuario_id WHERE pf.factura_id = ? AND pg.anulado = 0 ORDER BY pg.fecha`).all(f.id);
  const c = config(), ac = colorDe(c.fac_color), L = logo();
  const din = (x) => (x < 0 ? '-' + dinero(-x) : dinero(x));
  return documento((doc) => {
    const X = 48, W = 516, mitad = (W - 10) / 2;
    // ola de arriba
    doc.save().fillColor(ac).opacity(0.75).path('M0 0 H612 V14 C490 48 360 50 252 31 C160 15 77 14 0 31 Z').fill().restore();
    doc.save().fillColor(ac).path('M0 0 H612 V6 C497 34 367 37 260 22 C168 8 84 6 0 20 Z').fill().restore();
    const caja = (x, y, w, h) => doc.rect(x, y, w, h).lineWidth(0.8).strokeColor('#cbd5e1').stroke();
    // 1) logo + empresa
    let y = 62;
    const yL0 = y + 10; let yL = yL0;
    if (L) { try { const tam = Math.min(mitad - 30, (Number(c.fac_logo_tam) || 200) * 0.75); doc.image(L, X + (mitad - tam) / 2, yL, { fit: [tam, 90], align: 'center' }); yL += 94; } catch { /* logo dañado */ } }
    else { doc.font('Helvetica-Bold').fontSize(18).fillColor('#14213d').text(c.nombre_empresa || '', X + 10, yL, { width: mitad - 20, align: 'center' }); yL = doc.y + 6; }
    if (c.fac_cobertura) { doc.font('Helvetica-Bold').fontSize(10).fillColor('#374151').text(c.fac_cobertura, X + 10, yL, { width: mitad - 20, align: 'center' }); yL = doc.y; }
    const xE = X + mitad + 10; let yE = y + 12;
    doc.font('Helvetica-BoldOblique').fontSize(12).fillColor('#111827').text(c.fac_razon_social || c.nombre_empresa || '', xE + 10, yE, { width: mitad - 20, align: 'center' }); yE = doc.y + 4;
    doc.font('Helvetica').fontSize(10).fillColor('#111827');
    for (const t of [c.fac_lema, c.fac_rnc && 'RNC: ' + c.fac_rnc, c.fac_telefono, c.fac_email, c.fac_web].filter(Boolean)) { doc.text(t, xE + 10, yE, { width: mitad - 20 }); yE = doc.y + 1; }
    const h1 = Math.max(yL, yE) - y + 10;
    caja(X, y, mitad, h1); caja(xE, y, mitad, h1);
    // 2) cliente + datos de la factura
    y += h1 + 8; let yC = y + 9;
    const linea = (x, yy, partes, w) => { doc.text('', x, yy); partes.forEach(([t, est, col], k) => doc.font(est || 'Helvetica').fontSize(est === 'chico' ? 8.5 : 10).fillColor(col || '#1f2937').text(t, k ? undefined : x, k ? undefined : yy, { width: w, continued: k < partes.length - 1 })); return doc.y + 1.5; };
    doc.font('Helvetica');
    yC = linea(X + 10, yC, [['Cliente: ', 'Helvetica', '#4b5563'], [f.nombre || '', 'Helvetica-Bold', ac], [` (${f.codigo || ''})`, 'Helvetica', '#4b5563']], mitad - 20);
    yC = linea(X + 10, yC, [['Cel.: '], [f.telefono || '', 'Helvetica-Bold']], mitad - 20);
    if (f.direccion) yC = linea(X + 10, yC, [['Dirección: ' + f.direccion]], mitad - 20);
    if (f.cedula) yC = linea(X + 10, yC, [[(String(f.cedula).replace(/\D/g, '').length === 9 ? 'RNC' : 'Cédula') + ': ' + f.cedula]], mitad - 20);
    if (f.email && c.fac_mostrar_email !== '0') yC = linea(X + 10, yC, [['Correo: ' + f.email]], mitad - 20);
    if (f.zona) yC = linea(X + 10, yC, [['Zona: ' + f.zona]], mitad - 20);
    let yF = y + 9; const g = '#4b5563';
    const tn = { B01: 'Factura de Crédito Fiscal', B02: 'Factura de Consumo', B14: 'Factura de Regímenes Especiales', B15: 'Comprobante Gubernamental' };
    if (f.ncf_tipo) { yF = linea(xE + 10, yF, [[tn[f.ncf_tipo] || 'Comprobante fiscal', 'Helvetica-Bold', ac]], mitad - 20); yF = linea(xE + 10, yF, [['NCF: ', 'Helvetica', g], [f.ncf || 'pendiente', 'Helvetica-Bold']], mitad - 20); if (f.ncf_vence) yF = linea(xE + 10, yF, [['Válido hasta: ' + fecha(f.ncf_vence), 'Helvetica', g]], mitad - 20); }
    doc.font('Helvetica-Bold').fontSize(10).fillColor(ac).text('Factura ' + (f.numero || ''), xE + 10, yF, { width: mitad - 20, underline: true }); yF = doc.y + 1.5;
    yF = linea(xE + 10, yF, [['Fecha de emisión: ' + fecha(f.emision), 'Helvetica', g]], mitad - 20);
    if (otros) yF = linea(xE + 10, yF, [['Pagar a más tardar: ', 'Helvetica', g], [fecha(f.vence), 'Helvetica-Bold']], mitad - 20);
    else {
      yF = linea(xE + 10, yF, [['Fecha de pago: ', 'Helvetica', g], [fecha(fechaPago), 'Helvetica-Bold']], mitad - 20);
      yF = linea(xE + 10, yF, [['Fecha de vencimiento: ', 'Helvetica', g], [fecha(limite), 'Helvetica-Bold']], mitad - 20);
      yF = linea(xE + 10, yF, [[`Suspensión: ${fecha(f.vence)} 12:00 a.m.`, 'Helvetica', g]], mitad - 20);
    }
    const est = f.estado === 'pagada' ? 'Pagada' : f.estado === 'anulada' ? 'Anulada' : f.estado === 'financiada' ? 'Financiada (se paga en cuotas)' : f.pagado > 0 ? 'Abonada, pendiente de pago' : 'Pendiente de pago';
    yF = linea(xE + 10, yF, [['Estado: ', 'Helvetica', g], [est, 'Helvetica-Bold']], mitad - 20);
    const h2 = Math.max(yC, yF) - y + 8;
    caja(X, y, mitad, h2); caja(xE, y, mitad, h2);
    if (f.estado === 'pagada' || f.estado === 'anulada') {
      const col = f.estado === 'pagada' ? '#16a34a' : '#dc2626';
      doc.save().rotate(-14, { origin: [470, y + 20] }).opacity(0.75).rect(415, y + 2, 120, 34).lineWidth(3).strokeColor(col).stroke()
        .font('Helvetica-Bold').fontSize(22).fillColor(col).text(f.estado === 'pagada' ? 'PAGADA' : 'ANULADA', 415, y + 9, { width: 120, align: 'center' }).restore();
    }
    // 3) tabla
    y += h2 + 10;
    const cols = [{ t: 'DESCRIPCIÓN', w: 296 }, { t: 'PRECIO', w: 80 }, { t: 'CANTIDAD', w: 60 }, { t: 'TOTAL', w: 80 }];
    const xs = cols.reduce((a, cc, k) => (a.push(k ? a[k - 1] + cols[k - 1].w : X), a), []);
    doc.rect(X, y, W, 20).fillAndStroke('#e5e7eb', '#d1d5db');
    doc.font('Helvetica-Bold').fontSize(9).fillColor(ac);
    cols.forEach((cc, k) => doc.text(cc.t, xs[k], y + 6, { width: cc.w, align: 'center' }));
    y += 20;
    const extras = otros ? lineas.filter((l) => l.tipo === 'descuento' || l.tipo === 'itbis') : [];
    const pre = (l) => (l.tipo === 'plan' && c.fac_concepto ? c.fac_concepto + (f.zona ? ': ' + f.zona : '') + ' · ' : '');
    const filas = lineas.length ? lineas.filter((l) => !extras.includes(l)).map((l, k) => [pre(l) + sinVel(l.concepto).replace(/^Internet /, 'Plan de Internet: ') + (k === 0 && periodoTxt ? ' · ' + periodoTxt : ''),
      din(l.precio != null ? l.precio : l.monto), Number(l.cantidad != null ? l.cantidad : 1).toLocaleString('es-DO', { maximumFractionDigits: 2 }), din(l.monto)])
      : [[(c.fac_concepto || '') + (f.zona ? ': ' + f.zona : '') + ' · ' + sinVel(f.descripcion).replace(/^Internet /, 'Plan de Internet: '), dinero(f.monto), '1', dinero(f.monto)]];
    doc.font('Helvetica').fontSize(9.5).fillColor('#1f2937');
    for (const fl of filas) {
      const alto = Math.max(22, doc.heightOfString(fl[0], { width: cols[0].w - 12 }) + 10);
      if (y + alto > 740) { doc.addPage(); y = 48; }
      cols.forEach((cc, k) => { doc.rect(xs[k], y, cc.w, alto).lineWidth(0.7).strokeColor('#d1d5db').stroke(); doc.fillColor('#1f2937').text(fl[k], xs[k] + 6, y + (k ? (alto - 11) / 2 : 5), { width: cc.w - 12, align: k ? 'center' : 'left' }); });
      y += alto;
    }
    // 4) totales
    y += 6;
    const tot = [];
    if (extras.length) { tot.push(['SUBTOTAL', dinero(lineas.filter((l) => !extras.includes(l)).reduce((t, l) => t + l.monto, 0))]); for (const l of extras) tot.push([String(l.concepto).toUpperCase(), din(l.monto)]); }
    else if (f.ncf_tipo && f.f_base != null) { tot.push(['SUBTOTAL', dinero(f.f_base)]); if (f.f_itbis) tot.push(['ITBIS', dinero(f.f_itbis)]); if (f.f_isc) tot.push(['ISC', dinero(f.f_isc)]); if (f.f_otros) tot.push(['OTROS IMPUESTOS', dinero(f.f_otros)]); }
    else {
      const sub = lineas.filter((l) => l.monto > 0).reduce((t, l) => t + l.monto, 0), desc = lineas.filter((l) => l.monto < 0).reduce((t, l) => t + l.monto, 0);
      tot.push(['SUBTOTAL', dinero(lineas.length ? sub : f.monto)]);
      if (desc < 0) tot.push(['DESCUENTO', '-' + dinero(-desc)]);
      if (c.fac_mostrar_impuestos === '1' && !f.ncf_tipo) { if (!(desc < 0)) tot.push(['DESCUENTO', dinero(0)]); tot.push(['IMPUESTOS 0 %', dinero(0)]); }
    }
    if (f.pagado > 0 && f.estado !== 'anulada') tot.push(['PAGADO', '-' + dinero(f.pagado)]);
    tot.push(['TOTAL A PAGAR', dinero(f.estado === 'anulada' || f.estado === 'financiada' ? 0 : f.monto - f.pagado), true]);
    const xv = X + W - 100;
    for (const [a, b, fuerte] of tot) {
      if (y + 22 > 760) { doc.addPage(); y = 48; }
      doc.rect(xv, y, 100, 20).lineWidth(0.7).strokeColor('#d1d5db').stroke();
      doc.font(fuerte ? 'Helvetica-Bold' : 'Helvetica').fontSize(fuerte ? 10 : 9).fillColor(fuerte ? ac : '#1f2937');
      doc.text(a, X, y + 6, { width: W - 108, align: 'right' }); doc.text(b, xv, y + 6, { width: 100, align: 'center' });
      y += 22;
    }
    doc.y = y + 6;
    // 5) adelanto, nota, pagos
    const chico = (t) => { doc.font('Helvetica').fontSize(8.5).fillColor('#4b5563').text(t, X, doc.y, { width: W }); doc.moveDown(0.3); };
    const dp = f.estado === 'anulada' ? 0 : -(db.prepare("SELECT COALESCE(SUM(monto), 0) t FROM cargos WHERE cliente_id = ? AND activo = 1 AND monto < 0 AND tipo = 'una_vez'").get(f.cliente_id).t || 0);
    if ((f.saldo_favor > 0.009 || dp > 0.009) && f.estado !== 'anulada') chico([f.saldo_favor > 0.009 && `Adelanto del cliente para la próxima factura: ${dinero(f.saldo_favor)}.`, dp > 0.009 && `Descuento pendiente: ${dinero(dp)}.`, 'Se usa en sus próximas facturas.'].filter(Boolean).join(' '));
    if (f.nota) chico('Nota: ' + f.nota);
    if (pagos.length) chico('Pagos recibidos: ' + pagos.map((p) => `${fecha(p.fecha)} ${dinero(p.monto)}`).join(' · '));
    // 6) formas de pago, atendido por, gracias y notas
    if (c.fac_formas_pago || c.fac_oficina) {
      doc.moveDown(0.6).font('Helvetica-Bold').fontSize(15).fillColor('#374151').text(c.fac_titulo_pagos || 'FORMAS DE PAGO', X, doc.y, { width: W }); doc.moveDown(0.3);
      if (c.fac_formas_pago) doc.font('Helvetica').fontSize(10).fillColor('#1f2937').text(c.fac_formas_pago, X, doc.y, { width: W });
      if (c.fac_oficina) { doc.moveDown(0.4); doc.font('Helvetica-Bold').fontSize(10).fillColor('#1f2937').text('Oficina: ', X, doc.y, { continued: true }).font('Helvetica').text(c.fac_oficina, { width: W }); }
    }
    if (c.fac_mostrar_atendido === '1') { doc.moveDown(0.9); const q = pagos.length && pagos[pagos.length - 1].cobrador; doc.font('Helvetica-Bold').fontSize(10).fillColor('#1f2937').text('Atendido por: ', X, doc.y, { continued: true }).font('Helvetica').text(q || '______________________________'); }
    if (c.fac_gracias) { doc.moveDown(0.9); doc.font('Helvetica-BoldOblique').fontSize(10.5).fillColor('#1f2937').text(c.fac_gracias, X, doc.y, { width: W, align: 'center' }); }
    if (c.fac_notas) { doc.moveDown(0.6); doc.font('Helvetica').fontSize(8.5).fillColor('#1f2937').text(c.fac_notas, X, doc.y, { width: W, align: 'justify' }); }
    // círculos de abajo a la derecha (como la plantilla)
    const pg = doc.page; doc.save();
    doc.circle(pg.width - 32, pg.height - 32, 40).fill('#bfe6fb'); doc.circle(pg.width - 17, pg.height - 47, 22).fill('#5cc3f0'); doc.circle(pg.width - 40, pg.height - 14, 14).fill('#1592d6');
    doc.restore();
  });
}
function reciboPdf(id) {
  const p = db.prepare(`SELECT pg.*, c.nombre, c.codigo, c.cedula, c.telefono, c.direccion, u.nombre cobrador FROM pagos pg JOIN clientes c ON c.id = pg.cliente_id
    LEFT JOIN usuarios u ON u.id = pg.usuario_id WHERE pg.id = ?`).get(Number(id));
  if (!p) return Promise.reject(new Error('Pago no encontrado'));
  let fs_ = []; try { fs_ = db.prepare('SELECT f.numero, f.descripcion, pf.monto FROM pago_factura pf JOIN facturas f ON f.id = pf.factura_id WHERE pf.pago_id = ?').all(p.id); } catch { /* sin detalle */ }
  const d = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(monto - pagado), 0) t FROM facturas WHERE cliente_id = ? AND estado = 'pendiente'").get(p.cliente_id);
  return documento((doc) => {
    encabezado(doc, 'RECIBO', '#' + String(p.id).padStart(6, '0'), [['Fecha', fecha(p.fecha)], ['Método', p.metodo || '']]);
    cliente(doc, p);
    tabla(doc, [{ t: 'APLICADO A', w: 336 }, { t: 'FACTURA', w: 90 }, { t: 'MONTO', w: 90, a: 'right' }],
      fs_.length ? fs_.map((f) => [f.descripcion, f.numero || '', dinero(f.monto)]) : [[p.nota || 'Pago', '', dinero(p.monto)]]);
    totales(doc, [['Pagado', dinero(p.monto), true], ['Te queda por pagar', d.n ? dinero(d.t) : dinero(0)]]);
    doc.font('Helvetica').fontSize(9).fillColor('#334155');
    for (const t of [p.referencia && 'Referencia: ' + p.referencia, p.cobrador && 'Recibido por: ' + p.cobrador].filter(Boolean)) doc.text(t, 48, doc.y, { width: 516 });
    doc.moveDown(0.8); pie(doc);
  });
}

module.exports = { facturaPdf, reciboPdf, sinVel };
