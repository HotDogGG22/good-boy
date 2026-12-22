// Offline support. Bump VERSION on every release so phones pick up new code.
const VERSION = 'gb-1.2.0';
const SHELL = [
  './',
  './index.html',
  './css/app.css',
  './js/app.js',
  './js/srs.js',
  './js/session.js',
  './js/stats.js',
  './js/store.js',
  './js/cloud.js',
  './js/config.js',
  './js/sync.js',
  './js/social.js',
  './manifest.webmanifest',
  './icons/logo.svg',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/favicon-96.png',
  './words.json',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION)
      .then(cache => cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function store(request, response) {
  if (response.ok) {
    const copy = response.clone();
    caches.open(VERSION).then(cache => cache.put(request, copy));
  }
  return response;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  // Word list: network first so new words arrive quietly, cache when offline.
  if (url.pathname.endsWith('/words.json')) {
    event.respondWith(
      fetch(request).then(r => store(request, r)).catch(() => caches.match(request, { ignoreSearch: true })),
    );
    return;
  }

  // App shell: serve from cache, refresh in the background.
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then(hit => {
      const network = fetch(request).then(r => store(request, r)).catch(() => hit);
      return hit || network;
    }),
  );
});
