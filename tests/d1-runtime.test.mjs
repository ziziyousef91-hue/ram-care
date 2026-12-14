import test from "node:test";
import assert from "node:assert/strict";
import { publicBookingConfig, handleD1ApiRequest } from "../public/_worker-modules/runtime.mjs";
import { verifyFirebaseIdToken } from "../public/_worker-modules/firebase-id-token.mjs";

const ORIGIN = "https://ram-clinics-ui.pages.dev";

test("public booking config is disabled by default and does not expose secrets", async () => {
  const response = await publicBookingConfig(new Request(ORIGIN + "/api/booking-config"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    enabled: false,
    message: "الحجز غير متاح مؤقتًا. لم يتم إرسال أي طلب.",
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("public booking API fails closed if feature gates and a real schema are absent", async () => {
  const request = new Request(ORIGIN + "/api/bookings", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ patientName: "Synthetic patient" }),
  });
  const response = await handleD1ApiRequest(request, {});
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
});

test("staff booking API fails closed when D1 schema and staff resolver are absent", async () => {
  const request = new Request(ORIGIN + "/api/staff/bookings", {
    headers: { authorization: "Bearer synthetic-invalid-token" },
  });
  const response = await handleD1ApiRequest(request, {});
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
});

test("manager bootstrap is inert unless explicitly enabled with configured prerequisites", async () => {
  const request = new Request(ORIGIN + "/api/manager/bootstrap", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ bootstrapToken: "synthetic-only" }),
  });
  const response = await handleD1ApiRequest(request, { RAM_CLINICS_PUBLIC_ORIGIN: ORIGIN });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
});

test("Firebase verifier rejects malformed or oversized tokens without contacting identity services", async () => {
  for (const token of [
    "",
    "not-a-jwt",
    "e30.e30.signature",
    "a.b.c".repeat(3000),
    null,
    17,
  ]) {
    assert.equal(await verifyFirebaseIdToken(token), null);
  }
});

test("public D1 API does not accept unexpected paths", async () => {
  const request = new Request(ORIGIN + "/api/private/unrelated", { method: "GET" });
  const response = await handleD1ApiRequest(request, {});
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "not_found" });
});
