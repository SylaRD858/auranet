// WhatsApp con el equipo: la IA reconoce a cada miembro por su teléfono (o porque lo marcaste) y lo atiende como compañero.
// Solo hace lo que permite el usuario de esa persona, y antes de registrar dinero siempre le pide que confirme.
const { db, config, registrar, permisosDeRol, PRECIO } = require('./db');
const cfg = () => config();
const wa = () => require('./whatsapp');
const notas = require('./wa_notas');

for (const [t, col] of [['usuarios', 'telefono TEXT'], ['wa_chats', 'usuario_id INTEGER']]) {
  try { if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === col.split(' ')[0])) db.exec(`ALTER TABLE ${t} ADD COLUMN ${col}`); } catch { /* tabla aún no existe */ }
}
// Con tu equipo la IA ya no se calla porque contestaste desde el teléfono: separa lo personal de lo de trabajo
try { db.prepare("UPDATE wa_chats SET modo = 'ia', motivo = NULL WHERE tipo = 'equipo' AND motivo = 'Contestaste desde el teléfono'").run(); } catch { /* aún no hay chats */ }
db.exec(`CREATE TABLE IF NOT EXISTS wa_por_confirmar (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, usuario_id INTEGER NOT NULL, accion TEXT NOT NULL, datos TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendiente', creado INTEGER NOT NULL)`);

const ahora = () => Math.floor(Date.now() / 1000);
const soloNum = (t) => String(t || '').replace(/\D/g, '').slice(-10);
const dinero = (n) => 'RD$ ' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function permisos(uid) {
  const u = db.prepare('SELECT u.*, r.permisos rol_permisos, r.sistema FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.id = ? AND u.activo = 1').get(Number(uid));
  if (!u) return null;
  if (u.sistema) return { u, todo: true, has: () => true };
  let p = permisosDeRol({ permisos: u.rol_permisos, sistema: u.sistema });
  if (u.permisos_propios) { try { p = JSON.parse(u.permisos_propios); } catch { /* rol */ } }
  const s = new Set(p); return { u, todo: false, has: (x) => s.has(x) };
}

// ¿Es alguien del equipo? Por el teléfono de su usuario, o porque marcaste el chat
function reconocer(chat) {
  if (!chat) return null;
  if (chat.tipo === 'equipo' && chat.usuario_id) return db.prepare('SELECT * FROM usuarios WHERE id = ? AND activo = 1').get(chat.usuario_id) || null;
  if (chat.tipo && chat.tipo !== 'equipo') return null;
  if (/^lid:/.test(chat.telefono || '')) return null;
  const tel = soloNum(chat.telefono);
  if (tel.length < 7) return null;
  const u = db.prepare("SELECT * FROM usuarios WHERE activo = 1 AND coalesce(telefono, '') != ''").all().find((x) => soloNum(x.telefono) === tel);
  if (!u) return null;
  db.prepare("UPDATE wa_chats SET tipo = 'equipo', usuario_id = ?, modo = 'ia', motivo = NULL WHERE id = ?").run(u.id, chat.id);
  chat.tipo = 'equipo'; chat.usuario_id = u.id;
  wa().guardarSistema(chat.id, `Es ${u.nombre} (usuario ${u.usuario}), de tu equipo: la IA lo atiende como compañero`);
  return u;
}
const sinTelefono = () => db.prepare("SELECT id, nombre, usuario FROM usuarios WHERE activo = 1 AND coalesce(telefono, '') = '' ORDER BY nombre").all();

function marcar(chatId, usuarioId) {
  const u = db.prepare('SELECT * FROM usuarios WHERE id = ? AND activo = 1').get(Number(usuarioId));
  if (!u) throw new Error('Ese usuario no existe');
  const ch = db.prepare('SELECT * FROM wa_chats WHERE id = ?').get(Number(chatId));
  db.prepare("UPDATE wa_chats SET tipo = 'equipo', usuario_id = ?, modo = 'ia', motivo = NULL WHERE id = ?").run(u.id, ch.id);
  if (!u.telefono && ch.telefono && /^\d{10,}$/.test(ch.telefono)) db.prepare('UPDATE usuarios SET telefono = ? WHERE id = ?').run(ch.telefono, u.id); // así lo reconoce siempre
  wa().guardarSistema(ch.id, `Marcado como ${u.nombre} (usuario ${u.usuario}), de tu equipo: la IA lo atiende como compañero`);
  return u;
}

