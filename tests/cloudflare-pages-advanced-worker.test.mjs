import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../public/_worker.js";

const baseUrl = "https://ram-clinics-preview.pages.dev";
const homeHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const bookingHtml = await readFile(new URL("../public/booking.html", import.meta.url), "utf8");

function makeContext({ env = {}, failAssets = false } = {}) {
  const calls = [];
  const ASSETS = {
    async fetch(request) {
      calls.push({ url: request.url, method: request.method });
      if (failAssets) throw new Error("synthetic asset failure");
      const path = new URL(request.url).pathname;
      const body = path === "/" ? homeHtml
        : path === "/booking" || path === "/booking.html" ? bookingHtml : null;
      return body === null
        ? new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } })
        : new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    },
  };
  return { env: { ...env, ASSETS }, calls };
}

function request(path, method = "GET") {
  return new Request(new URL(path, baseUrl), { method });
}

test("internal Worker implementation module is not exposed as a static asset", async () => {
  const context = makeContext();
  const response = await worker.fetch(request("/ram-clinics-api.js"), context.env);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(
    context.calls.some(call => new URL(call.url).pathname === "/ram-clinics-api.js"),
    false,
    "the private Worker module path must not fall through to static assets",
  );
});

test("advanced Worker health route declares no clinic data access", async () => {
  const context = makeContext();
  const response = await worker.fetch(request("/api/prototype/health"), context.env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.service, "RAM CLINICS");
  assert.equal(body.mode, "prototype-only");
  assert.equal(body.productionReady, false);
  assert.equal(body.clinicDataAccess, "disabled");
  assert.equal(body.firebaseAdminConfigured, false);
  assert.equal(context.calls.length, 0);
});

test("synthetic appointments returns only fictional fixtures", async () => {
  const context = makeContext();
  const response = await worker.fetch(request("/api/prototype/synthetic-appointments"), context.env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.dataSource, "synthetic-only");
  assert.equal(body.productionReady, false);
  assert.equal(body.appointments.length, 2);
  assert.ok(body.appointments.every((item) => item.status === "synthetic"));
  assert.ok(body.appointments.every((item) => item.appointmentId.startsWith("SYNTH-")));
});

test("build info returns only validated public Pages metadata", async () => {
  const context = makeContext({ env: {
    CF_PAGES_BRANCH: "feature/cloudflare-pages-functions-prototype-2026-12-14",
    CF_PAGES_COMMIT_SHA: "beeb9e8757bc15c7ed4a5b5ede92d2260d7aabf6".padEnd(40, "0"),
    CF_PAGES_URL: "https://a4116a5b.ram-clinics-ui.pages.dev",
    PRIVATE_TOKEN: "never-serialize-this",
  } });
  const response = await worker.fetch(request("/api/prototype/build-info"), context.env);
  const raw = await response.text();
  const body = JSON.parse(raw);
  assert.equal(response.status, 200);
  assert.equal(body.deployment.branch, "feature/cloudflare-pages-functions-prototype-2026-12-14");
  assert.equal(body.deployment.commitSha, "beeb9e8757bc15c7ed4a5b5ede92d2260d7aabf6".padEnd(40, "0"));
  assert.equal(body.deployment.pagesUrl, "https://a4116a5b.ram-clinics-ui.pages.dev");
  assert.equal(raw.includes("never-serialize-this"), false);
  assert.deepEqual(Object.keys(body.deployment).sort(), ["branch", "commitSha", "pagesUrl"]);
});

test("build info rejects malformed or untrusted metadata", async () => {
  const context = makeContext({ env: {
    CF_PAGES_BRANCH: "bad branch",
    CF_PAGES_COMMIT_SHA: "not-a-sha",
    CF_PAGES_URL: "https://pages.dev.attacker.example/path?secret=yes",
  } });
  const response = await worker.fetch(request("/api/prototype/build-info"), context.env);
  assert.deepEqual((await response.json()).deployment, { branch: null, commitSha: null, pagesUrl: null });
});

test("all prototype routes reject non-GET methods", async () => {
  for (const path of [
    "/api/prototype/health",
    "/api/prototype/synthetic-appointments",
    "/api/prototype/build-info",
    "/api/prototype/static-check",
  ]) {
    const response = await worker.fetch(request(path, "POST"), makeContext().env);
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET");
    assert.equal((await response.json()).error, "method_not_allowed");
  }
});

test("unknown prototype API paths never fall through to static assets", async () => {
  const context = makeContext();
  const response = await worker.fetch(request("/api/prototype/unknown"), context.env);
  assert.equal(response.status, 404);
  assert.equal(context.calls.length, 0);
});

test("ordinary pages and assets are forwarded unchanged", async () => {
  const context = makeContext();
  const original = request("/patient.html");
  const response = await worker.fetch(original, context.env);
  assert.equal(response.status, 404);
  assert.deepEqual(context.calls.map((call) => call.url), [original.url]);
});

test("static-check inspects reviewed HTML and returns booleans, not source content", async () => {
  const context = makeContext();
  const response = await worker.fetch(request("/api/prototype/static-check"), context.env);
  const raw = await response.text();
  const body = JSON.parse(raw);
  assert.equal(response.status, 200);
  assert.equal(body.mode, "prototype-only");
  assert.equal(body.productionReady, false);
  assert.equal(body.clinicDataAccess, "disabled");
  assert.deepEqual(context.calls.map((call) => new URL(call.url).pathname), ["/", "/booking.html", "/booking"]);
  assert.equal(body.verified, true, JSON.stringify(body.checks));
  assert.equal(raw.includes("function setDashboardLocked"), false);
  assert.ok(Object.values(body.checks).every(Boolean));
});

test("missing asset binding and failed asset requests fail closed", async () => {
  const noBinding = await worker.fetch(request("/api/prototype/static-check"), {});
  assert.equal(noBinding.status, 503);
  assert.equal((await noBinding.json()).error, "assets_binding_unavailable");
  const context = makeContext({ failAssets: true });
  const failed = await worker.fetch(request("/api/prototype/static-check"), context.env);
  assert.equal(failed.status, 502);
  const body = await failed.json();
  assert.equal(body.verified, false);
  assert.equal(body.error, "asset_fetch_failed");
});
