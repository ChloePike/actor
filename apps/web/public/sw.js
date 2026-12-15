// Service worker: installable app, cached hashed assets, an offline shell for navigations, and Web Push.
const ASSETS = "assets-v1";
const SHELL = "shell-v1";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.add("/")).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== ASSETS && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (req.mode === "navigate" && !url.pathname.startsWith("/api/")) {
    // Network first so a deploy is picked up at once; the last shell seen serves offline starts
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.headers.get("content-type")?.includes("text/html") && url.pathname === "/") {
            const copy = res.clone();
            void caches.open(SHELL).then((c) => c.put("/", copy));
          }
          return res;
        })
        .catch(async () => (await caches.match("/", { cacheName: SHELL })) ?? Response.error()),
    );
    return;
  }
  if (!url.pathname.startsWith("/assets/")) return;
  e.respondWith(
    caches.open(ASSETS).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    }),
  );
});

// Payload from the jobs worker: { title, body, url, tag }
self.addEventListener("push", (e) => {
  let data = {};
  try {
    data = e.data ? e.data.json() : {};
  } catch {
    return;
  }
  e.waitUntil(
    self.clients.matchAll({ type: "window" }).then((wins) => {
      // The open app already shows the notification live
      if (wins.some((w) => w.visibilityState === "visible")) return;
      return self.registration.showNotification(data.title || "", {
        body: data.body || "",
        tag: data.tag,
        icon: "/icon.svg",
        badge: "/icon.svg",
        data: { url: data.url || "/notifications" },
      });
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || "/", location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      const win = wins.find((w) => new URL(w.url).origin === location.origin);
      if (win) return win.navigate(target).then((w) => (w ?? win).focus());
      return self.clients.openWindow(target);
    }),
  );
});
