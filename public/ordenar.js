// Ordenar las tarjetas (secciones) de cualquier página y contraer las que no interesan.
// Se guarda por usuario y por tipo de página (todas las fichas de cliente comparten el mismo orden).
(function () {
  const P = window.ORDEN_PAGINA; if (!P) return;
  const main = document.querySelector('main.contenido'); if (!main) return;
  let btn = null;
  let datos = P.datos || { grupos: {}, cerradas: [] };
  datos.grupos = datos.grupos || {}; datos.cerradas = datos.cerradas || [];
  // Orden guardado con la forma vieja (rejillaN por posición): se pasa a r0, r1… en el mismo orden
  if (!Object.keys(datos.grupos).some((k) => /^r\d+$/.test(k))) {
    Object.keys(datos.grupos).filter((k) => /^rejilla\d+$/.test(k)).sort((a, b) => parseInt(a.slice(7), 10) - parseInt(b.slice(7), 10))
      .forEach((k, i) => { datos.grupos['r' + i] = datos.grupos[k]; delete datos.grupos[k]; });
  }

  const esTarjeta = (el) => el.classList && !el.classList.contains('btn-ordenar') && el.classList.contains('tarjeta') && !el.hidden && !el.classList.contains('panel-stat');
  const slug = (t) => String(t || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/\d+/g, '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const usados = new Set();
  function clave(card) {
    if (card.dataset.ordKey) return card.dataset.ordKey;
    const h = card.querySelector('h2, h3, summary');
    // Solo el título fijo: sin contadores, etiquetas ni lo que va después de "·" (cambia de un cliente a otro)
    let txt = '';
    if (h) { const cl = h.cloneNode(true); cl.querySelectorAll('small, .chip, .ayuda, span, svg').forEach((x) => x.remove()); txt = cl.textContent.split('·')[0]; }
    let k = card.id || slug(txt) || 'seccion';
    let n = k, i = 2; while (usados.has(n)) n = k + '-' + i++;
    usados.add(n); card.dataset.ordKey = n; return n;
  }

  // Grupos: tarjetas sueltas en la página, y las de cada rejilla de dos columnas (se ordenan juntas; en el celular quedan en una sola columna).
  const grupos = [];
  const sueltas = [...main.children].filter(esTarjeta);
  if (sueltas.length >= 2) grupos.push({ id: 'pagina', cont: main, hijos: () => [...main.children], cards: sueltas });
  // Las rejillas se cuentan entre ellas (no por la posición en la página: un aviso arriba la cambiaría)
  let nRej = 0;
  [...main.children].forEach((el) => {
    if (!el.classList.contains('dos') && !el.classList.contains('tres')) return;
    const n = nRej++;
    const hijos = () => [...el.children].flatMap((c) => (esTarjeta(c) ? [c] : c.tagName === 'DIV' && !c.classList.contains('tarjeta') ? [...c.children] : [c]));
    const cards = hijos().filter(esTarjeta);
    if (cards.length >= 2) grupos.push({ id: 'r' + n, cont: el, rejilla: true, hijos, cards });
  });
  if (!grupos.length) return;
  grupos.forEach((g) => g.cards.forEach(clave));
  btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn-ordenar'; btn.innerHTML = '⇅ Ordenar secciones';
  btn.title = 'Cambiar el orden de las secciones de esta página y contraer las que no uses';
  main.prepend(btn);

  function aplicar() {
    for (const g of grupos) {
      const guardado = datos.grupos[g.id];
      const hayOrden = Array.isArray(guardado) && guardado.length;
      g.cont.classList.toggle(g.rejilla ? 'ord-grid' : 'ord-cont', !!hayOrden || modo);
      if (g.rejilla) [...g.cont.children].forEach((c) => c.classList.toggle('ord-col', (!!hayOrden || modo) && c.tagName === 'DIV' && !c.classList.contains('tarjeta')));
      const hijos = g.hijos();
      const natural = g.cards.slice();
      const seq = hayOrden ? [...guardado.map((k) => natural.find((c) => c.dataset.ordKey === k)).filter(Boolean), ...natural.filter((c) => !guardado.includes(c.dataset.ordKey))] : natural;
      const huecos = hijos.map((h, i) => (natural.includes(h) ? i : -1)).filter((i) => i >= 0);
      hijos.forEach((h, i) => { if (!natural.includes(h)) h.style.order = i; });
      seq.forEach((c, k) => { c.style.order = huecos[k]; });
      g.seq = seq;
    }
    document.querySelectorAll('[data-ord-key]').forEach((c) => c.classList.toggle('contraida', datos.cerradas.includes(c.dataset.ordKey) && !c.classList.contains('abierta-temp')));
  }

  let t = null, pendiente = false;
  const enviar = () => { pendiente = false; clearTimeout(t);
    const cuerpo = JSON.stringify({ clave: P.clave, datos });
    return fetch('/prefs/orden', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: cuerpo, keepalive: true }).catch(() => {}); };
  function guardar() { pendiente = true; clearTimeout(t); t = setTimeout(enviar, 300); }
  // Si se sale de la página antes de que se guarde, se guarda igual
  window.addEventListener('pagehide', () => { if (pendiente) enviar(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && pendiente) enviar(); });

  // Tarjeta contraída: tocar su título la abre un momento (sin cambiar lo guardado).
  document.addEventListener('click', (e) => {
    const cab = e.target.closest('.contraida > .cab, .contraida > summary'); if (!cab || modo || e.target.closest('a, button, input, select')) return;
    cab.parentElement.classList.add('abierta-temp'); cab.parentElement.classList.remove('contraida');
  });

  // ---- modo ordenar ----
  let modo = false, barra = null;
  function mover(card, paso) {
    const g = grupos.find((x) => x.cards.includes(card)); if (!g) return;
    const seq = g.seq.slice(), i = seq.indexOf(card);
    const j = paso === 'inicio' ? 0 : paso === 'fin' ? seq.length - 1 : Math.max(0, Math.min(seq.length - 1, i + paso));
    if (i === j) return;
    seq.splice(i, 1); seq.splice(j, 0, card);
    datos.grupos[g.id] = seq.map((c) => c.dataset.ordKey);
    aplicar(); guardar(); marcar();
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('ord-movida'); setTimeout(() => card.classList.remove('ord-movida'), 700);
  }
  function marcar() {
    for (const g of grupos) g.seq.forEach((c, i) => {
      const ctl = c.querySelector(':scope > .ord-ctl'); if (!ctl) return;
      ctl.querySelector('[data-p="-1"]').disabled = ctl.querySelector('[data-p="inicio"]').disabled = i === 0;
      ctl.querySelector('[data-p="1"]').disabled = i === g.seq.length - 1;
      ctl.querySelector('.ord-num').textContent = (i + 1) + ' de ' + g.seq.length;
      const cerr = datos.cerradas.includes(c.dataset.ordKey);
      ctl.querySelector('.ord-ver').textContent = cerr ? 'Abrir' : 'Contraer';
      ctl.querySelector('.ord-ver').classList.toggle('activo', cerr);
    });
  }
  function entrar() {
    modo = true; document.body.classList.add('ordenando'); btn.textContent = '✓ Terminar de ordenar';
    document.querySelectorAll('.abierta-temp').forEach((c) => c.classList.remove('abierta-temp'));
    for (const g of grupos) for (const c of g.cards) {
      const ctl = document.createElement('div'); ctl.className = 'ord-ctl';
      ctl.innerHTML = '<span class="ord-num"></span><button type="button" data-p="inicio" title="Poner primero">⤒ Primero</button><button type="button" data-p="-1" title="Subir">↑</button><button type="button" data-p="1" title="Bajar">↓</button><button type="button" class="ord-ver"></button>';
      ctl.addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return; e.preventDefault(); e.stopPropagation();
        if (b.classList.contains('ord-ver')) {
          const k = c.dataset.ordKey, i = datos.cerradas.indexOf(k);
          if (i >= 0) datos.cerradas.splice(i, 1); else datos.cerradas.push(k);
          aplicar(); guardar(); marcar(); return;
        }
        mover(c, b.dataset.p === 'inicio' ? 'inicio' : Number(b.dataset.p));
      });
      c.prepend(ctl);
    }
    barra = document.createElement('div'); barra.className = 'ord-barra';
    const todas = P.nombre ? ' Este orden se usa en <b>' + P.nombre + '</b>.' : /:id/.test(P.clave) ? ' Este orden se usa en <b>todas</b> las páginas de este tipo.' : '';
    barra.innerHTML = '<span>Ordena las secciones con <b>↑ ↓</b>. Lo que contraigas se verá solo con el título.' + todas + '</span><button type="button" class="btn peq" id="ord-reset">Restablecer</button><button type="button" class="btn peq prim" id="ord-listo">Listo</button>';
    document.body.appendChild(barra);
    barra.querySelector('#ord-listo').onclick = salir;
    barra.querySelector('#ord-reset').onclick = () => {
      if (!confirm('¿Volver al orden original de esta página y abrir todas las secciones?')) return;
      datos = { grupos: {}, cerradas: [] };
      fetch('/prefs/orden', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clave: P.clave, borrar: 1 }) }).catch(() => {});
      aplicar(); marcar();
    };
    aplicar(); marcar();
  }
  function salir() {
    if (pendiente) enviar();
    modo = false; document.body.classList.remove('ordenando'); btn.innerHTML = '⇅ Ordenar secciones';
    document.querySelectorAll('.ord-ctl').forEach((x) => x.remove());
    if (barra) barra.remove(); barra = null;
    aplicar();
  }
  btn.onclick = () => (modo ? salir() : entrar());
  aplicar();
})();
