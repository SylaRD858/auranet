// Revisar conexión de un cliente: botón con data-diag="<id>" y data-caja="<id del cuadro donde se muestra>"
(() => {
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[x]));
  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-diag]'); if (!b || b.disabled) return;
    const caja = document.getElementById(b.dataset.caja); if (!caja) return;
    const txt = b.lastChild.textContent; b.disabled = true; b.lastChild.textContent = 'Revisando… (puede tardar hasta un minuto)';
    caja.hidden = false; caja.innerHTML = '<div class="ayuda">Preguntando al MikroTik y leyendo la OLT…</div>';
    try {
      const r = await (await fetch('/clientes/' + b.dataset.diag + '/diagnostico', { method: 'POST' })).json();
      if (r.error) { caja.innerHTML = '<div class="aviso error"><div>' + esc(r.error) + '</div></div>'; return; }
      let h = r.conclusion.map(([t, m]) => '<div class="aviso ' + (t === 'ok' ? 'ok' : t === 'error' ? 'error' : 'info') + '" style="margin:0 0 6px"><div>' + esc(m) + '</div></div>').join('');
      const d = r.mk || {};
      const filas = [];
      r.onus.forEach((u) => filas.push(['ONU ' + esc(u.nombre), '<span class="chip ' + u.cal.clase + '">' + esc(u.cal.txt) + '</span> ' + (u.estado === 'en_linea' && u.rx != null ? esc(u.rx) + ' dBm' : '') + (r.leidoOlt ? ' <small class="ayuda">leída ahora</small>' : '')]));
      if (d.pppoe && d.existe !== undefined) filas.push(['PPPoE', d.conectado ? 'Conectado · ' + esc(d.ip) + ' · ' + esc(d.uptime) : 'Desconectado']);
      if (d.ping) filas.push(['Ping', d.ping.recibidos ? esc(d.ping.recibidos) + ' de ' + esc(d.ping.enviados) + ' · ' + esc(d.ping.ms) + ' ms (máx ' + esc(d.ping.max) + ' ms)' : 'No responde (0 de ' + esc(d.ping.enviados) + ')']);
      if (d.equipo || d.ultimoEquipo) filas.push(['Router del cliente (MAC)', '<code>' + esc(d.equipo || d.ultimoEquipo) + '</code>' + (d.equipo ? '' : ' <small class="ayuda">la última vez</small>')]);
      if (filas.length) h += '<div class="ficha"><dl>' + filas.map(([a, v]) => '<dt>' + a + '</dt><dd>' + v + '</dd>').join('') + '</dl></div>';
      if (d.registro && d.registro.length) h += '<details style="margin-top:6px"><summary class="ayuda">Registro del MikroTik (' + d.registro.length + ')</summary><div style="font-family:ui-monospace,monospace;font-size:12px;margin-top:4px">' + d.registro.map((l) => esc(l.hora) + ' · ' + esc(l.texto)).join('<br>') + '</div></details>';
      else if (d.pppoe) h += '<div class="ayuda" style="margin-top:6px">En el registro del MikroTik no hay intentos recientes de este usuario.</div>';
      caja.innerHTML = h;
    } catch (e) { caja.innerHTML = '<div class="aviso error"><div>No se pudo revisar: ' + esc(e.message) + '</div></div>'; }
    finally { b.disabled = false; b.lastChild.textContent = txt; }
  });
})();
