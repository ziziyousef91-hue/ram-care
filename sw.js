// This repository-root worker retires the legacy root app.
// The reviewed Pages app and its current cache live under /public/.
const RETIRED_ROOT_CACHE_NAMES = /^ram-care-cache-v(?:[1-6])$/;

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    await Promise.all(
      cacheNames
        .filter((name) => RETIRED_ROOT_CACHE_NAMES.test(name))
        .map((name) => caches.delete(name))
    );
    await self.registration.unregister();
  })());
});
