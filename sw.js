/* Service worker ONEX (hanya untuk index.html; owner.html tidak disentuh).
   NAIKKAN VERSION setiap kali deploy. Perubahan byte pada berkas ini yang membuat
   browser mengenali pembaruan; tanpa menaikkan VERSION, penyetor tetap memakai berkas lama. */
const VERSION = '2026.12.06-17';
const CACHE = 'onex-' + VERSION;

const SHELL = [
  './',
  'manifest.webmanifest',
  'manifest-black.webmanifest',
  'css/app.css',
  'css/modern.css',
  'css/glass.css',
  'js/firebase-config.js',
  'js/checker-config.js',
  'js/store.js',
  'js/theme.js',
  'js/ui.js',
  'js/pwa.js',
  'js/user.js',
  'images/onex-icon.png',
  'images/onex-wordmark.png',
  'images/apple-touch-icon.png',
  'images/icons/icon-white-192.png',
  'images/icons/icon-black-192.png',
  'images/ewallet/dana.png',
  'images/ewallet/gopay.png',
  'images/ewallet/shopeepay.png',
  'images/ewallet/linkaja.png'
];

const scopePath = new URL(self.registration.scope).pathname;
const shellPaths = new Set(SHELL.map((u) => new URL(u, self.registration.scope).pathname));
const pagePaths = new Set([scopePath, scopePath + 'index.html', scopePath + 'index']);

self.addEventListener('install', (event) => {
  // Tanpa skipWaiting otomatis: versi baru menunggu sampai penyetor menekan "Perbarui sekarang".
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('onex-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
  if (data.type === 'GET_VERSION' && event.ports[0]) event.ports[0].postMessage(VERSION);
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Firebase, Google Fonts, dll. langsung ke jaringan

  if (req.mode === 'navigate') {
    if (pagePaths.has(url.pathname)) event.respondWith(caches.match('./').then((hit) => hit || fetch(req)));
    return; // owner.html dan halaman lain selalu dari jaringan
  }
  if (shellPaths.has(url.pathname)) {
    event.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)));
  }
});
