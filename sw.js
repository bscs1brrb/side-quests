// Caches the app shell so it opens fast and installs as an app. Map tiles and data always come live.
const CACHE = 'sq-v1';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'config.js', 'manifest.webmanifest',
  'maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css', 'supabase.js',
  'anton-latin-400-normal.woff2', 'rubik-latin-400-normal.woff2',
  'rubik-latin-500-normal.woff2', 'rubik-latin-700-normal.woff2', 'icon-192.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // Supabase, tiles, ntfy: network only
  // network first so updates show up, cache as offline fallback
  e.respondWith(fetch(e.request).then((r) => {
    const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request)));
});
