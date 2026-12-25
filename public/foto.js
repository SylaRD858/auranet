// Cambiar la foto de un cliente o de un miembro del equipo: tomarla, elegirla de la galería o usar la inicial con un color
(function () {
  const COLORES = ['#2563eb', '#0891b2', '#059669', '#65a30d', '#d97706', '#dc2626', '#db2777', '#7c3aed', '#475569'];
  const LADO = 320; // la foto se guarda cuadrada y pequeña
  let modal, estado;

  function armar() {
    modal = document.createElement('div');
    modal.className = 'modal-fondo'; modal.hidden = true; modal.id = 'm-foto';
    modal.innerHTML = `<div class="modal-caja foto-caja">
      <h3 style="margin:0 0 12px">Foto de <span class="f-nom"></span></h3>
      <div class="foto-prev"><span class="avatar f-circulo"></span></div>
      <div class="foto-zoom" hidden><label>Acercar</label><input type="range" min="1" max="3" step="0.05" value="1" class="f-zoom"></div>
      <div class="foto-botones">
        <label class="btn"><input type="file" accept="image/*" capture="environment" class="f-cam" hidden>Tomar foto</label>
        <label class="btn"><input type="file" accept="image/*" class="f-gal" hidden>Elegir de la galería</label>
      </div>
      <div class="ayuda" style="margin:10px 0 6px">O deja la inicial con un color:</div>
      <div class="foto-colores">${COLORES.map((c) => `<button type="button" class="f-col" data-c="${c}" style="background:${c}" aria-label="Color"></button>`).join('')}</div>
      <p class="f-error" style="color:#c0392b;margin:8px 0 0" hidden></p>
      <div class="pie-form" style="margin-top:14px">
        <button type="button" class="btn f-quitar" hidden>Quitar foto</button>
        <button type="button" class="btn f-cancelar">Cancelar</button>
        <button type="button" class="btn prim f-guardar">Guardar</button>
      </div></div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal) cerrar(); });
    modal.querySelector('.f-cancelar').onclick = cerrar;
    modal.querySelector('.f-cam').onchange = elegido;
    modal.querySelector('.f-gal').onchange = elegido;
    modal.querySelector('.f-zoom').oninput = () => { estado.zoom = Number(modal.querySelector('.f-zoom').value); recortar(); };
    modal.querySelectorAll('.f-col').forEach((b) => { b.onclick = () => { estado.color = b.dataset.c; estado.img = null; estado.quitar = estado.tenia; pintar(); }; });
    modal.querySelector('.f-quitar').onclick = () => { estado.img = null; estado.quitar = true; pintar(); };
    modal.querySelector('.f-guardar').onclick = guardar;
  }
  const cerrar = () => { modal.hidden = true; };
  const error = (t) => { const p = modal.querySelector('.f-error'); p.textContent = t || ''; p.hidden = !t; };

  function pintar() {
    const c = modal.querySelector('.f-circulo');
    c.innerHTML = ''; c.style.background = ''; c.style.color = '';
    const src = estado.recorte || (!estado.quitar && estado.tenia ? estado.url : null);
    if (src) { const i = new Image(); i.src = src; c.appendChild(i); c.classList.add('con-foto'); }
    else { c.textContent = estado.inicial; c.classList.remove('con-foto'); if (estado.color) { c.style.background = estado.color; c.style.color = '#fff'; } }
    modal.querySelectorAll('.f-col').forEach((b) => b.classList.toggle('sel', !src && b.dataset.c === estado.color));
    modal.querySelector('.f-quitar').hidden = !src;
    modal.querySelector('.foto-zoom').hidden = !estado.img;
    if (!estado.img) estado.recorte = null;
  }

  function elegido(e) {
    const f = e.target.files && e.target.files[0]; e.target.value = '';
    if (!f) return;
    error('');
    const url = URL.createObjectURL(f), img = new Image();
    img.onload = () => { estado.img = img; estado.zoom = 1; modal.querySelector('.f-zoom').value = 1; estado.quitar = false; recortar(); URL.revokeObjectURL(url); };
    img.onerror = () => error('No se pudo abrir esa imagen. Prueba con otra foto.');
    img.src = url;
  }
  // Cuadro del centro de la foto, con el acercamiento elegido
  function recortar() {
    const img = estado.img; if (!img) return;
    const lado = Math.min(img.naturalWidth, img.naturalHeight) / estado.zoom;
    const cv = document.createElement('canvas'); cv.width = cv.height = LADO;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, LADO, LADO);
    ctx.drawImage(img, (img.naturalWidth - lado) / 2, (img.naturalHeight - lado) / 2, lado, lado, 0, 0, LADO, LADO);
    estado.recorte = cv.toDataURL('image/jpeg', 0.85);
    const c = modal.querySelector('.f-circulo'); c.innerHTML = ''; c.style.background = '';
    const i = new Image(); i.src = estado.recorte; c.appendChild(i); c.classList.add('con-foto');
    modal.querySelectorAll('.f-col').forEach((b) => b.classList.remove('sel'));
    modal.querySelector('.f-quitar').hidden = false; modal.querySelector('.foto-zoom').hidden = false;
  }

  async function guardar() {
    const b = modal.querySelector('.f-guardar'); b.disabled = true; error('');
    const cuerpo = { color: estado.color || '' };
    if (estado.recorte) cuerpo.imagen = estado.recorte; else if (estado.quitar) cuerpo.quitar = true;
    try {
      const r = await fetch(`/fotos/${estado.tipo}/${estado.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) }).then((x) => x.json());
      if (r.error) throw new Error(r.error);
      location.reload();
    } catch (e) { error(e.message || 'No se pudo guardar'); b.disabled = false; }
  }

  window.abrirFoto = function (el) {
    if (!modal) armar();
    const d = el.dataset;
    estado = { tipo: d.tipo, id: d.id, inicial: (d.nombre || '?').trim().charAt(0).toUpperCase(), color: d.color || '', tenia: d.foto === '1',
      url: `/fotos/${d.tipo}/${d.id}?v=${Date.now()}`, img: null, recorte: null, quitar: false, zoom: 1 };
    modal.querySelector('.f-nom').textContent = d.nombre || '';
    modal.querySelector('.f-cam').setAttribute('capture', d.tipo === 'u' ? 'user' : 'environment');
    error(''); modal.querySelector('.f-guardar').disabled = false;
    pintar(); modal.hidden = false;
  };
})();
