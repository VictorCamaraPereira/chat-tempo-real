/* Service worker do Recado da Lanchonete (PWA instalável).
   Casca do app em cache pra abrir rápido/instalado; conversa, conta e
   WebSocket SEMPRE da rede — nada de mensagem velha fingindo ser nova. */
const CACHE = "lanchonete-v4";
const CASCA = ["/", "/index.html", "/style.css?v=4", "/app.js?v=4",
  "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CASCA)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.pathname.startsWith("/api/") || url.pathname === "/ws")
    return; // rede direto
  // rede primeiro (front novo aparece na hora), cache é o plano B offline
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        const copia = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copia));
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })
        .then((r) => r || caches.match("/index.html"))),
  );
});
