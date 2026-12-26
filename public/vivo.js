// Buscador en vivo: <form data-vivo="id-del-resultado"> — la lista se va achicando mientras se escribe, sin recargar la página.
(function () {
  document.querySelectorAll('form[data-vivo]').forEach((form) => {
    const caja = form.querySelector('input[name=q]'), res = document.getElementById(form.dataset.vivo);
    if (!caja || !res) return;
    let t = null, n = 0;
    const buscar = async () => {
      const q = new URLSearchParams(new FormData(form)); const yo = ++n;
      for (const [k, v] of [...q]) if (!v) q.delete(k);
      const url = (form.getAttribute('action') || location.pathname) + (q.toString() ? '?' + q : '');
      res.style.opacity = '.55';
      try {
        const h = await (await fetch(url, { headers: { 'X-Requested-With': 'fetch' } })).text();
        if (yo !== n) return; // ya escribió otra cosa
        const nuevo = new DOMParser().parseFromString(h, 'text/html').getElementById(form.dataset.vivo);
        if (nuevo) { res.innerHTML = nuevo.innerHTML; res.dispatchEvent(new CustomEvent('vivo')); }
        history.replaceState(null, '', url);
      } catch (e) { /* sin conexión: se queda la lista */ }
      res.style.opacity = '';
    };
    caja.addEventListener('input', () => { clearTimeout(t); t = setTimeout(buscar, caja.value.trim().length === 1 ? 600 : 250); });
    form.addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(t); buscar(); });
  });
})();
