// Service worker MALM.
// При каждом изменении файлов приложения увеличивай CACHE_VERSION,
// чтобы на телефонах подтянулась новая версия.
const CACHE_VERSION = 'malm-v0.9.7';
const LIB_CACHE = 'malm-libs-v1';   // библиотеки с esm.sh (supabase-js, графики) — для работы без сети

const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/style.css',
  './js/app.js',
  './js/config.js',
  './js/db.js',
  './js/install.js',
  './js/offline.js',
  './js/icons.js',
  './js/targets.js',
  './js/siri.js',
  './js/search.js',
  './js/trash.js',
  './js/open-room.js',
  './js/open.js',
  './open.html',
  './js/push.js',
  './js/rates.js',
  './js/schedule.js',
  './js/modules/reminders.js',
  './js/currency-widget.js',
  './js/ui.js',
  './js/auth.js',
  './js/data/ukraine-map.js',
  './js/data/raion-ru.js',
  './js/i18n-ua.js',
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
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION && k !== LIB_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Стратегия: сначала сеть (свежая версия), при отсутствии сети — кэш.
// Запросы к другим доменам (например, Supabase) не трогаем.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Библиотеки с esm.sh: версии зафиксированы, поэтому «сначала кэш»
  if (url.hostname === 'esm.sh') {
    event.respondWith(caches.open(LIB_CACHE).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    }));
    return;
  }
  if (url.origin !== self.location.origin) return;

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

// ---------- Push-уведомления (отправляет серверная функция malm-tick) ----------
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: 'MALM', body: event.data?.text() }; }
  event.waitUntil(self.registration.showNotification(data.title || 'MALM', {
    body: data.body || '',
    tag: data.tag,
    renotify: Boolean(data.tag),
    icon: './icons/icon-192-v2.png',
    badge: './icons/icon-192-v2.png',
    data: { url: data.url || './' },
  }));
});

// Нажатие на уведомление — открыть приложение на нужной вкладке
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || './', self.registration.scope).href;
  event.waitUntil((async () => {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.startsWith(self.registration.scope)) { await c.focus(); return c.navigate(url); }
    }
    return clients.openWindow(url);
  })());
});
