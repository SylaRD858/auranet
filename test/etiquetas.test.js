// Lectura de etiquetas de cajas de equipos con Gemini (simulado): varias cajas, limpieza de serie y MAC, sin repetidos
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eti-'));
process.env.DATA_DIR = dir; process.env.DB_PATH = path.join(dir, 'a.db'); process.env.WA_SIN_ESPERA = '1';
const test = require('node:test'), assert = require('node:assert');
const { db } = require('../src/db');
const wa = require('../src/whatsapp'), et = require('../src/etiquetas');
let resp = null, pedido = null;
wa._http(async (url, op) => { pedido = JSON.parse(op.body); return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: resp }] } }] }) }; });

test('sin clave de Gemini avisa', async () => {
  await assert.rejects(et.leer('AAAA'), (e) => e.sinClave === true);
});
test('lee varias cajas, limpia la serie y la MAC y quita repetidos', async () => {
  db.prepare("INSERT OR REPLACE INTO config (clave, valor) VALUES ('wa_gemini_clave', 'g')").run();
  resp = JSON.stringify({ equipos: [
    { modelo: 'BT548XGS', serie: 'PON SN 4343 4F4D E58F 7F98', mac: 'e4-2d-7b-e5-8f-7f' },
    { modelo: 'BT548XGS', serie: '43434F4DE58F7F99', mac: 'E42D7BE58F80' },
    { modelo: 'BT548XGS', serie: '43434F4DE58F7F99', mac: 'E42D7BE58F80' }, // repetida
    { modelo: 'x', serie: '', mac: '12' }, // nada útil
  ] });
  const l = await et.leer('AAAA', 'image/jpeg');
  assert.deepStrictEqual(l, [
    { modelo: 'BT548XGS', serie: '43434F4DE58F7F98', mac: 'E4:2D:7B:E5:8F:7F' },
    { modelo: 'BT548XGS', serie: '43434F4DE58F7F99', mac: 'E4:2D:7B:E5:8F:80' },
  ]);
  assert.strictEqual(pedido.contents[0].parts[0].inline_data.mime_type, 'image/jpeg');
  assert.match(pedido.contents[0].parts[1].text, /PON SN/);
});
test('respuesta rota: lista vacía (no se cae)', async () => {
  resp = 'no es json'; assert.deepStrictEqual(await et.leer('AAAA'), []);
});
