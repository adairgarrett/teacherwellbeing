const CACHE_NAME = 'facultywell-cache-v16';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './firebase-config.js',
  './fw-platform.js',
  './fw-firebase.js',
  './fw-wellness.js',
  './fw-planner.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './AA Headshot.jpg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS_TO_CACHE))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.ok && event.request.url.startsWith(self.location.origin)) {
          const clone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return networkResponse;
      })
      .catch(() =>
        caches.match(event.request).then((cached) => {
          if (cached) return cached;
          if (event.request.mode === 'navigate') return caches.match('./index.html');
        })
      )
  );
});

// Web Push Notification handler (for FCM / background alerts when tab or phone is closed)
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { notification: { title: 'FacultyWell Alert', body: event.data ? event.data.text() : 'New campus alert' } };
  }

  const notif = data.notification || {};
  const meta = data.data || {};
  const level = meta.alertLevel || 'standard';
  const title = notif.title || (level === 'lockdown' ? 'LOCKDOWN ALERT' : 'FacultyWell Notification');
  const body = notif.body || 'Open FacultyWell to view the active request.';

  const vibratePattern =
    level === 'lockdown'
      ? [500, 200, 500, 200, 500, 200, 700]
      : level === 'urgent'
        ? [300, 150, 300, 150, 300]
        : [150, 80, 150];

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: './icon-192.png',
      badge: './icon-192.png',
      vibrate: vibratePattern,
      tag: meta.reqId ? `req-${meta.reqId}` : `fw-${level}`,
      renotify: true,
      requireInteraction: level === 'lockdown' || level === 'urgent',
      data: { url: meta.url || './', level, reqId: meta.reqId || '' }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || './';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({ type: 'OPEN_ALERT', data: event.notification.data || {} });
          return;
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});
