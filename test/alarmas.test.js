// Alarma de emergencia por caídas: preferencias por usuario, repetir hasta "Lo vi" y parar cuando vuelve
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alarmas-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db');
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
const tk = require('../src/tickets'); require('../src/caidas');
const al = require('../src/alarmas');

const usuario = (n) => Number(db.prepare("INSERT INTO usuarios (usuario, nombre, password_hash, rol_id, activo) VALUES (?, ?, 'x', (SELECT MIN(id) FROM roles), 1)").run(n, n).lastInsertRowid);
const pushes = []; tk.enviarPush = async (uid, d) => { pushes.push({ uid, ...d }); };
const caida = () => Number(db.prepare("INSERT INTO vig_caidas (tipo, equipo_id, inicio) VALUES ('router', 1, strftime('%s','now'))").run().lastInsertRowid);

test('al que la tiene prendida le suena; al que no, aviso normal', () => {
  const a = usuario('a'), b = usuario('b');
  al.guardarPrefs(b, { routers: '0', sonido: 'pitido', repetir: '10' });
  assert.deepStrictEqual(al.prefs(b), { routers: false, antenas: false, sonido: 'pitido', repetir: 10, vibrar: false });
  const c = caida();
  al.alarmar([a, b], { caidaId: c, tipo: 'router', titulo: '🔴 URGENTE · Torre caída', texto: 'Sin respuesta', url: '/routers/1/ver' });
  assert.ok(pushes.some((p) => p.uid === a && p.alarma), 'push de alarma a A');
  assert.ok(!pushes.some((p) => p.uid === b && p.alarma), 'a B no le suena');
  assert.ok(db.prepare('SELECT 1 FROM avisos WHERE usuario_id = ? AND titulo LIKE ?').get(b, '%Torre caída%'), 'B recibe el aviso urgente normal');
  assert.strictEqual(al.activas(a).length, 1); assert.strictEqual(al.activas(b).length, 0);
});

test('se repite cada tantos minutos hasta "Lo vi" y deja de sonar cuando vuelve', () => {
  const a = db.prepare("SELECT id FROM usuarios WHERE usuario = 'a'").get().id, c = db.prepare('SELECT MAX(caida_id) c FROM alarmas').get().c;
  pushes.length = 0;
  al.repetir(); assert.strictEqual(pushes.length, 0, 'todavía no toca');
  db.prepare('UPDATE alarmas SET ultimo_envio = ultimo_envio - 400').run();
  al.repetir(); assert.strictEqual(pushes.filter((p) => p.alarma).length, 1, 'a los 5 min se repite');
  al.vista(c, a); db.prepare('UPDATE alarmas SET ultimo_envio = ultimo_envio - 400').run(); pushes.length = 0;
  al.repetir(); assert.strictEqual(pushes.length, 0, 'ya la vio');
  assert.strictEqual(al.activas(a).length, 0);
  const c2 = caida(); al.alarmar([a], { caidaId: c2, tipo: 'router', titulo: 'x' });
  db.prepare("UPDATE vig_caidas SET fin = strftime('%s','now') WHERE id = ?").run(c2);
  assert.strictEqual(al.activas(a).length, 0, 'volvió: no suena');
});
