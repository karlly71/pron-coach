// 앱 껍데기는 캐시 우선, 문장 데이터는 네트워크 우선 (오프라인이면 캐시)
const V = "pc-v1";
const SHELL = ["./", "index.html", "style.css", "app.js", "tips.js", "vendor/speech-sdk.min.js", "manifest.webmanifest", "icons/icon-192.png"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V && k !== "tts-v1").map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  if (u.pathname.endsWith("data.enc.json") || u.pathname.endsWith("app.js") || u.pathname.endsWith("tips.js") || u.pathname.endsWith("style.css") || u.pathname.endsWith("/") || u.pathname.endsWith("index.html")) {
    // 네트워크 우선: 업데이트가 바로 반영되게
    e.respondWith(fetch(e.request).then((r) => { const c = r.clone(); caches.open(V).then((ca) => ca.put(e.request, c)); return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true })));
    return;
  }
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
