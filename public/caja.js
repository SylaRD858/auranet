// Caja de fibra gráfica: la NAP, mufa u OLT "abierta". Cada cable es un cuadro con sus hilos de colores; los splitters van
// al centro y el splitter de la NAP abajo. Se conecta tocando un hilo (o puerto) y luego otro. Lo que lleva potencia parpadea.
(function () {
  const X = () => window.fibraCaja;
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let raiz = null, eid = null, sel = null;

  const css = document.createElement('style');
  css.textContent = `
  #cj{position:fixed;inset:0;z-index:1250;background:var(--fondo,#f1f5f9);display:flex;flex-direction:column;font-size:13px}
  #cj .cj-top{display:flex;align-items:center;gap:6px;padding:8px 10px;background:var(--tarjeta,#fff);border-bottom:1px solid var(--borde,#e2e8f0);flex-wrap:wrap}
  #cj .cj-top h3{margin:0;flex:1;font-size:16px;min-width:120px}
  #cj .cj-scroll{flex:1;overflow:auto;-webkit-overflow-scrolling:touch}
  #cj .cj-lienzo{position:relative;display:grid;grid-template-columns:minmax(116px,1fr) minmax(84px,.85fr) minmax(116px,1fr);gap:16px 24px;padding:12px 12px 90px 10px;min-width:370px;align-items:start}
  #cj .cj-col{display:flex;flex-direction:column;gap:14px;min-width:0}
  #cj .cj-svg{position:absolute;left:0;top:0;pointer-events:none;overflow:visible}
  #cj .cj-svg path{pointer-events:stroke;cursor:pointer}
  #cj .cj-caja{background:var(--tarjeta,#fff);border:1px solid var(--borde,#e2e8f0);border-radius:10px;box-shadow:0 1px 3px #0001;min-width:0}
  #cj .cj-cab-h{padding:6px 8px;border-bottom:1px solid var(--borde,#e2e8f0);display:flex;gap:6px;align-items:flex-start}
  #cj .cj-cab-h b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #cj .cj-cab-h small{color:#64748b;display:block;line-height:1.25}
  #cj .cj-tubo{padding:3px 8px;background:#f8fafc;border-top:1px solid var(--borde,#e2e8f0);cursor:pointer;color:#475569;font-size:12px;user-select:none}
  #cj .cj-h{display:flex;align-items:center;gap:5px;height:26px;padding:0 0 0 8px;cursor:pointer;position:relative}
  #cj .der .cj-h{flex-direction:row-reverse;padding:0 8px 0 0}
  #cj .cj-num{width:18px;text-align:right;color:#475569;font-variant-numeric:tabular-nums;font-size:12px}
  #cj .der .cj-num{text-align:left}
  #cj .cj-linea{flex:1;height:5px;border-radius:3px;border:1px solid #0002;min-width:16px}
  #cj .cj-db{font-size:11px;white-space:nowrap;font-variant-numeric:tabular-nums}
  #cj .cj-p{width:14px;height:14px;border-radius:50%;border:2px solid #94a3b8;background:#fff;flex:none;box-sizing:border-box;margin-right:-7px}
  #cj .der .cj-p{margin-right:0;margin-left:-7px}
  #cj .cj-p.usado{border-color:#334155;background:#334155}
  #cj .cj-h.sel{background:#dbeafe}
  #cj .cj-h.odf{padding:0 0 0 6px} #cj .cj-orden{display:inline-flex;gap:3px;margin-right:4px} #cj .cj-orden .btn{padding:2px 7px} #cj .cj-libre{opacity:.6;border-top:1px dashed var(--borde,#e2e8f0)} #cj .cj-spl > .cj-cab-h{flex-wrap:wrap;row-gap:4px} #cj .cj-spl > .cj-cab-h > div:first-child{min-width:90px} @media (max-width:600px){#cj .cj-pw{display:none}}
  #cj .cj-h.sel .cj-p{border-color:#2563eb;background:#2563eb;box-shadow:0 0 0 4px #2563eb44}
  /* la potencia corre en su dirección: rayitas que avanzan por el hilo y por la línea */
  #cj .cj-linea.viva{background-image:repeating-linear-gradient(90deg,#ffffffd0 0 4px,transparent 4px 12px);background-size:12px 100%;animation:cjflujo .8s linear infinite}
  #cj .cj-linea.viva.izq{animation-direction:reverse}
  @keyframes cjflujo{from{background-position:0 0}to{background-position:12px 0}}
  #cj path.flujo{animation:cjraya .8s linear infinite;pointer-events:none}
  @keyframes cjraya{to{stroke-dashoffset:-16}}
  #cj .cj-spl{width:100%;max-width:200px;align-self:center;min-width:0}
  #cj .cj-spl .cj-h span{min-width:0;overflow:hidden;text-overflow:ellipsis}
  #cj .cj-spl .cj-h{padding:0 8px}
  #cj .cj-spl .cj-h.ent{flex-direction:row}
  #cj .cj-spl .cj-h.ent .cj-p{margin:0 0 0 -15px}
  #cj .cj-spl .cj-h.sal{flex-direction:row}
  #cj .cj-spl .cj-h.sal .cj-p{margin:0 -15px 0 0}
  #cj .cj-nap{grid-column:1/-1;margin-top:18px}
  #cj .cj-nap .cj-h.ent{justify-content:center;height:30px}
  #cj .cj-nap .cj-h.ent .cj-p{position:absolute;top:-8px;left:50%;margin:0 0 0 -7px}
  #cj .cj-puertos{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:6px;padding:8px}
  #cj .cj-puerto{border:1px solid var(--borde,#e2e8f0);border-radius:8px;padding:5px 6px;min-width:0}
  #cj .cj-puerto a,#cj .cj-puerto small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #cj .cj-barra{position:fixed;left:50%;bottom:12px;transform:translateX(-50%);width:min(560px,calc(100% - 20px));background:#0f172a;color:#fff;border-radius:12px;padding:10px 12px;display:flex;gap:8px;align-items:center;box-shadow:0 10px 30px #0005;z-index:1251}
  #cj .cj-barra .btn{flex:none}
  #cj .cj-barra span{flex:1;min-width:0}
  #cj .cj-dlg{position:fixed;inset:0;background:#0f172a66;display:grid;place-items:center;z-index:1260;padding:12px}
  #cj .cj-dlg > div{background:var(--tarjeta,#fff);border-radius:12px;padding:14px;width:min(440px,100%);max-height:90vh;overflow:auto;box-sizing:border-box;min-width:0;max-width:calc(100vw - 24px)} #cj .cj-dlg .campo{min-width:0} #cj .cj-dlg select{width:100%;min-width:0;max-width:100%}
  #cj .cj-vacio{border:1px dashed #cbd5e1;border-radius:10px;padding:10px;color:#64748b;text-align:center}
  #cj .cj-largo{display:flex;align-items:center;gap:4px;font-size:11px;white-space:nowrap;color:#475569;margin-top:3px;cursor:pointer}
  #cj .cj-largo input{margin:0}
  #cj .cj-cola{flex:none;width:22px;min-width:22px}
  /* teléfono: tres columnas apretadas; el splitter compacto para que sus puntos no queden encima de los del cable */
  @media (max-width:640px){
    #cj .cj-lienzo{grid-template-columns:minmax(104px,1fr) 128px minmax(104px,1fr);gap:16px 26px;min-width:400px;padding:12px 12px 90px 10px}
    #cj .cj-spl .cj-h{padding:0 6px;gap:3px}
    #cj .cj-spl .cj-h small.perd{display:none}
    #cj .cj-spl .cj-cola{width:12px;min-width:12px}
    #cj .cj-spl .cj-cab-h small{display:none}
    #cj .cj-mas small{display:none}
  }
  #cj .cj-mas{max-width:200px;align-self:center;background:transparent;cursor:pointer;font:inherit;font-weight:600;color:#2563eb;width:100%}
  #cj .cj-mas:hover{background:#eff6ff;border-color:#93c5fd}
  #cj .cj-mas small{font-weight:400;color:#64748b}
  #cj .cj-p{touch-action:none;cursor:grab}
  #cj .cj-h.meta{background:#dcfce7}
  `;
  document.head.append(css);

  const D = () => X().D;
  const cajaE = () => D().elementos.find((x) => x.id === eid);
  const fusAqui = () => D().fusiones.filter((f) => f.elemento_id === eid);
  const puntas = () => (D().potencia.puntas || {})[eid] || {};
  const cablesAqui = () => (D().cajas || {})[eid] || [];
  const cable = (id) => D().cables.find((c) => c.id === id);
  const deLargo = (cab) => { const x = cablesAqui().find((y) => y.cable === cab); return !!(x && x.pasa); };
  const spl = (id) => (D().splitters || []).find((s) => s.id === id);
  const nomCab = (c) => (c ? c.nombre || D().CABLES[c.tipo] + ' #' + c.id : '?');
  const colorHilo = (n) => X().colorHilo(n);

  // clave de una punta de una fusión; las fusiones viejas (sin lado) se dibujan en el lado que entra (a) o el que sale (b)
  function clave(f, s) {
    const cab = s === 'a' ? f.cable_a : f.cable_b, h = s === 'a' ? f.hilo_a : f.hilo_b;
    let lado = s === 'a' ? f.lado_a : f.lado_b;
    if (cab > 0) {
      if (!lado) { const x = cablesAqui().find((y) => y.cable === cab), l = x ? x.lados : ['ini']; lado = l.length === 1 ? l[0] : s === 'a' ? 'ini' : 'fin'; }
      return 'c:' + cab + ':' + h + ':' + lado;
    }
    if (cab < 0) return 's:' + -cab + ':' + h;
    return cajaE().tipo === 'olt' ? 'pon:' + h : 'nap';
  }
  const fusionDe = (k) => fusAqui().find((f) => clave(f, 'a') === k || clave(f, 'b') === k);
  function pot(k) {
    const P = puntas(); if (P[k] != null) return P[k];
    const m = /^c:(\d+):(\d+):/.exec(k); return m ? P['c:' + m[1] + ':' + m[2] + ':x'] ?? null : null;
  }
  // Colores de las colas: desbalanceado entra blanco, la rama chica (menos potencia) azul y la grande rojo;
  // balanceado entra blanco y las salidas siguen el código de colores (1 azul, 2 naranja, 3 verde…; la 13 vuelve a azul)
  const COLA = { ent: '#f4f4f4', chica: '#1f6feb', grande: '#d64545' };
  function colorPunta(k) {
    const p = desdeClave(k);
    if (p.t === 'c') return colorHilo(p.hilo).hex;
    if (p.t === 's' && spl(p.id) && spl(p.id).odf) return colorHilo(p.puerto > 1000 ? p.puerto - 1000 : p.puerto).hex; // el ODF lleva el código de colores por puerto
    if (p.t === 's') { const s = spl(p.id), desb = s && /\//.test(s.tipo); if (!desb) return p.puerto ? colorHilo(p.puerto).hex : COLA.ent; return p.puerto === 0 ? COLA.ent : p.puerto === 1 ? COLA.chica : COLA.grande; }
    return p.t === 'pon' ? '#16a34a' : '#64748b';
  }
  const cola = (k, q) => '<span class="cj-linea cj-cola' + (q != null ? ' viva' : '') + '" style="background-color:' + colorPunta(k) + '"></span>';
  const dbm = (x) => (x == null ? '' : (x > 0 ? '+' : '') + x.toFixed(1));
  const desdeClave = (k) => { const p = k.split(':');
    if (p[0] === 'c') return { t: 'c', cable: +p[1], hilo: +p[2], lado: p[3] };
    if (p[0] === 's') return { t: 's', id: +p[1], puerto: +p[2] };
    if (p[0] === 'pon') return { t: 'pon', n: +p[1] };
    return { t: 'nap' }; };
  function nombrePunta(k) {
    const p = desdeClave(k);
    if (p.t === 'c') { const c = cable(p.cable); return 'Hilo ' + p.hilo + ' (' + colorHilo(p.hilo).nombre + ') · ' + esc(nomCab(c)) + ' · ' + (p.lado === 'ini' ? 'lado A' : 'lado B'); }
    if (p.t === 's' && spl(p.id) && spl(p.id).odf) { const s = spl(p.id); return esc(s.nombre || s.tipo) + ' · puerto ' + (p.puerto > 1000 ? p.puerto - 1000 + ' (atrás)' : p.puerto + ' (frente)'); }
    if (p.t === 's') { const s = spl(p.id); return 'Splitter ' + esc(s ? s.tipo : '') + ' · ' + (p.puerto ? 'salida ' + p.puerto : 'entrada'); }
    if (p.t === 'pon') { const o = oltDeSlot(Math.floor(p.n / 1000)); return (o ? esc(nomOlt(o)) + ' · ' : '') + 'PON ' + (p.n % 1000); }
    return 'Splitter de la NAP';
  }

  // extremos de cable: los que traen la luz a la izquierda, los demás a la derecha
  function extremos() {
    const ll = (D().potencia.llegan || {})[eid] || {}, out = [];
    for (const x of cablesAqui()) for (const lado of x.lados) {
      const c = cable(x.cable); if (!c) continue;
      const entra = ll[x.cable] ? ll[x.cable] === lado : lado === 'ini';
      out.push({ c, lado, hacia: x.hacia[lado], entra, solo: x.lados.length === 1, d: x.d });
    }
    return out;
  }
  const textoExt = (x) => (x.entra ? 'Entra' : 'Sale') + (x.hacia ? (x.entra ? ' desde ' : ' hacia ') + esc(x.hacia) : x.solo ? (x.lado === 'fin' ? ' · el cable empieza aquí' : ' · el cable termina aquí') : ' · lado ' + (x.lado === 'ini' ? 'A' : 'B'));

  function filaHilo(k, n, lineaColor, texto, derecha) {
    const q = pot(k), u = !!fusionDe(k);
    // las rayitas corren hacia el punto si la luz entra a la caja por este hilo, y se alejan si sale
    const llega = !!(((D().potencia.entran || {})[eid] || {})[k]), izq = derecha ? llega : !llega;
    return '<div class="cj-h' + (sel === k ? ' sel' : '') + '" data-k="' + k + '"><span class="cj-num">' + texto + '</span><span class="cj-linea' + (q != null ? ' viva' + (izq ? ' izq' : '') : '') + '" style="background-color:' + lineaColor + '"></span>'
      + '<span class="cj-db" style="color:' + X().colorDbm(q) + '">' + dbm(q) + '</span><i class="cj-p' + (u ? ' usado' : '') + '" data-k="' + k + '"></i></div>';
  }
  function cuadroCable(x, abiertos) {
    const c = x.c, n = c.hilos, tubos = Math.ceil(n / 12);
    let h = '<div class="cj-caja"><div class="cj-cab-h"><div style="flex:1;min-width:0"><b title="' + esc(nomCab(c)) + '">' + esc(nomCab(c)) + '</b><small>' + textoExt(x) + '</small><small>' + n + ' hilos</small>'
      + (!x.solo && x.entra ? '<label class="cj-largo" title="Márcalo si el cable pasa cerca sin entrar a la caja: sus hilos siguen derecho"><input type="checkbox" data-largo="' + c.id + '"' + (deLargo(c.id) ? ' checked' : '') + (X().puedeEditar() ? '' : ' disabled') + '> Pasa de largo</label>' : '')
      + (!x.solo && !x.entra && deLargo(c.id) ? '<small style="color:#b45309">Pasa de largo: los hilos siguen derecho</small>' : '') + '</div>'
      + (X().puedeEditar() ? '<button type="button" class="btn peq" data-parear="' + c.id + ':' + x.lado + '" title="Parear fibra a fibra">⇄</button>' : '') + '</div>';
    for (let t = 1; t <= tubos; t++) {
      const desde = (t - 1) * 12 + 1, hasta = Math.min(n, t * 12);
      const llave = c.id + ':' + x.lado + ':' + t;
      let usado = false; for (let i = desde; i <= hasta; i++) { const k = 'c:' + c.id + ':' + i + ':' + x.lado; if (fusionDe(k) || pot(k) != null || sel === k) usado = true; }
      const abierto = tubos === 1 || (abiertos[llave] ?? (usado || t === 1));
      if (tubos > 1) h += '<div class="cj-tubo" data-tubo="' + llave + '" data-ab="' + (abierto ? 1 : 0) + '">' + (abierto ? '▾' : '▸') + ' Tubo ' + t + ' · ' + colorHilo(t).nombre + ' (' + desde + '–' + hasta + ')' + (usado ? ' •' : '') + '</div>';
      if (abierto) for (let i = desde; i <= hasta; i++) h += filaHilo('c:' + c.id + ':' + i + ':' + x.lado, i, colorHilo(i).hex, i, !x.entra);
    }
    return h + '</div>';
  }
  function cuadroSplitter(s) {
    const ent = 's:' + s.id + ':0', fam = /^(\d+)\/(\d+)$/.exec(s.tipo);
    let h = '<div class="cj-caja cj-spl"><div class="cj-cab-h"><div style="flex:1"><b>Splitter ' + esc(s.tipo) + '</b><small>' + (s.nombre ? esc(s.nombre) : fam ? 'desbalanceado' : 'balanceado') + '</small></div>'
      + (X().puedeEditar() ? flechas(s) + '<button type="button" class="btn peq" data-bspl="' + s.id + '" title="Quitar splitter">✕</button>' : '') + '</div>';
    h += '<div class="cj-h ent' + (sel === ent ? ' sel' : '') + '" data-k="' + ent + '"><i class="cj-p' + (fusionDe(ent) ? ' usado' : '') + '" data-k="' + ent + '"></i>' + cola(ent, pot(ent)) + '<span style="flex:1">Entrada</span><span class="cj-db" style="color:' + X().colorDbm(pot(ent)) + '">' + dbm(pot(ent)) + '</span></div>';
    // en el desbalanceado la rama grande (roja) va arriba y la chica (azul) abajo, que es la que baja al splitter de la NAP
    const orden = fam ? [2, 1] : Array.from({ length: s.salidas }, (_, i) => i + 1);
    for (const k of orden) {
      const kk = 's:' + s.id + ':' + k, q = pot(kk), et = fam ? (k === 1 ? Math.min(+fam[1], +fam[2]) : Math.max(+fam[1], +fam[2])) + ' %' : k + ' · ' + colorHilo(k).nombre;
      h += '<div class="cj-h sal' + (sel === kk ? ' sel' : '') + '" data-k="' + kk + '"><span style="flex:1;white-space:nowrap">' + et + ' <small class="perd" style="color:#64748b">−' + s.perdidas[k - 1] + '</small></span><span class="cj-db" style="color:' + X().colorDbm(q) + '">' + dbm(q) + '</span>' + cola(kk, q) + '<i class="cj-p' + (fusionDe(kk) ? ' usado' : '') + '" data-k="' + kk + '"></i></div>';
    }
    return h + '</div>';
  }
  const oltDeSlot = (slot) => ((cajaE().datos || {}).olts || []).find((o) => (o.slot || 0) === slot);
  const nomOlt = (o) => { const x = (D().olts || []).find((y) => y.id === o.olt_id); return o.nombre || (x ? x.nombre : 'OLT ' + ((o.slot || 0) + 1)); };
  function cuadroOlt(e) {
    return ((e.datos || {}).olts || []).map((o) => {
      const n = o.puertos || 8, x = (D().olts || []).find((y) => y.id === o.olt_id);
      let h = '<div class="cj-caja cj-spl"><div class="cj-cab-h"><div style="flex:1;min-width:0"><b>' + esc(nomOlt(o)) + '</b><small>' + n + ' PON' + (x ? ' · ' + x.en_linea + '/' + x.total + ' ONU en línea' : ' · sin unir al sistema') + '</small></div></div>';
      for (let i = 1; i <= n; i++) { const k = 'pon:' + ((o.slot || 0) * 1000 + i), q = (o.potencias || [])[i - 1] ?? o.potencia ?? 5, u = !!fusionDe(k);
        h += '<div class="cj-h sal' + (sel === k ? ' sel' : '') + '" data-k="' + k + '"><span style="flex:1;white-space:nowrap"><span class="cj-pw">PON </span>' + i + '</span><span class="cj-linea' + (u ? ' viva' : '') + '" style="background-color:#16a34a;max-width:24px"></span><span class="cj-db" style="color:#15803d">' + dbm(Number(q)) + '</span><i class="cj-p' + (u ? ' usado' : '') + '" data-k="' + k + '"></i></div>'; }
      return h + '</div>';
    }).join('');
  }
  // ODF en la central: caja chica con los puertos usados y uno libre; "Abrir" muestra todos sus puertos ordenados
  const odfUsado = (s, i) => !!(fusionDe('s:' + s.id + ':' + i) || fusionDe('s:' + s.id + ':' + (1000 + i)));
  function filaOdf(s, i) {
    const kf = 's:' + s.id + ':' + i, kb = 's:' + s.id + ':' + (1000 + i), q = pot(kb) ?? pot(kf);
    return '<div class="cj-h odf' + (sel === kf || sel === kb ? ' sel' : '') + '"><i class="cj-p' + (fusionDe(kf) ? ' usado' : '') + '" data-k="' + kf + '" data-lado="l" style="margin-right:6px"></i><span style="flex:1">Puerto ' + i + '</span>'
      + '<span class="cj-linea' + (q != null ? ' viva' : '') + '" style="background-color:' + colorHilo(i).hex + ';max-width:22px;margin-right:4px" title="' + colorHilo(i).nombre + '"></span>'
      + '<span class="cj-db" style="color:' + X().colorDbm(q) + '">' + dbm(q) + '</span><i class="cj-p' + (fusionDe(kb) ? ' usado' : '') + '" data-k="' + kb + '" data-lado="r"></i></div>';
  }
  function cuadroOdf(s) {
    const usados = []; for (let i = 1; i <= s.odf; i++) if (odfUsado(s, i)) usados.push(i);
    let libre = 0; for (let i = 1; i <= s.odf; i++) if (!odfUsado(s, i)) { libre = i; break; }
    let h = '<div class="cj-caja cj-spl"><div class="cj-cab-h"><div style="flex:1"><b>' + esc(s.nombre || s.tipo) + '</b><small>' + usados.length + ' de ' + s.odf + ' puertos usados</small></div>'
      + '<button type="button" class="btn peq" data-odf-abrir="' + s.id + '" title="Ver todos sus puertos">Abrir</button>'
      + (X().puedeEditar() ? flechas(s) + '<button type="button" class="btn peq" data-bspl="' + s.id + '" title="Quitar ODF">✕</button>' : '') + '</div>';
    h += usados.map((i) => filaOdf(s, i)).join('');
    if (libre && X().puedeEditar()) h += '<div class="cj-libre">' + filaOdf(s, libre) + '</div>';
    if (!usados.length && !libre) h += '<div class="cj-vacio" style="margin:6px">Sin puertos</div>';
    return h + '</div>';
  }
  // Puntas libres de la caja para elegir en el ODF abierto
  function puntasLibres() {
    const e = cajaE(), g = { pon: [], spl: [], cab: [] };
    for (const o of (e.datos || {}).olts || []) for (let i = 1; i <= (o.puertos || 8); i++) { const k = 'pon:' + ((o.slot || 0) * 1000 + i); if (!fusionDe(k)) g.pon.push([k, nomOlt(o) + ' · PON ' + i]); }
    for (const x of (D().splitters || []).filter((y) => y.elemento_id === eid && !y.odf)) for (let i = 0; i <= x.salidas; i++) { const k = 's:' + x.id + ':' + i; if (!fusionDe(k)) g.spl.push([k, 'Splitter ' + x.tipo + ' · ' + (i ? 'salida ' + i : 'entrada')]); }
    for (const x of extremos()) for (let i = 1; i <= x.c.hilos; i++) { const k = 'c:' + x.c.id + ':' + i + ':' + x.lado; if (!fusionDe(k)) g.cab.push([k, nomCab(x.c) + ' · hilo ' + i + ' ' + colorHilo(i).nombre + (extremos().filter((y) => y.c.id === x.c.id).length > 1 ? (x.lado === 'ini' ? ' · lado A' : ' · lado B') : '')]); }
    return g;
  }
  function abrirOdf(id) {
    const s = spl(id); if (!s) return;
    const otra = (k) => { const f = fusionDe(k); if (!f) return null; const o = clave(f, 'a') === k ? clave(f, 'b') : clave(f, 'a'); return o; };
    const corto = (k) => { const p = desdeClave(k); if (p.t === 'pon') { const o = oltDeSlot(Math.floor(p.n / 1000)); return 'PON ' + (p.n % 1000) + (o ? ' · ' + esc(nomOlt(o)) : ''); } if (p.t === 'c') { const c = cable(p.cable); return esc(nomCab(c)) + ' · h' + p.hilo; } return nombrePunta(k); };
    let usados = 0; for (let i = 1; i <= s.odf; i++) if (odfUsado(s, i)) usados++;
    const tiles = Array.from({ length: s.odf }, (_, n) => { const i = n + 1, kf = 's:' + s.id + ':' + i, kb = 's:' + s.id + ':' + (1000 + i), fr = otra(kf), at = otra(kb), q = pot(kb) ?? pot(kf);
      return '<div class="cj-puerto" data-odf-p="' + i + '" style="cursor:pointer;border-left:5px solid ' + colorHilo(i).hex + ';' + (fr || at ? 'border-color:#86efac;border-left-color:' + colorHilo(i).hex + ';background:#f0fdf4' : '') + '"><div style="display:flex;justify-content:space-between;gap:4px"><b title="' + colorHilo(i).nombre + '">' + i + ' <small style="font-weight:400;color:#64748b">' + colorHilo(i).nombre + '</small></b>' + (q != null ? '<small style="color:' + X().colorDbm(q) + '">' + dbm(q) + '</small>' : '') + '</div>'
        + '<small style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="Frente">▶ ' + (fr ? corto(fr) : '<span style="color:#94a3b8">libre</span>') + '</small>'
        + '<small style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="Atrás">◀ ' + (at ? corto(at) : '<span style="color:#94a3b8">libre</span>') + '</small></div>'; }).join('');
    dialogo('<div style="display:flex;align-items:center;gap:8px"><h3 style="margin:0;flex:1">' + esc(s.nombre || s.tipo) + '</h3>' + (X().puedeEditar() ? '<button type="button" class="btn peq" data-odf-parear>⇄ Parear</button>' : '') + '<button type="button" class="btn peq" data-x>✕</button></div>'
      + '<p class="ayuda" style="margin:4px 0 0">' + usados + ' de ' + s.odf + ' usados · ▶ frente (lo que viene de la OLT) · ◀ atrás (el cable que sale)' + (X().puedeEditar() ? ' · toca un puerto para conectarlo' : '') + '</p>'
      + '<div class="cj-puertos" style="padding:8px 0;max-height:65vh;overflow:auto">' + tiles + '</div>', (d) => {
      d.firstChild.style.maxWidth = '720px'; d.firstChild.style.width = 'min(720px, calc(100vw - 24px))';
      const pb = d.querySelector('[data-odf-parear]'); if (pb) pb.onclick = () => { d.remove(); parear('o:' + s.id + ':f'); };
      if (X().puedeEditar()) d.querySelectorAll('[data-odf-p]').forEach((t) => (t.onclick = () => { d.remove(); puertoOdf(s.id, Number(t.dataset.odfP)); }));
    });
  }
  function puertoOdf(id, i) {
    const s = spl(id), g = puntasLibres(), lados = [['f', 'Frente', 's:' + id + ':' + i, ['pon', 'spl', 'cab']], ['b', 'Atrás', 's:' + id + ':' + (1000 + i), ['cab', 'spl', 'pon']]];
    const GRUPO = { pon: 'Puertos PON', spl: 'Splitters', cab: 'Cables' };
    const parte = ([c, t, k, orden]) => { const f = fusionDe(k);
      if (f) { const o = clave(f, 'a') === k ? clave(f, 'b') : clave(f, 'a'); return '<div class="campo"><label>' + t + '</label><div style="display:flex;gap:6px;align-items:center"><span style="flex:1">' + nombrePunta(o) + '</span><button type="button" class="btn peq rojo" data-quitar="' + f.id + '">Desconectar</button></div></div>'; }
      return '<div class="campo"><label>' + t + '</label><div style="display:flex;gap:6px"><select data-lado-odf="' + c + '" style="flex:1;min-width:0"><option value="">— libre —</option>'
        + orden.filter((x) => g[x].length).map((x) => '<optgroup label="' + GRUPO[x] + '">' + g[x].map(([v, n]) => '<option value="' + v + '">' + n + '</option>').join('') + '</optgroup>').join('') + '</select><button type="button" class="btn peq prim" data-con="' + c + '">Conectar</button></div></div>'; };
    dialogo('<h3 style="margin-top:0">' + esc(s.nombre || s.tipo) + ' · puerto ' + i + '</h3>' + lados.map(parte).join('') + '<div class="ayuda" id="cj-err" style="color:#b91c1c"></div>'
      + '<div class="pie-form"><button type="button" class="btn" data-volver>Volver al ODF</button></div>', (d) => {
      const listo = async () => { d.remove(); await recargar(); puertoOdf(id, i); };
      d.querySelector('[data-volver]').onclick = () => { d.remove(); abrirOdf(id); };
      d.querySelectorAll('[data-quitar]').forEach((b) => (b.onclick = async () => { const r = await X().post('/fibra/fusiones/' + b.dataset.quitar + '/borrar'); if (r.error) return (d.querySelector('#cj-err').textContent = r.error); listo(); }));
      d.querySelectorAll('[data-con]').forEach((b) => (b.onclick = async () => {
        const c = b.dataset.con, v = d.querySelector('[data-lado-odf="' + c + '"]').value; if (!v) return (d.querySelector('#cj-err').textContent = 'Elige qué conectar');
        const r = await X().post('/fibra/conectar', { elemento_id: eid, a: desdeClave(lados.find((x) => x[0] === c)[2]), b: desdeClave(v) });
        if (r.error) return (d.querySelector('#cj-err').textContent = r.error); listo(); }));
    });
  }
  // ▲▼ para cambiar el orden de los componentes del medio
  function flechas(s) {
    const l = (D().splitters || []).filter((x) => x.elemento_id === eid); if (l.length < 2) return '';
    const i = l.findIndex((x) => x.id === s.id);
    return '<span class="cj-orden">' + (i > 0 ? '<button type="button" class="btn peq" data-mspl="' + s.id + ':-1" title="Subir">▲</button>' : '') + (i < l.length - 1 ? '<button type="button" class="btn peq" data-mspl="' + s.id + ':1" title="Bajar">▼</button>' : '') + '</span>';
  }
  function cuadroNap(e) {
    const d = e.datos || {}, n = d.puertos || 8, q = D().potencia.naps[e.id], cl = D().enNap.filter((c) => c.nap_id === e.id);
    let h = '<div class="cj-caja cj-nap"><div class="cj-h ent' + (sel === 'nap' ? ' sel' : '') + '" data-k="nap"><i class="cj-p' + (fusionDe('nap') ? ' usado' : '') + '" data-k="nap"></i>'
      + '<b>Splitter de la NAP ' + esc(d.splitter || '1x' + n) + '</b>' + (d.splitter ? '' : '&nbsp;<small style="color:#b45309" title="No se le ha puesto el tipo de splitter: se calcula como 1x' + n + ' por sus puertos">(estimado)</small>') + '&nbsp;<span class="cj-db" style="color:' + X().colorDbm(q && q.entrada) + '">' + (q ? 'llega ' + dbm(q.entrada) : 'sin potencia') + '</span>' + (q ? '&nbsp;→&nbsp;<span class="cj-db" style="color:' + X().colorDbm(q.salida) + '">sale ' + dbm(q.salida) + '</span>' : '') + '</div>';
    h += '<div class="cj-puertos">' + Array.from({ length: n }, (_, i) => { const c = cl.find((x) => x.nap_puerto === i + 1);
      return '<div class="cj-puerto" data-puerto="' + (i + 1) + '" style="cursor:' + (X().puedeEditar() ? 'pointer' : 'default') + ';' + (c ? 'border-color:#86efac;background:#f0fdf4' : '') + '"><div style="display:flex;justify-content:space-between;gap:4px"><b>' + (i + 1) + '</b>' + (q ? '<small style="display:inline;color:' + X().colorDbm(q.salida) + '" title="Potencia estimada que le llega a la ONU por este puerto">' + dbm(q.salida) + ' dBm</small>' : '') + '</div>' + (c ? '<span style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#166534;font-weight:600">' + esc(c.nombre) + '</span>' : '<small style="color:#94a3b8">Libre</small>') + '</div>'; }).join('') + '</div>';
    return h + '</div>';
  }

  const abiertos = {};
  function pintar() {
    const e = cajaE(); if (!e) return cerrarCaja();
    const ex = extremos(), izq = ex.filter((x) => x.entra), der = ex.filter((x) => !x.entra);
    const sp = (D().splitters || []).filter((s) => s.elemento_id === eid), pe = X().puedeEditar();
    const scroll = raiz.querySelector('.cj-scroll'), sy = scroll ? scroll.scrollTop : 0, sx = scroll ? scroll.scrollLeft : 0;
    raiz.innerHTML = '<div class="cj-top"><h3>' + esc(e.nombre || D().TIPOS[e.tipo] + ' #' + e.id) + ' <small style="font-weight:400;color:#64748b">' + D().TIPOS[e.tipo] + '</small></h3>'
      + (pe && e.tipo === 'olt' ? '<button type="button" class="btn peq" data-a="odf">＋ ODF</button>' : '') + (pe ? '<button type="button" class="btn peq" data-a="spl">＋ Splitter</button><button type="button" class="btn peq" data-a="parear">⇄ Parear</button>' : '')
      + '<button type="button" class="btn peq" data-a="cerrar">✕</button></div>'
      + '<div class="cj-scroll"><div class="cj-lienzo"><svg class="cj-svg"></svg>'
      + '<div class="cj-col izq">' + (e.tipo === 'olt' ? cuadroOlt(e) + izq.map((x) => cuadroCable(x, abiertos)).join('') : izq.map((x) => cuadroCable(x, abiertos)).join('') || '<div class="cj-vacio">Ningún cable trae potencia aquí</div>') + '</div>'
      + '<div class="cj-col cj-cen">' + sp.map((x) => (x.odf ? cuadroOdf(x) : cuadroSplitter(x))).join('') + (pe && e.tipo === 'olt' && !sp.some((x) => x.odf) ? '<button type="button" class="cj-vacio cj-mas" data-a="odf">＋ Agregar ODF<br><small>si el PON pasa por un patch panel</small></button>' : '') + (pe ? '<button type="button" class="cj-vacio cj-mas" data-a="spl">＋ ' + (sp.length ? 'Otro splitter' : 'Agregar splitter') + '<br><small>desbalanceado o balanceado</small></button>' : '') + '</div>'
      + '<div class="cj-col der">' + (der.map((x) => cuadroCable(x, abiertos)).join('') || '<div class="cj-vacio">Ningún cable sale de aquí. Dibuja en el mapa el cable que pasa o sale de esta caja (hasta 30 m).</div>') + '</div>'
      + (e.tipo === 'nap' ? cuadroNap(e) : '') + '</div></div>' + (pe ? '<div class="cj-barra" hidden></div>' : '');
    const s2 = raiz.querySelector('.cj-scroll'); s2.scrollTop = sy; s2.scrollLeft = sx;
    raiz.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => ({ cerrar: cerrarCaja, spl: nuevoSplitter, odf: nuevoOdf, parear: () => parear() })[b.dataset.a]()));
    raiz.querySelectorAll('[data-mspl]').forEach((b) => (b.onclick = async () => { const [id, dir] = b.dataset.mspl.split(':'); const r = await X().post('/fibra/splitters/' + id + '/mover', { dir: Number(dir) }); if (r.error) return aviso(esc(r.error)); recargar(); }));
    raiz.querySelectorAll('[data-odf-abrir]').forEach((b) => (b.onclick = () => abrirOdf(Number(b.dataset.odfAbrir))));
    raiz.querySelectorAll('[data-tubo]').forEach((t) => (t.onclick = () => { abiertos[t.dataset.tubo] = t.dataset.ab !== '1'; pintar(); }));
    if (pe) raiz.querySelectorAll('[data-puerto]').forEach((t) => (t.onclick = () => puertoNap(Number(t.dataset.puerto))));
    raiz.querySelectorAll('[data-largo]').forEach((c) => (c.onchange = async () => { const r = await X().post('/fibra/pasa', { elemento_id: eid, cable: Number(c.dataset.largo), pasa: c.checked }); if (r.error) return aviso(esc(r.error)); recargar(); }));
    raiz.querySelectorAll('[data-parear]').forEach((b) => (b.onclick = () => parear(b.dataset.parear)));
    raiz.querySelectorAll('[data-bspl]').forEach((b) => (b.onclick = async () => { if (!(await X().siNo('¿Quitar este splitter? Se quitan sus fusiones.'))) return; const r = await X().post('/fibra/splitters/' + b.dataset.bspl + '/borrar'); if (r.error) return aviso(r.error); recargar(); }));
    if (pe) raiz.querySelectorAll('.cj-h[data-k]').forEach((r) => (r.onclick = () => { if (arrastre.hecho) { arrastre.hecho = false; return; } tocar(r.dataset.k); }));
    if (pe) raiz.querySelectorAll('.cj-p[data-k]').forEach((p) => (p.onpointerdown = (ev) => empezarArrastre(ev, p.dataset.k)));
    if (pe) raiz.querySelectorAll('.cj-h.odf .cj-p').forEach((p) => (p.onclick = (ev) => { ev.stopPropagation(); if (arrastre.hecho) { arrastre.hecho = false; return; } tocar(p.dataset.k); }));
    lineas();
    if (sel) aviso('Elegiste <b>' + nombrePunta(sel) + '</b>. Toca el hilo o puerto con el que se fusiona.', [['Cancelar', () => { sel = null; pintar(); }]]);
  }

  function lineas() {
    const lz = raiz.querySelector('.cj-lienzo'), svg = raiz.querySelector('.cj-svg'); if (!lz || !svg) return;
    const R = lz.getBoundingClientRect(); svg.setAttribute('width', lz.scrollWidth); svg.setAttribute('height', lz.scrollHeight);
    const punto = (k) => { const el = lz.querySelector('.cj-p[data-k="' + k + '"]'); if (!el) return null; const r = el.getBoundingClientRect(), fila = el.closest('.cj-h');
      const lado = el.dataset.lado ? el.dataset.lado : fila.classList.contains('ent') && fila.closest('.cj-nap') ? 't' : fila.classList.contains('ent') ? 'l' : fila.classList.contains('sal') ? 'r' : fila.closest('.der') ? 'l' : 'r';
      return { x: r.left + r.width / 2 - R.left, y: r.top + r.height / 2 - R.top, lado }; };
    const ctrl = (p, d) => (p.lado === 'r' ? [p.x + d, p.y] : p.lado === 'l' ? [p.x - d, p.y] : [p.x, p.y - d]);
    let h = '';
    for (const f of fusAqui()) {
      const ka = clave(f, 'a'), kb = clave(f, 'b'), a = punto(ka), b = punto(kb); if (!a || !b) continue;
      const d = Math.max(40, Math.min(140, Math.abs(a.x - b.x) / 2 + 20));
      let c1 = ctrl(a, d), c2 = ctrl(b, d);
      // hacia el splitter de la NAP (abajo): sale un poco de lado y baja derecho, sin dar la vuelta
      const baja = (p, q) => [p.x + (p.lado === 'r' ? 24 : p.lado === 'l' ? -24 : 0), p.y + Math.max(30, (q.y - p.y) * 0.6)];
      if (b.lado === 't' && a.lado !== 't') { c1 = baja(a, b); c2 = [b.x, b.y - Math.max(30, (b.y - a.y) * 0.5)]; }
      if (a.lado === 't' && b.lado !== 't') { c2 = baja(b, a); c1 = [a.x, a.y - Math.max(30, (a.y - b.y) * 0.5)]; }
      const ca = colorPunta(ka), cb = colorPunta(kb); let col = ca;
      if (ca !== cb) { const gid = 'cjg' + f.id; h += '<defs><linearGradient id="' + gid + '" gradientUnits="userSpaceOnUse" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '"><stop offset="0" stop-color="' + ca + '"/><stop offset="1" stop-color="' + cb + '"/></linearGradient></defs>'; col = 'url(#' + gid + ')'; }
      const viva = pot(ka) != null && pot(kb) != null, dd = 'M' + a.x + ',' + a.y + ' C' + c1 + ' ' + c2 + ' ' + b.x + ',' + b.y;
      // la línea se recorre desde donde viene la luz (la punta con más potencia) hacia donde va
      const ida = pot(kb) > pot(ka) ? 'M' + b.x + ',' + b.y + ' C' + c2 + ' ' + c1 + ' ' + a.x + ',' + a.y : dd;
      h += '<path d="' + dd + '" stroke="#0f172a33" stroke-width="6" fill="none"/><path data-f="' + f.id + '" d="' + dd + '" stroke="' + col + '" stroke-width="3.5" fill="none" stroke-linecap="round"/>'
        + (viva ? '<path class="flujo" d="' + ida + '" stroke="#ffffff" stroke-opacity=".85" stroke-width="1.6" stroke-dasharray="5 11" fill="none" stroke-linecap="round"/>' : '');
      if (f.splitter) h += '<text x="' + (a.x + b.x) / 2 + '" y="' + ((a.y + b.y) / 2 - 6) + '" font-size="10" text-anchor="middle" fill="#0f172a" stroke="#fff" stroke-width="3" paint-order="stroke">' + esc(X().nomSpl(f.splitter)) + '</text>';
    }
    svg.innerHTML = h;
    svg.querySelectorAll('[data-f]').forEach((p) => (p.onclick = () => verFusion(D().fusiones.find((f) => f.id === Number(p.dataset.f)))));
  }

  function aviso(t, botones = [['Cerrar', () => ocultarAviso()]]) {
    const b = raiz.querySelector('.cj-barra'); if (!b) return alert(t.replace(/<[^>]+>/g, ''));
    b.innerHTML = '<span>' + t + '</span>' + botones.map((x, i) => '<button type="button" class="btn peq' + (i === botones.length - 1 && botones.length > 1 ? ' prim' : '') + '" data-b="' + i + '">' + x[0] + '</button>').join('');
    b.hidden = false; b.querySelectorAll('[data-b]').forEach((x) => (x.onclick = botones[x.dataset.b][1]));
  }
  const ocultarAviso = () => { const b = raiz.querySelector('.cj-barra'); if (b) b.hidden = true; };
  function verFusion(f) {
    if (!f) return;
    const ka = clave(f, 'a'), kb = clave(f, 'b'), q = pot(kb) ?? pot(ka);
    const botones = [['Cerrar', ocultarAviso]];
    if (X().puedeEditar()) botones.unshift(['Quitar', async () => { const r = await X().post('/fibra/fusiones/' + f.id + '/borrar'); if (r.error) return aviso(r.error); ocultarAviso(); recargar(); }]);
    aviso(nombrePunta(ka) + ' ↔ ' + nombrePunta(kb) + (f.splitter ? ' · por splitter ' + esc(X().nomSpl(f.splitter)) : '') + (q != null ? ' · <b>' + dbm(q) + ' dBm</b>' : ''), botones);
  }
  async function tocar(k) {
    if (!sel) {
      const f = fusionDe(k); if (f) return verFusion(f);
      sel = k; return pintar();
    }
    if (sel === k) { sel = null; ocultarAviso(); return pintar(); }
    const a = desdeClave(sel), b = desdeClave(k); sel = null;
    const r = await X().post('/fibra/conectar', { elemento_id: eid, a, b });
    if (r.error) { pintar(); return aviso(esc(r.error)); }
    ocultarAviso(); recargar();
  }

  // Arrastrar desde el punto de un hilo hasta otro hilo o puerto (en teléfono y en PC)
  const arrastre = { hecho: false };
  function empezarArrastre(ev, k) {
    if (fusionDe(k)) return; // ocupado: se toca para verlo o quitarlo
    const lz = raiz.querySelector('.cj-lienzo'), svg = raiz.querySelector('.cj-svg'), R0 = () => lz.getBoundingClientRect();
    const el = ev.target, r = el.getBoundingClientRect(), a = { x: r.left + r.width / 2 - R0().left, y: r.top + r.height / 2 - R0().top };
    const linea = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    linea.setAttribute('stroke', '#2563eb'); linea.setAttribute('stroke-width', '3'); linea.setAttribute('fill', 'none'); linea.setAttribute('stroke-dasharray', '6 4'); svg.append(linea);
    let movio = false, meta = null;
    const filaEn = (x, y) => { const t = document.elementFromPoint(x, y); const f = t && t.closest('#cj .cj-h[data-k]'); return f && f.dataset.k !== k ? f : null; };
    const mover = (e) => { const R = R0(), dx = e.clientX - r.left, dy = e.clientY - r.top; if (Math.abs(dx) + Math.abs(dy) > 8) movio = true; if (!movio) return;
      linea.setAttribute('d', 'M' + a.x + ',' + a.y + ' L' + (e.clientX - R.left) + ',' + (e.clientY - R.top));
      const f = filaEn(e.clientX, e.clientY); if (meta && meta !== f) meta.classList.remove('meta'); meta = f; if (f) f.classList.add('meta'); };
    const soltar = (e) => { document.removeEventListener('pointermove', mover); document.removeEventListener('pointerup', soltar); linea.remove(); if (meta) meta.classList.remove('meta');
      if (!movio) return; arrastre.hecho = true; setTimeout(() => (arrastre.hecho = false), 400);
      const f = filaEn(e.clientX, e.clientY); if (!f) return; sel = k; tocar(f.dataset.k); };
    document.addEventListener('pointermove', mover); document.addEventListener('pointerup', soltar);
    ev.preventDefault();
  }
  function dialogo(html, alAbrir) {
    const d = document.createElement('div'); d.className = 'cj-dlg'; d.innerHTML = '<div>' + html + '</div>'; raiz.append(d);
    d.addEventListener('click', (ev) => { if (ev.target === d) d.remove(); });
    d.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => d.remove()));
    alAbrir(d); return d;
  }
  function nuevoSplitter() {
    const fams = [...new Map((D().SPLITTERS || []).filter((x) => x.desb).map((x) => [x.v.split(':')[0], x])).keys()];
    const bal = (D().SPLITTERS || []).filter((x) => !x.desb);
    dialogo('<h3 style="margin-top:0">Splitter en esta caja</h3><form class="campos" style="grid-template-columns:1fr"><div class="campo"><label>Tipo</label><select name="tipo"><optgroup label="Desbalanceados 1x2 (sangría)">'
      + fams.map((f) => '<option value="' + f + '"' + (f === '10/90' ? ' selected' : '') + '>' + f + '</option>').join('') + '</optgroup><optgroup label="Balanceados">' + bal.map((x) => '<option value="' + x.v + '">' + x.t + '</option>').join('') + '</optgroup></select></div>'
      + '<div class="campo"><label>Nombre (opcional)</label><input name="nombre" placeholder="Ej.: sangría hacia NAP-05"></div><div class="ayuda" id="cj-err" style="color:#b91c1c"></div>'
      + '<div class="pie-form"><button type="button" class="btn" data-x>Cancelar</button><button class="btn prim">Agregar</button></div></form>', (d) => {
      const f = d.querySelector('form');
      f.onsubmit = async (ev) => { ev.preventDefault(); const r = await X().post('/fibra/splitters', { elemento_id: eid, tipo: f.tipo.value, nombre: f.nombre.value }); if (r.error) { d.querySelector('#cj-err').textContent = r.error; return; } d.remove(); recargar(); };
    });
  }
  function nuevoOdf() {
    dialogo('<h3 style="margin-top:0">ODF en la central</h3><form class="campos" style="grid-template-columns:1fr"><div class="campo"><label>Puertos</label><select name="puertos">' + [12, 24, 48, 72, 96, 144].map((n) => '<option' + (n === 24 ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></div>'
      + '<div class="campo"><label>Nombre (opcional)</label><input name="nombre" placeholder="Ej.: ODF rack 1"></div><div class="ayuda">Al frente conectas el PON (con el patch cord) y atrás el hilo del cable que sale. Resta 0.5 dB.</div><div class="ayuda" id="cj-err" style="color:#b91c1c"></div>'
      + '<div class="pie-form"><button type="button" class="btn" data-x>Cancelar</button><button class="btn prim">Agregar</button></div></form>', (d) => {
      const f = d.querySelector('form');
      f.onsubmit = async (ev) => { ev.preventDefault(); const r = await X().post('/fibra/splitters', { elemento_id: eid, tipo: 'odf', puertos: f.puertos.value, nombre: f.nombre.value }); if (r.error) { d.querySelector('#cj-err').textContent = r.error; return; } d.remove(); recargar(); };
    });
  }
  // Poner o quitar el cliente de un puerto de la NAP
  function puertoNap(n) {
    const c = D().enNap.find((x) => x.nap_id === eid && x.nap_puerto === n), q = D().potencia.naps[eid];
    dialogo('<h3 style="margin-top:0">Puerto ' + n + '</h3>' + (q ? '<p class="ayuda" style="margin-top:0">Le llega aprox. <b style="color:' + X().colorDbm(q.salida) + '">' + dbm(q.salida) + ' dBm</b></p>' : '')
      + (c ? '<p>Conectado: <b>' + esc(c.codigo + ' · ' + c.nombre) + '</b> · <a href="/clientes/' + c.id + '" target="_blank" rel="noopener">Ver ficha</a></p>' : '')
      + '<form class="campos" style="grid-template-columns:1fr"><div class="campo"><label>' + (c ? 'Cambiar por el cliente' : 'Código del cliente (o su usuario PPPoE)') + '</label><input name="cliente" autocomplete="off" placeholder="Ej.: C0012"' + (c ? '' : ' autofocus') + '></div><div class="ayuda" id="cj-err" style="color:#b91c1c"></div>'
      + '<div class="pie-form">' + (c ? '<button type="button" class="btn rojo" data-lib style="margin-right:auto">Liberar puerto</button>' : '') + '<button type="button" class="btn" data-x>Cancelar</button><button class="btn prim">Poner</button></div></form>', (d) => {
      const f = d.querySelector('form'), ir = async (cliente) => { const r = await X().post('/fibra/nap/' + eid + '/puerto', { puerto: n, cliente }); if (r.error) { d.querySelector('#cj-err').textContent = r.error; return; } d.remove(); recargar(); };
      f.onsubmit = (ev) => { ev.preventDefault(); if (!f.cliente.value.trim()) { d.querySelector('#cj-err').textContent = 'Escribe el código del cliente'; return; } ir(f.cliente.value); };
      const lib = d.querySelector('[data-lib]'); if (lib) lib.onclick = async () => { if (await X().siNo('¿Liberar el puerto ' + n + '? El cliente queda sin puerto en esta NAP.')) ir(''); };
      setTimeout(() => f.cliente.focus(), 50);
    });
  }
  // Pareo en lote, en orden y con sus colores: hilos de cable, PON de una OLT de la central, frente o atrás de un ODF
  function gruposPareo() {
    const g = [], e = cajaE();
    for (const x of extremos()) g.push({ v: 'c:' + x.c.id + ':' + x.lado, t: esc(nomCab(x.c)) + ' · ' + (x.entra ? 'entra' : 'sale') + (x.hacia ? ' (' + esc(x.hacia) + ')' : '') + ' · ' + x.c.hilos + 'h', n: x.c.hilos, k: (i) => 'c:' + x.c.id + ':' + i + ':' + x.lado, envio: (d) => ({ cable: x.c.id, lado: x.lado, desde: d }), u: 'hilo' });
    if (e.tipo === 'olt') for (const o of (e.datos || {}).olts || []) { const sl = o.slot || 0; g.push({ v: 'p:' + sl, t: 'PON de ' + esc(nomOlt(o)) + ' · ' + (o.puertos || 8), n: o.puertos || 8, k: (i) => 'pon:' + (sl * 1000 + i), envio: (d) => ({ t: 'pon', slot: sl, desde: d }), u: 'PON' }); }
    for (const x of (D().splitters || []).filter((y) => y.elemento_id === eid && y.odf)) for (const [cara, nom] of [['f', 'frente'], ['b', 'atrás']])
      g.push({ v: 'o:' + x.id + ':' + cara, t: esc(x.nombre || x.tipo) + ' · ' + nom, n: x.odf, k: (i) => 's:' + x.id + ':' + ((cara === 'b' ? 1000 : 0) + i), envio: (d) => ({ t: 'odf', id: x.id, cara, desde: d }), u: 'puerto' });
    return g;
  }
  function parear(pre) {
    const g = gruposPareo(); if (g.length < 2) return aviso('Para parear hacen falta dos grupos: dos cables, o la OLT y el ODF, o el ODF y un cable.');
    const G = (v) => g.find((x) => x.v === v) || g[0];
    // si viene de un cable, su v es "cable:lado" (botón ⇄ del cable)
    if (pre && /^\d+:/.test(pre)) pre = 'c:' + pre;
    const a0 = G(pre).v;
    // por defecto: OLT → ODF frente → ODF atrás → cable
    const sugerido = (v) => { const x = G(v); if (x.v.startsWith('p:')) return (g.find((y) => /^o:\d+:f$/.test(y.v)) || g.find((y) => y.v !== v)).v;
      if (/^o:\d+:f$/.test(x.v)) return (g.find((y) => y.v.startsWith('p:')) || g.find((y) => y.v !== v)).v;
      if (/^o:\d+:b$/.test(x.v)) return (g.find((y) => y.v.startsWith('c:')) || g.find((y) => y.v !== v)).v;
      return (g.find((y) => y.v !== v && y.v.split(':')[1] !== x.v.split(':')[1]) || g.find((y) => y.v !== v)).v; };
    const b0 = sugerido(a0);
    const libre = (v) => { const x = G(v); for (let i = 1; i <= x.n; i++) if (!fusionDe(x.k(i))) return i; return 1; };
    const op = (v) => g.map((x) => '<option value="' + x.v + '"' + (x.v === v ? ' selected' : '') + '>' + x.t + '</option>').join('');
    dialogo('<h3 style="margin-top:0">Parear en orden</h3><p class="ayuda" style="margin-top:0">Une uno con uno, en orden y con sus colores: el primero con el primero, el segundo con el segundo… Sirve para hilos de cables, los PON de la OLT y el frente o atrás del ODF.</p><form class="campos" style="grid-template-columns:minmax(0,1fr) 80px">'
      + '<div class="campo"><label>De</label><select name="a">' + op(a0) + '</select></div><div class="campo"><label>Desde</label><input name="da" type="number" min="1" value="' + libre(a0) + '"></div>'
      + '<div class="campo"><label>Con</label><select name="b">' + op(b0) + '</select></div><div class="campo"><label>Desde</label><input name="db" type="number" min="1" value="' + libre(b0) + '"></div>'
      + '<div class="campo"><label>Cuántos</label><input name="n" type="number" min="1" max="288" value="12"></div><div></div><div id="cj-muestra" style="grid-column:1/-1"></div><div class="ayuda" id="cj-err" style="grid-column:1/-1;color:#b91c1c"></div>'
      + '<div class="pie-form" style="grid-column:1/-1"><button type="button" class="btn" data-x>Cancelar</button><button class="btn prim">Parear</button></div></form>', (d) => {
      const f = d.querySelector('form');
      // cuántos seguidos están libres en los dos lados (para no chocar con lo que ya está conectado)
      const seguidos = (X, d) => { let n = 0; while (d + n <= X.n && !fusionDe(X.k(d + n))) n++; return n; };
      const tope = () => { const A = G(f.a.value), B = G(f.b.value); f.n.value = Math.max(1, Math.min(seguidos(A, +f.da.value), seguidos(B, +f.db.value), Math.max(A.n, B.n) >= 12 ? 12 : Math.max(A.n, B.n))); muestra(); };
      // vista previa con los colores de cada pareja
      const muestra = () => { const A = G(f.a.value), B = G(f.b.value), n = Math.min(+f.n.value || 0, 24), bola = (c) => '<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:' + c + ';border:1px solid #0003"></span>';
        d.querySelector('#cj-muestra').innerHTML = '<div style="display:flex;flex-wrap:wrap;gap:4px 10px;font-size:12px">' + Array.from({ length: n }, (_, i) => { const x = +f.da.value + i, y = +f.db.value + i;
          return '<span style="white-space:nowrap">' + bola(colorPunta(A.k(x))) + ' ' + x + ' → ' + bola(colorPunta(B.k(y))) + ' ' + y + '</span>'; }).join('') + (+f.n.value > 24 ? ' …' : '') + '</div>'; };
      f.a.onchange = () => { f.da.value = libre(f.a.value); tope(); }; f.b.onchange = () => { f.db.value = libre(f.b.value); tope(); };
      f.da.oninput = f.db.oninput = tope; f.n.oninput = muestra; tope();
      f.onsubmit = async (ev) => { ev.preventDefault();
        const r = await X().post('/fibra/parear', { elemento_id: eid, a: G(f.a.value).envio(+f.da.value), b: G(f.b.value).envio(+f.db.value), cantidad: +f.n.value });
        if (r.error) { d.querySelector('#cj-err').textContent = r.error; return; } d.remove(); recargar(); };
    });
  }

  // aunque algo del mapa falle al redibujarse, la caja se vuelve a pintar con los datos nuevos
  async function recargar() { try { await X().recargar(); } catch (e) { console.error('Mapa FTTH:', e); } if (raiz && !raiz.hidden) pintar(); }
  function cerrarCaja() { if (raiz) raiz.hidden = true; eid = null; sel = null; document.body.style.overflow = ''; }
  window.abrirCaja = function (id) {
    if (!raiz) { raiz = document.createElement('div'); raiz.id = 'cj'; document.body.append(raiz); window.addEventListener('resize', () => { if (raiz && !raiz.hidden) lineas(); }); }
    eid = id; sel = null; raiz.hidden = false; document.body.style.overflow = 'hidden'; pintar();
  };
})();
