// Fondos del mapa: Calles (OpenStreetMap), Satélite y Satélite con nombres (Esri, gratis, sin clave).
// Recuerda el último elegido en este navegador.
window.fondosMapa = function (mapa) {
  const esri = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
  const sat = () => L.tileLayer(esri + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18, attribution: 'Imágenes © Esri, Maxar, Earthstar Geographics' });
  const nombres = () => L.tileLayer(esri + 'Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18 });
  const calles = () => L.tileLayer(esri + 'Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18, opacity: 0.9 });
  const fondos = {
    'Calles': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }),
    'Satélite': sat(),
    'Satélite con calles': L.layerGroup([sat(), calles(), nombres()]),
  };
  let elegido = 'Calles';
  try { const g = localStorage.getItem('auranet_fondo'); if (fondos[g]) elegido = g; } catch (e) {}
  fondos[elegido].addTo(mapa);
  L.control.layers(fondos, null, { position: 'topright' }).addTo(mapa);
  mapa.on('baselayerchange', (e) => { try { localStorage.setItem('auranet_fondo', e.name); } catch (er) {} });
};
