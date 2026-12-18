// Lee las etiquetas de cajas de equipos (ONU, routers, antenas) en una foto con Gemini: todas las cajas de una vez.
const { config } = require('./db');

const hex = (s) => String(s || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
function limpiar(e) {
  const mac = hex(e.mac);
  let serie = String(e.serie || '').replace(/\s+/g, '').replace(/^(PON|GPON|EPON)?SN[:#]?/i, '').toUpperCase();
  if (serie.length < 6 || serie.length > 32 || !/^[A-Z0-9\-]+$/.test(serie)) serie = '';
  return { modelo: e.modelo ? String(e.modelo).trim().slice(0, 40) : '', serie, mac: mac.length === 12 ? mac.match(/../g).join(':') : '' };
}

async function leer(base64, mime = 'image/jpeg') {
  if (!config().wa_gemini_clave) throw Object.assign(new Error('Falta la clave de Gemini (WhatsApp → Configuración)'), { sinClave: true });
  const wa = require('./whatsapp');
  const out = await wa.geminiPedir(wa.modeloIA(), {
    contents: [{ role: 'user', parts: [{ inline_data: { mime_type: /^image\//.test(mime) ? mime : 'image/jpeg', data: base64 } }, { text: `En esta foto hay una o varias cajas (o etiquetas) de equipos de red: ONU, routers, antenas.
Lee TODAS las etiquetas que se vean. Por cada equipo da: el modelo ("Model"), el número de serie y la MAC.
Para el número de serie usa el "PON SN" o "GPON SN" si aparece; si no, el "SN" o "S/N". Copia cada letra y número EXACTAMENTE como está impreso (sin espacios). No inventes: si un dato no se lee bien, déjalo vacío.
Responde SOLO un JSON: {"equipos": [{"modelo": "", "serie": "", "mac": ""}]}` }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 4000, responseMimeType: 'application/json' } });
  const t = (out.parts || []).map((p) => p.text || '').join('').trim().replace(/^```(json)?|```$/g, '');
  let j; try { j = JSON.parse(t); } catch { return []; }
  const vistos = new Set();
  return (Array.isArray(j.equipos) ? j.equipos : []).map(limpiar).filter((e) => {
    if (!e.serie && !e.mac) return false;
    const k = e.serie || e.mac; if (vistos.has(k)) return false; vistos.add(k); return true;
  });
}
module.exports = { leer, limpiar };
