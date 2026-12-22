// KwanEdge PWA Service Worker — Versioned Cache Busting
const CACHE_NAME = 'kwanedge-pwa-v2.1.0';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './db.js',
  './analytics.js',
  './charts.js',
  './reviewer.js',
  './sync.js',
  './app.js',
  './sw-register.js',
  './manifest.webmanifest',
  './icons/icon48.png',
  './icons/icon128.png',
  './icons/icon192.png',
  './icons/icon512.png',
  './icons/icon512-maskable.png',
  './icons/logo.png',
  './fonts/NotoSansArabicUI-Regular.woff2',
  './fonts/NotoSansArabicUI-Medium.woff2',
  './fonts/NotoSansArabicUI-Bold.woff2'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Never cache Google Apps Script cloud sync calls
  if (url.hostname.includes('script.google.com') || url.hostname.includes('script.googleusercontent.com')) {
    return;
  }

  // Network-first for HTML so new versions appear fast when online; offline falls back to cache
  if (req.mode === 'navigate' || url.pathname.endsWith('.html')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Cache-first for static app shell, fonts, and icons
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      });
    })
  );
});
