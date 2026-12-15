
const CACHE_NAME = "ram-care-cache-v21";

const FILES_TO_CACHE = [
  "./",
  "./index.html",
  "./patient.html",
  "./ram-clinics-themes.css",
  "./ram-clinics-themes.js",
  "./wellness-pink.svg",
  "./staff-request.html",
  "./manager-signup.html",
  "./booking.html",
  "./icon.svg?v=ram-gold-r-20261214",
  "./icon-192.png?v=ram-gold-r-20261214",
  "./offline-queue-security.js",
  "./patient-data-model.js",
  "./patient-payment-browser.js",
  "./payment-attempt.js",
  "./patient-readiness-audit.js",
  "./backup-crypto.js",
  "./manifest.json",
  "./privacy.html",
  "./account-deletion.html"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(FILES_TO_CACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("ram-care-cache-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME)
            .then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;

        if (request.mode === "navigate") {
          const page = await caches.match("./index.html");
          if (page) return page;
        }

        return new Response("المحتوى غير متاح دون إنترنت.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      })
  );
});
