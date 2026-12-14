import test from "node:test";
import assert from "node:assert/strict";
import { onRequest as health } from "../functions/api/prototype/health.js";
import { onRequest as appointments } from "../functions/api/prototype/synthetic-appointments.js";
import { onRequest as buildInfo } from "../functions/api/prototype/build-info.js";

function context(method = "GET", path = "/api/prototype/health", env = {}) {
  return { request: new Request(`https://ram-clinics.example${path}`, { method }), env };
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
