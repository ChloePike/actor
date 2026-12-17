// Service worker: installable app, the app's own files from the device first, and Web Push.
// A navigation gets the kept shell (index.html) at once and the current one is fetched behind it for the next opening. The
// kept shell only changes once every file it needs is cached, so a half-finished deploy never reaches it.
const ASSETS = "assets-v3";
const SHELL = "shell-v4";
const MAX_ASSETS = 150;
// Not the app: API, sign-in provider, realtime, signed media, downloads, quarantine previews, link redirects and files
const BYPASS = /^\/(api|oauth|rt|play|dl|q|l)(\/|$)|^\/(?!assets\/).*\./;

// Keep the newest entries only; every deploy adds new hashed files and old ones are never asked for again
async function trim(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_ASSETS)).map((k) => cache.delete(k)));
}

const isPage = (res) => res.headers.get("content-type")?.includes("text/html");
class Missing extends Error {}
/** Static Assets answer for a file that is gone with the SPA's index.html (200) */
async function asset(url) {
  const c = await caches.open(ASSETS);
  const hit = await c.match(url);
  if (hit) return hit;
  const res = await fetch(url);
  if (res.status === 404 || isPage(res)) throw new Missing(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  await c.put(url, res.clone());
  return res;
}

// Built files are <name>-<8 character hash>.<js|css>
const FILE = /[\w.$-]+-[\w-]{8}\.(?:js|css)/g;
const nameOf = (file) => file.replace(/-[\w-]{8}(\.\w+)$/, "$1");

async function updateShell() {
  const res = await fetch("/", { cache: "no-cache" });
  if (!res.ok || !isPage(res)) return;
  const shells = await caches.open(SHELL);
  const html = await res.clone().text();
  const kept = await shells.match("/");
  if (kept && (await kept.text()) === html) return;
  const used = new Set((await (await caches.open(ASSETS)).keys()).map((r) => nameOf(new URL(r.url).pathname.split("/").pop())));
  const files = html.match(FILE) ?? [];
  await Promise.all(files.map((f) => asset(`/assets/${f}`)));
  // The screens used before, under their new names (the entry chunk names every lazy one)
  const code = await Promise.all(files.filter((f) => f.endsWith(".js")).map((f) => asset(`/assets/${f}`).then((r) => r.text())));
  const lazy = new Set(code.flatMap((c) => c.match(FILE) ?? []).filter((f) => used.has(nameOf(f))));
  await Promise.all([...lazy].map((f) => asset(`/assets/${f}`).catch(() => {})));
  await shells.put("/", res);
  await trim(await caches.open(ASSETS));
}

self.addEventListener("install", (e) => {
  e.waitUntil(updateShell().then(() => self.skipWaiting()));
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
    const update = updateShell().catch(() => {});
    e.waitUntil(update);
    e.respondWith(caches.match("/", { cacheName: SHELL }).then((hit) => hit ?? fetch(req)));
    return;
  }
  if (!url.pathname.startsWith("/assets/")) return;
  e.respondWith(
    asset(url.pathname).catch(async (err) => {
      if (!(err instanceof Missing)) return Response.error();
      // A chunk of an earlier deploy that is gone: forget that shell and answer 404, so the import fails cleanly and
      // the page reloads (vite:preloadError, or index.html for the entry) onto the current one
      await (await caches.open(SHELL)).delete("/");
      return new Response(null, { status: 404 });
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