function buscarClientes(texto) {
  const t = String(texto || '').trim(); if (!t) return [];
  const l = `%${t}%`, num = t.replace(/\D/g, '');
  return db.prepare(`SELECT c.id, c.codigo, c.nombre, c.estado, c.telefono, c.pagado_hasta, c.saldo_favor, p.nombre plan, ${PRECIO()} mensualidad,
      (SELECT coalesce(sum(monto - pagado), 0) FROM facturas f WHERE f.cliente_id = c.id AND f.estado = 'pendiente') deuda,
      (SELECT count(*) FROM facturas f WHERE f.cliente_id = c.id AND f.estado = 'pendiente') facturas_pendientes
    FROM clientes c LEFT JOIN planes p ON p.id = c.plan_id
    WHERE c.estado != 'retirado' AND (c.nombre LIKE ? OR c.codigo LIKE ? OR c.cedula LIKE ? ${num.length >= 7 ? "OR replace(replace(c.telefono,'-',''),' ','') LIKE '%" + num.slice(-10) + "%'" : ''})
    ORDER BY c.nombre LIMIT 6`).all(l, l, l);
}

const HERRAMIENTAS = [{ functionDeclarations: [
  { name: 'buscar_cliente', description: 'Busca clientes por nombre, código, cédula o teléfono. Devuelve plan, mensualidad, deuda, facturas pendientes, saldo a favor y pagado hasta.', parameters: { type: 'OBJECT', properties: { texto: { type: 'STRING' } }, required: ['texto'] } },
  { name: 'preparar_pago', description: 'Prepara el registro de un pago de un cliente (también adelantos de meses: lo que sobra queda como saldo a favor). NO lo registra: le pregunta a tu compañero que confirme.', parameters: { type: 'OBJECT', properties: {
    codigo: { type: 'STRING', description: 'Código del cliente (ej. C0031), sacado de buscar_cliente' }, monto: { type: 'NUMBER' }, metodo: { type: 'STRING', enum: ['efectivo', 'transferencia', 'deposito', 'tarjeta', 'otro'] },
    detalle: { type: 'STRING', description: 'Qué cubre, ej.: enero y febrero 2027 adelantado' } }, required: ['codigo', 'monto', 'detalle'] } },
  { name: 'es_personal', description: 'El mensaje es PERSONAL o íntimo (familia, pareja, amistad, cosas de la casa) y no es de ningún negocio. No se contesta y queda privado.', parameters: { type: 'OBJECT', properties: {} } },
  { name: 'no_contestar', description: 'El mensaje es de trabajo pero es para el dueño, no para ti (un aviso, una conversación entre ellos). No contestas; si hay algo que conviene recordar, ponlo en nota.', parameters: { type: 'OBJECT', properties: {
    negocio: { type: 'STRING' }, nota: { type: 'STRING', description: 'Opcional: lo que conviene apuntar' } } } },
  { name: 'tomar_nota', description: 'Apunta una nota de trabajo (pendiente, idea, pedido, cotización, compra, dato) en el negocio que corresponda.', parameters: { type: 'OBJECT', properties: {
    negocio: { type: 'STRING', description: 'A qué negocio pertenece (usa el nombre que ya conoces; "General" si no es de ninguno)' }, texto: { type: 'STRING' } }, required: ['negocio', 'texto'] } },
  { name: 'ver_notas', description: 'Busca las notas pendientes, de un negocio o con una palabra.', parameters: { type: 'OBJECT', properties: { negocio: { type: 'STRING' }, buscar: { type: 'STRING' } } } },
  { name: 'aprender', description: 'Guarda algo nuevo que aprendiste de los negocios: qué negocio hace qué, nombres, precios, proveedores, cómo trabajan.', parameters: { type: 'OBJECT', properties: {
    negocio: { type: 'STRING' }, dato: { type: 'STRING', description: 'Una oración clara, ej.: "Los sellos y las manualidades son de AuraArt"' } }, required: ['negocio', 'dato'] } },
  { name: 'avisar_al_dueno', description: 'Le pasa un mensaje al administrador cuando no puedes hacer algo o necesitan su decisión.', parameters: { type: 'OBJECT', properties: { mensaje: { type: 'STRING' } }, required: ['mensaje'] } },
] }];

