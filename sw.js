const CACHE = "poker-clock-v28";
const ASSETS = ["./", "./index.html", "./styles.css?v=27", "./app.js?v=28", "./manifest.webmanifest", "./icon.svg", "./blind-voice.mp3?v=25", "./blind-voice.json?v=25"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith("poker-clock-") && key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const origin = new URL(event.request.url).origin;
  if (origin !== self.location.origin && origin !== "https://telegram.org") return;
  event.respondWith(fetch(event.request).then((response) => {
    if (response.ok || response.type === "opaque") {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, copy)).catch(() => {}));
    }
    return response;
  }).catch(async () => {
    const cached = await caches.match(event.request);
    if (cached) return cached;
    if (event.request.mode === "navigate") return caches.match("./index.html");
    return Response.error();
  }));
});
