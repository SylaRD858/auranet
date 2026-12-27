// En el iPhone, con el sistema instalado como app, abrir un archivo (PDF, CSV, XML…) tapa toda la app y no hay botón de volver.
// Por eso, ahí los archivos se abren en una ventana aparte (con su botón "Listo" para regresar).
(function () {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const app = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!ios || !app) return;
  const ARCHIVO = /\.(pdf|csv|xml|txt|xlsx?|zip|png|jpe?g)$|\/(pdf|csv|descargar|onu-archivo|exportar)(\/|$)|\/descargar\/|[?&](formato|descargar|exportar|pdf)=/i;
  const esArchivo = (url) => { try { const u = new URL(url, location.href); return u.origin === location.origin && ARCHIVO.test(u.pathname + u.search); } catch { return false; } };
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || e.defaultPrevented) return;
    if (!(a.hasAttribute('download') || esArchivo(a.getAttribute('href')))) return;
    e.preventDefault();
    window.open(a.href, '_blank');
  }, true);
  document.addEventListener('submit', (e) => {
    const f = e.target; if (!f || (f.method || 'get').toLowerCase() !== 'get') return;
    if (esArchivo(f.action)) f.target = '_blank';
  }, true);
})();
