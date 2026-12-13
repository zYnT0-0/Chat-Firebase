// Service worker do app: guarda o "esqueleto" do site para abrir rápido e instalar como app.
// O chat em si (Firebase) sempre usa a rede.
const CACHE = "chat-shell-v1";
const SHELL = ["/", "/index.html", "/chat.html", "/register.html", "/profile.html", "/admin.html", "/style.css",
  "/js/firebase.js", "/js/ui.js", "/js/chat.js", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// rede primeiro (sempre a versão mais nova); se estiver sem internet, usa o que está guardado
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((r) => r || caches.match("/chat.html")))
  );
});
