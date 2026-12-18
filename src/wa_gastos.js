// WhatsApp con proveedores: cuando un proveedor manda una factura (o tú le mandas un comprobante de pago),
// la IA la lee y pregunta si se registra en Gastos. Nunca la registra sola.
const fs = require('fs');
const { db, config } = require('./db');
const cfg = () => config();

db.exec(`CREATE TABLE IF NOT EXISTS wa_gastos (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, mensaje_id INTEGER, mensaje2_id INTEGER,
  clase TEXT, monto REAL, fecha TEXT, concepto TEXT, numero TEXT, emisor TEXT,
  estado TEXT NOT NULL DEFAULT 'pendiente', -- pendiente | registrado | descartado
  gasto_id INTEGER, creado TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);

const wa = () => require('./whatsapp');
const soloNum = (t) => String(t || '').replace(/\D/g, '').slice(-10);

// ¿Es un proveedor? Lo es si lo marcaste así, o si su teléfono es el de un proveedor de Inventario
function esProveedor(chat) {
  if (!chat) return false;
  if (chat.tipo === 'proveedor') return true;
  if (chat.tipo) return false; // lo marcaste como otra cosa
  if (/^lid:/.test(chat.telefono || '')) return false;
  const tel = soloNum(chat.telefono);
  if (tel.length < 7) return false;
  let p = null;
  try { p = db.prepare('SELECT id, nombre, telefono FROM inv_proveedores').all().find((x) => soloNum(x.telefono) === tel); } catch { /* sin inventario */ }
  if (!p) return false;
  db.prepare("UPDATE wa_chats SET tipo = 'proveedor' WHERE id = ?").run(chat.id);
  chat.tipo = 'proveedor';
  return true;
}
function proveedorDe(chat) {
  const tel = soloNum(chat.telefono);
  try { const p = db.prepare('SELECT id, nombre, telefono FROM inv_proveedores').all().find((x) => soloNum(x.telefono) === tel); if (p) return p.nombre; } catch { /* nada */ }
  return chat.nombre || '+' + chat.telefono;
}

function marcar(chatId, tipo) {
  const t = ['proveedor', 'personal', 'cliente'].includes(tipo) ? tipo : null;
  db.prepare('UPDATE wa_chats SET tipo = ?, usuario_id = NULL WHERE id = ?').run(t, Number(chatId));
  wa().guardarSistema(Number(chatId), t === 'proveedor' ? 'Marcado como proveedor: la IA no le contesta y te pregunta si sus facturas van a Gastos'
    : t === 'personal' ? 'Marcado como contacto personal: la IA no le contesta' : 'Marcado como cliente o interesado: la IA lo atiende');
}

// Lee la foto o el PDF con Gemini: ¿es una factura, un comprobante de pago u otra cosa?
async function leer(archivo) {
  const ruta = wa().rutaMedia(archivo), pdf = /\.pdf$/i.test(archivo);
  const data = fs.readFileSync(ruta).toString('base64');
  const out = await wa().geminiPedir(wa().modeloIA(), {
    contents: [{ role: 'user', parts: [{ inline_data: { mime_type: pdf ? 'application/pdf' : 'image/jpeg', data } }, { text: `Mira este archivo que se mandó por WhatsApp con un proveedor de una empresa de internet de República Dominicana.
Responde SOLO un JSON: {"clase": "factura" | "comprobante" | "otro", "monto": número total en pesos o null, "fecha": "AAAA-MM-DD" o null, "concepto": qué se compró o pagó en pocas palabras o null, "numero": número de factura, NCF o de la transacción o null, "emisor": nombre del negocio que factura o del banco o null}
"factura" = factura, cotización aprobada, conduce o cuenta por pagar. "comprobante" = comprobante o captura de una transferencia, depósito o pago. "otro" = cualquier otra cosa (fotos de equipos, chats, etc.).` }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 400, responseMimeType: 'application/json' } });
  const t = (out.parts || []).map((p) => p.text || '').join('').trim();
  let j = {};
  try { j = JSON.parse(t.replace(/^```(json)?|```$/g, '')); } catch { return null; }
  const monto = Number(String(j.monto ?? '').replace(/[^\d.]/g, ''));
  return { clase: ['factura', 'comprobante'].includes(j.clase) ? j.clase : 'otro', monto: monto > 0 ? Math.round(monto * 100) / 100 : null,
    fecha: /^\d{4}-\d{2}-\d{2}$/.test(j.fecha || '') ? j.fecha : null, concepto: j.concepto ? String(j.concepto).slice(0, 120) : null,
    numero: j.numero ? String(j.numero).slice(0, 40) : null, emisor: j.emisor ? String(j.emisor).slice(0, 80) : null };
}

// Se llama con cada mensaje de un chat. Si es de un proveedor y trae una factura o un comprobante, deja la pregunta.
async function revisar(chatId, mensajeId) {
  const chat = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(Number(chatId));
  if (!esProveedor(chat) || !cfg().wa_gemini_clave) return null;
  const m = db.prepare('SELECT * FROM wa_mensajes WHERE id = ?').get(Number(mensajeId));
  if (!m || !m.media || !['imagen', 'documento'].includes(m.tipo) || !/\.(jpg|pdf)$/i.test(m.media)) return null;
  const d = await leer(m.media);
  if (!d || d.clase === 'otro') return null;
  // La factura y su comprobante son un solo gasto: si ya hay una pregunta abierta del mismo monto en este chat, se juntan
  const otra = db.prepare(`SELECT * FROM wa_gastos WHERE chat_id = ? AND estado = 'pendiente' AND creado >= datetime('now','localtime','-15 day')
    AND (? IS NULL OR monto IS NULL OR abs(monto - ?) < 1) AND clase != ? ORDER BY id DESC LIMIT 1`).get(chat.id, d.monto, d.monto, d.clase);
  if (otra) {
    db.prepare(`UPDATE wa_gastos SET mensaje2_id = ?, clase = 'pagada', monto = coalesce(monto, ?), fecha = CASE WHEN ? = 'comprobante' THEN coalesce(?, fecha) ELSE coalesce(fecha, ?) END,
      concepto = coalesce(concepto, ?), numero = coalesce(numero, ?), emisor = coalesce(emisor, ?) WHERE id = ?`)
      .run(m.id, d.monto, d.clase, d.fecha, d.fecha, d.concepto, d.numero, d.emisor, otra.id);
    wa().guardarSistema(chat.id, `🧾 Este ${d.clase === 'comprobante' ? 'comprobante de pago' : 'documento'} es de la misma factura de ${dinero(d.monto || otra.monto)}. ¿La registro en Gastos? Contesta arriba de este chat.`);
    avisar(chat, otra.id, d.monto || otra.monto);
    return otra.id;
  }
  const id = Number(db.prepare('INSERT INTO wa_gastos (chat_id, mensaje_id, clase, monto, fecha, concepto, numero, emisor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(chat.id, m.id, d.clase, d.monto, d.fecha, d.concepto, d.numero, d.emisor).lastInsertRowid);
  wa().guardarSistema(chat.id, `🧾 Parece ${d.clase === 'factura' ? 'una factura' : 'un comprobante de pago'}${d.monto ? ' de ' + dinero(d.monto) : ''}${d.concepto ? ' (' + d.concepto + ')' : ''}. ¿La registro en Gastos? Contesta arriba de este chat.`);
  avisar(chat, id, d.monto);
  return id;
}
const dinero = (n) => 'RD$ ' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function avisar(chat, id, monto) {
  try {
    require('./tickets').avisar(require('./portal').conPermiso('inventario.gestionar'), { titulo: '🧾 ¿Registrar en Gastos?', texto: `${proveedorDe(chat)}${monto ? ' · ' + dinero(monto) : ''}. Toca para confirmar.`, url: '/whatsapp?chat=' + chat.id });
  } catch { /* sin avisos */ }
}

const pendientesDe = (chatId) => db.prepare("SELECT * FROM wa_gastos WHERE chat_id = ? AND estado = 'pendiente' ORDER BY id").all(Number(chatId))
  .map((g) => ({ ...g, lugar: proveedorDe(db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(g.chat_id)) }));

// Sí: se registra en Gastos (con la factura o el comprobante como foto)
function registrar(id, d, usuario) {
  const g = db.prepare("SELECT * FROM wa_gastos WHERE id = ? AND estado = 'pendiente'").get(Number(id));
  if (!g) throw new Error('Esa pregunta ya se contestó');
  const inv = require('./inventario');
  const gastoId = inv.gasto({ monto: d.monto, fecha: d.fecha || g.fecha, lugar: d.lugar, categoria: d.categoria || 'materiales',
    nota: [d.nota || g.concepto, g.numero ? 'No. ' + g.numero : '', '(por WhatsApp)'].filter(Boolean).join(' · ') }, usuario ? usuario.nombre : 'WhatsApp');
  const m = db.prepare('SELECT media FROM wa_mensajes WHERE id = ?').get(g.mensaje_id) || {};
  if (m.media) { try { const ruta = wa().rutaMedia(m.media); inv.guardarFoto(gastoId, (/\.pdf$/i.test(m.media) ? 'data:application/pdf;base64,' : 'data:image/jpeg;base64,') + fs.readFileSync(ruta).toString('base64')); } catch { /* sin foto */ } }
  db.prepare("UPDATE wa_gastos SET estado = 'registrado', gasto_id = ? WHERE id = ?").run(gastoId, g.id);
  wa().guardarSistema(g.chat_id, `✅ Registrado en Gastos: ${dinero(d.monto)} · ${d.lugar}`);
  return gastoId;
}
function descartar(id) {
  const g = db.prepare("SELECT * FROM wa_gastos WHERE id = ? AND estado = 'pendiente'").get(Number(id));
  if (!g) return;
  db.prepare("UPDATE wa_gastos SET estado = 'descartado' WHERE id = ?").run(g.id);
  wa().guardarSistema(g.chat_id, 'No se registró en Gastos');
}

module.exports = { esProveedor, marcar, leer, revisar, pendientesDe, registrar, descartar };
