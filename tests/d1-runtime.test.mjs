import test from "node:test";
import assert from "node:assert/strict";
import { publicBookingConfig, handleD1ApiRequest, resolveActiveRole } from "../public/_worker-modules/runtime.mjs";
import { verifyFirebaseIdToken } from "../public/_worker-modules/firebase-id-token.mjs";
import { createBookingApi } from "../public/_worker-modules/route-handler.mjs";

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

test("disabled feature gates return before touching D1 metadata", async () => {
  let calls = 0;
  const DB = {
    prepare() {
      calls += 1;
      throw new Error("D1 must not be accessed while feature flags are off");
    },
  };
  const request = new Request(ORIGIN + "/api/bookings", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: "{}",
  });
  const response = await handleD1ApiRequest(request, {
    DB,
    RAM_CLINICS_PUBLIC_ORIGIN: ORIGIN,
  });
  assert.equal(response.status, 503);
  assert.equal(calls, 0);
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

function schemaReadyFakeDb() {
  return {
    prepare() {
      return {
        bind(...names) {
          return {
            async all() { return { results: names.map((name) => ({ name })) }; },
          };
        },
      };
    },
  };
}

test("public booking remains disabled when a configured HMAC secret is too short", async () => {
  const response = await publicBookingConfig(new Request(ORIGIN + "/api/booking-config"), {
    DB: schemaReadyFakeDb(),
    RAM_CLINICS_PUBLIC_ORIGIN: ORIGIN,
    RAM_CLINICS_PUBLIC_BOOKING_ENABLED: "true",
    RAM_CLINICS_RECEPTION_D1_READY: "true",
    RAM_CLINICS_TURNSTILE_SITE_KEY: "synthetic-site-key",
    RAM_CLINICS_TURNSTILE_SECRET_KEY: "synthetic-secret",
    RAM_CLINICS_RATE_LIMIT_HASH_SECRET: "too-short",
  });
  const body = await response.json();
  assert.equal(body.enabled, false);
  assert.equal(body.siteKey, undefined);
});

test("public D1 API does not accept unexpected paths", async () => {
  const request = new Request(ORIGIN + "/api/private/unrelated", { method: "GET" });
  const response = await handleD1ApiRequest(request, {});
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "not_found" });
});


