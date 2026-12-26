// Vyline service worker: offline app-shell cache + Web Push notifications.
declare const self: ServiceWorkerGlobalScope;

const STATIC_CACHE = "vyline-static-v1";

self.addEventListener("install", (event) => {
  // Cache the app shell up front: registration happens during the first
  // page load, so without this the first offline launch has nothing to
  // serve (the navigate handler only caches from the second load on).
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      await cache.add("/index.html").catch(() => undefined);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== STATIC_CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // API / auth traffic is never cached.
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/auth/") ||
    url.pathname.startsWith("/line/")
  ) {
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(request);
          const cache = await caches.open(STATIC_CACHE);
          void cache.put("/index.html", res.clone());
          return res;
        } catch {
          const cache = await caches.open(STATIC_CACHE);
          const cached = await cache.match("/index.html");
          return cached ?? Response.error();
        }
      })(),
    );
    return;
  }
  // Static assets: stale-while-revalidate.
  event.respondWith(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((res) => {
          if (res.ok) void cache.put(request, res.clone());
          return res;
        })
        .catch(() => null);
      return cached ?? (await network) ?? Response.error();
    })(),
  );
});

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      // When a Vyline window is focused and visible, the in-page
      // notification path already covers the event. A merely open but
      // backgrounded window must not suppress the push: on mobile the
      // page may be frozen and its Notification path may never run.
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (windows.some((w) => w.focused && w.visibilityState === "visible")) return;
      let data: { title?: unknown; body?: unknown; icon?: unknown; chatMid?: unknown } = {};
      try {
        data = event.data ? event.data.json() : {};
      } catch {
        data = {};
      }
      const title = typeof data.title === "string" && data.title ? data.title : "Vyline";
      const icon = typeof data.icon === "string" && data.icon ? data.icon : "/icon-192.png";
      await self.registration.showNotification(title, {
        body: typeof data.body === "string" ? data.body : "",
        icon,
        badge: "/icon-192.png",
        tag: typeof data.chatMid === "string" ? `vyline-chat-${data.chatMid}` : undefined,
        data: { chatMid: typeof data.chatMid === "string" ? data.chatMid : null },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if ("focus" in client) {
          await client.focus();
          return;
        }
      }
      await self.clients.openWindow("/");
    })(),
  );
});
