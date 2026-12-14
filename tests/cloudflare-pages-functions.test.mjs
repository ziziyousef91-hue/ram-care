import test from "node:test";
import assert from "node:assert/strict";
import { onRequest as health } from "../functions/api/prototype/health.js";
import { onRequest as appointments } from "../functions/api/prototype/synthetic-appointments.js";
import { onRequest as buildInfo } from "../functions/api/prototype/build-info.js";
import { onRequest as staticCheck } from "../functions/api/prototype/static-check.js";

function context(method = "GET", path = "/api/prototype/health", env = {}, next) {
  const value = { request: new Request(`https://ram-clinics.example${path}`, { method }), env };
  if (typeof next === "function") value.next = next;
  return value;
}

test("prototype health route is explicit that production and clinic data access are disabled", async () => {
  const response = await health(context());
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /application\/json/i);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.service, "RAM CLINICS");
  assert.equal(body.mode, "prototype-only");
  assert.equal(body.productionReady, false);
  assert.equal(body.clinicDataAccess, "disabled");
  assert.equal(body.firebaseAdminConfigured, false);
});

test("synthetic appointments route returns only clearly marked fictional fixtures", async () => {
  const response = await appointments(context("GET", "/api/prototype/synthetic-appointments"));
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.mode, "prototype-only");
  assert.equal(body.productionReady, false);
  assert.equal(body.dataSource, "synthetic-only");
  assert.equal(body.appointments.length, 2);
  assert.ok(body.appointments.every((item) => item.dataSource === "synthetic-only"));
  assert.ok(body.appointments.every((item) => item.status === "synthetic"));
  assert.ok(body.appointments.every((item) => item.appointmentId.startsWith("SYNTH-")));
});

test("prototype endpoints reject non-GET methods and advertise their allowed method", async () => {
  for (const handler of [health, appointments]) {
    const response = await handler(context("POST"));
    const body = await response.json();

    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET");
    assert.equal(body.error, "method_not_allowed");
    assert.equal(body.prototypeOnly, true);
  }
});

test("synthetic fixtures are deterministic and do not mutate between requests", async () => {
  const first = await (await appointments(context("GET", "/api/prototype/synthetic-appointments"))).json();
  const second = await (await appointments(context("GET", "/api/prototype/synthetic-appointments"))).json();

  assert.deepEqual(first, second);
});

test("build info returns sanitized Cloudflare deployment metadata without serializing environment variables", async () => {
  const secret = "not-to-be-exposed";
  const response = await buildInfo(context("GET", "/api/prototype/build-info", {
    CF_PAGES_BRANCH: "feature/cloudflare-pages-functions-prototype-2026-12-14",
    CF_PAGES_COMMIT_SHA: "BEeb9e8757bc15c7ed4a5b5ede92d2260d7aabf6".padEnd(40, "0"),
    CF_PAGES_URL: "https://a4116a5b.ram-clinics-ui.pages.dev",
    PRIVATE_TOKEN: secret,
  }));
  const raw = await response.text();
  const body = JSON.parse(raw);

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /application\/json/i);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.endpoint, "prototype-build-info");
  assert.equal(body.mode, "prototype-only");
  assert.equal(body.productionReady, false);
  assert.equal(body.clinicDataAccess, "disabled");
  assert.equal(body.deployment.branch, "feature/cloudflare-pages-functions-prototype-2026-12-14");
  assert.equal(body.deployment.commitSha, "beeb9e8757bc15c7ed4a5b5ede92d2260d7aabf6".padEnd(40, "0"));
  assert.equal(body.deployment.pagesUrl, "https://a4116a5b.ram-clinics-ui.pages.dev");
  assert.equal(raw.includes(secret), false);
  assert.deepEqual(Object.keys(body.deployment).sort(), ["branch", "commitSha", "pagesUrl"]);
});

