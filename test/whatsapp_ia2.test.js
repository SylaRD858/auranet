// WhatsApp: notas de voz, acceso al portal sin borrar la contraseña propia, ventas nuevas y "Pregúntale a la IA" (Meta y Gemini simulados)
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa2-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
require('../src/antenas'); require('../src/facturacion'); require('../src/tickets'); require('../src/servicios'); require('../src/instalaciones');
const po = require('../src/portal'), wa = require('../src/whatsapp');
const set = (k, v) => db.prepare('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)').run(k, v);

const enviados = [], gem = [], pedidos = [], modelos = [];
process.env.WA_SIN_ESPERA = '1';
let n = 0;
wa._http(async (url, op = {}) => {
  const json = (o) => ({ ok: true, status: 200, json: async () => o, arrayBuffer: async () => Buffer.from('audio-ogg') });
  if (url.includes('generativelanguage')) { modelos.push(decodeURIComponent(url.split('/models/')[1].split(':')[0])); if (gem[0] === 429) { gem.shift(); return { ok: false, status: 429, json: async () => ({ error: { message: 'Quota exceeded' } }) }; } if (gem[0] === 503) { gem.shift(); return { ok: false, status: 503, json: async () => ({ error: { message: 'This model is currently experiencing high demand.' } }) }; } pedidos.push(JSON.parse(op.body)); return json({ candidates: [{ content: { role: 'model', parts: gem.shift() || [{ text: '' }] } }] }); }
  if (url.endsWith('/messages')) { enviados.push(JSON.parse(op.body)); return json({ messages: [{ id: 'wamid.out' + (++n) }] }); }
  if (/graph.*\/AUDIO1$/.test(url)) return json({ url: 'https://lookaside.example/AUDIO1' });
  if (url.includes('lookaside')) return json({});
  throw new Error('url inesperada ' + url);
});
const msg = (from, id, extra) => ({ entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: 'Ana' } }], messages: [{ from, id, ...extra }] } }] }] });
let cid;

test('preparar', () => {
  set('wa_modo', 'meta'); set('wa_activo', '1'); set('wa_phone_id', '123'); set('wa_token', 'tok'); set('wa_gemini_clave', 'g'); set('wa_ia', '1'); set('url_publica', 'https://isp.example');
  cid = Number(db.prepare("INSERT INTO clientes (codigo, nombre, telefono, estado) VALUES ('C0001', 'Ana Pérez', '809-555-1234', 'activo')").run().lastInsertRowid);
});

test('nota de voz: se escucha, se guarda escrita y la IA contesta por escrito', async () => {
  gem.push([{ text: 'No tengo internet desde ayer' }], [{ text: 'Lo siento, ¿ya reiniciaste el equipo?' }]);
  await wa.recibir(msg('18095551234', 'wamid.a1', { type: 'audio', audio: { id: 'AUDIO1' } }));
  const m = db.prepare("SELECT * FROM wa_mensajes WHERE wa_id = 'wamid.a1'").get();
  assert.strictEqual(m.tipo, 'audio');
  assert.strictEqual(m.texto, 'No tengo internet desde ayer');
  assert.ok(m.media && m.media.endsWith('.ogg'));
  assert.ok(pedidos[0].contents[0].parts[0].inline_data, 'el audio se le mandó a Gemini');
  assert.match(JSON.stringify(pedidos[1].contents), /Nota de voz del cliente\] No tengo internet/);
  assert.strictEqual(enviados.length, 1); assert.strictEqual(enviados[0].type, 'text');
});

test('acceso al portal: con contraseña propia no se borra; si la olvidó, PIN nuevo', async () => {
  po.contrasenaPropia(cid, 'mi-clave-123');
  const antes = db.prepare('SELECT portal_password_hash h FROM clientes WHERE id = ?').get(cid).h;
  const chat = db.prepare('SELECT * FROM wa_chats').get();
  const r = await wa.herramienta(chat, 'enviar_acceso_portal', {});
  assert.ok(r.ok); assert.match(r.mensaje_para_el_cliente, /C0001/); assert.match(r.mensaje_para_el_cliente, /contraseña que tú pusiste/);
  assert.strictEqual(db.prepare('SELECT portal_password_hash h FROM clientes WHERE id = ?').get(cid).h, antes);
  const r2 = await wa.herramienta(chat, 'enviar_acceso_portal', { olvido: true });
  assert.ok(r2.ok);
  const c = db.prepare('SELECT portal_pin, portal_propia FROM clientes WHERE id = ?').get(cid);
  assert.ok(c.portal_pin); assert.strictEqual(c.portal_propia, 0);
  assert.ok(db.prepare("SELECT 1 FROM historial WHERE cliente_id = ? AND accion LIKE '%olvidó%'").get(cid));
});

