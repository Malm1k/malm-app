// Service worker MALM.
// При каждом изменении файлов приложения увеличивай CACHE_VERSION,
// чтобы на телефонах подтянулась новая версия.
const CACHE_VERSION = 'malm-v0.5.1';

const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/style.css',
  './js/app.js',
  './js/config.js',
  './js/db.js',
  './js/install.js',
  './js/ui.js',
  './js/auth.js',
  './js/data/ukraine-map.js',
  './js/modules/war.js',
  './js/modules/malmdrop.js',
  './js/modules/crypto.js',
  './js/modules/index.js',
  './js/modules/home.js',
  './js/modules/settings.js',
  './icons/icon-192-v2.png',
  './icons/icon-512-v2.png',
  './icons/apple-touch-icon-v2.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_VERSION).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Стратегия: сначала сеть (свежая версия), при отсутствии сети — кэш.
// Запросы к другим доменам (например, Supabase) не трогаем.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  // cache: 'no-cache' — всегда сверяемся с сервером, а не с HTTP-кэшем браузера.
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html')))
  );
});
