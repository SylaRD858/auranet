// Prepara un logo antes de subirlo: recorta lo transparente alrededor y lo achica. Se mantiene sin fondo.
window.prepararLogo = function (archivo) {
  return new Promise((ok, mal) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      const px = x.getImageData(0, 0, c.width, c.height).data;
      let a = c.width, b = c.height, d = 0, e = 0;
      for (let yy = 0; yy < c.height; yy += 2) for (let xx = 0; xx < c.width; xx += 2) if (px[(yy * c.width + xx) * 4 + 3] > 20) { a = Math.min(a, xx); b = Math.min(b, yy); d = Math.max(d, xx); e = Math.max(e, yy); }
      if (d <= a || e <= b) { a = 0; b = 0; d = c.width - 1; e = c.height - 1; }
      const w = d - a + 1, h = e - b + 1, k = Math.min(1, 1000 / Math.max(w, h));
      const lg = document.createElement('canvas'); lg.width = Math.round(w * k); lg.height = Math.round(h * k);
      lg.getContext('2d').drawImage(c, a, b, w, h, 0, 0, lg.width, lg.height);
      const png = lg.toDataURL('image/png');
      ok({ imagen: png, menu: png });
    };
    img.onerror = () => mal(new Error('No se pudo abrir esa imagen. Prueba con un PNG o una captura del logo.'));
    img.src = URL.createObjectURL(archivo);
  });
};