test('alguien que no es cliente quiere el servicio: venta nueva en Instalaciones (una sola vez)', async () => {
  db.prepare("INSERT INTO planes (nombre, bajada, subida, precio, perfil_pppoe) VALUES ('Hogar 20', '20M', '5M', 1200, 'hogar20')").run();
  await wa.recibir(msg('18295550000', 'wamid.v0', { type: 'text', text: { body: 'hola' } })); gem.length = 0;
  const chat = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18295550000'").get();
  assert.ok(!chat.cliente_id);
  const r = await wa.herramienta(chat, 'registrar_venta', { nombre: 'Pedro Gómez', direccion: 'Villa Sombrero, calle 3', plan: 'hogar 20' });
  assert.ok(r.ok, r.mensaje);
  const i = db.prepare("SELECT * FROM instalaciones WHERE telefono = '18295550000'").get();
  assert.strictEqual(i.nombre, 'Pedro Gómez'); assert.ok(i.plan_id); assert.match(i.nota, /WhatsApp/);
  await wa.herramienta(chat, 'registrar_venta', { nombre: 'Pedro Gómez', direccion: 'Villa Sombrero' });
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM instalaciones WHERE telefono = '18295550000'").get().n, 1);
  const cli = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18095551234'").get();
  assert.ok(!(await wa.herramienta(cli, 'registrar_venta', { nombre: 'Ana', direccion: 'x' })).ok, 'a un cliente no se le registra venta');
});

test('Pregúntale a la IA: ve la actividad y no manda nada a clientes', async () => {
  const antes = enviados.length;
  gem.push([{ text: 'Hoy atendí a [[chat:1|Ana Pérez]] por falta de internet.' }]);
  const t = await wa.preguntar('¿Qué hiciste hoy?', [{ rol: 'ia', texto: 'hola' }]);
  assert.match(t, /Ana Pérez/);
  const p = pedidos[pedidos.length - 1];
  assert.match(p.systemInstruction.parts[0].text, /Ana Pérez \(C0001\)/);
  assert.match(p.systemInstruction.parts[0].text, /No tengo internet desde ayer/);
  assert.strictEqual(p.contents[0].role, 'user', 'empieza con el usuario');
  assert.strictEqual(enviados.length, antes);
  await assert.rejects(wa.preguntar('  '), /Escribe tu pregunta/);
});

test('la IA no contesta si nunca se prendió', async () => {
  set('wa_ia', ''); const antes = enviados.length;
  await wa.recibir(msg('18095551234', 'wamid.z1', { type: 'text', text: { body: 'hola' } }));
  assert.strictEqual(enviados.length, antes);
});

test('cobertura: la ubicación se revisa en el mapa (NAP con puertos libres, antena, clientes cerca)', async () => {
  require('../src/fibra'); require('../src/torres');
  db.prepare("INSERT INTO fibra_elementos (tipo, nombre, lat, lng, datos) VALUES ('nap', 'NAP 5', 18.2800, -70.3300, '{\"puertos\":8}')").run();
  db.prepare("INSERT INTO antenas (nombre, tipo, ip, lat, lng) VALUES ('AP Loma', 'ap', '10.0.0.2', 18.2900, -70.3300)").run();
  const si = wa.cobertura(18.2801, -70.3301);
  assert.ok(si.hay); assert.match(si.texto, /NAP 5/); assert.match(si.texto, /8 puerto/); assert.match(si.texto, /AP Loma/);
  const no = wa.cobertura(19.5, -71.0);
  assert.ok(!no.hay); assert.match(no.texto, /verificar/);
  set('wa_ia', '1'); gem.push([{ text: 'Según el mapa sí llegamos, un técnico lo confirma.' }]);
  await wa.recibir(msg('18295550000', 'wamid.u1', { type: 'location', location: { latitude: 18.2801, longitude: -70.3301 } }));
  const ch = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18295550000'").get();
  assert.ok(Math.abs(ch.lat - 18.2801) < 1e-6);
  assert.match(db.prepare("SELECT texto FROM wa_mensajes WHERE wa_id = 'wamid.u1'").get().texto, /📍.*NAP 5/);
});