test("patient booking endpoint requires the verified linked profile and returns scheduling fields only", async () => {
  const requestedPatientIds = [];
  const api = createBookingApi({
    patientBookingsEnabled: true,
    expectedOrigin: ORIGIN,
    verifyFirebaseIdToken: async token => token === "verified-patient-token" ? ({ sub: "patient-uid" }) : null,
    resolveActivePatient: async uid => uid === "patient-uid"
      ? ({ role: "patient", active: true, patientId: "linked-patient-doc" })
      : null,
    db: {
      async listPatientBookings(patientId) {
        requestedPatientIds.push(patientId);
        return [{
          id: "private-request-id",
          branch: "الفرع الرئيسي",
          visitType: "كشف جديد",
          preferredDate: "2030-01-15",
          preferredTime: "17:00",
          status: "confirmed",
          createdAt: "2030-01-01T00:00:00.000Z",
          patientName: "Must not leak",
          phone: "01000000000",
          internalAudit: "Must not leak"
        }];
      }
    }
  });
  const noToken = await api(new Request(ORIGIN + "/api/patient/bookings"));
  assert.equal(noToken.status, 401);

  const response = await api(new Request(ORIGIN + "/api/patient/bookings", {
    headers: { authorization: "Bearer verified-patient-token" }
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(requestedPatientIds, ["linked-patient-doc"]);
  assert.deepEqual(await response.json(), { bookings: [{
    branch: "الفرع الرئيسي",
    visitType: "كشف جديد",
    date: "2030-01-15",
    time: "17:00",
    status: "confirmed",
    createdAt: "2030-01-01T00:00:00.000Z"
  }] });

  const wrongRoleApi = createBookingApi({
    patientBookingsEnabled: true,
    expectedOrigin: ORIGIN,
    verifyFirebaseIdToken: async () => ({ sub: "not-a-patient" }),
    resolveActivePatient: async () => null,
    db: { async listPatientBookings() { throw new Error("must not query another profile"); } }
  });
  const denied = await wrongRoleApi(new Request(ORIGIN + "/api/patient/bookings", {
    headers: { authorization: "Bearer verified-token" }
  }));
  assert.equal(denied.status, 403);
});

test("Firestore role fallback accepts only the caller's active reception profile", async () => {
  const originalFetch = globalThis.fetch;
  const env = { DB: { prepare() { return { async first() { return null; }, bind() { return { async first() { return null; } }; } }; } } };
  try {
    globalThis.fetch = async (url, init) => {
      assert.ok(String(url).includes("documents/ram_care_users/synthetic-reception"));
      assert.equal(init.headers.authorization, "Bearer verified-synthetic-token");
      return new Response(JSON.stringify({ fields: {
        role: { stringValue: "reception" }, active: { booleanValue: true }
      }}), { status: 200, headers: { "content-type": "application/json" } });
    };
    assert.deepEqual(await resolveActiveRole(env, "synthetic-reception", "verified-synthetic-token"), {
      role: "reception", active: true
    });

    globalThis.fetch = async () => new Response(JSON.stringify({ fields: {
      role: { stringValue: "doctor" }, active: { booleanValue: true }
    }}), { status: 200, headers: { "content-type": "application/json" } });
    assert.equal(await resolveActiveRole(env, "synthetic-doctor", "verified-synthetic-token"), null);

    globalThis.fetch = async () => new Response(JSON.stringify({ fields: {
      role: { stringValue: "reception" }, active: { booleanValue: false }
    }}), { status: 200, headers: { "content-type": "application/json" } });
    assert.equal(await resolveActiveRole(env, "synthetic-inactive", "verified-synthetic-token"), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("staff booking API handles arrival and patient linking with server-projected fields", async () => {
  const calls = [];
  const api = createBookingApi({
    expectedOrigin: ORIGIN,
    resolveActiveRole: async (uid) => ({ role: "reception", active: uid === "staff-uid" }),
    verifyFirebaseIdToken: async (token) => token === "verified-token" ? ({ sub: "staff-uid" }) : null,
    db: {
      async listBookings() {
        return [{ id: "booking-1", patientName: "Synthetic patient", phone: "01000000000",
          branch: "الفرع الرئيسي", visitType: "كشف جديد", preferredDate: "2030-01-15",
          preferredTime: "17:00", status: "pending", createdAt: "2030-01-01T00:00:00.000Z",
          arrived: false, patientId: "patient-1", internalAudit: "must-not-leak" }];
      },
      async updateStatusWithAudit(args) { calls.push(["status", args]); return { kind: "updated" }; },
      async updateArrivalWithAudit(args) { calls.push(["arrival", args]); return { kind: "updated" }; },
      async updatePatientLinkWithAudit(args) { calls.push(["patient-link", args]); return { kind: "updated" }; }
    }
  });
  const get = await api(new Request(ORIGIN + "/api/staff/bookings", {
    headers: { authorization: "Bearer verified-token" }
  }));
  assert.equal(get.status, 200);
  const listed = await get.json();
  assert.equal(listed.bookings[0].arrived, false);
  assert.equal(listed.bookings[0].patientId, "patient-1");
  assert.equal("internalAudit" in listed.bookings[0], false);

  for (const body of [{ arrived: true }, { patientId: "patient-2" }, { patientId: null }, { status: "confirmed" }]) {
    const response = await api(new Request(ORIGIN + "/api/staff/bookings/booking-1/status", {
      method: "PATCH",
      headers: { authorization: "Bearer verified-token", "content-type": "application/json" },
      body: JSON.stringify(body)
    }));
    assert.equal(response.status, 200);
  }
  assert.deepEqual(calls.map(item => item[0]), ["arrival", "patient-link", "patient-link", "status"]);
  assert.equal(calls[0][1].changedBySubject, "staff-uid");
  assert.equal(calls[1][1].patientId, "patient-2");
  assert.equal(calls[2][1].patientId, null);

  const invalid = await api(new Request(ORIGIN + "/api/staff/bookings/booking-1/status", {
    method: "PATCH",
    headers: { authorization: "Bearer verified-token", "content-type": "application/json" },
    body: JSON.stringify({ arrived: "yes" })
  }));
  assert.equal(invalid.status, 400);
});
