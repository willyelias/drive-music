const CACHE_NAME = 'drive-music-shell-v4';
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './favicon.ico',
  './css/styles.css',
  './js/config.js',
  './js/store.js',
  './js/metadata.js',
  './js/drive-api.js',
  './js/audio-engine.js',
  './js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Nunca cacheia APIs externas, OAuth nem fluxos privados de áudio do aparelho/WhatsApp
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/__local_audio__/') || url.pathname.startsWith('/__device_audio__/')) {
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        const contentType = response?.headers?.get('content-type') || '';
        const isAudio = contentType.startsWith('audio/');
        if (response && response.ok && response.type === 'basic' && !isAudio) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
