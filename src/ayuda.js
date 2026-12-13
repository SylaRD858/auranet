// Manual de AuraNet: artículos en Markdown (carpeta ayuda/), recorridos guiados (ayuda/recorridos.json)
// y la ayuda de cada pantalla (botón ? arriba).
const fs = require('fs');
const path = require('path');
const { marked } = require('marked');

const DIR = path.join(__dirname, '..', 'ayuda');
const PARA = { oficina: 'Oficina y cobradores', tecnicos: 'Técnicos', admin: 'Administrador', clientes: 'Clientes' };
const GRUPOS = ['Primeros pasos', 'Día a día', 'Clientes', 'Cobros y dinero', 'Red y equipos', 'Fibra (FTTH)', 'Inventario', 'Equipo y permisos', 'Configuración', 'Portal del cliente'];

let cache = null;
const quitarAcentos = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function cargar() {
  if (cache && process.env.NODE_ENV === 'production') return cache;
  const arts = [];
  for (const f of fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((x) => x.endsWith('.md')) : []) {
    const txt = fs.readFileSync(path.join(DIR, f), 'utf8'), m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(txt);
    if (!m) continue;
    const meta = Object.fromEntries(m[1].split('\n').map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }).filter(([k]) => k));
    const cuerpo = m[2];
    arts.push({
      slug: f.replace(/\.md$/, ''), titulo: meta.titulo || f, resumen: meta.resumen || '', grupo: meta.grupo || 'Día a día', orden: Number(meta.orden) || 50,
      para: (meta.para || 'oficina').split(',').map((x) => x.trim()).filter(Boolean), rutas: (meta.rutas || '').split(',').map((x) => x.trim()).filter(Boolean),
      recorrido: meta.recorrido || null, video: meta.video || null, permiso: meta.permiso || null,
      html: marked.parse(cuerpo), texto: quitarAcentos(meta.titulo + ' ' + (meta.resumen || '') + ' ' + cuerpo.replace(/[#*_`>\[\]()!-]/g, ' ')),
    });
  }
  arts.sort((a, b) => GRUPOS.indexOf(a.grupo) - GRUPOS.indexOf(b.grupo) || a.orden - b.orden || a.titulo.localeCompare(b.titulo));
  let recorridos = {}; try { recorridos = JSON.parse(fs.readFileSync(path.join(DIR, 'recorridos.json'), 'utf8')); } catch { /* sin recorridos */ }
  cache = { arts, recorridos };
  return cache;
}

// Lo que cada quien puede ver: el personal ve todo menos lo que pide un permiso que no tiene; el cliente solo lo suyo
const visibles = (quien) => cargar().arts.filter((a) => (quien.cliente ? a.para.includes('clientes') : !a.permiso || quien.permisos.has(a.permiso)));
function buscar(quien, q) {
  const l = visibles(quien), ps = quitarAcentos(q).split(/\s+/).filter((x) => x.length > 1);
  if (!ps.length) return l;
  return l.map((a) => ({ a, p: ps.reduce((s, w) => s + (a.texto.includes(w) ? 1 : 0) + (quitarAcentos(a.titulo).includes(w) ? 3 : 0), 0) }))
    .filter((x) => x.p >= ps.length).sort((x, y) => y.p - x.p).map((x) => x.a);
}
const articulo = (quien, slug) => visibles(quien).find((a) => a.slug === slug) || null;
// La ayuda de la pantalla en la que está: la ruta más larga que coincida
function deRuta(quien, ruta) {
  let mejor = null, largo = -1;
  for (const a of visibles(quien)) for (const r of a.rutas) {
    const re = new RegExp('^' + r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:id/g, '\\d+') + '(\\?.*)?$');
    if ((re.test(ruta) || ruta.split('?')[0] === r) && r.length > largo) { mejor = a; largo = r.length; }
  }
  return mejor;
}
const recorridos = () => cargar().recorridos;

module.exports = { PARA, GRUPOS, cargar, visibles, buscar, articulo, deRuta, recorridos };
