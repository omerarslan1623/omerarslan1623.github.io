// Sanal Deney Masası: çevrimdışı çalışma
// Uygulamanın dosyaları ilk açılışta telefona kaydedilir, sonra internet olmadan da açılır.
// Her açılışta önce kayıtlı sürüm gösterilir, arka planda yenisi indirilir; güncelleme bir sonraki açılışta görünür.
const CACHE = 'sdm-20270101d';
const FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './lib/i18n.js',
  './lib/lang/en.js',
  './lib/font/font.css',
  './lib/font/archivo-latin.woff2',
  './lib/font/archivo-latin-ext.woff2',
  './lib/font/share-tech-mono-latin.woff2',
  './lib/view3d.js',
  './lib/wirephys.js',
  './lib/qrcode.js',
  './lib/bool.js',
  './lib/three.module.min.js',
  './lib/OrbitControls.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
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
  // başka adreslerden gelen dosyalar: kayıtlısı varsa o, yoksa internetten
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