test('aprende de la respuesta del equipo, pero solo la usa si se aprueba', async () => {
  const ch = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18295550000'").get();
  db.prepare("INSERT INTO wa_mensajes (chat_id, de, texto) VALUES (?, 'cliente', '¿cuánto cuesta la instalación?')").run(ch.id);
  db.prepare("INSERT INTO wa_mensajes (chat_id, de, texto) VALUES (?, 'sistema', 'Pasado a una persona: no sé el precio de instalación')").run(ch.id);
  db.prepare("UPDATE wa_chats SET modo = 'humano', ventana_hasta = ? WHERE id = ?").run(Math.floor(Date.now() / 1000) + 3600, ch.id);
  gem.push([{ text: 'La instalación cuesta RD$ 1,500 e incluye el router.' }]);
  await wa.contestar(ch.id, 'La instalación sale en 1,500 con el router incluido', null);
  await new Promise((r) => setTimeout(r, 50));
  const l = db.prepare('SELECT * FROM wa_lecciones').get();
  assert.ok(l, 'sacó una lección'); assert.strictEqual(l.estado, 'pendiente');
  assert.doesNotMatch(wa.instrucciones(ch), /1,500 e incluye/);
  wa.leccion(l.id, 'aprobar');
  assert.match(wa.instrucciones(ch), /Lo que te enseñó el equipo[\s\S]*1,500 e incluye el router/);
  // la segunda respuesta en el mismo chat no saca otra lección
  await wa.contestar(ch.id, 'cualquier cosa', null); await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM wa_lecciones').get().n, 1);
  wa.leccion(l.id, 'borrar'); assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM wa_lecciones').get().n, 0);
});

test('horario: fuera de horario solo averías y pagos; lo demás se contesta al abrir', async () => {
  assert.strictEqual(wa.enHorario({ min: 10 * 60, domingo: false }), true);
  assert.strictEqual(wa.enHorario({ min: 19 * 60, domingo: false }), false, 'a las 7 p. m. ya cerró');
  assert.strictEqual(wa.enHorario({ min: 7 * 60 + 59, domingo: false }), false);
  assert.strictEqual(wa.enHorario({ min: 10 * 60, domingo: true }), false, 'domingo cerrado por defecto');
  set('wa_hora_inicio', '23:59'); set('wa_hora_fin', '23:59'); set('wa_ia', '1'); // cerrado ahora
  const ch = db.prepare("SELECT * FROM wa_chats WHERE telefono = '18295550000'").get();
  db.prepare("UPDATE wa_chats SET modo = 'ia', para_manana = 0, ventana_hasta = ? WHERE id = ?").run(Math.floor(Date.now() / 1000) + 3600, ch.id);
  assert.match(wa.instrucciones(ch), /FUERA DE HORARIO/);
  const r1 = await wa.herramienta(ch, 'dejar_para_manana', {});
  assert.match(r1.mensaje_para_el_cliente, /a partir de las 11:59 p\. m\./);
  const r2 = await wa.herramienta(ch, 'dejar_para_manana', {});
  assert.ok(r2.ya_avisado);
  assert.strictEqual(await wa.contestarPendientes(), 0, 'cerrado: no contesta todavía');
  set('wa_hora_inicio', '00:00'); set('wa_hora_fin', '23:59'); set('wa_domingo', '1'); // abierto
  assert.doesNotMatch(wa.instrucciones(ch), /FUERA DE HORARIO/);
  const antes = enviados.length;
  gem.push([{ text: 'Buenos días, ya estamos atendiendo. El plan Hogar 20 cuesta RD$ 1,200.' }]);
  assert.strictEqual(await wa.contestarPendientes(), 1);
  assert.strictEqual(enviados.length, antes + 1);
  assert.match(pedidos[pedidos.length - 1].systemInstruction.parts[0].text, /le dijimos que le respondíamos hoy/);
  assert.strictEqual(db.prepare('SELECT para_manana FROM wa_chats WHERE id = ?').get(ch.id).para_manana, 0);
});

test('Gemini saturado: reintenta y usa otro modelo; si sigue, avisa en español', async () => {
  modelos.length = 0; gem.push(503, 503, [{ text: 'Hoy atendí 2 chats.' }]);
  assert.match(await wa.preguntar('¿qué hiciste hoy?'), /2 chats/);
  assert.deepStrictEqual(modelos, [wa.MODELO, wa.MODELO, wa.RESPALDO]);
  gem.push(503, 503, 503);
  await assert.rejects(wa.preguntar('¿y ayer?'), /saturado en este momento/);
});

