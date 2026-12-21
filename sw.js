// Fa funzionare l'app anche senza rete. Gli aggiornamenti arrivano all'apertura successiva.
const CACHE = 'lettore-v6';
const FILES = ['./', 'index.html', 'config.js', 'css/app.css', 'js/app.js', 'js/db.js', 'js/epub.js', 'js/reader.js', 'js/sync.js', 'js/zip.js', 'js/curl.js', 'js/voce.js', 'js/docx.js', 'js/anchor.js',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const key = req.mode === 'navigate' ? 'index.html' : req;
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(key, { ignoreSearch: true });
    const fresh = fetch(req).then(r => { if (r.ok && req.mode !== 'navigate') c.put(req, r.clone()); else if (r.ok) c.put('index.html', r.clone()); return r; }).catch(() => hit);
    return hit || fresh;
  }));
});
