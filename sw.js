// Service worker do app: guarda o "esqueleto" do site para abrir rápido e instalar como app.
// O chat em si (Firebase) sempre usa a rede.
const CACHE = "chat-shell-v11-sidebar-tabs-files-mobile";
const SHELL = ["/", "/index.html", "/chat.html", "/register.html", "/profile.html", "/admin.html", "/style.css",
  "/js/firebase.js", "/js/ui.js", "/js/chat.js", "/js/extras.js", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/badge-96.png"];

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

// clique numa notificação: foca o app já aberto (e abre a conversa) ou abre uma janela nova
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if ("focus" in c) { c.postMessage({ type: "open-room", key: d.key }); return c.focus(); }
    }
    return self.clients.openWindow(d.url || "/chat.html");
  }));
});