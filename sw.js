// ═══════════════════════════════════════════════════════════════════
// SERVICE WORKER — SMC Trader Pro
// Met en cache l'appli pour fonctionnement hors ligne.
// Réseau d'abord : une version publiée reste ainsi visible immédiatement,
// le cache ne sert que hors connexion.
// ═══════════════════════════════════════════════════════════════════
const CACHE_NAME = 'smc-trader-v22';
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME)
            .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const sameOrigin = event.request.url.startsWith(self.location.origin);
  if (!sameOrigin) return;
  event.respondWith(
    fetch(event.request).then((response) => {
      if (response.ok) {
        const clone = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
      }
      return response;
    }).catch(() =>
      caches.match(event.request).then((cached) => cached || caches.match('./index.html'))
    )
  );
});

self.addEventListener('push', (event) => {
  let d = { title: 'SMC Trader', body: 'Notification' };
  try { if (event.data) d = event.data.json(); } catch (_) { }
  event.waitUntil(self.registration.showNotification(d.title, { body: d.body, vibrate: [200, 100, 200] }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: 'window' }).then((l) => l.length ? l[0].focus() : clients.openWindow('./')));
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