function instrucciones(u, p) {
  const c = cfg();
  return `Eres el asistente del dueño y de su equipo por WhatsApp. Hablas con ${u.nombre} (usuario "${u.usuario}"), que es parte del equipo (no es cliente).
El dueño tiene VARIOS negocios, no solo uno. Uno es la empresa de internet ${c.nombre_empresa || ''} (clientes, pagos, averías, instalaciones): para esa tienes el sistema y puedes buscar clientes y registrar pagos. Los otros los vas conociendo con lo que te dicen. Lo que ya sabes:
${notas.paraIA()}
Ayuda con el trabajo de CUALQUIERA de los negocios: tomar notas, pendientes, ideas, pedidos, compras, cotizaciones, recordar cosas, organizar. Nunca digas que solo ayudas con la empresa de internet o con sus clientes.
- Fíjate de qué negocio están hablando y pon cada nota en ese negocio. Si no sabes de cuál es, pregúntalo corto o pon "General". Cuando te digan algo nuevo de un negocio (qué hace, a cuál pertenece un trabajo, un nombre, un precio, un proveedor), guárdalo con aprender, sin preguntar.
- Si tiene que ver con trabajos que no tienen nombre de negocio (por ejemplo electricidad, paneles solares, cámaras), usa el nombre que ellos le den o "General".
- Contesta corto, en español dominicano sencillo, como un compañero de trabajo. Cuando apuntes algo, confírmalo en una línea.
IMPORTANTE: este número de WhatsApp también es el personal del dueño, y ${u.nombre} también le escribe cosas personales. Si el mensaje es personal o íntimo y no tiene que ver con ningún negocio, usa es_personal y no escribas nada. Si es de trabajo pero va dirigido al dueño y no te pide nada a ti, usa no_contestar (con nota si hay algo que recordar). Contesta cuando te pidan algo, te hagan una pregunta o te digan que anotes.
Reglas:
- Para registrar un pago (o un adelanto de meses) primero busca al cliente con buscar_cliente y luego usa preparar_pago. Nunca digas que ya está registrado: el sistema le pregunta "sí o no" y solo se registra cuando contesta "sí".
- Si te dice los meses ("enero y febrero") y no el monto, calcula con la mensualidad del cliente. Si el cliente no tiene facturas, el pago queda como saldo a favor y se usa en las próximas facturas: explícaselo.
- Si hay varios clientes con ese nombre, pregúntale cuál (con su código).
- ${p.has('pagos.registrar') ? 'Puede registrar pagos.' : 'NO tiene permiso para registrar pagos: dile que se lo pida al administrador.'} ${p.has('clientes.ver') ? '' : 'NO tiene permiso para ver clientes.'}
- Si no puedes hacer algo, usa avisar_al_dueno.`;
}

