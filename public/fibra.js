// Fibra (FTTH) sobre el mapa de la red: capas, proyectos, dibujo, recorrido con GPS, hilos, fusiones y puertos de NAP.
(function () {
  const mapa = window.mapaRed; if (!mapa) return;
  const panel = document.getElementById('fibra-panel'); if (!panel) return;
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const $ = (s, r = document) => r.querySelector(s);
  const LETRA = { olt: ['O', '#c2410c'], nap: ['N', '#2e9e5b'], mufa: ['M', '#f28c28'], reserva: ['R', '#7b4bd1'], poste: ['', '#6b7280'], splitter: ['S', '#0f9fa8'], otro: ['•', '#8a94a6'] };
  const ESTILO = { troncal: { color: '#14213d', weight: 6 }, distribucion: { color: '#1f6feb', weight: 4 }, drop: { color: '#6b7280', weight: 2 } };
  let D = null, ver = localStorage.getItem('fibra_ver') || 'montado', modo = null;
  const capas = {}; const visibles = Object.assign({ olt: true }, JSON.parse(localStorage.getItem('fibra_capas') || 'null') || { cables: true, nap: true, mufa: true, reserva: true, poste: false, splitter: true, otro: true });
  ['cables', 'olt', 'nap', 'mufa', 'reserva', 'poste', 'splitter', 'otro'].forEach((k) => (capas[k] = L.layerGroup()));
  const metros = (m) => (m >= 1000 ? (m / 1000).toFixed(2) + ' km' : Math.round(m) + ' m');
  const dist = (a, b) => mapa.distance(L.latLng(a), L.latLng(b));
  const largo = (pts) => pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0);
  const proyecto = (id) => (D.proyectos || []).find((p) => p.id === id) || null;
  const enDiseno = (x) => { const p = proyecto(x.proyecto_id); return !!(p && p.estado === 'proyecto'); };
  const visible = (x) => (ver === 'todo' ? true : ver === 'montado' ? !enDiseno(x) : String(x.proyecto_id) === ver);
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json()).catch(() => ({ error: 'No se pudo conectar' }));
  // n < 1 es un puerto de splitter de caja (entrada), no un hilo: sin color
  const colorHilo = (n) => { if (!(n >= 1)) return { nombre: 'Puerto', hex: '#94a3b8', tubo: 0 }; const c = D.COLORES[(n - 1) % 12]; return { nombre: c[0], hex: c[1], tubo: Math.ceil(n / 12) }; };
  const etH = (cab, n) => (cab < 0 ? (n ? 'salida ' + n : 'entrada') : 'h' + n);
  const bolaHilo = (n) => { const c = colorHilo(n); return '<span title="' + c.nombre + '" style="display:inline-block;width:12px;height:12px;border-radius:50%;background:' + c.hex + ';border:1px solid #0003;vertical-align:-2px"></span>'; };
  const nomSpl = (x) => { const m = /^(\d+\/\d+):(\d+)$/.exec(x || ''); return m ? m[1] + ' · ' + m[2] + '%' : x; };
  const selSpl = (txt) => '<select name="splitter"><option value="">' + txt + '</option><optgroup label="Balanceados">' + (D.SPLITTERS || []).filter((x) => !x.desb).map((x) => '<option value="' + x.v + '">' + x.t + '</option>').join('')
    + '</optgroup><optgroup label="1x2 desbalanceados (una fusión por cada rama)">' + (D.SPLITTERS || []).filter((x) => x.desb).map((x) => '<option value="' + x.v + '">' + x.t + '</option>').join('') + '</optgroup></select>';
  const potH = (cab, n) => (D.potencia && D.potencia.hilos[cab + ':' + n]) || null;
  const dbm = (x) => (x == null ? '—' : (x > 0 ? '+' : '') + x.toFixed(1) + ' dBm');
  const colorDbm = (x) => (x == null ? '#8a94a6' : x >= -24 ? '#15803d' : x >= -27 ? '#b45309' : '#b91c1c'); // lo que una ONU recibe bien, justo o mal
  const tipoFibra = (c) => (D.tipos || []).find((t) => t.id === c.tipo_fibra_id) || null;
  const nomCable = (id) => { if (id < 0) { const s = (D.splitters || []).find((x) => x.id === -id); return 'Splitter ' + (s ? s.tipo : ''); } const c = D.cables.find((x) => x.id === id); return c ? (c.nombre || D.CABLES[c.tipo] + ' #' + c.id) : '?'; };
  const conPot = (c) => c.hilos_info.some((h) => h.uso === 'potencia' || potH(c.id, h.n));
  const nombreHilo = (cab, n) => 'Hilo ' + n + ' · ' + (cab.hilos > 12 ? 'tubo ' + colorHilo(n).tubo + ' · ' : '') + colorHilo(n).nombre;

  // ---------- pintar ----------
  function icono(e) {
    const [l, c] = LETRA[e.tipo] || LETRA.otro, d = enDiseno(e);
    if (e.tipo === 'poste') return L.divIcon({ className: '', html: '<div style="width:10px;height:10px;border-radius:50%;background:' + c + ';border:2px solid #fff;box-shadow:0 0 0 1px #0004' + (d ? ';opacity:.6' : '') + '"></div>', iconSize: [10, 10], iconAnchor: [5, 5] });
    return L.divIcon({ className: '', html: '<div style="width:24px;height:24px;border-radius:' + (e.tipo === 'nap' ? '6px' : '50%') + ';background:' + (d ? '#fff' : c) + ';color:' + (d ? c : '#fff') + ';border:2px ' + (d ? 'dashed ' + c : 'solid #fff') + ';display:grid;place-items:center;font:700 12px system-ui;box-shadow:0 2px 5px #0005">' + l + '</div>', iconSize: [24, 24], iconAnchor: [12, 12], popupAnchor: [0, -12] });
  }
  function pintar() {
    Object.values(capas).forEach((g) => g.clearLayers());
    const n = {};
    for (const c of D.cables.filter(visible)) {
      const st = ESTILO[c.tipo] || ESTILO.distribucion, p = proyecto(c.proyecto_id), dis = enDiseno(c), pot = conPot(c);
      if (pot) L.polyline(c.puntos, { color: '#f2c200', weight: st.weight + 6, opacity: 0.55, interactive: false }).addTo(capas.cables);
      L.polyline(c.puntos, { color: (p && p.color) || st.color, weight: st.weight, opacity: dis ? 0.8 : 0.95, dashArray: dis ? '10 8' : null })
        .bindTooltip(esc(c.nombre || D.CABLES[c.tipo]) + ' · ' + (tipoFibra(c) ? esc(tipoFibra(c).nombre) + ' · ' : '') + c.hilos + ' hilos · ' + metros(c.metros || 0), { sticky: true })
        .bindPopup(() => popCable(c)).addTo(capas.cables);
      n.cables = (n.cables || 0) + 1;
    }
    for (const e of D.elementos.filter(visible)) {
      const m = L.marker([e.lat, e.lng], { icon: icono(e) }).bindTooltip(esc(e.nombre || D.TIPOS[e.tipo])).addTo(capas[e.tipo] || capas.otro);
      if (ABRE.includes(e.tipo)) m.on('click', () => abrir(e.id)); else m.bindPopup(() => popElem(e));
      n[e.tipo] = (n[e.tipo] || 0) + 1;
    }
    Object.entries(capas).forEach(([k, g]) => { if (visibles[k]) g.addTo(mapa); else g.remove(); const s = $('#fn-' + k); if (s) s.textContent = n[k] || ''; });
  }
  function popCable(c) {
    const pot = c.hilos_info.filter((h) => h.uso === 'potencia' || potH(c.id, h.n)), p = proyecto(c.proyecto_id), tf = tipoFibra(c);
    return '<div class="pop-t">' + esc(c.nombre || 'Cable') + '</div><div>' + (tf ? esc(tf.nombre) + ' · ' : '') + D.CABLES[c.tipo] + ' · ' + c.hilos + ' hilos · ' + metros(c.metros || 0) + '</div>'
      + (p ? '<div><small>' + esc(p.nombre) + (p.estado === 'proyecto' ? ' (en diseño)' : '') + '</small></div>' : '')
      + (pot.length ? '<div>Con potencia: ' + pot.map((h) => { const q = potH(c.id, h.n); return bolaHilo(h.n) + ' ' + h.n + (q ? ' <small style="color:' + colorDbm(q.salida) + '">(' + dbm(q.entrada) + ' → ' + dbm(q.salida) + ')</small>' : ''); }).join('<br>') + '</div>' : '<div><small class="ayuda">Ningún hilo marcado con potencia</small></div>')
      + '<div><small>' + c.hilos_info.filter((h) => h.uso === 'libre').length + ' libres</small></div>'
      + '<div class="pop-acc"><button type="button" data-fx="cable:' + c.id + '">' + (D.puedeEditar ? 'Editar hilos' : 'Ver hilos') + '</button></div>';
  }
  function popElem(e) {
    const p = proyecto(e.proyecto_id), d = e.datos || {}, fus = D.fusiones.filter((f) => f.elemento_id === e.id).length;
    let x = '';
    if (e.tipo === 'nap') { const cl = D.enNap.filter((c) => c.nap_id === e.id); x = '<div>Puertos: ' + cl.length + ' de ' + (d.puertos || 8) + ' ocupados' + (d.splitter ? ' · splitter ' + esc(d.splitter) : '') + '</div>'; }
    if (e.tipo === 'reserva' && d.metros) x = '<div>Reserva de ' + d.metros + ' m</div>';
    if (e.tipo === 'mufa' && d.capacidad) x = '<div>Capacidad: ' + d.capacidad + ' fusiones</div>';
    if (e.tipo === 'poste' && (d.numero || d.dueno)) x = '<div>' + esc([d.numero, d.dueno].filter(Boolean).join(' · ')) + '</div>';
    if (e.tipo === 'splitter' && d.splitter) x = '<div>Splitter ' + esc(d.splitter) + '</div>';
    return '<div class="pop-t">' + esc(e.nombre || D.TIPOS[e.tipo]) + '</div><div>' + D.TIPOS[e.tipo] + (p ? ' · <small>' + esc(p.nombre) + (p.estado === 'proyecto' ? ' (en diseño)' : '') + '</small>' : '') + '</div>' + x
      + (fus ? '<div>' + fus + ' fusión' + (fus > 1 ? 'es' : '') + '</div>' : '') + (e.notas ? '<div><small>' + esc(e.notas) + '</small></div>' : '')
      + '<div class="pop-acc"><button type="button" data-fx="elem:' + e.id + '">' + (D.puedeEditar ? 'Editar' : 'Ver') + '</button>'
      + (D.puedeEditar ? '<button type="button" data-fx="mover:' + e.id + '">Mover</button>' : '')
      + '<a target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=' + e.lat + ',' + e.lng + '">Cómo llegar</a></div>';
  }

  // ---------- panel ----------
  function panelHtml() {
    const opts = '<option value="montado">Lo montado</option><option value="todo">Todo (montado y en diseño)</option>' + D.proyectos.map((p) => '<option value="' + p.id + '">Solo: ' + esc(p.nombre) + (p.estado === 'proyecto' ? ' (diseño)' : '') + '</option>').join('');
    const capa = (k, t, sw) => '<label class="mp-capa"><input type="checkbox" data-fcapa="' + k + '"' + (visibles[k] ? ' checked' : '') + '>' + sw + t + '<span class="n" id="fn-' + k + '"></span></label>';
    const bola = (k) => { const [l, c] = LETRA[k]; return '<span style="width:16px;height:16px;border-radius:' + (k === 'nap' ? '4px' : '50%') + ';background:' + c + ';color:#fff;font:700 10px system-ui;display:inline-grid;place-items:center;flex:none">' + l + '</span>'; };
    panel.innerHTML = '<h3>Fibra (FTTH)</h3><select id="f-ver" style="margin-bottom:6px">' + opts + '</select>'
      + capa('cables', 'Cables', '<span style="width:16px;border-top:4px solid #1f6feb;flex:none"></span>') + capa('olt', 'OLT', bola('olt')) + capa('nap', 'NAP', bola('nap')) + capa('mufa', 'Mufas', bola('mufa'))
      + capa('reserva', 'Reservas', bola('reserva')) + capa('splitter', 'Splitters', bola('splitter')) + capa('poste', 'Postes', bola('poste')) + capa('otro', 'Otros', bola('otro'))
      + '<div class="ayuda" style="margin-top:4px;line-height:1.6"><span style="display:inline-block;width:18px;border-top:6px solid #14213d;vertical-align:middle"></span> troncal · <span style="display:inline-block;width:18px;border-top:4px solid #1f6feb;vertical-align:middle"></span> distribución · <span style="display:inline-block;width:18px;border-top:2px solid #6b7280;vertical-align:middle"></span> drop<br><span style="display:inline-block;width:18px;border-top:8px solid #f2c20099;vertical-align:middle"></span> lleva potencia · <span style="display:inline-block;width:18px;border-top:3px dashed #1f6feb;vertical-align:middle"></span> en diseño</div>'
      + (D.puedeEditar ? '<div style="display:grid;gap:6px;margin-top:10px"><button type="button" class="btn peq" id="f-elem">＋ Poner NAP, mufa, reserva, poste…</button><button type="button" class="btn peq" id="f-cable">✎ Dibujar cable</button><button type="button" class="btn peq prim" id="f-gps">● Grabar recorrido con el GPS</button><div style="display:flex;gap:6px"><button type="button" class="btn peq" id="f-proy" style="flex:1">Proyectos (' + D.proyectos.length + ')</button><button type="button" class="btn peq" id="f-tipos" style="flex:1">Tipos de fibra</button></div></div>' : '');
    $('#f-ver').value = [...$('#f-ver').options].some((o) => o.value === ver) ? ver : 'montado';
    $('#f-ver').onchange = (e) => { ver = e.target.value; localStorage.setItem('fibra_ver', ver); pintar(); };
    panel.querySelectorAll('[data-fcapa]').forEach((c) => (c.onchange = () => { visibles[c.dataset.fcapa] = c.checked; localStorage.setItem('fibra_capas', JSON.stringify(visibles)); pintar(); }));
    if (D.puedeEditar) { $('#f-elem').onclick = () => elegirTipo((t) => ubicarNuevo(t)); $('#f-cable').onclick = dibujarCable; $('#f-gps').onclick = grabar; $('#f-proy').onclick = proyectos; $('#f-tipos').onclick = tiposFibra; }
  }
  const proyActual = () => (/^\d+$/.test(ver) ? Number(ver) : '');

  // ---------- ventana de edición ----------
  let fondo = null;
  function ventana(titulo, html, alAbrir) {
    if (!fondo) { fondo = document.createElement('div'); fondo.className = 'modal-fondo'; fondo.style.zIndex = 1200; document.body.append(fondo); fondo.addEventListener('click', (e) => { if (e.target === fondo) cerrar(); }); }
    fondo.innerHTML = '<div class="modal-caja" style="max-width:560px;max-height:90vh;overflow:auto"><div style="display:flex;align-items:center;gap:8px;margin-bottom:10px"><h3 style="margin:0;flex:1">' + titulo + '</h3><button type="button" class="btn peq" data-cerrar>✕</button></div><div id="fv-cuerpo">' + html + '</div><div id="fv-msg" class="ayuda" style="margin-top:8px;color:#b91c1c"></div></div>';
    fondo.hidden = false; fondo.querySelectorAll('[data-cerrar]').forEach((b) => (b.onclick = cerrar)); if (alAbrir) alAbrir(fondo);
  }
  const cerrar = () => { if (fondo) fondo.hidden = true; cerrarCaja(); mapa.closePopup(); }; // la ✕, Cancelar y Guardar cierran todo
  const msg = (t) => { const m = $('#fv-msg'); if (m) m.textContent = t || ''; };
  const selProy = (v) => '<select name="proyecto_id"><option value="">Ninguno (lo montado)</option>' + D.proyectos.map((p) => '<option value="' + p.id + '"' + (String(v) === String(p.id) ? ' selected' : '') + '>' + esc(p.nombre) + (p.estado === 'proyecto' ? ' (diseño)' : '') + '</option>').join('') + '</select>';
  const leer = (f) => Object.fromEntries(new FormData(f));
  async function recargar() { D = Object.assign(D, await fetch('/fibra/datos').then((r) => r.json())); panelHtml(); pintar(); if (abiertoId) abrir(abiertoId); }

  function elegirTipo(fn, titulo) {
    ventana(titulo || '¿Qué vas a poner?', '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' + Object.entries(D.TIPOS).map(([k, t]) => '<button type="button" class="btn" data-t="' + k + '">' + t + '</button>').join('') + '</div>',
      (f) => f.querySelectorAll('[data-t]').forEach((b) => (b.onclick = () => { cerrar(); fn(b.dataset.t); })));
  }
  // Poner un elemento: tocar el mapa o usar la ubicación del teléfono
  function ubicarNuevo(tipo, existente) {
    barra('Toca en el mapa dónde va ' + (existente ? 'ahora' : 'la ' + D.TIPOS[tipo].toLowerCase()), [['Mi ubicación', () => gpsUna((ll) => listo(ll))], ['Cancelar', finModo]]);
    empezarModo({ tipo: 'punto', fn: (ll) => listo(ll) });
    async function listo(ll) {
      finModo();
      if (existente) { const r = await post('/fibra/elementos', { ...existente, ...existente.datos, lat: ll.lat, lng: ll.lng }); if (r.error) alert(r.error); return recargar(); }
      editarElemento({ tipo, lat: ll.lat, lng: ll.lng, datos: {}, proyecto_id: proyActual() });
    }
  }
  function editarElemento(e) {
    const d = e.datos || {}, puede = D.puedeEditar;
    const pots = d.potencias || [];
    const esp = { olt: '<div class="campo"><label>OLT del sistema</label><select name="olt_id"><option value="">—</option>' + (D.olts || []).map((o) => '<option value="' + o.id + '"' + (o.id === d.olt_id ? ' selected' : '') + '>' + esc(o.nombre) + '</option>').join('') + '</select></div>'
        + '<div class="campo"><label>Puertos PON</label><input name="puertos" type="number" min="1" max="128" value="' + (d.puertos || 8) + '"></div>'
        + '<div class="campo" style="grid-column:1/-1"><label>Potencia con la que sale (dBm)</label><input name="potencia" inputmode="decimal" value="' + (d.potencia ?? 5) + '" placeholder="Ej.: 5"><div class="ayuda">La de casi todos los PON. Si alguno sale distinto, pónselo abajo.</div></div>'
        + '<div class="campo" style="grid-column:1/-1"><label>Por puerto (vacío = la de arriba)</label><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(78px,1fr));gap:6px">' + Array.from({ length: d.puertos || 8 }, (_, i) => '<input data-pp="' + i + '" inputmode="decimal" placeholder="PON ' + (i + 1) + '" value="' + (pots[i] ?? '') + '">').join('') + '</div></div>',
      nap: '<div class="campo"><label>Puertos</label><input name="puertos" type="number" min="1" max="64" value="' + (d.puertos || 8) + '"></div><div class="campo"><label>Splitter</label><input name="splitter" value="' + esc(d.splitter || '') + '" placeholder="1x8"></div>',
      splitter: '<div class="campo"><label>Tipo</label><input name="splitter" value="' + esc(d.splitter || '1x8') + '"></div>', mufa: '<div class="campo"><label>Capacidad (fusiones)</label><input name="capacidad" type="number" value="' + (d.capacidad || '') + '"></div>',
      reserva: '<div class="campo"><label>Metros de reserva</label><input name="metros" type="number" value="' + (d.metros || '') + '"></div>', poste: '<div class="campo"><label>Número</label><input name="numero" value="' + esc(d.numero || '') + '"></div><div class="campo"><label>Dueño del poste</label><input name="dueno" value="' + esc(d.dueno || '') + '" placeholder="Ej.: Edenorte"></div>' }[e.tipo] || '';
    let html = '<form id="fe"><div class="campos" style="grid-template-columns:1fr 1fr"><div class="campo"><label>Tipo</label><select name="tipo">' + Object.entries(D.TIPOS).map(([k, t]) => '<option value="' + k + '"' + (k === e.tipo ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></div>'
      + '<div class="campo"><label>Nombre</label><input name="nombre" value="' + esc(e.nombre || '') + '" placeholder="Ej.: NAP 03 Calle Duarte"></div>' + esp
      + '<div class="campo" style="grid-column:1/-1"><label>Proyecto</label>' + selProy(e.proyecto_id) + '</div><div class="campo" style="grid-column:1/-1"><label>Notas</label><input name="notas" value="' + esc(e.notas || '') + '"></div></div>'
      + (puede ? '<div class="pie-form">' + (e.id ? '<button type="button" class="btn peq rojo" id="fe-borrar" style="margin-right:auto">Borrar</button>' : '') + '<button type="button" class="btn peq" data-cerrar>Cancelar</button><button class="btn prim">Guardar</button></div>' : '') + '</form>';
    if (e.id && e.tipo === 'nap') html += '<h4 style="margin:14px 0 6px">Puertos</h4><div id="fe-puertos"></div>';
    if (e.id && e.tipo === 'olt') html += '<h4 style="margin:14px 0 6px">Salidas de los PON</h4><div id="fe-olt"></div>';
    if (e.id && e.tipo === 'nap') html += '<h4 style="margin:14px 0 6px">Hilo que entra a la NAP</h4><div id="fe-ent"></div>';
    if (e.id && ['nap', 'mufa', 'splitter', 'otro'].includes(e.tipo)) html += '<h4 style="margin:14px 0 6px">Fusiones aquí</h4><div id="fe-fus"></div>';
    ventana(e.id ? esc(e.nombre || D.TIPOS[e.tipo]) : 'Nueva ' + D.TIPOS[e.tipo].toLowerCase(), html, (f) => {
      const form = $('#fe', f);
      form.tipo.onchange = () => editarElemento({ ...e, ...leer(form), datos: d });
      form.onsubmit = async (ev) => { ev.preventDefault(); const v = leer(form); if (v.tipo === 'olt') v.potencias = [...form.querySelectorAll('[data-pp]')].map((i) => i.value);
        const r = await post('/fibra/elementos', { ...v, id: e.id, lat: e.lat, lng: e.lng }); if (r.error) return msg(r.error); cerrar(); recargar(); };
      if ($('#fe-borrar', f)) $('#fe-borrar', f).onclick = async () => { if (!(await siNo('¿Borrar ' + (e.nombre || 'este elemento') + '? Se quitan sus fusiones y los clientes de sus puertos.'))) return; await post('/fibra/elementos/' + e.id + '/borrar'); cerrar(); recargar(); };
      if (e.id && e.tipo === 'nap') puertos(e, $('#fe-puertos', f));
      if ($('#fe-fus', f)) fusiones(e, $('#fe-fus', f));
      if ($('#fe-olt', f)) salidasOlt(e, $('#fe-olt', f));
      if ($('#fe-ent', f)) entradaNap(e, $('#fe-ent', f));
    });
  }
  function puertos(e, cont) {
    const n = (e.datos && e.datos.puertos) || 8, cl = D.enNap.filter((c) => c.nap_id === e.id);
    cont.innerHTML = Array.from({ length: n }, (_, i) => { const c = cl.find((x) => x.nap_puerto === i + 1);
      return '<div style="display:flex;gap:6px;align-items:center;padding:3px 0"><b style="width:28px">' + (i + 1) + '</b>' + (c ? '<a href="/clientes/' + c.id + '" style="flex:1">' + esc(c.codigo + ' ' + c.nombre) + '</a>' : '<span class="ayuda" style="flex:1">Libre</span>')
        + (D.puedeEditar ? '<input data-p="' + (i + 1) + '" placeholder="Código" style="width:90px" value="' + (c ? esc(c.codigo) : '') + '"><button type="button" class="btn peq" data-pg="' + (i + 1) + '">' + (c ? 'Cambiar' : 'Poner') + '</button>' : '') + '</div>'; }).join('');
    cont.querySelectorAll('[data-pg]').forEach((b) => (b.onclick = async () => { const p = b.dataset.pg, v = cont.querySelector('[data-p="' + p + '"]').value; const r = await post('/fibra/nap/' + e.id + '/puerto', { puerto: p, cliente: v }); if (r.error) return msg(r.error); await recargar(); editarElemento(D.elementos.find((x) => x.id === e.id)); }));
  }
  function fusiones(e, cont) {
    const cerca = D.cables.map((c) => ({ c, d: Math.min(...c.puntos.map((p) => dist(p, [e.lat, e.lng]))) })).sort((a, b) => a.d - b.d).slice(0, 12).map((x) => x.c);
    const nom = (id) => { const c = D.cables.find((x) => x.id === id); return c ? esc(c.nombre || D.CABLES[c.tipo] + ' #' + c.id) : '?'; };
    const lista = D.fusiones.filter((f) => f.elemento_id === e.id && f.cable_a && f.cable_b);
    const hilosDe = (id) => { const c = D.cables.find((x) => x.id === Number(id)); return c ? Array.from({ length: c.hilos }, (_, i) => '<option value="' + (i + 1) + '">' + nombreHilo(c, i + 1) + '</option>').join('') : ''; };
    const selC = (n) => '<select name="' + n + '"><option value="">Cable…</option>' + cerca.map((c) => '<option value="' + c.id + '">' + esc(c.nombre || D.CABLES[c.tipo] + ' #' + c.id) + ' (' + c.hilos + ')</option>').join('') + '</select>';
    cont.innerHTML = (lista.length ? lista.map((f) => '<div style="display:flex;gap:6px;align-items:center;padding:4px 0;border-bottom:1px solid var(--borde);font-size:13px">' + bolaHilo(f.hilo_a) + ' ' + nom(f.cable_a) + ' h' + f.hilo_a + ' ' + (f.splitter ? '<span class="chip sim">' + esc(nomSpl(f.splitter)) + '</span>' : '↔') + ' ' + bolaHilo(f.hilo_b) + ' ' + nom(f.cable_b) + ' h' + f.hilo_b + (f.nota ? ' <small class="ayuda">' + esc(f.nota) + '</small>' : '') + (D.puedeEditar ? '<button type="button" class="btn peq" style="margin-left:auto" data-bf="' + f.id + '">✕</button>' : '') + '</div>').join('') : '<div class="ayuda">Ninguna todavía.</div>')
      + (D.puedeEditar && cerca.length ? '<form id="ff" class="campos" style="grid-template-columns:1fr 1fr;margin-top:8px">' + '<div class="campo"><label>Cable que entra</label>' + selC('cable_a') + '</div><div class="campo"><label>Hilo</label><select name="hilo_a"></select></div>'
        + '<div class="campo"><label>Cable que sale</label>' + selC('cable_b') + '</div><div class="campo"><label>Hilo</label><select name="hilo_b"></select></div><div class="campo"><label>Pasa por splitter</label>' + selSpl('No, fusión directa') + '</div><div class="campo"><label>Nota</label><input name="nota" placeholder="Ej.: va a la NAP 04"></div><div class="ayuda" style="grid-column:1/-1">Si un hilo sale a varios por un splitter, agrega una fusión por cada salida con el mismo splitter. En un desbalanceado (ej. 10/90) son dos: una por la rama del 10 % y otra por la del 90 %.</div><div class="pie-form" style="grid-column:1/-1"><button class="btn peq prim">Agregar fusión</button></div></form>' : (D.puedeEditar ? '<div class="ayuda">Dibuja los cables que llegan aquí para poder anotar fusiones.</div>' : ''));
    const ff = $('#ff', cont);
    if (ff) { ff.cable_a.onchange = () => (ff.hilo_a.innerHTML = hilosDe(ff.cable_a.value)); ff.cable_b.onchange = () => (ff.hilo_b.innerHTML = hilosDe(ff.cable_b.value));
      ff.onsubmit = async (ev) => { ev.preventDefault(); const r = await post('/fibra/fusiones', { ...leer(ff), elemento_id: e.id }); if (r.error) return msg(r.error); await recargar(); editarElemento(D.elementos.find((x) => x.id === e.id)); }; }
    cont.querySelectorAll('[data-bf]').forEach((b) => (b.onclick = async () => { await post('/fibra/fusiones/' + b.dataset.bf + '/borrar'); await recargar(); editarElemento(D.elementos.find((x) => x.id === e.id)); }));
  }
  const cercanos = (e) => D.cables.map((c) => ({ c, d: Math.min(...c.puntos.map((p) => dist(p, [e.lat, e.lng]))) })).sort((a, b) => a.d - b.d).slice(0, 12).map((x) => x.c);
  const opcCables = (e) => '<option value="">Cable…</option>' + cercanos(e).map((c) => '<option value="' + c.id + '">' + esc(c.nombre || D.CABLES[c.tipo] + ' #' + c.id) + ' (' + c.hilos + ')</option>').join('');
  const opcHilos = (id) => { const c = D.cables.find((x) => x.id === Number(id)); return c ? Array.from({ length: c.hilos }, (_, i) => '<option value="' + (i + 1) + '">' + nombreHilo(c, i + 1) + '</option>').join('') : ''; };
  const reabrirEditor = async (id) => { await recargar(); editarElemento(D.elementos.find((x) => x.id === id)); };
  function salidasOlt(e, cont) {
    const d = e.datos || {}, l = D.fusiones.filter((f) => f.elemento_id === e.id && !f.cable_a);
    cont.innerHTML = (l.length ? l.map((f) => { const q = potH(f.cable_b, f.hilo_b); return '<div style="display:flex;gap:6px;align-items:center;padding:4px 0;border-bottom:1px solid var(--borde);font-size:13px"><b>PON ' + f.hilo_a + '</b> → ' + (f.splitter ? '<span class="chip sim">' + esc(nomSpl(f.splitter)) + '</span> ' : '') + bolaHilo(f.hilo_b) + ' ' + esc(nomCable(f.cable_b)) + ' h' + f.hilo_b + (q ? ' <small style="color:' + colorDbm(q.entrada) + '">' + dbm(q.entrada) + '</small>' : '') + (D.puedeEditar ? '<button type="button" class="btn peq" style="margin-left:auto" data-bf="' + f.id + '">✕</button>' : '') + '</div>'; }).join('') : '<div class="ayuda">Ningún PON conectado todavía.</div>')
      + (D.puedeEditar ? '<form id="fo" class="campos" style="grid-template-columns:1fr 1fr;margin-top:8px"><div class="campo"><label>Puerto PON</label><select name="puerto">' + Array.from({ length: d.puertos || 8 }, (_, i) => '<option value="' + (i + 1) + '">PON ' + (i + 1) + '</option>').join('') + '</select></div>'
        + '<div class="campo"><label>Splitter en el rack</label>' + selSpl('No') + '</div><div class="campo"><label>Cable que sale</label><select name="cable_b">' + opcCables(e) + '</select></div><div class="campo"><label>Hilo</label><select name="hilo_b"></select></div>'
        + '<div class="pie-form" style="grid-column:1/-1"><button class="btn peq prim">Conectar</button></div></form>' : '');
    const fo = $('#fo', cont);
    if (fo) { fo.cable_b.onchange = () => (fo.hilo_b.innerHTML = opcHilos(fo.cable_b.value)); fo.onsubmit = async (ev) => { ev.preventDefault(); const r = await post('/fibra/fusiones', { ...leer(fo), elemento_id: e.id }); if (r.error) return msg(r.error); reabrirEditor(e.id); }; }
    cont.querySelectorAll('[data-bf]').forEach((b) => (b.onclick = async () => { await post('/fibra/fusiones/' + b.dataset.bf + '/borrar'); reabrirEditor(e.id); }));
  }
  function entradaNap(e, cont) {
    const f = D.fusiones.find((x) => x.elemento_id === e.id && !x.cable_b), q = D.potencia.naps[e.id];
    cont.innerHTML = (f ? '<div style="display:flex;gap:6px;align-items:center;font-size:13px">' + bolaHilo(f.hilo_a) + ' ' + esc(nomCable(f.cable_a)) + ' h' + f.hilo_a + (q ? ' · llega <b style="color:' + colorDbm(q.entrada) + '">' + dbm(q.entrada) + '</b> · sale a los puertos <b style="color:' + colorDbm(q.salida) + '">' + dbm(q.salida) + '</b>' : ' · <small class="ayuda">no le llega potencia</small>') + (D.puedeEditar ? '<button type="button" class="btn peq" style="margin-left:auto" data-bf="' + f.id + '">✕</button>' : '') + '</div>' : '<div class="ayuda">Elige el hilo que alimenta el splitter de esta NAP.</div>')
      + (D.puedeEditar ? '<form id="fen" class="campos" style="grid-template-columns:1fr 1fr;margin-top:8px"><div class="campo"><label>Cable</label><select name="cable_a">' + opcCables(e) + '</select></div><div class="campo"><label>Hilo</label><select name="hilo_a"></select></div><div class="pie-form" style="grid-column:1/-1"><button class="btn peq prim">' + (f ? 'Cambiar' : 'Poner') + ' entrada</button></div></form>' : '');
    const fe = $('#fen', cont);
    if (fe) { fe.cable_a.onchange = () => (fe.hilo_a.innerHTML = opcHilos(fe.cable_a.value)); fe.onsubmit = async (ev) => { ev.preventDefault(); const r = await post('/fibra/fusiones', { ...leer(fe), elemento_id: e.id, a_nap: 1 }); if (r.error) return msg(r.error); reabrirEditor(e.id); }; }
    cont.querySelectorAll('[data-bf]').forEach((b) => (b.onclick = async () => { await post('/fibra/fusiones/' + b.dataset.bf + '/borrar'); reabrirEditor(e.id); }));
  }
  function tiposFibra() {
    const filas = (D.tipos || []).map((t) => '<div style="display:flex;gap:6px;align-items:center;padding:6px 0;border-bottom:1px solid var(--borde)"><b style="flex:1">' + esc(t.nombre) + '</b><small class="ayuda">' + D.CABLES[t.uso] + ' · ' + t.hilos + ' hilos · ' + t.atenuacion + ' dB/km</small><button type="button" class="btn peq" data-et="' + t.id + '">Editar</button></div>').join('') || '<div class="ayuda">No hay tipos.</div>';
    ventana('Tipos de fibra', '<p class="ayuda" style="margin-top:0">Los que usas al desplegar. Al dibujar un cable eliges uno y se ponen solos los hilos y el uso.</p>' + filas + '<button type="button" class="btn prim peq" id="ft-nuevo" style="margin-top:10px">＋ Tipo nuevo</button>', (f) => {
      f.querySelectorAll('[data-et]').forEach((b) => (b.onclick = () => editarTipo(D.tipos.find((t) => t.id === Number(b.dataset.et)))));
      $('#ft-nuevo', f).onclick = () => editarTipo({ uso: 'distribucion', hilos: 12, atenuacion: 0.35 });
    });
  }
  function editarTipo(t) {
    ventana(t.id ? esc(t.nombre) : 'Tipo de fibra nuevo', '<form id="ftf"><div class="campos" style="grid-template-columns:1fr 1fr"><div class="campo" style="grid-column:1/-1"><label>Nombre</label><input name="nombre" required value="' + esc(t.nombre || '') + '" placeholder="Ej.: ADSS 48 hilos vano 100"></div>'
      + '<div class="campo"><label>Se usa como</label><select name="uso">' + Object.entries(D.CABLES).map(([k, n]) => '<option value="' + k + '"' + (k === t.uso ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></div>'
      + '<div class="campo"><label>Hilos</label><input name="hilos" type="number" min="1" max="288" value="' + t.hilos + '"></div><div class="campo"><label>Pérdida (dB por km)</label><input name="atenuacion" inputmode="decimal" value="' + t.atenuacion + '"></div>'
      + '<div class="campo"><label>Notas</label><input name="notas" value="' + esc(t.notas || '') + '" placeholder="Marca, precio…"></div></div>'
      + '<div class="pie-form">' + (t.id ? '<button type="button" class="btn peq rojo" id="ftf-b" style="margin-right:auto">Borrar</button>' : '') + '<button type="button" class="btn peq" id="ftf-v">Volver</button><button class="btn prim">Guardar</button></div></form>', (f) => {
      const form = $('#ftf', f);
      form.onsubmit = async (ev) => { ev.preventDefault(); const r = await post('/fibra/tipos', { ...leer(form), id: t.id }); if (r.error) return msg(r.error); await recargar(); tiposFibra(); };
      $('#ftf-v', f).onclick = tiposFibra;
      if ($('#ftf-b', f)) $('#ftf-b', f).onclick = async () => { if (!(await siNo('¿Borrar el tipo ' + t.nombre + '? Los cables que lo usan se quedan como están.'))) return; await post('/fibra/tipos/' + t.id + '/borrar'); await recargar(); tiposFibra(); };
    });
  }

  // ---------- cuadro flotante: la mufa, la NAP o la OLT "abierta" ----------
  const ABRE = ['olt', 'nap', 'mufa', 'splitter', 'otro'];
  let caja = null, abiertoId = null;
  function abrir(id) {
    const e = D.elementos.find((x) => x.id === id); if (!e) return cerrarCaja();
    abiertoId = id;
    if (!caja) {
      caja = document.createElement('div'); caja.id = 'fibra-caja';
      caja.style.cssText = 'position:absolute;top:10px;right:10px;z-index:1100;width:min(380px,calc(100% - 20px));max-height:calc(100% - 20px);overflow:auto;background:var(--tarjeta,#fff);border:1px solid var(--borde);border-radius:12px;box-shadow:0 10px 30px #0003;font-size:13px';
      mapa.getContainer().parentNode.append(caja);
      L.DomEvent.disableClickPropagation(caja); L.DomEvent.disableScrollPropagation(caja);
    }
    const [l, col] = LETRA[e.tipo] || LETRA.otro, p = proyecto(e.proyecto_id), d = e.datos || {};
    let h = '<div style="display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--borde);position:sticky;top:0;background:inherit"><span style="width:24px;height:24px;border-radius:6px;background:' + col + ';color:#fff;display:grid;place-items:center;font-weight:700">' + l + '</span><div style="flex:1;min-width:0"><b>' + esc(e.nombre || D.TIPOS[e.tipo]) + '</b><div class="ayuda">' + D.TIPOS[e.tipo] + (p ? ' · ' + esc(p.nombre) : '') + '</div></div><button type="button" class="btn peq" data-cc>✕</button></div><div style="padding:10px 12px">';
    try { if (e.tipo === 'olt') h += cuerpoOlt(e, d); else if (e.tipo === 'nap') h += cuerpoNap(e, d); else h += cuerpoMufa(e); }
    catch (err) { console.error('Caja ' + e.id + ':', err); h += '<div class="ayuda">No se pudo mostrar el resumen de esta caja. Ábrela para verla completa.</div>'; }
    h += '<button type="button" class="btn prim" style="width:100%;margin-top:12px" data-caja="' + e.id + '">Abrir la caja</button>';
    h += '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">' + '<button type="button" class="btn peq" data-fx="elem:' + e.id + '">' + (D.puedeEditar ? 'Editar' : 'Ver datos') + '</button>' + (D.puedeEditar ? '<button type="button" class="btn peq" data-fx="mover:' + e.id + '">Mover</button>' : '') + '<a class="btn peq" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=' + e.lat + ',' + e.lng + '">Cómo llegar</a></div></div>';
    caja.innerHTML = h; caja.hidden = false;
    caja.querySelector('[data-cc]').onclick = cerrarCaja;
    caja.querySelectorAll('[data-fx]').forEach((b) => (b.onclick = () => accion(b.dataset.fx)));
    caja.querySelector('[data-caja]').onclick = () => window.abrirCaja && window.abrirCaja(e.id);
  }
  function cerrarCaja() { abiertoId = null; if (caja) caja.hidden = true; }
  const filaHilo = (cab, n, extra) => '<span style="display:inline-flex;align-items:center;gap:4px;min-width:0">' + bolaHilo(cab < 0 ? 0 : n) + '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(nomCable(cab)) + '</span><b>' + etH(cab, n) + '</b>' + (extra || '') + '</span>';
  const etiquetaDbm = (x) => '<b style="color:' + colorDbm(x) + ';white-space:nowrap">' + dbm(x) + '</b>';
  function cuerpoOlt(e, d) {
    const l = D.fusiones.filter((f) => f.elemento_id === e.id && !f.cable_a);
    return '<div class="ayuda" style="margin-bottom:6px">' + (d.puertos || 8) + ' PON · sale con ' + dbm(d.potencia ?? 5) + (d.olt_id ? ' · ' + esc(((D.olts || []).find((o) => o.id === d.olt_id) || {}).nombre || '') : '') + '</div>'
      + Array.from({ length: d.puertos || 8 }, (_, i) => { const sal = l.filter((f) => f.hilo_a === i + 1), pw = (d.potencias || [])[i] ?? d.potencia ?? 5;
        return '<div style="display:grid;grid-template-columns:56px 1fr auto;gap:6px;align-items:center;padding:4px 0;border-bottom:1px solid var(--borde)"><b>PON ' + (i + 1) + '</b><div>' + (sal.length ? sal.map((f) => filaHilo(f.cable_b, f.hilo_b, f.splitter ? ' <span class="chip sim">' + esc(nomSpl(f.splitter)) + '</span>' : '')).join('<br>') : '<span class="ayuda">Sin uso</span>') + '</div>' + etiquetaDbm(pw) + '</div>'; }).join('');
  }
  function cuerpoNap(e, d) {
    const q = D.potencia.naps[e.id], ent = D.fusiones.find((x) => x.elemento_id === e.id && !x.cable_b), cl = D.enNap.filter((c) => c.nap_id === e.id), n = d.puertos || 8;
    let h = '<div style="padding:8px;border-radius:8px;background:#f8fafc;border:1px solid var(--borde);margin-bottom:8px">'
      + (ent ? '<div>Entra: ' + filaHilo(ent.cable_a, ent.hilo_a) + '</div>' : '<div class="ayuda">No se ha dicho qué hilo la alimenta.</div>')
      + '<div style="display:flex;gap:10px;margin-top:4px;flex-wrap:wrap"><span>Llega ' + etiquetaDbm(q ? q.entrada : null) + '</span><span>Splitter ' + esc(d.splitter || '1x' + n + ' (estimado)') + '</span><span>Sale ' + etiquetaDbm(q ? q.salida : null) + '</span></div>'
      + (q && q.origen ? '<div class="ayuda">Desde ' + esc(q.origen) + '</div>' : '') + '</div>';
    h += '<div style="display:grid;grid-template-columns:repeat(' + (n > 8 ? 4 : 2) + ',1fr);gap:6px">' + Array.from({ length: n }, (_, i) => { const c = cl.find((x) => x.nap_puerto === i + 1);
      return '<div style="border:1px solid ' + (c ? '#86efac' : 'var(--borde)') + ';background:' + (c ? '#f0fdf4' : 'transparent') + ';border-radius:8px;padding:6px;min-width:0"><div style="display:flex;justify-content:space-between"><b>' + (i + 1) + '</b>' + (q ? '<small style="color:' + colorDbm(q.salida) + '" title="Estimado">' + q.salida.toFixed(1) + '</small>' : '') + '</div>'
        + (c ? '<a href="/clientes/' + c.id + '" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(c.nombre) + '</a>' : '<small class="ayuda">Libre</small>') + '</div>'; }).join('') + '</div>';
    const fus = D.fusiones.filter((f) => f.elemento_id === e.id && f.cable_a && f.cable_b);
    if (fus.length) h += '<div style="margin-top:10px"><b>Fusiones de paso</b></div>' + listaFus(e, fus);
    return h + '<div class="ayuda" style="margin-top:6px">' + cl.length + ' de ' + n + ' puertos ocupados</div>';
  }
  function listaFus(e, fus) {
    const en = (D.potencia.enElemento[e.id] || []);
    const pAqui = (cab, n) => { const x = en.filter((y) => y.cable === cab && y.hilo === n).sort((a, b) => b.dbm - a.dbm)[0]; return x ? x.dbm : null; };
    // se agrupan por los dos cables
    const grupos = {}; fus.forEach((f) => { const k = f.cable_a + '>' + f.cable_b; (grupos[k] = grupos[k] || []).push(f); });
    return Object.values(grupos).map((g) => '<div style="margin-top:6px;border:1px solid var(--borde);border-radius:8px;overflow:hidden"><div style="display:grid;grid-template-columns:1fr 64px 1fr;background:#f8fafc;padding:4px 8px;font-weight:600"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(nomCable(g[0].cable_a)) + '</span><span></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right">' + esc(nomCable(g[0].cable_b)) + '</span></div>'
      + g.map((f) => { const pa = pAqui(f.cable_a, f.hilo_a) ?? pAqui(f.cable_b, f.hilo_b), ca = colorHilo(f.cable_a < 0 ? 0 : f.hilo_a).hex, cb = colorHilo(f.cable_b < 0 ? 0 : f.hilo_b).hex;
        return '<div style="display:grid;grid-template-columns:1fr 64px 1fr;align-items:center;padding:3px 8px;border-top:1px solid var(--borde)"><span>' + bolaHilo(f.cable_a < 0 ? 0 : f.hilo_a) + ' ' + etH(f.cable_a, f.hilo_a) + (pa != null ? ' ' + etiquetaDbm(pa) : '') + '</span>'
          + '<span title="' + (f.splitter ? 'Splitter ' + esc(nomSpl(f.splitter)) : 'Fusión') + '" style="height:4px;border-radius:2px;background:linear-gradient(90deg,' + ca + ',' + cb + ');position:relative">' + (f.splitter ? '<span style="position:absolute;left:50%;top:-8px;transform:translateX(-50%);font-size:9px;white-space:nowrap;background:#fff;border:1px solid var(--borde);border-radius:4px;padding:0 2px">' + esc(nomSpl(f.splitter)) + '</span>' : '') + '</span>'
          + '<span style="text-align:right">' + bolaHilo(f.cable_b < 0 ? 0 : f.hilo_b) + ' ' + etH(f.cable_b, f.hilo_b) + (potH(f.cable_b, f.hilo_b) && potH(f.cable_b, f.hilo_b).elemento === e.id ? ' ' + etiquetaDbm(potH(f.cable_b, f.hilo_b).entrada) : '') + '</span></div>'; }).join('') + '</div>').join('');
  }
  function cuerpoMufa(e) {
    const fus = D.fusiones.filter((f) => f.elemento_id === e.id && f.cable_a && f.cable_b), d = e.datos || {};
    const cabs = new Set(); fus.forEach((f) => { cabs.add(f.cable_a); cabs.add(f.cable_b); });
    const pasan = cercanos(e).filter((c) => !cabs.has(c.id) && Math.min(...c.puntos.map((p) => dist(p, [e.lat, e.lng]))) < 40);
    return '<div class="ayuda">' + fus.length + ' fusión' + (fus.length === 1 ? '' : 'es') + (d.capacidad ? ' de ' + d.capacidad : '') + (d.splitter ? ' · splitter ' + esc(d.splitter) : '') + ' · ' + cabs.size + ' cable' + (cabs.size === 1 ? '' : 's') + '</div>'
      + (fus.length ? listaFus(e, fus) : '<div class="ayuda" style="margin-top:6px">Todavía no tiene fusiones.</div>')
      + (pasan.length ? '<div class="ayuda" style="margin-top:8px">Pasan sin fusionar: ' + pasan.map((c) => esc(c.nombre || D.CABLES[c.tipo])).join(', ') + '</div>' : '')
      + (e.notas ? '<div style="margin-top:6px"><small>' + esc(e.notas) + '</small></div>' : '');
  }
  function editarCable(c) {
    const puede = D.puedeEditar;
    const filas = (c.hilos_info || []).map((h) => { const q = c.id ? potH(c.id, h.n) : null; return '<tr><td>' + bolaHilo(h.n) + '</td><td style="white-space:nowrap">' + nombreHilo(c, h.n) + (q ? '<br><small title="' + esc(q.origen) + '" style="color:' + colorDbm(q.salida) + '">⚡ ' + dbm(q.entrada) + ' → ' + dbm(q.salida) + '</small>' : '') + '</td><td><select data-h="' + h.n + '"' + (puede ? '' : ' disabled') + '>' + Object.entries(D.USOS).map(([k, t]) => '<option value="' + k + '"' + (k === h.uso ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></td><td><input data-hn="' + h.n + '" value="' + esc(h.nota || '') + '" placeholder="A dónde va"' + (puede ? '' : ' disabled') + ' style="width:100%"></td></tr>'; }).join('');
    const tf = tipoFibra(c);
    ventana(c.id ? esc(c.nombre || 'Cable') : 'Cable nuevo', '<form id="fc"><div class="campos" style="grid-template-columns:1fr 1fr"><div class="campo" style="grid-column:1/-1"><label>Tipo de fibra</label><select name="tipo_fibra_id"><option value="">— Sin tipo —</option>' + (D.tipos || []).map((t) => '<option value="' + t.id + '"' + (tf && tf.id === t.id ? ' selected' : '') + '>' + esc(t.nombre) + ' · ' + t.hilos + ' hilos</option>').join('') + '</select></div><div class="campo"><label>Nombre</label><input name="nombre" value="' + esc(c.nombre || '') + '" placeholder="Ej.: Troncal LM → VS"></div>'
      + '<div class="campo"><label>Tipo</label><select name="tipo">' + Object.entries(D.CABLES).map(([k, t]) => '<option value="' + k + '"' + (k === (c.tipo || 'distribucion') ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></div>'
      + '<div class="campo"><label>Hilos</label><input name="hilos" type="number" min="1" max="288" value="' + (c.hilos || 12) + '"></div><div class="campo"><label>Proyecto</label>' + selProy(c.proyecto_id) + '</div>'
      + '<div class="campo" style="grid-column:1/-1"><label>Notas</label><input name="notas" value="' + esc(c.notas || '') + '"></div></div>'
      + '<p class="ayuda" style="margin:0">Largo: <b>' + metros(c.metros || largo(c.puntos || [])) + '</b>' + (c.grabado ? ' (grabado con el GPS)' : '') + (tf ? ' · pierde ' + (tf.atenuacion * (c.metros || 0) / 1000).toFixed(2) + ' dB' : '') + '</p>'
      + (c.id ? '<div style="max-height:300px;overflow:auto;margin-top:8px"><table style="width:100%;font-size:13px"><tbody>' + filas + '</tbody></table></div>' : '<p class="ayuda">Después de guardarlo puedes marcar qué hilo lleva potencia y a dónde va cada uno.</p>')
      + (puede ? '<div class="pie-form">' + (c.id ? '<button type="button" class="btn peq rojo" id="fc-borrar" style="margin-right:auto">Borrar</button><button type="button" class="btn peq" id="fc-redib">Redibujar</button>' : '') + '<button type="button" class="btn peq" data-cerrar>Cancelar</button><button class="btn prim">Guardar</button></div>' : '') + '</form>', (f) => {
      const form = $('#fc', f);
      form.tipo_fibra_id.onchange = () => { const t = D.tipos.find((x) => x.id === Number(form.tipo_fibra_id.value)); if (t) { form.tipo.value = t.uso; form.hilos.value = t.hilos; } };
      form.onsubmit = async (ev) => { ev.preventDefault();
        const hi = [...form.querySelectorAll('[data-h]')].map((s) => ({ n: Number(s.dataset.h), uso: s.value, nota: form.querySelector('[data-hn="' + s.dataset.h + '"]').value }));
        const r = await post('/fibra/cables', { ...leer(form), id: c.id, puntos: c.id ? undefined : c.puntos, hilos_info: hi, grabado: c.grabado, marcas: c.marcas }); if (r.error) return msg(r.error); cerrar(); recargar(); };
      if ($('#fc-borrar', f)) $('#fc-borrar', f).onclick = async () => { if (!(await siNo('¿Borrar este cable y sus fusiones?'))) return; await post('/fibra/cables/' + c.id + '/borrar'); cerrar(); recargar(); };
      if ($('#fc-redib', f)) $('#fc-redib', f).onclick = () => { cerrar(); dibujarCable(c); };
    });
  }
  function proyectos() {
    const filas = D.proyectos.map((p) => '<div style="display:flex;gap:6px;align-items:center;padding:6px 0;border-bottom:1px solid var(--borde)"><span style="width:12px;height:12px;border-radius:3px;background:' + (p.color || '#1f6feb') + '"></span><b style="flex:1">' + esc(p.nombre) + '</b>'
      + '<span class="chip ' + (p.estado === 'montado' ? 'activo' : 'sim') + '">' + (p.estado === 'montado' ? 'Montado' : 'En diseño') + '</span><button type="button" class="btn peq" data-ep="' + p.id + '">Editar</button></div>').join('') || '<div class="ayuda">Todavía no hay proyectos.</div>';
    ventana('Proyectos de fibra', '<p class="ayuda" style="margin-top:0">Un proyecto es un despliegue que estás diseñando (NAP futuras, rutas). Sale punteado en el mapa. Cuando lo montes, márcalo como "Montado".</p>' + filas + '<button type="button" class="btn prim peq" id="fp-nuevo" style="margin-top:10px">＋ Proyecto nuevo</button>', (f) => {
      f.querySelectorAll('[data-ep]').forEach((b) => (b.onclick = () => editarProyecto(D.proyectos.find((p) => p.id === Number(b.dataset.ep)))));
      $('#fp-nuevo', f).onclick = () => editarProyecto({ estado: 'proyecto' });
    });
  }
  function editarProyecto(p) {
    ventana(p.id ? esc(p.nombre) : 'Proyecto nuevo', '<form id="fpr"><div class="campos" style="grid-template-columns:1fr 1fr"><div class="campo" style="grid-column:1/-1"><label>Nombre</label><input name="nombre" value="' + esc(p.nombre || '') + '" required placeholder="Ej.: Sector La Loma"></div>'
      + '<div class="campo"><label>Estado</label><select name="estado"><option value="proyecto"' + (p.estado !== 'montado' ? ' selected' : '') + '>En diseño</option><option value="montado"' + (p.estado === 'montado' ? ' selected' : '') + '>Montado</option></select></div>'
      + '<div class="campo"><label>Color</label><input type="color" name="color" value="' + (p.color || '#1f6feb') + '"></div><div class="campo" style="grid-column:1/-1"><label>Notas</label><input name="notas" value="' + esc(p.notas || '') + '"></div></div>'
      + '<div class="pie-form">' + (p.id ? '<button type="button" class="btn peq rojo" id="fpr-b" style="margin-right:auto">Borrar</button>' : '') + '<button type="button" class="btn peq" id="fpr-v">Volver</button><button class="btn prim">Guardar</button></div></form>', (f) => {
      const form = $('#fpr', f);
      form.onsubmit = async (ev) => { ev.preventDefault(); const r = await post('/fibra/proyectos', { ...leer(form), id: p.id }); if (r.error) return msg(r.error); if (!p.id) { ver = String(r.id); localStorage.setItem('fibra_ver', ver); } await recargar(); proyectos(); };
      $('#fpr-v', f).onclick = proyectos;
      if ($('#fpr-b', f)) $('#fpr-b', f).onclick = async () => { const todo = await siNo('¿Borrar también todo lo dibujado en este proyecto? (Si dices No, lo dibujado se queda como montado.)', 'Sí, borrar todo', 'No, dejarlo'); await post('/fibra/proyectos/' + p.id + '/borrar', { conTodo: todo }); if (ver === String(p.id)) ver = 'montado'; await recargar(); proyectos(); };
    });
  }
  function siNo(t, si = 'Sí', no = 'No') {
    return new Promise((ok) => { const caja = document.createElement('div'); caja.className = 'modal-fondo'; caja.style.zIndex = 1300;
      caja.innerHTML = '<div class="modal-caja" style="max-width:380px"><p style="margin-top:0">' + esc(t) + '</p><div class="pie-form"><button type="button" class="btn" data-n>' + no + '</button><button type="button" class="btn prim" data-s>' + si + '</button></div></div>';
      document.body.append(caja); caja.querySelector('[data-s]').onclick = () => { caja.remove(); ok(true); }; caja.querySelector('[data-n]').onclick = () => { caja.remove(); ok(false); }; });
  }

  // ---------- barra de modos (dibujar / grabar) ----------
  let barraEl = null;
  function barra(texto, botones) {
    if (!barraEl) { barraEl = document.createElement('div'); barraEl.className = 'mp-aviso'; barraEl.style.flexWrap = 'wrap'; barraEl.style.maxWidth = '94%'; mapa.getContainer().parentNode.append(barraEl); }
    barraEl.innerHTML = '<span id="fb-txt">' + texto + '</span>'; botones.forEach(([t, fn]) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.onclick = fn; barraEl.append(b); });
    barraEl.style.display = 'flex';
  }
  const barraTxt = (t) => { const s = $('#fb-txt'); if (s) s.textContent = t; };
  function finModo() { if (modo && modo.fin) modo.fin(); modo = null; if (barraEl) barraEl.style.display = 'none'; mapa.getContainer().style.cursor = ''; mapa.getContainer().classList.remove('fibra-dibujando'); }
  // Mientras se dibuja, los puntos y líneas del mapa no atrapan el toque: todo toque cae en el mapa
  const st = document.createElement('style'); st.textContent = '.fibra-dibujando .leaflet-interactive, .fibra-dibujando .leaflet-marker-icon { pointer-events: none !important; }'; document.head.append(st);
  const avisar = (t) => { barraTxt(t); if (barraEl) { barraEl.style.background = '#b91c1c'; setTimeout(() => (barraEl.style.background = ''), 1500); } };
  mapa.on('click', (e) => { if (modo && modo.fn) modo.fn(e.latlng); });
  const empezarModo = (m) => { modo = m; mapa.getContainer().classList.add('fibra-dibujando'); };
  function gpsUna(fn) { if (!navigator.geolocation) return alert('Este teléfono no da la ubicación'); navigator.geolocation.getCurrentPosition((p) => fn(L.latLng(p.coords.latitude, p.coords.longitude)), () => alert('No se pudo obtener la ubicación'), { enableHighAccuracy: true, timeout: 15000 }); }

  function dibujarCable(existente) {
    finModo();
    const pts = [], linea = L.polyline([], { color: '#f28c28', weight: 4, dashArray: '6 6' }).addTo(mapa), marcas = L.layerGroup().addTo(mapa);
    const act = () => { linea.setLatLngs(pts); marcas.clearLayers(); pts.forEach((p) => L.circleMarker(p, { radius: 4, color: '#f28c28' }).addTo(marcas)); barraTxt('Toca el mapa punto por punto (' + pts.length + ' puntos · ' + metros(largo(pts)) + ')'); };
    mapa.getContainer().style.cursor = 'crosshair';
    barra('Toca el mapa punto por punto', [['Deshacer', () => { pts.pop(); act(); }], ['Mi ubicación', () => gpsUna((ll) => { pts.push([ll.lat, ll.lng]); act(); })], ['Terminar', async () => {
      if (pts.length < 2) return avisar('Pon al menos 2 puntos');
      const p = pts.slice(); finModo();
      if (existente && existente.id) { const r = await post('/fibra/cables', { id: existente.id, puntos: p }); if (r.error) alert(r.error); return recargar(); }
      editarCable({ puntos: p, tipo: 'distribucion', hilos: 12, proyecto_id: proyActual() });
    }], ['Cancelar', finModo]]);
    empezarModo({ fn: (ll) => { pts.push([ll.lat, ll.lng]); act(); }, fin: () => { linea.remove(); marcas.remove(); } });
  }

  // Recorrido con el GPS: se va trazando mientras caminas o vas en el vehículo, y marcas lo que encuentras
  function grabar() {
    if (!navigator.geolocation) return alert('Este teléfono no da la ubicación');
    finModo();
    const pts = [], marcasG = [], linea = L.polyline([], { color: '#d64545', weight: 5 }).addTo(mapa), capaM = L.layerGroup().addTo(mapa);
    let pausa = false, yo = null, prec = null, wake = null;
    try { if (navigator.wakeLock) navigator.wakeLock.request('screen').then((w) => (wake = w)).catch(() => {}); } catch {}
    const act = () => barraTxt((pausa ? '⏸ En pausa · ' : '● Grabando · ') + metros(largo(pts)) + (prec != null ? ' · GPS ±' + Math.round(prec) + ' m' : ' · buscando GPS…') + (marcasG.length ? ' · ' + marcasG.length + ' marcas' : ''));
    const id = navigator.geolocation.watchPosition((p) => {
      const ll = [p.coords.latitude, p.coords.longitude]; prec = p.coords.accuracy;
      if (yo) yo.setLatLng(ll); else yo = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#d64545', fillOpacity: 1 }).addTo(mapa);
      if (!pausa && prec <= 35 && (!pts.length || dist(pts[pts.length - 1], ll) >= 4)) { pts.push(ll); linea.setLatLngs(pts); if (pts.length === 1) mapa.setView(ll, 18); else mapa.panTo(ll); }
      act();
    }, (e) => barraTxt('GPS: ' + e.message), { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
    const marcar = () => elegirTipo((t) => { const ll = pts.length ? pts[pts.length - 1] : (yo && [yo.getLatLng().lat, yo.getLatLng().lng]); if (!ll) return avisar('Todavía no hay señal de GPS');
      marcasG.push({ tipo: t, lat: ll[0], lng: ll[1], nombre: D.TIPOS[t] + ' ' + (marcasG.filter((m) => m.tipo === t).length + 1) }); L.marker(ll, { icon: icono({ tipo: t }) }).addTo(capaM); act(); }, '¿Qué hay aquí?');
    barra('● Buscando GPS…', [['Marcar aquí', marcar], ['Pausar', (ev) => { pausa = !pausa; ev.target.textContent = pausa ? 'Seguir' : 'Pausar'; act(); }], ['Terminar', () => {
      if (pts.length < 2) return avisar('Camina un poco más: todavía no hay recorrido');
      const p = pts.slice(), m = marcasG.slice(); finModo();
      editarCable({ puntos: p, tipo: 'distribucion', hilos: 12, proyecto_id: proyActual(), grabado: true, marcas: m, metros: largo(p) });
    }], ['Cancelar', async () => { if (pts.length > 2 && !(await siNo('¿Descartar el recorrido grabado?'))) return; finModo(); }]]);
    modo = { fin: () => { navigator.geolocation.clearWatch(id); linea.remove(); capaM.remove(); if (yo) yo.remove(); try { if (wake) wake.release(); } catch {} } };
  }

  // Botones dentro de los popups
  mapa.getContainer().addEventListener('click', (ev) => { const b = ev.target.closest('[data-fx]'); if (b) accion(b.dataset.fx); });
  function accion(fx) {
    const [t, id] = fx.split(':'), n = Number(id); mapa.closePopup();
    if (t === 'cable') editarCable(D.cables.find((c) => c.id === n));
    if (t === 'elem') editarElemento(D.elementos.find((e) => e.id === n));
    if (t === 'mover') { const e = D.elementos.find((x) => x.id === n); ubicarNuevo(e.tipo, e); }
  }

  // para la caja gráfica (caja.js)
  window.fibraCaja = { get D() { return D; }, recargar, siNo, post, colorHilo, colorDbm, nomSpl, puedeEditar: () => !!(D && D.puedeEditar) };
  fetch('/fibra/datos').then((r) => r.json()).then((d) => { D = d; panelHtml(); pintar(); });
})();