test("build info omits malformed, unsafe, or absent build metadata", async () => {
  const response = await buildInfo(context("GET", "/api/prototype/build-info", {
    CF_PAGES_BRANCH: "bad branch with spaces",
    CF_PAGES_COMMIT_SHA: "not-a-commit",
    CF_PAGES_URL: "http://example.org/?secret=value",
    UNRELATED_SECRET: "never-serialize-me",
  }));
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body.deployment, { branch: null, commitSha: null, pagesUrl: null });
});

test("build info rejects non-GET requests", async () => {
  const response = await buildInfo(context("POST", "/api/prototype/build-info"));
  const body = await response.json();

  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET");
  assert.equal(body.error, "method_not_allowed");
  assert.equal(body.prototypeOnly, true);
});

test("static check inspects the actual Pages assets and returns only security booleans", async () => {
  const html = `<!doctype html><html><head><title>RAM CLINICS | إدارة العيادات</title></head><body>
    <button id="ramLoginSubmit" type="submit" disabled>تسجيل الدخول</button>
    <div id="ramAppShell" class="container" inert aria-hidden="true"></div>
    <div id="drawerBackdrop" class="drawer-backdrop" inert aria-hidden="true"></div>
    <aside id="sideDrawer" class="side-drawer" inert aria-hidden="true"></aside>
  </body></html>`;
  const bookingHtml = `<!doctype html><html><head><title>RAM CLINICS | حجز موعد</title><style>button:disabled { opacity:.62; cursor:not-allowed; background:#475569; }</style></head><body>
    <button id="bookingSubmit" type="submit" disabled>إرسال طلب الحجز</button>
    <script>
      const CONFIG_ENDPOINT = new URL("/api/booking-config", location.origin).toString();
      const ENDPOINT = new URL("/api/bookings", location.origin).toString();
      form.addEventListener("submit", function (event) { event.preventDefault(); }, true);
      if (!config || config.enabled !== true || !config.siteKey) { event.preventDefault(); return; }
      form.addEventListener("submit", async function (event) {
        event.preventDefault();
        const challengeToken = window.turnstile.getResponse(widgetId);
        const response = await fetch(ENDPOINT, { headers: { "x-turnstile-token": challengeToken } });
      });
    </script>
  </body></html>`;
  const requestedPaths = [];

  const response = await staticCheck(context(
    "GET",
    "/api/prototype/static-check",
    {},
    async (input) => {
      const requestedPath = new URL(input).pathname;
      requestedPaths.push(requestedPath);
      return new Response(["/booking.html", "/booking"].includes(requestedPath) ? bookingHtml : html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  ));
  const raw = await response.text();
  const body = JSON.parse(raw);

  assert.deepEqual(requestedPaths, ["/index.html", "/booking.html", "/booking"]);
  assert.equal(response.status, 200);
  assert.equal(body.endpoint, "prototype-static-check");
  assert.equal(body.mode, "prototype-only");
  assert.equal(body.productionReady, false);
  assert.equal(body.clinicDataAccess, "disabled");
  assert.equal(body.asset.status, 200);
  assert.equal(body.bookingAsset.status, 200);
  assert.equal(body.verified, true);
  assert.deepEqual(body.checks, {
    assetIsHtml: true,
    pageTitle: true,
    loginDisabledByDefault: true,
    dashboardLockedByDefault: true,
    drawerLockedByDefault: true,
    bookingAssetIsHtml: true,
    cleanBookingRouteIsHtml: true,
    cleanBookingRouteMatchesReviewedSafety: true,
    bookingDisabledByDefault: true,
    bookingDisabledStylePresent: true,
    bookingConfigEndpointPresent: true,
    bookingFailSafeSubmitInterceptorPresent: true,
    bookingGuardBeforeNetworkRequest: true,
    bookingTurnstileRequired: true,
  });
  assert.equal(raw.includes("تسجيل الدخول"), false,
    "the endpoint must not return raw HTML content");
  assert.equal(raw.includes("إرسال طلب الحجز"), false,
    "the endpoint must not return booking form content");
});

test("static check fails closed when the served booking markup does not have the expected submit lock", async () => {
  const html = `<!doctype html><html><head><title>RAM CLINICS | إدارة العيادات</title></head><body>
    <button id="ramLoginSubmit" type="submit" disabled>تسجيل الدخول</button>
    <div id="ramAppShell" class="container" inert aria-hidden="true"></div>
    <aside id="sideDrawer" class="side-drawer" inert aria-hidden="true"></aside>
  </body></html>`;
  const bookingHtml = `<!doctype html><html><head><title>RAM CLINICS | حجز موعد</title><style>button:disabled { opacity:.62; cursor:not-allowed; background:#475569; }</style></head><body>
    <button id="bookingSubmit" type="submit">إرسال طلب الحجز</button>
    <script>
      const CONFIG_ENDPOINT = new URL("/api/booking-config", location.origin).toString();
      const ENDPOINT = new URL("/api/bookings", location.origin).toString();
      form.addEventListener("submit", function (event) { event.preventDefault(); }, true);
      if (!config || config.enabled !== true || !config.siteKey) { event.preventDefault(); return; }
      form.addEventListener("submit", async function (event) {
        event.preventDefault();
        const challengeToken = window.turnstile.getResponse(widgetId);
        const response = await fetch(ENDPOINT, { headers: { "x-turnstile-token": challengeToken } });
      });
    </script>
  </body></html>`;

  const response = await staticCheck(context(
    "GET",
    "/api/prototype/static-check",
    {},
    async (input) => new Response(
      ["/booking.html", "/booking"].includes(new URL(input).pathname) ? bookingHtml : html,
      { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
    ),
  ));
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.checks.loginDisabledByDefault, true);
  assert.equal(body.checks.bookingDisabledByDefault, false);
  assert.equal(body.verified, false);
});

test("static check fails closed when the served booking page has no visibly disabled style", async () => {
  const html = `<!doctype html><html><head><title>RAM CLINICS | إدارة العيادات</title></head><body>
    <button id="ramLoginSubmit" type="submit" disabled>تسجيل الدخول</button>
    <div id="ramAppShell" class="container" inert aria-hidden="true"></div>
    <aside id="sideDrawer" class="side-drawer" inert aria-hidden="true"></aside>
  </body></html>`;
  const bookingHtml = `<!doctype html><html><head><title>RAM CLINICS | حجز موعد</title></head><body>
    <button id="bookingSubmit" type="submit" disabled>إرسال طلب الحجز</button>
    <script>
      const CONFIG_ENDPOINT = new URL("/api/booking-config", location.origin).toString();
      const ENDPOINT = new URL("/api/bookings", location.origin).toString();
      form.addEventListener("submit", function (event) { event.preventDefault(); }, true);
      if (!config || config.enabled !== true || !config.siteKey) { event.preventDefault(); return; }
      form.addEventListener("submit", async function (event) {
        event.preventDefault();
        const challengeToken = window.turnstile.getResponse(widgetId);
        const response = await fetch(ENDPOINT, { headers: { "x-turnstile-token": challengeToken } });
      });
    </script>
  </body></html>`;

  const response = await staticCheck(context(
    "GET",
    "/api/prototype/static-check",
    {},
    async (input) => new Response(
      ["/booking.html", "/booking"].includes(new URL(input).pathname) ? bookingHtml : html,
      { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
    ),
  ));
  const body = await response.json();

  assert.equal(body.checks.bookingDisabledByDefault, true);
  assert.equal(body.checks.bookingDisabledStylePresent, false);
  assert.equal(body.verified, false);
});
test("static check rejects non-GET requests", async () => {
  const response = await staticCheck(context("POST", "/api/prototype/static-check"));
  const body = await response.json();

  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET");
  assert.equal(body.error, "method_not_allowed");
  assert.equal(body.prototypeOnly, true);
});
