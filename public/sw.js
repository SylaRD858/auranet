// AuraNet: recibe las notificaciones (tickets nuevos, asignaciones) aunque la página esté cerrada.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { titulo: 'AuraNet', texto: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.titulo || 'AuraNet', {
    body: d.texto || '',
    icon: '/static/icono-192.png',
    badge: '/static/insignia.png',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    requireInteraction: !!d.urgente,
    vibrate: d.urgente ? [200, 100, 200, 100, 400] : [150, 80, 150],
    data: { url: d.url || '/tickets' },
  }));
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
