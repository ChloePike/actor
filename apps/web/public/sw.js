// Service worker: installable app, cached hashed assets, an offline shell for navigations, and Web Push.
// v3: v2 could hold index.html stored under a missing chunk's name and served a stale shell on slow networks
const ASSETS = "assets-v3";
const SHELL = "shell-v3";
const MAX_ASSETS = 150;
// Never cached: API, realtime, signed media, downloads, quarantine previews and link redirects
const BYPASS = /^\/(api|rt|play|dl|q|l)(\/|$)/;

// Keep the newest entries only; every deploy adds new hashed files and old ones are never asked for again
async function trim(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_ASSETS)).map((k) => cache.delete(k)));
}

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
  if (BYPASS.test(url.pathname)) return;
  if (req.mode === "navigate") {
    // Network first, the last shell seen only when offline: an older shell names chunks the current deploy no
    // longer serves, so it is never used while the network answers, however slowly
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.headers.get("content-type")?.includes("text/html") && url.pathname === "/") {
            const copy = res.clone();
            e.waitUntil(caches.open(SHELL).then((c) => c.put("/", copy)));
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
      // A chunk from an earlier deploy is gone and Static Assets answer with the SPA's index.html (200). Never store
      // it, and answer 404 so the import fails cleanly and vite:preloadError reloads onto the current shell
      if (res.headers.get("content-type")?.includes("text/html")) return new Response(null, { status: 404 });
      if (res.ok) e.waitUntil(c.put(req, res.clone()).then(() => trim(c)));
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
        icon: "/icon-192.png",
        badge: "/badge.png",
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
