// Gráficos sencillos en SVG, sin librerías. Línea con cruz y tooltip; barras con tooltip por barra.
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs = {}, padre) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (padre) padre.appendChild(e);
    return e;
  };
  const div = (clase, padre, texto) => {
    const d = document.createElement('div');
    if (clase) d.className = clase;
    if (texto != null) d.textContent = texto;
    if (padre) padre.appendChild(d);
    return d;
  };

  const unidad = (n, base, unidades, dec = 1) => {
    let i = 0;
    n = Number(n) || 0;
    while (Math.abs(n) >= base && i < unidades.length - 1) { n /= base; i++; }
    return `${n.toFixed(i === 0 ? 0 : n < 10 ? dec : n < 100 ? 1 : 0)} ${unidades[i]}`;
  };
  const bps = (n) => unidad(n, 1000, ['bps', 'Kbps', 'Mbps', 'Gbps'], 2);
  const bytes = (n) => unidad(n, 1000, ['B', 'KB', 'MB', 'GB', 'TB'], 2);
  const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const dos = (n) => String(n).padStart(2, '0');
  const tiempo = (modo) => (s) => {
    const d = new Date(s * 1000);
    if (modo === 'hora') return `${dos(d.getHours())}:${dos(d.getMinutes())}`;
    if (modo === 'seg') return `${dos(d.getHours())}:${dos(d.getMinutes())}:${dos(d.getSeconds())}`;
    if (modo === 'dia') return `${d.getDate()} ${MESES[d.getMonth()]}`;
    if (modo === 'diahora') return `${d.getDate()} ${MESES[d.getMonth()]} ${dos(d.getHours())}:${dos(d.getMinutes())}`;
    if (modo === 'mes') return `${MESES[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
    return d.toLocaleString();
  };

  function escalaBonita(max, n = 4, enteros) {
    if (enteros) { max = Math.max(4, max); const e = escalaBonita(max, n); e.paso = Math.max(1, Math.ceil(e.paso)); e.max = e.paso * Math.ceil(max / e.paso); return e; }
    if (!(max > 0)) return { max: 1, paso: 0.25 };
    const bruto = max / n;
    const mag = Math.pow(10, Math.floor(Math.log10(bruto)));
    const f = bruto / mag;
    const paso = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
    return { max: paso * Math.ceil(max / paso), paso };
  }

  function leyenda(cont, series, forma) {
    if (series.length < 2) return;
    const l = div('g-leyenda', cont);
    series.forEach((s) => {
      const it = div('g-ley', l);
      const k = div(forma === 'barra' ? 'g-llave-barra' : 'g-llave', it);
      k.style.background = s.color;
      it.appendChild(document.createTextNode(s.nombre));
    });
  }

  function tabla(cont, cab, filas) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn peq g-ver-tabla';
    b.textContent = 'Ver tabla';
    cont.appendChild(b);
    const w = div('g-tabla tabla-scroll', cont);
    w.hidden = true;
    b.onclick = () => { w.hidden = !w.hidden; b.textContent = w.hidden ? 'Ver tabla' : 'Ocultar tabla'; };
    const t = document.createElement('table');
    const tr = t.createTHead().insertRow();
    cab.forEach((c, i) => { const th = document.createElement('th'); th.textContent = c; if (i) th.className = 'num'; tr.appendChild(th); });
    const tb = t.createTBody();
    filas.forEach((f) => { const r = tb.insertRow(); f.forEach((v, i) => { const c = r.insertCell(); c.textContent = v; if (i) c.className = 'num'; }); });
    w.appendChild(t);
  }

  function lineas(cont, o) {
    const fmt = o.fmtValor || String;
    const fmtT = o.fmtTiempo || tiempo('diahora');
    const fmtEje = o.fmtEje || fmtT;
    cont.innerHTML = '';
    cont.classList.add('g-cont');
    leyenda(cont, o.series, 'linea');
    const lienzo = div('g-lienzo', cont);
    const tip = div('g-tip', lienzo);
    tip.hidden = true;

    function dibujar() {
      [...lienzo.querySelectorAll('svg')].forEach((s) => s.remove());
      const W = Math.max(280, lienzo.clientWidth), H = o.alto || 240;
      const m = { l: 64, r: 12, t: 10, b: 26 };
      const n = o.ts.length;
      const todos = o.series.flatMap((s) => s.valores).filter((v) => v != null);
      let lo = 0, max, paso;
      if (o.negativos) { // valores negativos (dBm): escala de min a max en pasos de 10
        const mn = Math.min(...todos), mx = Math.max(...todos);
        lo = Math.floor((mn - 2) / 10) * 10; max = Math.ceil((mx + 2) / 10) * 10; paso = max - lo > 60 ? 20 : 10;
      } else ({ max, paso } = escalaBonita(Math.max(0, ...todos), 4, o.enteros));
      const x = (i) => m.l + (n <= 1 ? 0 : (i / (n - 1)) * (W - m.l - m.r));
      const y = (v) => H - m.b - ((v - lo) / (max - lo)) * (H - m.t - m.b);
      const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': o.titulo || 'Gráfico' });
      lienzo.insertBefore(svg, tip);
      for (let v = lo; v <= max + 1e-9; v += paso) {
        el('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), class: v === lo ? 'g-base' : 'g-rejilla' }, svg);
        const t = el('text', { x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'g-eje' }, svg);
        t.textContent = fmt(v);
      }
      const marcas = Math.min(n, Math.max(2, Math.floor((W - m.l) / 110)));
      for (let k = 0; k < marcas; k++) {
        const i = Math.round((k / (marcas - 1 || 1)) * (n - 1));
        const t = el('text', { x: x(i), y: H - 6, 'text-anchor': k === 0 ? 'start' : k === marcas - 1 ? 'end' : 'middle', class: 'g-eje' }, svg);
        t.textContent = fmtEje(o.ts[i]);
      }
      o.series.forEach((s) => {
        if (!n) return;
        let ant = null;
        const d = s.valores.map((v, i) => { if (v == null) { ant = null; return ''; } const c = `${ant === null ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; ant = v; return c; }).join('');
        if (o.area !== false && !s.valores.includes(null)) el('path', { d: `${d}L${x(n - 1)},${y(lo)}L${x(0)},${y(lo)}Z`, fill: s.color, opacity: 0.1 }, svg);
        el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
      });
      const cruz = el('line', { y1: m.t, y2: H - m.b, class: 'g-cruz', visibility: 'hidden' }, svg);
      const puntos = o.series.map((s) => el('circle', { r: 4, fill: s.color, stroke: '#fff', 'stroke-width': 2, visibility: 'hidden' }, svg));
      const zona = el('rect', { x: m.l, y: 0, width: W - m.l - m.r, height: H, fill: 'transparent', tabindex: 0 }, svg);
      let actual = -1;
      const mostrar = (i) => {
        if (i < 0 || i >= n) return;
        actual = i;
        cruz.setAttribute('x1', x(i)); cruz.setAttribute('x2', x(i)); cruz.setAttribute('visibility', 'visible');
        puntos.forEach((p, k) => { const v = o.series[k].valores[i]; p.setAttribute('cx', x(i)); p.setAttribute('cy', y(v ?? lo)); p.setAttribute('visibility', v == null ? 'hidden' : 'visible'); });
        tip.innerHTML = '';
        div('g-tip-t', tip, fmtT(o.ts[i]));
        o.series.forEach((s) => {
          const f = div('g-tip-f', tip);
          const k = div('g-llave', f); k.style.background = s.color;
          const v = document.createElement('strong'); v.textContent = s.valores[i] == null ? '—' : fmt(s.valores[i]); f.appendChild(v);
          f.appendChild(document.createTextNode(' ' + s.nombre));
        });
        if (o.extra) o.extra(i).forEach((linea) => div('g-tip-x', tip, linea));
        tip.hidden = false;
        const izq = x(i) + 14 + tip.offsetWidth > W ? x(i) - 14 - tip.offsetWidth : x(i) + 14;
        tip.style.left = `${Math.max(0, izq)}px`;
        tip.style.top = `${m.t}px`;
      };
      const ocultar = () => { tip.hidden = true; cruz.setAttribute('visibility', 'hidden'); puntos.forEach((p) => p.setAttribute('visibility', 'hidden')); };
      zona.addEventListener('pointermove', (e) => {
        const r = svg.getBoundingClientRect();
        const px = ((e.clientX - r.left) / r.width) * W;
        mostrar(Math.round(((px - m.l) / (W - m.l - m.r)) * (n - 1)));
      });
      zona.addEventListener('pointerleave', ocultar);
      zona.addEventListener('blur', ocultar);
      zona.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') mostrar(Math.min(n - 1, actual + 1));
        if (e.key === 'ArrowLeft') mostrar(Math.max(0, actual - 1));
      });
      zona.addEventListener('focus', () => mostrar(actual < 0 ? n - 1 : actual));
    }
    dibujar();
    new ResizeObserver(() => dibujar()).observe(lienzo);
    if (o.tabla !== false) tabla(cont, ['Fecha', ...o.series.map((s) => s.nombre)], o.ts.map((t, i) => [fmtT(t), ...o.series.map((s) => (s.valores[i] == null ? '—' : fmt(s.valores[i])))]).reverse());
  }

  function barras(cont, o) {
    const fmt = o.fmtValor || String;
    cont.innerHTML = '';
    cont.classList.add('g-cont');
    leyenda(cont, o.series, 'barra');
    const lienzo = div('g-lienzo', cont);
    const tip = div('g-tip', lienzo);
    tip.hidden = true;
    function dibujar() {
      [...lienzo.querySelectorAll('svg')].forEach((s) => s.remove());
      const W = Math.max(280, lienzo.clientWidth), H = o.alto || 220;
      const m = { l: 64, r: 8, t: 10, b: 26 };
      const n = o.etiquetas.length, k = o.series.length;
      const { max, paso } = escalaBonita(Math.max(0, ...o.series.flatMap((s) => s.valores)), 4, o.enteros);
      const y = (v) => H - m.b - (v / max) * (H - m.t - m.b);
      const grupo = (W - m.l - m.r) / Math.max(1, n);
      const ancho = Math.max(2, Math.min(28, (grupo * 0.7 - (k - 1) * 2) / k));
      const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': o.titulo || 'Gráfico de barras' });
      lienzo.insertBefore(svg, tip);
      for (let v = 0; v <= max + 1e-9; v += paso) {
        el('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), class: v === 0 ? 'g-base' : 'g-rejilla' }, svg);
        const t = el('text', { x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'g-eje' }, svg);
        t.textContent = fmt(v);
      }
      const cadaCuanto = Math.ceil(n / Math.max(1, Math.floor((W - m.l) / 46)));
      o.etiquetas.forEach((et, i) => {
        const cx = m.l + grupo * i + grupo / 2;
        if (i % cadaCuanto === 0) { const t = el('text', { x: cx, y: H - 6, 'text-anchor': 'middle', class: 'g-eje' }, svg); t.textContent = et; }
        const x0 = cx - (k * ancho + (k - 1) * 2) / 2;
        o.series.forEach((s, j) => {
          const v = s.valores[i] || 0;
          const x = x0 + j * (ancho + 2), yy = y(v), h = H - m.b - yy;
          const r = Math.min(4, ancho / 2, h);
          const d = h <= 0 ? '' : `M${x},${H - m.b}V${yy + r}Q${x},${yy} ${x + r},${yy}H${x + ancho - r}Q${x + ancho},${yy} ${x + ancho},${yy + r}V${H - m.b}Z`;
          if (d) el('path', { d, fill: s.color, class: 'g-barra' }, svg);
          const hit = el('rect', { x: cx - grupo / 2, y: m.t, width: grupo, height: H - m.t - m.b, fill: 'transparent', tabindex: j === 0 ? 0 : -1 }, svg);
          if (j > 0) return;
          const ver = () => {
            tip.innerHTML = '';
            div('g-tip-t', tip, et);
            o.series.forEach((s2) => {
              const f = div('g-tip-f', tip);
              const kk = div('g-llave', f); kk.style.background = s2.color;
              const st = document.createElement('strong'); st.textContent = fmt(s2.valores[i] || 0); f.appendChild(st);
              if (o.series.length > 1) f.appendChild(document.createTextNode(' ' + s2.nombre));
            });
            tip.hidden = false;
            tip.style.left = `${Math.min(W - tip.offsetWidth, Math.max(0, cx - tip.offsetWidth / 2))}px`;
            tip.style.top = `${m.t}px`;
          };
          hit.addEventListener('pointerenter', ver);
          hit.addEventListener('focus', ver);
          hit.addEventListener('pointerleave', () => { tip.hidden = true; });
          hit.addEventListener('blur', () => { tip.hidden = true; });
        });
      });
    }
    dibujar();
    new ResizeObserver(() => dibujar()).observe(lienzo);
    if (o.tabla !== false) tabla(cont, ['', ...o.series.map((s) => s.nombre)], o.etiquetas.map((e, i) => [e, ...o.series.map((s) => fmt(s.valores[i] || 0))]));
  }

  window.Grafico = { lineas, barras, bps, bytes, tiempo, COLORES: { bajada: '#257de0', subida: '#f47230', s3: '#00b894' } };
})();
