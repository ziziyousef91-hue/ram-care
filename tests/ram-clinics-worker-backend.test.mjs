import test from "node:test";
import assert from "node:assert/strict";
import worker from "../public/_worker.js";

const ORIGIN = "https://ram-clinics-ui.pages.dev";

function request(path, { method = "GET", origin = ORIGIN, body, headers = {} } = {}) {
  return new Request(new URL(path, ORIGIN), {
    method,
    headers: {
      ...(origin === null ? {} : { origin }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("Worker health exposes only safe metadata and stays disabled without explicit settings", async () => {
  const response = await worker.fetch(request("/api/ram-clinics/health"), {});
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.service, "RAM CLINICS");
  assert.equal(body.mode, "worker-backend");
  assert.equal(body.projectId, "ram-clinics-f55dd");
  assert.equal(body.ready, false);
  assert.equal(JSON.stringify(body).includes("private_key"), false);
  assert.equal(JSON.stringify(body).includes("service_account"), false);
});

test("Worker backend rejects other origins before reading backend settings", async () => {
  const response = await worker.fetch(
    request("/api/ram-clinics/callable/listMyPatientBookings", {
      method: "POST",
      origin: "https://attacker.example",
      body: { data: {} },
    }),
    { RAM_CLINICS_SERVICE_ACCOUNT_JSON: '{"private_key":"DO_NOT_EXPOSE"}' },
  );
  const raw = await response.text();

  assert.equal(response.status, 403);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(raw.includes("DO_NOT_EXPOSE"), false);
  assert.equal(raw.includes("private_key"), false);
});

test("Worker privileged endpoints fail closed while the backend enable flag is unset", async () => {
  for (const path of [
    "/api/ram-clinics/callable/listMyPatientBookings",
    "/api/ram-clinics/callable/initializeManagerRegistry",
    "/api/ram-clinics/initialize-first-owner",
  ]) {
    const response = await worker.fetch(
      request(path, { method: "POST", body: { data: {} } }),
      {},
    );
    const body = await response.json();

    assert.equal(response.status, 503, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(body.error?.code, "unavailable");
    assert.equal(JSON.stringify(body).includes("service_account"), false);
  }
});

test("Worker health does not turn on the backend based on secrets alone", async () => {
  const response = await worker.fetch(
    request("/api/ram-clinics/health"),
    { RAM_CLINICS_SERVICE_ACCOUNT_JSON: '{"type":"service_account"}' },
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ready, false);
  assert.equal(JSON.stringify(body).includes('"private_key"'), false);
});

test("Worker rejects unknown backend routes and unsupported methods", async () => {
  const unknown = await worker.fetch(
    request("/api/ram-clinics/not-a-route", { method: "POST", body: {} }),
    { RAM_CLINICS_WORKER_BACKEND_ENABLED: "true" },
  );
  assert.equal(unknown.status, 404);

  const method = await worker.fetch(
    request("/api/ram-clinics/callable/listMyPatientBookings", { method: "GET" }),
    { RAM_CLINICS_WORKER_BACKEND_ENABLED: "true" },
  );
  assert.equal(method.status, 405);
});

test("Worker protected route accepts preflight only from the approved origin", async () => {
  const response = await worker.fetch(
    request("/api/ram-clinics/callable/listMyPatientBookings", { method: "OPTIONS" }),
    {},
  );
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), ORIGIN);
  assert.match(response.headers.get("access-control-allow-headers"), /Authorization/i);
});