test('desconocido que no es cliente: la IA no lo trata como cliente; si es otra cosa, se calla y avisa', async () => {
  set('wa_hora_inicio', '00:00'); set('wa_hora_fin', '23:59'); set('wa_domingo', '1'); set('wa_ia', '1');
  const antes = enviados.length;
  gem.push([{ functionCall: { name: 'no_responder', args: {} } }]);
  await wa.recibir(msg('18096660000', 'wamid.d1', { type: 'text', text: { body: 'Klk primo, ¿vas pa la fiesta?' } }));
  assert.match(pedidos[pedidos.length - 1].systemInstruction.parts[0].text, /NO ES CLIENTE Y NUNCA LA HAS ATENDIDO/);
  assert.strictEqual(enviados.length, antes, 'no le escribió nada');
  // si falla Gemini con un desconocido, tampoco se le escribe
  gem.push(503, 503, 503);
  await wa.recibir(msg('18096660000', 'wamid.d2', { type: 'text', text: { body: 'hola' } }));
  assert.strictEqual(enviados.length, antes);
  // a un cliente sí se le contesta normal, sin esa regla
  gem.push([{ text: 'Hola Ana' }]);
  await wa.recibir(msg('18095551234', 'wamid.d3', { type: 'text', text: { body: 'hola' } }));
  assert.doesNotMatch(pedidos[pedidos.length - 1].systemInstruction.parts[0].text, /NUNCA LA HAS ATENDIDO/);
  assert.strictEqual(enviados.length, antes + 1);
});

test('Pregúntale a la IA: "apunta…" guarda una lección (aprobada si es administrador)', async () => {
  db.exec('DELETE FROM wa_lecciones');
  gem.push([{ functionCall: { name: 'guardar_leccion', args: { regla: 'Si escribe alguien que no es cliente, no lo saludes como cliente.' } } }]);
  const t = await wa.preguntar('Apunta, no saludes a todos como cliente', [], { admin: true });
  assert.match(t, /Anotado ✅/);
  assert.strictEqual(db.prepare('SELECT estado FROM wa_lecciones').get().estado, 'aprobada');
  gem.push([{ functionCall: { name: 'guardar_leccion', args: { regla: 'La reconexión cuesta RD$ 300.' } } }]);
  assert.match(await wa.preguntar('apunta la reconexión', [], { admin: false }), /administrador tiene que aprobarlo/);
  assert.strictEqual(db.prepare("SELECT estado FROM wa_lecciones WHERE texto LIKE '%reconexión%'").get().estado, 'pendiente');
  gem.push([{ text: '' }]);
  assert.match(await wa.preguntar('¿y?'), /No pude contestar ahora/);
});

test('sin cuota del modelo bueno: pasa de una vez al ligero', async () => {
  modelos.length = 0; gem.push(429, [{ text: 'Hoy nada.' }]);
  assert.match(await wa.preguntar('¿qué hiciste?'), /Hoy nada/);
  assert.deepStrictEqual(modelos, [wa.MODELO, wa.RESPALDO]);
  assert.strictEqual(wa.MODELO, 'gemini-flash-latest');
});

test('cliente que escribe en kreyòl: la IA le contesta en kreyòl y te deja la traducción en español', async () => {
  set('wa_hora_inicio', '00:00'); set('wa_hora_fin', '23:59'); set('wa_domingo', '1'); set('wa_ia', '1');
  const antes = enviados.length;
  gem.push([{ text: 'Bonjou Ana! Entènèt ou a aktif. ⟦ES⟧ La clienta saludó y preguntó si su internet está activo; le dije que sí.' }]);
  await wa.recibir(msg('18095551234', 'wamid.k1', { type: 'text', text: { body: 'Bonjou, èske entènèt mwen an mache?' } }));
  assert.match(pedidos[pedidos.length - 1].systemInstruction.parts[0].text, /kreyòl ayisyen/);
  assert.strictEqual(enviados.length, antes + 1);
  assert.strictEqual(enviados[enviados.length - 1].text.body, 'Bonjou Ana! Entènèt ou a aktif.', 'la traducción no le llega al cliente');
  const m = db.prepare("SELECT * FROM wa_mensajes WHERE de = 'ia' ORDER BY id DESC LIMIT 1").get();
  assert.match(m.traduccion, /preguntó si su internet está activo/);
  assert.match(wa.actividad(7), /\[en español: La clienta saludó/);
});

test('nota de voz en kreyòl: queda lo que dijo y la traducción aparte', async () => {
  gem.push([{ text: 'Mwen pa gen entènèt depi maten.\n⟦ES⟧ No tengo internet desde la mañana.' }], [{ text: 'Nou pral ede ou. ⟦ES⟧ Le dije que lo vamos a ayudar.' }]);
  await wa.recibir(msg('18095551234', 'wamid.k2', { type: 'audio', audio: { id: 'AUDIO1' } }));
  const m = db.prepare("SELECT * FROM wa_mensajes WHERE wa_id = 'wamid.k2'").get();
  assert.strictEqual(m.texto, 'Mwen pa gen entènèt depi maten.');
  assert.strictEqual(m.traduccion, 'No tengo internet desde la mañana.');
});
