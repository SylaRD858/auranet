// Ayuda de la pantalla (botón ?) y recorridos guiados "Hazlo conmigo" que siguen de una página a otra.
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const css = document.createElement('style');
  css.textContent = `
  #ay-panel { position: fixed; top: 0; right: 0; bottom: 0; width: min(440px, 100%); background: var(--tarjeta, #fff); z-index: 3000; box-shadow: -10px 0 30px #0003; display: flex; flex-direction: column; transform: translateX(105%); transition: transform .2s; }
  #ay-panel.abierto { transform: none; }
  #ay-panel .ap-cab { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-bottom: 1px solid var(--borde, #e5e7eb); }
  #ay-panel .ap-cab b { flex: 1; } #ay-panel .ap-cuerpo { padding: 14px 16px; overflow: auto; font-size: 14px; line-height: 1.6; }
  #ay-panel img { max-width: 100%; border: 1px solid var(--borde, #e5e7eb); border-radius: 8px; }
  #ay-panel h1 { display: none; } #ay-panel h2 { font-size: 16px; margin: 16px 0 6px; } #ay-panel blockquote { margin: 10px 0; padding: 8px 12px; background: #fffbeb; border-left: 4px solid #f59e0b; border-radius: 6px; } #ay-panel blockquote p { margin: 0; }
  #rc-luz { position: fixed; z-index: 3100; border-radius: 10px; box-shadow: 0 0 0 4px #3b82f6, 0 0 0 9999px rgba(15, 23, 42, .55); pointer-events: none; transition: all .2s; }
  #rc-luz.sin { box-shadow: 0 0 0 9999px rgba(15, 23, 42, .55); width: 0 !important; height: 0 !important; left: 50% !important; top: 40% !important; }
  #rc-caja { position: fixed; z-index: 3200; width: min(340px, calc(100% - 24px)); background: #fff; color: #111827; border-radius: 12px; box-shadow: 0 12px 40px #0005; padding: 14px 16px; font-size: 14px; line-height: 1.5; }
  #rc-caja .rc-t { font-size: 12px; color: #6b7280; margin-bottom: 4px; display: flex; justify-content: space-between; }
  #rc-caja .rc-acc { display: flex; gap: 6px; margin-top: 12px; justify-content: flex-end; flex-wrap: wrap; }
  #rc-caja .rc-acc button, #rc-caja .rc-acc a { font: 600 13px system-ui; padding: 7px 12px; border-radius: 8px; border: 1px solid #cbd5e1; background: #fff; cursor: pointer; color: #111827; text-decoration: none; }
  #rc-caja .rc-acc .p { background: #1f6feb; border-color: #1f6feb; color: #fff; }
  #rc-caja .rc-mano { color: #1d4ed8; font-weight: 600; margin-top: 6px; }`;
  document.head.append(css);

  // ---------- panel de ayuda de la pantalla ----------
  let panel = null;
  async function abrirPanel() {
    if (!panel) {
      panel = document.createElement('div'); panel.id = 'ay-panel';
      panel.innerHTML = '<div class="ap-cab"><b>Ayuda</b><a class="btn peq" href="/ayuda">Manual completo</a><button type="button" class="btn peq" id="ap-x">✕</button></div><div class="ap-cuerpo" id="ap-c">Cargando…</div>';
      document.body.append(panel); $('#ap-x').onclick = () => panel.classList.remove('abierto');
    }
    panel.classList.add('abierto');
    const d = await fetch('/ayuda/pantalla?ruta=' + encodeURIComponent(location.pathname + location.search)).then((r) => r.json()).catch(() => ({ ninguno: true }));
    const c = $('#ap-c');
    if (d.ninguno) { c.innerHTML = '<p>Todavía no hay una guía para esta pantalla.</p><form action="/ayuda"><input name="q" placeholder="¿Qué quieres hacer?" style="width:100%;padding:10px"></form><p><a href="/ayuda">Ver todo el manual →</a></p>'; return; }
    c.innerHTML = '<h3 style="margin:0 0 10px;font-size:18px">' + esc(d.titulo) + '</h3>'
      + (d.recorrido ? '<button type="button" class="btn prim" style="width:100%;justify-content:center;margin-bottom:8px" data-recorrido="' + esc(d.recorrido) + '">Hazlo conmigo, paso a paso</button>' : '')
      + (d.video ? '<video src="' + esc(d.video) + '" controls preload="metadata" playsinline style="width:100%;border-radius:8px;margin-bottom:8px;background:#000"></video>' : '')
      + d.html + '<p><a href="/ayuda/' + esc(d.slug) + '">Abrir en el manual →</a></p>';
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('#btn-ayuda')) { e.preventDefault(); abrirPanel(); }
    const r = e.target.closest('[data-recorrido]'); if (r) { e.preventDefault(); if (panel) panel.classList.remove('abierto'); empezar(r.dataset.recorrido); }
  });

  // ---------- recorridos guiados ----------
  const GUARDA = 'recorrido_auranet';
  let R = null, estado = null, luz = null, caja = null, escucha = null;
  const leer = () => { try { return JSON.parse(sessionStorage.getItem(GUARDA) || 'null'); } catch { return null; } };
  const guardar = (x) => { try { x ? sessionStorage.setItem(GUARDA, JSON.stringify(x)) : sessionStorage.removeItem(GUARDA); } catch {} };
  async function cargar() { if (!R) R = await fetch('/ayuda/recorridos.json').then((r) => r.json()).catch(() => ({})); return R; }
  async function empezar(id) { await cargar(); if (!R[id]) return; estado = { id, i: 0 }; guardar(estado); paso(); }
  function salir() { estado = null; guardar(null); limpiar(); }
  function limpiar() { if (luz) luz.remove(); if (caja) caja.remove(); luz = caja = null; if (escucha) { escucha.el.removeEventListener(escucha.ev, escucha.fn, true); escucha = null; } removeEventListener('resize', ubicar); removeEventListener('scroll', ubicar, true); }
  const enRuta = (p) => !p.ruta || new RegExp('^' + p.ruta + '$').test(location.pathname);
  let actualEl = null;
  function ubicar() {
    if (!caja) return;
    const r = actualEl && actualEl.getBoundingClientRect(), m = 8;
    if (r && r.width) { luz.classList.remove('sin'); Object.assign(luz.style, { left: r.left - m + 'px', top: r.top - m + 'px', width: r.width + 2 * m + 'px', height: r.height + 2 * m + 'px' }); }
    else luz.classList.add('sin');
    const cw = caja.offsetWidth, ch = caja.offsetHeight, W = innerWidth, H = innerHeight;
    let x, y;
    if (r && r.width) { y = r.bottom + 16; if (y + ch > H - 10) y = r.top - ch - 16; if (y < 10) y = Math.min(H - ch - 10, r.bottom + 16); x = Math.min(Math.max(10, r.left), W - cw - 10); }
    else { x = (W - cw) / 2; y = H * 0.35; }
    Object.assign(caja.style, { left: x + 'px', top: Math.max(10, y) + 'px' });
  }
  async function paso() {
    limpiar(); await cargar();
    if (!estado || !R[estado.id]) return;
    const rec = R[estado.id], p = rec.pasos[estado.i]; if (!p) return salir();
    luz = document.createElement('div'); luz.id = 'rc-luz'; caja = document.createElement('div'); caja.id = 'rc-caja';
    document.body.append(luz, caja);
    const ultimo = estado.i === rec.pasos.length - 1;
    // Si no estamos en la página del paso, se ofrece ir
    if (!enRuta(p)) {
      actualEl = null;
      caja.innerHTML = '<div class="rc-t"><span>' + esc(rec.titulo) + '</span><span>' + (estado.i + 1) + ' / ' + rec.pasos.length + '</span></div><div>Este paso es en otra pantalla.</div><div class="rc-acc"><button type="button" data-a="salir">Salir</button>' + (p.ir ? '<a class="p" href="' + esc(p.ir) + '">Ir allá</a>' : '') + '</div>';
      caja.querySelector('[data-a=salir]').onclick = salir; ubicar(); return;
    }
    let el = null;
    for (let t = 0; t < 30 && p.sel; t++) { el = [...document.querySelectorAll(p.sel)].find((x) => x.offsetParent !== null || x.getClientRects().length); if (el) break; await new Promise((r) => setTimeout(r, 100)); }
    actualEl = el;
    if (el) el.scrollIntoView({ block: 'center', behavior: 'instant' in document.documentElement.style ? 'instant' : 'auto' });
    const espera = el && p.espera;
    caja.innerHTML = '<div class="rc-t"><span>' + esc(rec.titulo) + '</span><span>' + (estado.i + 1) + ' / ' + rec.pasos.length + '</span></div><div>' + p.texto + '</div>'
      + (espera === 'click' ? '<div class="rc-mano">👆 Toca donde está marcado</div>' : '')
      + '<div class="rc-acc"><button type="button" data-a="salir">' + (ultimo ? 'Cerrar' : 'Salir') + '</button>' + (estado.i ? '<button type="button" data-a="atras">Atrás</button>' : '')
      + (espera === 'click' ? '' : '<button type="button" class="p" data-a="sig">' + (ultimo ? '¡Listo!' : 'Siguiente') + '</button>') + '</div>';
    caja.querySelector('[data-a=salir]').onclick = salir;
    const at = caja.querySelector('[data-a=atras]'); if (at) at.onclick = () => { estado.i--; guardar(estado); volverA(); };
    const sg = caja.querySelector('[data-a=sig]'); if (sg) sg.onclick = () => (ultimo ? salir() : avanzar());
    if (espera === 'click') { const fn = () => { estado.i++; guardar(estado); setTimeout(() => { if (leer()) paso(); }, 350); }; el.addEventListener('click', fn, true); escucha = { el, ev: 'click', fn }; }
    addEventListener('resize', ubicar); addEventListener('scroll', ubicar, true);
    ubicar(); setTimeout(ubicar, 300);
  }
  function avanzar() { estado.i++; guardar(estado); volverA(); }
  function volverA() { const p = R[estado.id].pasos[estado.i]; if (p && !enRuta(p) && p.ir) location.href = p.ir; else paso(); }
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && caja) salir(); });
  estado = leer(); if (estado) addEventListener('load', () => setTimeout(paso, 150));
  window.recorridoAuraNet = { empezar, salir };
})();
