// Fibra (FTTH) sobre el mapa de la red: capas, proyectos, dibujo, recorrido con GPS, hilos, fusiones y puertos de NAP.
(function () {
  const mapa = window.mapaRed; if (!mapa) return;
  const panel = document.getElementById('fibra-panel'); if (!panel) return;
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const $ = (s, r = document) => r.querySelector(s);
  const LETRA = { nap: ['N', '#2e9e5b'], mufa: ['M', '#f28c28'], reserva: ['R', '#7b4bd1'], poste: ['', '#6b7280'], splitter: ['S', '#0f9fa8'], otro: ['•', '#8a94a6'] };
  const ESTILO = { troncal: { color: '#14213d', weight: 6 }, distribucion: { color: '#1f6feb', weight: 4 }, drop: { color: '#6b7280', weight: 2 } };
  let D = null, ver = localStorage.getItem('fibra_ver') || 'montado', modo = null;
  const capas = {}; const visibles = JSON.parse(localStorage.getItem('fibra_capas') || 'null') || { cables: true, nap: true, mufa: true, reserva: true, poste: false, splitter: true, otro: true };
  ['cables', 'nap', 'mufa', 'reserva', 'poste', 'splitter', 'otro'].forEach((k) => (capas[k] = L.layerGroup()));
  const metros = (m) => (m >= 1000 ? (m / 1000).toFixed(2) + ' km' : Math.round(m) + ' m');
  const dist = (a, b) => mapa.distance(L.latLng(a), L.latLng(b));
  const largo = (pts) => pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0);
  const proyecto = (id) => (D.proyectos || []).find((p) => p.id === id) || null;
  const enDiseno = (x) => { const p = proyecto(x.proyecto_id); return !!(p && p.estado === 'proyecto'); };
  const visible = (x) => (ver === 'todo' ? true : ver === 'montado' ? !enDiseno(x) : String(x.proyecto_id) === ver);
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json()).catch(() => ({ error: 'No se pudo conectar' }));
  const colorHilo = (n) => { const c = D.COLORES[(n - 1) % 12]; return { nombre: c[0], hex: c[1], tubo: Math.ceil(n / 12) }; };
  const bolaHilo = (n) => { const c = colorHilo(n); return '<span title="' + c.nombre + '" style="display:inline-block;width:12px;height:12px;border-radius:50%;background:' + c.hex + ';border:1px solid #0003;vertical-align:-2px"></span>'; };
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
      const st = ESTILO[c.tipo] || ESTILO.distribucion, p = proyecto(c.proyecto_id), dis = enDiseno(c), pot = c.hilos_info.some((h) => h.uso === 'potencia');
      if (pot) L.polyline(c.puntos, { color: '#f2c200', weight: st.weight + 6, opacity: 0.55, interactive: false }).addTo(capas.cables);
      L.polyline(c.puntos, { color: (p && p.color) || st.color, weight: st.weight, opacity: dis ? 0.8 : 0.95, dashArray: dis ? '10 8' : null })
        .bindTooltip(esc(c.nombre || D.CABLES[c.tipo]) + ' · ' + c.hilos + ' hilos · ' + metros(c.metros || 0), { sticky: true })
        .bindPopup(() => popCable(c)).addTo(capas.cables);
      n.cables = (n.cables || 0) + 1;
    }
    for (const e of D.elementos.filter(visible)) {
      L.marker([e.lat, e.lng], { icon: icono(e) }).bindPopup(() => popElem(e)).bindTooltip(esc(e.nombre || D.TIPOS[e.tipo])).addTo(capas[e.tipo] || capas.otro);
      n[e.tipo] = (n[e.tipo] || 0) + 1;
    }
    Object.entries(capas).forEach(([k, g]) => { if (visibles[k]) g.addTo(mapa); else g.remove(); const s = $('#fn-' + k); if (s) s.textContent = n[k] || ''; });
  }
  function popCable(c) {
    const pot = c.hilos_info.filter((h) => h.uso === 'potencia'), p = proyecto(c.proyecto_id);
    return '<div class="pop-t">' + esc(c.nombre || 'Cable') + '</div><div>' + D.CABLES[c.tipo] + ' · ' + c.hilos + ' hilos · ' + metros(c.metros || 0) + '</div>'
      + (p ? '<div><small>' + esc(p.nombre) + (p.estado === 'proyecto' ? ' (en diseño)' : '') + '</small></div>' : '')
      + (pot.length ? '<div>Con potencia: ' + pot.map((h) => bolaHilo(h.n) + ' ' + h.n).join(' ') + '</div>' : '<div><small class="ayuda">Ningún hilo marcado con potencia</small></div>')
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
      + capa('cables', 'Cables', '<span style="width:16px;border-top:4px solid #1f6feb;flex:none"></span>') + capa('nap', 'NAP', bola('nap')) + capa('mufa', 'Mufas', bola('mufa'))
      + capa('reserva', 'Reservas', bola('reserva')) + capa('splitter', 'Splitters', bola('splitter')) + capa('poste', 'Postes', bola('poste')) + capa('otro', 'Otros', bola('otro'))
      + '<div class="ayuda" style="margin-top:4px;line-height:1.6"><span style="display:inline-block;width:18px;border-top:6px solid #14213d;vertical-align:middle"></span> troncal · <span style="display:inline-block;width:18px;border-top:4px solid #1f6feb;vertical-align:middle"></span> distribución · <span style="display:inline-block;width:18px;border-top:2px solid #6b7280;vertical-align:middle"></span> drop<br><span style="display:inline-block;width:18px;border-top:8px solid #f2c20099;vertical-align:middle"></span> lleva potencia · <span style="display:inline-block;width:18px;border-top:3px dashed #1f6feb;vertical-align:middle"></span> en diseño</div>'
      + (D.puedeEditar ? '<div style="display:grid;gap:6px;margin-top:10px"><button type="button" class="btn peq" id="f-elem">＋ Poner NAP, mufa, reserva, poste…</button><button type="button" class="btn peq" id="f-cable">✎ Dibujar cable</button><button type="button" class="btn peq prim" id="f-gps">● Grabar recorrido con el GPS</button><button type="button" class="btn peq" id="f-proy">Proyectos (' + D.proyectos.length + ')</button></div>' : '');
    $('#f-ver').value = [...$('#f-ver').options].some((o) => o.value === ver) ? ver : 'montado';
    $('#f-ver').onchange = (e) => { ver = e.target.value; localStorage.setItem('fibra_ver', ver); pintar(); };
    panel.querySelectorAll('[data-fcapa]').forEach((c) => (c.onchange = () => { visibles[c.dataset.fcapa] = c.checked; localStorage.setItem('fibra_capas', JSON.stringify(visibles)); pintar(); }));
    if (D.puedeEditar) { $('#f-elem').onclick = () => elegirTipo((t) => ubicarNuevo(t)); $('#f-cable').onclick = dibujarCable; $('#f-gps').onclick = grabar; $('#f-proy').onclick = proyectos; }
  }
  const proyActual = () => (/^\d+$/.test(ver) ? Number(ver) : '');

  // ---------- ventana de edición ----------
  let fondo = null;
  function ventana(titulo, html, alAbrir) {
    if (!fondo) { fondo = document.createElement('div'); fondo.className = 'modal-fondo'; fondo.style.zIndex = 1200; document.body.append(fondo); fondo.addEventListener('click', (e) => { if (e.target === fondo) cerrar(); }); }
    fondo.innerHTML = '<div class="modal-caja" style="max-width:560px;max-height:90vh;overflow:auto"><div style="display:flex;align-items:center;gap:8px;margin-bottom:10px"><h3 style="margin:0;flex:1">' + titulo + '</h3><button type="button" class="btn peq" data-cerrar>✕</button></div><div id="fv-cuerpo">' + html + '</div><div id="fv-msg" class="ayuda" style="margin-top:8px;color:#b91c1c"></div></div>';
    fondo.hidden = false; fondo.querySelector('[data-cerrar]').onclick = cerrar; if (alAbrir) alAbrir(fondo);
  }
  const cerrar = () => { if (fondo) fondo.hidden = true; };
  const msg = (t) => { const m = $('#fv-msg'); if (m) m.textContent = t || ''; };
  const selProy = (v) => '<select name="proyecto_id"><option value="">Ninguno (lo montado)</option>' + D.proyectos.map((p) => '<option value="' + p.id + '"' + (String(v) === String(p.id) ? ' selected' : '') + '>' + esc(p.nombre) + (p.estado === 'proyecto' ? ' (diseño)' : '') + '</option>').join('') + '</select>';
  const leer = (f) => Object.fromEntries(new FormData(f));
  async function recargar() { D = Object.assign(D, await fetch('/fibra/datos').then((r) => r.json())); panelHtml(); pintar(); }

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
    const esp = { nap: '<div class="campo"><label>Puertos</label><input name="puertos" type="number" min="1" max="64" value="' + (d.puertos || 8) + '"></div><div class="campo"><label>Splitter</label><input name="splitter" value="' + esc(d.splitter || '') + '" placeholder="1x8"></div>',
      splitter: '<div class="campo"><label>Tipo</label><input name="splitter" value="' + esc(d.splitter || '1x8') + '"></div>', mufa: '<div class="campo"><label>Capacidad (fusiones)</label><input name="capacidad" type="number" value="' + (d.capacidad || '') + '"></div>',
      reserva: '<div class="campo"><label>Metros de reserva</label><input name="metros" type="number" value="' + (d.metros || '') + '"></div>', poste: '<div class="campo"><label>Número</label><input name="numero" value="' + esc(d.numero || '') + '"></div><div class="campo"><label>Dueño del poste</label><input name="dueno" value="' + esc(d.dueno || '') + '" placeholder="Ej.: Edenorte"></div>' }[e.tipo] || '';
    let html = '<form id="fe"><div class="campos" style="grid-template-columns:1fr 1fr"><div class="campo"><label>Tipo</label><select name="tipo">' + Object.entries(D.TIPOS).map(([k, t]) => '<option value="' + k + '"' + (k === e.tipo ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></div>'
      + '<div class="campo"><label>Nombre</label><input name="nombre" value="' + esc(e.nombre || '') + '" placeholder="Ej.: NAP 03 Calle Duarte"></div>' + esp
      + '<div class="campo" style="grid-column:1/-1"><label>Proyecto</label>' + selProy(e.proyecto_id) + '</div><div class="campo" style="grid-column:1/-1"><label>Notas</label><input name="notas" value="' + esc(e.notas || '') + '"></div></div>'
      + (puede ? '<div class="pie-form">' + (e.id ? '<button type="button" class="btn peq rojo" id="fe-borrar" style="margin-right:auto">Borrar</button>' : '') + '<button class="btn prim">Guardar</button></div>' : '') + '</form>';
    if (e.id && e.tipo === 'nap') html += '<h4 style="margin:14px 0 6px">Puertos</h4><div id="fe-puertos"></div>';
    if (e.id && ['nap', 'mufa', 'splitter', 'otro'].includes(e.tipo)) html += '<h4 style="margin:14px 0 6px">Fusiones aquí</h4><div id="fe-fus"></div>';
    ventana(e.id ? esc(e.nombre || D.TIPOS[e.tipo]) : 'Nueva ' + D.TIPOS[e.tipo].toLowerCase(), html, (f) => {
      const form = $('#fe', f);
      form.tipo.onchange = () => editarElemento({ ...e, ...leer(form), datos: d });
      form.onsubmit = async (ev) => { ev.preventDefault(); const r = await post('/fibra/elementos', { ...leer(form), id: e.id, lat: e.lat, lng: e.lng }); if (r.error) return msg(r.error); cerrar(); recargar(); };
      if ($('#fe-borrar', f)) $('#fe-borrar', f).onclick = async () => { if (!(await siNo('¿Borrar ' + (e.nombre || 'este elemento') + '? Se quitan sus fusiones y los clientes de sus puertos.'))) return; await post('/fibra/elementos/' + e.id + '/borrar'); cerrar(); recargar(); };
      if (e.id && e.tipo === 'nap') puertos(e, $('#fe-puertos', f));
      if ($('#fe-fus', f)) fusiones(e, $('#fe-fus', f));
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
    const lista = D.fusiones.filter((f) => f.elemento_id === e.id);
    const hilosDe = (id) => { const c = D.cables.find((x) => x.id === Number(id)); return c ? Array.from({ length: c.hilos }, (_, i) => '<option value="' + (i + 1) + '">' + nombreHilo(c, i + 1) + '</option>').join('') : ''; };
    const selC = (n) => '<select name="' + n + '"><option value="">Cable…</option>' + cerca.map((c) => '<option value="' + c.id + '">' + esc(c.nombre || D.CABLES[c.tipo] + ' #' + c.id) + ' (' + c.hilos + ')</option>').join('') + '</select>';
    cont.innerHTML = (lista.length ? lista.map((f) => '<div style="display:flex;gap:6px;align-items:center;padding:4px 0;border-bottom:1px solid var(--borde);font-size:13px">' + bolaHilo(f.hilo_a) + ' ' + nom(f.cable_a) + ' h' + f.hilo_a + ' ↔ ' + bolaHilo(f.hilo_b) + ' ' + nom(f.cable_b) + ' h' + f.hilo_b + (f.nota ? ' <small class="ayuda">' + esc(f.nota) + '</small>' : '') + (D.puedeEditar ? '<button type="button" class="btn peq" style="margin-left:auto" data-bf="' + f.id + '">✕</button>' : '') + '</div>').join('') : '<div class="ayuda">Ninguna todavía.</div>')
      + (D.puedeEditar && cerca.length ? '<form id="ff" class="campos" style="grid-template-columns:1fr 1fr;margin-top:8px">' + '<div class="campo"><label>Cable que entra</label>' + selC('cable_a') + '</div><div class="campo"><label>Hilo</label><select name="hilo_a"></select></div>'
        + '<div class="campo"><label>Cable que sale</label>' + selC('cable_b') + '</div><div class="campo"><label>Hilo</label><select name="hilo_b"></select></div><div class="campo" style="grid-column:1/-1"><label>Nota</label><input name="nota" placeholder="Ej.: va a la NAP 04"></div><div class="pie-form" style="grid-column:1/-1"><button class="btn peq prim">Agregar fusión</button></div></form>' : (D.puedeEditar ? '<div class="ayuda">Dibuja los cables que llegan aquí para poder anotar fusiones.</div>' : ''));
    const ff = $('#ff', cont);
    if (ff) { ff.cable_a.onchange = () => (ff.hilo_a.innerHTML = hilosDe(ff.cable_a.value)); ff.cable_b.onchange = () => (ff.hilo_b.innerHTML = hilosDe(ff.cable_b.value));
      ff.onsubmit = async (ev) => { ev.preventDefault(); const r = await post('/fibra/fusiones', { ...leer(ff), elemento_id: e.id }); if (r.error) return msg(r.error); await recargar(); editarElemento(D.elementos.find((x) => x.id === e.id)); }; }
    cont.querySelectorAll('[data-bf]').forEach((b) => (b.onclick = async () => { await post('/fibra/fusiones/' + b.dataset.bf + '/borrar'); await recargar(); editarElemento(D.elementos.find((x) => x.id === e.id)); }));
  }
  function editarCable(c) {
    const puede = D.puedeEditar;
    const filas = (c.hilos_info || []).map((h) => '<tr><td>' + bolaHilo(h.n) + '</td><td style="white-space:nowrap">' + nombreHilo(c, h.n) + '</td><td><select data-h="' + h.n + '"' + (puede ? '' : ' disabled') + '>' + Object.entries(D.USOS).map(([k, t]) => '<option value="' + k + '"' + (k === h.uso ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></td><td><input data-hn="' + h.n + '" value="' + esc(h.nota || '') + '" placeholder="A dónde va"' + (puede ? '' : ' disabled') + ' style="width:100%"></td></tr>').join('');
    ventana(c.id ? esc(c.nombre || 'Cable') : 'Cable nuevo', '<form id="fc"><div class="campos" style="grid-template-columns:1fr 1fr"><div class="campo"><label>Nombre</label><input name="nombre" value="' + esc(c.nombre || '') + '" placeholder="Ej.: Troncal LM → VS"></div>'
      + '<div class="campo"><label>Tipo</label><select name="tipo">' + Object.entries(D.CABLES).map(([k, t]) => '<option value="' + k + '"' + (k === (c.tipo || 'distribucion') ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></div>'
      + '<div class="campo"><label>Hilos</label><input name="hilos" type="number" min="1" max="288" value="' + (c.hilos || 12) + '"></div><div class="campo"><label>Proyecto</label>' + selProy(c.proyecto_id) + '</div>'
      + '<div class="campo" style="grid-column:1/-1"><label>Notas</label><input name="notas" value="' + esc(c.notas || '') + '"></div></div>'
      + '<p class="ayuda" style="margin:0">Largo: <b>' + metros(c.metros || largo(c.puntos || [])) + '</b>' + (c.grabado ? ' (grabado con el GPS)' : '') + '</p>'
      + (c.id ? '<div style="max-height:300px;overflow:auto;margin-top:8px"><table style="width:100%;font-size:13px"><tbody>' + filas + '</tbody></table></div>' : '<p class="ayuda">Después de guardarlo puedes marcar qué hilo lleva potencia y a dónde va cada uno.</p>')
      + (puede ? '<div class="pie-form">' + (c.id ? '<button type="button" class="btn peq rojo" id="fc-borrar" style="margin-right:auto">Borrar</button><button type="button" class="btn peq" id="fc-redib">Redibujar</button>' : '') + '<button class="btn prim">Guardar</button></div>' : '') + '</form>', (f) => {
      const form = $('#fc', f);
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
  mapa.getContainer().addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-fx]'); if (!b) return;
    const [t, id] = b.dataset.fx.split(':'), n = Number(id); mapa.closePopup();
    if (t === 'cable') editarCable(D.cables.find((c) => c.id === n));
    if (t === 'elem') editarElemento(D.elementos.find((e) => e.id === n));
    if (t === 'mover') { const e = D.elementos.find((x) => x.id === n); ubicarNuevo(e.tipo, e); }
  });

  fetch('/fibra/datos').then((r) => r.json()).then((d) => { D = d; panelHtml(); pintar(); });
})();
