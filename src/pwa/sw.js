// SPDX-License-Identifier: GPL-3.0-only
// Offline cache for the app shell. The cache name changes with every build, so a new
// build downloads alongside the old one and waits until the user taps Reload (reloading
// drops the Bluetooth link, so the app never does it on its own).

const CACHE = 'mesh-messenger-%BUILD_ID%';
const ASSETS = %ASSETS%;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k.startsWith('mesh-messenger-') && k !== CACHE).map((k) => caches.delete(k)),
    )),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(caches.match(request, { ignoreSearch: true }).then((hit) => hit || fetch(request)));
});
