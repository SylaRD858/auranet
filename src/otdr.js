// Lee la foto de la pantalla (o del reporte) de una OTDR con Gemini: a cuántos km está el corte o el final de la fibra.
const { config } = require('./db');

const num = (x) => { const n = Number(String(x ?? '').replace(',', '.').replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : null; };

async function leer(base64, mime = 'image/jpeg') {
  if (!config().wa_gemini_clave) throw Object.assign(new Error('Para leer la foto falta la clave de Gemini (WhatsApp → Configuración). Puedes escribir los km a mano.'), { sinClave: true });
  const wa = require('./whatsapp');
  const out = await wa.geminiPedir(wa.modeloIA(), {
    contents: [{ role: 'user', parts: [{ inline_data: { mime_type: /^image\//.test(mime) ? mime : 'image/jpeg', data: base64 } }, { text: `Esta es una foto de la pantalla o del reporte de una OTDR (reflectómetro de fibra óptica), medida desde la central.
Lee la tabla de eventos y la traza. Quiero saber dónde está el CORTE o el FINAL de la fibra: el evento marcado como "End", "Fin", "Fiber end", "Break", "Corte", o el último evento grande después del cual la traza cae al ruido.
Si hay un cursor (A/B) puesto en el corte, usa esa distancia.
Da TODAS las distancias en kilómetros (si están en metros o millas, conviértelas). No inventes: si algo no se lee, déjalo en null.
Responde SOLO un JSON: {"corte_km": número o null, "tipo": "corte" | "final" | "no_se_ve", "eventos": [{"km": número, "perdida_db": número o null, "reflexion_db": número o null, "tipo": "texto corto"}], "rango_km": número o null, "indice": número o null, "longitud_onda": "texto o null", "nota": "una frase en español sencillo de lo que se ve"}` }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 3000, responseMimeType: 'application/json' } });
  const t = (out.parts || []).map((p) => p.text || '').join('').trim().replace(/^```(json)?|```$/g, '');
  let j; try { j = JSON.parse(t); } catch { throw new Error('No se pudo leer la foto. Prueba con otra más derecha y clara, o escribe los km a mano.'); }
  const eventos = (Array.isArray(j.eventos) ? j.eventos : []).map((e) => ({ km: num(e.km), perdida_db: num(e.perdida_db), reflexion_db: num(e.reflexion_db), tipo: String(e.tipo || '').slice(0, 40) }))
    .filter((e) => e.km != null && e.km >= 0 && e.km < 300).slice(0, 40);
  let corte = num(j.corte_km); if (corte != null && (corte < 0 || corte > 300)) corte = null;
  return { corte_km: corte, tipo: ['corte', 'final', 'no_se_ve'].includes(j.tipo) ? j.tipo : (corte != null ? 'corte' : 'no_se_ve'), eventos,
    rango_km: num(j.rango_km), indice: num(j.indice), longitud_onda: j.longitud_onda ? String(j.longitud_onda).slice(0, 20) : null, nota: String(j.nota || '').slice(0, 300) };
}
module.exports = { leer };