async function herramienta(chat, u, p, nombre, a) {
  if (nombre === 'buscar_cliente') {
    if (!p.has('clientes.ver') && !p.has('pagos.registrar')) return { ok: false, mensaje: 'No tiene permiso para ver clientes' };
    const l = buscarClientes(a.texto);
    return l.length ? { ok: true, clientes: l } : { ok: false, mensaje: 'No encontré clientes con eso' };
  }
  if (nombre === 'preparar_pago') {
    if (!p.has('pagos.registrar')) return { ok: false, mensaje: 'No tiene permiso para registrar pagos' };
    const c = db.prepare("SELECT * FROM clientes WHERE upper(codigo) = upper(?) AND estado != 'retirado'").get(String(a.codigo || '').trim());
    const monto = Math.round(Number(a.monto) * 100) / 100;
    if (!c) return { ok: false, mensaje: 'No encontré ese código de cliente' };
    if (!(monto > 0)) return { ok: false, mensaje: 'Falta el monto' };
    db.prepare("UPDATE wa_por_confirmar SET estado = 'reemplazado' WHERE chat_id = ? AND estado = 'pendiente'").run(chat.id);
    const metodo = ['efectivo', 'transferencia', 'deposito', 'tarjeta', 'otro'].includes(a.metodo) ? a.metodo : 'efectivo';
    db.prepare('INSERT INTO wa_por_confirmar (chat_id, usuario_id, accion, datos, creado) VALUES (?, ?, ?, ?, ?)')
      .run(chat.id, u.id, 'pago', JSON.stringify({ cliente_id: c.id, codigo: c.codigo, nombre: c.nombre, monto, metodo, detalle: String(a.detalle || '').slice(0, 120) }), ahora());
    return { ok: true, pregunta: `¿Registro ${dinero(monto)} (${metodo}) a ${c.nombre} (${c.codigo}) por ${a.detalle}? Contesta *sí* o *no*.` };
  }
  if (nombre === 'tomar_nota') { const id = notas.anotar({ negocio: a.negocio, texto: a.texto, chatId: chat.id, usuarioId: u.id }); return { ok: true, nota: id }; }
  if (nombre === 'ver_notas') { const l = notas.notas({ negocio: a.negocio, buscar: a.buscar }); return l.length ? { ok: true, notas: l } : { ok: false, mensaje: 'No hay notas pendientes con eso' }; }
  if (nombre === 'aprender') { const r = notas.aprender({ negocio: a.negocio, texto: a.dato, chatId: chat.id, usuarioId: u.id }); return r.repetido ? { ok: true, mensaje: 'Ya lo sabías' } : { ok: true }; }
  if (nombre === 'avisar_al_dueno') { avisarDueno(`${u.nombre}: ${String(a.mensaje || '').slice(0, 300)}`, chat.id); return { ok: true }; }
  return { ok: false, mensaje: 'Herramienta desconocida' };
}
function avisarDueno(texto, chatId) {
  try { require('./tickets').avisar(require('./portal').conPermiso('config.gestionar'), { titulo: '👥 WhatsApp del equipo', texto: texto.slice(0, 250), url: '/whatsapp?chat=' + chatId }); } catch { /* sin avisos */ }
}

// "sí" / "no" a lo que quedó por confirmar (lo decide el sistema, no la IA)
const FIN = '(?=$|[\\s,.;:!¡?¿])'; // \b no sirve con letras con tilde ("sí")
const SI = new RegExp('^\\s*(s[ií]+|dale|ok|okey|correcto|confirmo|confirmado|hazlo|reg[ií]stralo)' + FIN, 'i'), NO = new RegExp('^\\s*(no|nop|cancela|cancelar|d[ée]jalo)' + FIN, 'i');
async function confirmacion(chat, u, texto) {
  const pend = db.prepare("SELECT * FROM wa_por_confirmar WHERE chat_id = ? AND estado = 'pendiente' ORDER BY id DESC LIMIT 1").get(chat.id);
  if (!pend || (!SI.test(texto || '') && !NO.test(texto || ''))) return null;
  if (ahora() - pend.creado > 30 * 60) { db.prepare("UPDATE wa_por_confirmar SET estado = 'vencido' WHERE id = ?").run(pend.id); return 'Eso se venció (pasaron más de 30 minutos). Pídemelo otra vez y te lo preparo.'; }
  if (NO.test(texto)) { db.prepare("UPDATE wa_por_confirmar SET estado = 'cancelado' WHERE id = ?").run(pend.id); return 'Ok, no lo registré.'; }
  const p = permisos(pend.usuario_id);
  if (!p || !p.has('pagos.registrar')) return 'No tienes permiso para registrar pagos.';
  const d = JSON.parse(pend.datos);
  db.prepare("UPDATE wa_por_confirmar SET estado = 'hecho' WHERE id = ?").run(pend.id);
  const r = await require('./servicios').registrarPago(d.cliente_id, { monto: d.monto, metodo: d.metodo, nota: `${d.detalle} (por WhatsApp, pedido por ${u.nombre})` }, u.id);
  registrar('Pago registrado por WhatsApp (IA)', { cliente_id: d.cliente_id, usuario_id: u.id, detalle: `${dinero(d.monto)} · ${d.detalle}` });
  avisarDueno(`registró por WhatsApp ${dinero(d.monto)} a ${d.nombre} (${d.codigo}) · ${d.detalle}`.replace(/^/, u.nombre + ' '), chat.id);
  let t = `✅ Registrado: ${dinero(d.monto)} a ${d.nombre} (${d.codigo}).`;
  if (r.aplicadas.length) t += ` Se aplicó a ${r.aplicadas.map((x) => x.numero).join(', ')}.`;
  if (r.saldo) t += ` Le queda ${dinero(r.saldo)} de saldo a favor para las próximas facturas.`;
  t += r.deuda.n ? ` Todavía debe ${dinero(r.deuda.t)}.` : ' Queda al día.';
  return t;
}

