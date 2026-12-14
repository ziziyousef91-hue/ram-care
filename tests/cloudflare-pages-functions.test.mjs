import test from "node:test";
import assert from "node:assert/strict";
import { onRequest as health } from "../functions/api/prototype/health.js";
import { onRequest as appointments } from "../functions/api/prototype/synthetic-appointments.js";

function context(method = "GET", path = "/api/prototype/health") {
  return { request: new Request(`https://ram-clinics.example${path}`, { method }) };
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
