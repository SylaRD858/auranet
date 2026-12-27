// Las sesiones se guardan en la base de datos: al actualizar el sistema nadie pierde su sesión.
const session = require('express-session');
const { db } = require('./db');

class AlmacenSesiones extends session.Store {
  constructor() {
    super();
    this.qGet = db.prepare('SELECT datos FROM sesiones WHERE sid = ? AND expira > ?');
    this.qSet = db.prepare('INSERT INTO sesiones (sid, datos, expira) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET datos = excluded.datos, expira = excluded.expira');
    this.qDel = db.prepare('DELETE FROM sesiones WHERE sid = ?');
    this.qTouch = db.prepare('UPDATE sesiones SET expira = ? WHERE sid = ?');
    setInterval(() => db.prepare('DELETE FROM sesiones WHERE expira <= ?').run(Date.now()), 60 * 60 * 1000).unref();
  }
  expira(s) {
    return s && s.cookie && s.cookie.expires ? new Date(s.cookie.expires).getTime() : Date.now() + 7 * 24 * 3600 * 1000;
  }
  get(sid, cb) {
    try { const r = this.qGet.get(sid, Date.now()); cb(null, r ? JSON.parse(r.datos) : null); } catch (e) { cb(e); }
  }
  set(sid, s, cb) {
    try { this.qSet.run(sid, JSON.stringify(s), this.expira(s)); cb && cb(null); } catch (e) { cb && cb(e); }
  }
  destroy(sid, cb) {
    try { this.qDel.run(sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
  touch(sid, s, cb) {
    try { this.qTouch.run(this.expira(s), sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
}
module.exports = AlmacenSesiones;