// Atiende un mensaje de alguien del equipo. Devuelve true si lo atendió.
async function atender(chat, u) {
  const ultimo = db.prepare("SELECT * FROM wa_mensajes WHERE chat_id = ? AND de = 'cliente' ORDER BY id DESC LIMIT 1").get(chat.id);
  const conf = await confirmacion(chat, u, ultimo && ultimo.texto);
  if (conf) { await wa().enviar(chat, conf, { de: 'ia' }); return true; }
  if (!cfg().wa_gemini_clave) return false;
  const p = permisos(u.id); if (!p) return false;
  const contents = db.prepare("SELECT de, tipo, texto FROM wa_mensajes WHERE chat_id = ? AND de != 'sistema' AND texto IS NOT NULL AND privado = 0 ORDER BY id DESC LIMIT 16").all(chat.id).reverse()
    .map((m) => ({ role: m.de === 'cliente' ? 'user' : 'model', parts: [{ text: m.tipo === 'audio' ? '[Nota de voz] ' + m.texto : m.texto }] }));
  while (contents.length && contents[0].role !== 'user') contents.shift();
  if (!contents.length) return false;
  for (let vuelta = 0; vuelta < 4; vuelta++) {
    const out = await wa().geminiPedir(wa().modeloIA(), { systemInstruction: { parts: [{ text: instrucciones(u, p) }] }, contents, tools: HERRAMIENTAS, generationConfig: { temperature: 0.2, maxOutputTokens: 1024 } });
    const llamadas = (out.parts || []).filter((x) => x.functionCall);
    if (llamadas.some((x) => x.functionCall.name === 'es_personal')) { wa().marcarPrivado(chat.id); return true; } // personal: no se contesta
    const calla = llamadas.find((x) => x.functionCall.name === 'no_contestar');
    if (calla) { // de trabajo, pero para el dueño: se apunta si hace falta y no se contesta
      const a = calla.functionCall.args || {};
      for (const l of llamadas) if (l.functionCall.name === 'aprender' || l.functionCall.name === 'tomar_nota') await herramienta(chat, u, p, l.functionCall.name, l.functionCall.args || {});
      if (a.nota) { notas.anotar({ negocio: a.negocio, texto: a.nota, chatId: chat.id, usuarioId: u.id }); wa().guardarSistema(chat.id, `📝 Anotado en ${a.negocio || 'General'}: ${String(a.nota).slice(0, 150)}`); }
      return true;
    }
    if (!llamadas.length) {
      const t = (out.parts || []).map((x) => x.text || '').join('').trim();
      if (t) await wa().enviar(chat, t, { de: 'ia' });
      return true;
    }
    contents.push({ role: 'model', parts: out.parts });
    const resp = [];
    for (const l of llamadas) resp.push({ functionResponse: { name: l.functionCall.name, response: await herramienta(chat, u, p, l.functionCall.name, l.functionCall.args || {}) } });
    contents.push({ role: 'user', parts: resp });
    const preg = resp.find((r) => r.functionResponse.name === 'preparar_pago' && r.functionResponse.response.ok);
    if (preg) { await wa().enviar(chat, preg.functionResponse.response.pregunta, { de: 'ia' }); return true; } // la pregunta la escribe el sistema, igual siempre
  }
  return true;
}

module.exports = { reconocer, marcar, sinTelefono, permisos, buscarClientes, atender, confirmacion };
