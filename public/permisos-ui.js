// Quita de la pantalla los enlaces y botones que llevan a lo que esta persona no tiene permiso.
// El servidor igual lo bloquea; esto es para que la página se vea limpia, solo con lo que puede hacer.
(function () {
  const reglas = (window.RUTAS_NO || []).map(([m, re]) => [m, new RegExp(re)]);
  if (!reglas.length) return;
  const bloqueada = (m, url) => {
    let p; try { const u = new URL(url, location.href); if (u.origin !== location.origin) return false; p = u.pathname; } catch { return false; }
    return reglas.some(([mm, re]) => mm === m && re.test(p));
  };
  function limpiar(raiz) {
    raiz.querySelectorAll('a[href^="/"]').forEach((a) => {
      if (a.closest('nav') || !bloqueada('get', a.getAttribute('href'))) return;
      if (a.classList.contains('btn') || !a.textContent.trim()) { a.remove(); return; }
      const s = document.createElement('span'); s.className = a.className; s.innerHTML = a.innerHTML; a.replaceWith(s); // el nombre se ve, pero no se toca
    });
    raiz.querySelectorAll('form[action^="/"]').forEach((f) => {
      const m = (f.getAttribute('method') || 'get').toLowerCase();
      if (bloqueada(m === 'post' ? 'post' : 'get', f.getAttribute('action'))) f.remove();
    });
  }
  limpiar(document);
  let t = null;
  new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => limpiar(document.body), 30); }).observe(document.body, { childList: true, subtree: true });
})();
