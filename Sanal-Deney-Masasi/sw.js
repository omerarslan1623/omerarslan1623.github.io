// Sanal Deney Masası: çevrimdışı çalışma
// Uygulamanın dosyaları ilk açılışta telefona kaydedilir, sonra internet olmadan da açılır.
// Her açılışta önce kayıtlı sürüm gösterilir, arka planda yenisi indirilir; güncelleme bir sonraki açılışta görünür.
const CACHE = 'sdm-6e1fdf3b';
const FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './lib/view3d.js',
  './lib/wirephys.js',
  './lib/qrcode.js',
  './lib/bool.js',
  './lib/three.module.min.js',
  './lib/OrbitControls.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Google yazı tipleri: internet varsa kullanılır, yoksa sistem yazı tipine düşer
  if (url.origin !== self.location.origin) {
    e.respondWith(
      caches.open(CACHE).then((c) =>
        c.match(req).then((hit) => {
          const net = fetch(req).then((res) => { if (res.ok || res.type === 'opaque') c.put(req, res.clone()); return res; }).catch(() => hit);
          return hit || net;
        })
      )
    );
    return;
  }
  e.respondWith(
    caches.open(CACHE).then((c) =>
      c.match(req, { ignoreSearch: true }).then((hit) => {
        const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit || c.match('./index.html'));
        return hit || net;
      })
    )
  );
});
