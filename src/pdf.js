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

function facturaPdf(id) {
  const f = db.prepare(`SELECT f.*, c.nombre, c.codigo, c.cedula, c.email, c.saldo_favor, c.telefono, TRIM(COALESCE(c.direccion,'') || CASE WHEN COALESCE(c.sector,'') != '' THEN ', ' || c.sector ELSE '' END) direccion
    FROM facturas f JOIN clientes c ON c.id = f.cliente_id WHERE f.id = ?`).get(Number(id));
  if (!f) return Promise.reject(new Error('Factura no encontrada'));
  const lineas = db.prepare('SELECT * FROM factura_lineas WHERE factura_id = ? ORDER BY orden, id').all(f.id);
  const pagaHasta = f.periodo && !/^0/.test(f.periodo) ? fecha(new Date(new Date(f.vence + 'T12:00:00').getTime() - 864e5).toLocaleDateString('en-CA')) : fecha(f.vence);
  return documento((doc) => {
    const tn = { B01: 'CRÉDITO FISCAL', B02: 'CONSUMO', B14: 'RÉG. ESPECIALES', B15: 'GUBERNAMENTAL' }[f.ncf_tipo];
    encabezado(doc, tn ? `FACTURA DE ${tn}` : 'FACTURA', f.numero || '', [['Fecha', fecha(f.emision)], ['Paga a más tardar', pagaHasta],
      ...(f.ncf_tipo ? [['NCF', f.ncf || 'pendiente'], ...(f.ncf_vence ? [['Válido hasta', fecha(f.ncf_vence)]] : [])] : [])]);
    cliente(doc, f);
    const filas = (lineas.length ? lineas : [{ concepto: f.descripcion, monto: f.monto, cantidad: 1, precio: f.monto }])
      .map((l) => [l.concepto, l.cantidad != null ? Number(l.cantidad) : 1, l.precio != null ? dinero(l.precio) : dinero(l.monto), dinero(l.monto)]);
    tabla(doc, [{ t: 'DESCRIPCIÓN', w: 276 }, { t: 'CANT.', w: 60, a: 'right' }, { t: 'PRECIO', w: 90, a: 'right' }, { t: 'TOTAL', w: 90, a: 'right' }], filas);
    const resta = Math.max(0, (f.monto || 0) - (f.pagado || 0));
    const imp = f.ncf_tipo && f.f_base != null && !lineas.some((l) => l.tipo === 'itbis')
      ? [['Subtotal', dinero(f.f_base)], ...(f.f_itbis ? [['ITBIS', dinero(f.f_itbis)]] : []), ...(f.f_isc ? [['ISC', dinero(f.f_isc)]] : []), ...(f.f_otros ? [['Otros impuestos', dinero(f.f_otros)]] : [])] : [];
    totales(doc, [...imp, ['Total', dinero(f.monto), true], ...(f.pagado ? [['Pagado', dinero(f.pagado)], ['Pendiente', dinero(resta), true]] : [])]);
    if (f.estado === 'pagada') doc.font('Helvetica-Bold').fontSize(14).fillColor('#15803d').text('PAGADA', 48, doc.y - 30, { width: 200 });
    if (f.estado === 'anulada') doc.font('Helvetica-Bold').fontSize(14).fillColor('#b91c1c').text('ANULADA', 48, doc.y - 30, { width: 200 });
    const dp = f.estado === 'anulada' ? 0 : -(db.prepare("SELECT COALESCE(SUM(monto), 0) t FROM cargos WHERE cliente_id = ? AND activo = 1 AND monto < 0 AND tipo = 'una_vez'").get(f.cliente_id).t || 0);
    if ((f.saldo_favor > 0.009 || dp > 0.009) && f.estado !== 'anulada') {
      doc.font('Helvetica').fontSize(9).fillColor('#15803d').text([f.saldo_favor > 0.009 && `Adelanto del cliente para la próxima factura: ${dinero(f.saldo_favor)}.`, dp > 0.009 && `Descuento pendiente: ${dinero(dp)}.`, 'Se usa en sus próximas facturas.'].filter(Boolean).join(' '), 48, doc.y, { width: 516 });
      doc.moveDown(0.6);
    }
    if (f.nota) { doc.font('Helvetica').fontSize(9).fillColor('#334155').text('Nota: ' + f.nota, 48, doc.y, { width: 516 }); doc.moveDown(0.6); }
    pie(doc);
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

module.exports = { facturaPdf, reciboPdf };
