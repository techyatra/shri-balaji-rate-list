// Minimal service worker — present only so Chrome on Android treats voice.html
// as an installable app (standalone, own icon) when added to the Home screen.
// It intentionally does no caching; everything is always fetched fresh from
// the network, same as before.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  e.respondWith(fetch(e.request));
});
