const CACHE = "poker-clock-v30";
const ASSETS = ["./", "./index.html", "./styles.css?v=27", "./app.js?v=30", "./manifest.webmanifest", "./icon.svg", "./blind-voice.mp3?v=25", "./blind-voice.json?v=25"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith("poker-clock-") && key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

async function fromCache(request) {
  const cached = await caches.match(request);
  return cached || (request.mode === "navigate" ? caches.match("./index.html") : undefined);
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const origin = new URL(event.request.url).origin;
  if (origin !== self.location.origin && origin !== "https://telegram.org") return;
  event.respondWith(fetch(event.request).then(async (response) => {
    if (response.status >= 500 || response.status === 429) return (await fromCache(event.request)) || response;
    if (response.ok || response.type === "opaque") {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, copy)).catch(() => {}));
    }
    return response;
  }).catch(async () => (await fromCache(event.request)) || Response.error()));
});
