// Keeps the app's own files available offline. Never touches Spotify requests.
const CACHE = "shelf-6";
const SHELL = ["./", "style.css?v=6", "app.js?v=6", "config.js?v=6", "manifest.webmanifest", "icon-192.png", "icon-180.png"];
const urls = SHELL.map(p => new URL(p, self.registration.scope).href);

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith("shelf-") && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || !urls.includes(e.request.url)) return;
  // no-cache: ask whether there is a newer copy, instead of keeping an old one for ten minutes
  e.respondWith(fetch(e.request.url, { cache: "no-cache" }).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return r;
  }).catch(() => caches.match(e.request)));
});
