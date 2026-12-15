// Recibe las notificaciones (tickets nuevos, asignaciones) aunque la página esté cerrada.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { titulo: 'Aviso', texto: e.data && e.data.text() }; }
  // Alarma de emergencia (servidor caído): vibra largo, no se quita sola y la página abierta hace sonar la sirena
  const vib = d.alarma ? (d.vibrar === false ? [] : [900, 250, 900, 250, 900, 250, 900, 250, 900]) : d.urgente ? [200, 100, 200, 100, 400] : [150, 80, 150];
  e.waitUntil(Promise.all([
    self.registration.showNotification(d.titulo || 'Aviso', {
      body: d.texto || '',
      icon: '/static/icono-192.png',
      badge: '/static/insignia.png',
      tag: d.tag || undefined,
      renotify: !!d.tag,
      requireInteraction: !!(d.urgente || d.alarma),
      silent: false,
      vibrate: vib,
      data: { url: d.url || '/tickets' },
    }),
    d.alarma ? self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => cs.forEach((c) => c.postMessage({ alarma: true }))) : null,
  ]));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/tickets', self.location.origin).href;
  e.waitUntil((async () => {
    const abiertas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of abiertas) { if (c.url.startsWith(self.location.origin) && 'focus' in c) { await c.navigate(url).catch(() => {}); return c.focus(); } }
    return self.clients.openWindow(url);
  })());
});
