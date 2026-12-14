import test from "node:test";
import assert from "node:assert/strict";
import { createBookingApi } from "../prototype/cloudflare-d1/route-handler.mjs";

const booking = {
  patientName: "Synthetic patient",
  phone: "01000000000",
  branch: "الفرع الرئيسي",
  visitType: "كشف جديد",
  preferredDate: "2030-01-15",
  preferredTime: "17:00",
  consent: true,
};
const post = (body = booking, extra = {}) => new Request("https://ram-clinics-ui.pages.dev/api/bookings", {
  method: "POST",
  headers: {
    origin: "https://ram-clinics-ui.pages.dev",
    "content-type": "application/json",
    "content-length": String(new TextEncoder().encode(JSON.stringify(body)).byteLength),
  },
  body: JSON.stringify(body),
  ...extra,
});
const staff = (path, method = "GET", body) => new Request(`https://ram-clinics-ui.pages.dev${path}`, {
  method,
  headers: {
    authorization: "Bearer synthetic-token",
    ...(body === undefined ? {} : { "content-type": "application/json" }),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

function deps(overrides = {}) {
  const calls = { creates: [], lists: 0, updates: [] };
  return {
    calls,
    options: {
      bookingEnabled: true,
      expectedOrigin: "https://ram-clinics-ui.pages.dev",
      consumeRateLimit: async () => true,
      verifyAbuseChallenge: async () => true,
      verifyFirebaseIdToken: async (token) => token === "synthetic-token" ? { sub: "synthetic-subject" } : null,
      resolveActiveRole: async () => ({ role: "reception", active: true }),
      db: {
        createBooking: async (record) => calls.creates.push(record),
        listBookings: async () => { calls.lists++; return [{ id: "synthetic-id", status: "pending", patientName: "Synthetic patient", phone: "01000000000", internalSecret: "must-not-leak", auditTrail: [{ changedBy: "private" }] }]; },
        updateStatusWithAudit: async (input) => { calls.updates.push(input); return { kind: "updated" }; },
      },
      ...overrides,
    },
  };
}

test("public booking is disabled by default and does not write", async () => {
  const { calls, options } = deps({ bookingEnabled: undefined });
  const response = await createBookingApi(options)(post());
  assert.equal(response.status, 503);
  assert.equal(calls.creates.length, 0);
});

test("public booking accepts valid synthetic request only after server controls pass", async () => {
  const { calls, options } = deps();
  const response = await createBookingApi(options)(post());
  assert.equal(response.status, 202);
  assert.equal(calls.creates.length, 1);
  assert.equal(calls.creates[0].status, "pending");
  assert.equal(calls.creates[0].consentAt, calls.creates[0].createdAt);
  assert.equal((await response.json()).accepted, true);
});

test("public booking fails closed when rate limiting or challenge verification fails", async () => {
  for (const overrides of [
    { consumeRateLimit: async () => false },
    { verifyAbuseChallenge: async () => false },
    { consumeRateLimit: async () => { throw new Error("offline"); } },
    { verifyAbuseChallenge: undefined },
  ]) {
    const { calls, options } = deps(overrides);
    const response = await createBookingApi(options)(post());
    assert.notEqual(response.status, 202);
    assert.equal(calls.creates.length, 0);
  }
});

test("staff list rejects missing token and inactive or wrong roles", async () => {
  const { options, calls } = deps();
  const api = createBookingApi(options);
  assert.equal((await api(new Request("https://ram-clinics-ui.pages.dev/api/staff/bookings"))).status, 401);
  options.resolveActiveRole = async () => ({ role: "doctor", active: true });
  assert.equal((await api(staff("/api/staff/bookings"))).status, 403);
  options.resolveActiveRole = async () => ({ role: "reception", active: false });
  assert.equal((await api(staff("/api/staff/bookings"))).status, 403);
  assert.equal(calls.lists, 0);
});

test("staff endpoints fail closed when token verification rejects or errors", async () => {
  const { options, calls } = deps();
  const api = createBookingApi(options);
  options.verifyFirebaseIdToken = async () => null;
  assert.equal((await api(staff("/api/staff/bookings"))).status, 401);
  assert.equal((await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", { status: "confirmed" }))).status, 401);
  assert.equal(calls.lists, 0);
  assert.equal(calls.updates.length, 0);

  options.verifyFirebaseIdToken = async () => { throw new Error("verification unavailable"); };
  assert.equal((await api(staff("/api/staff/bookings"))).status, 503);
  assert.equal((await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", { status: "confirmed" }))).status, 503);
  assert.equal(calls.lists, 0);
  assert.equal(calls.updates.length, 0);
});

test("staff endpoints deny missing or inactive role profiles", async () => {
  const { options, calls } = deps();
  const api = createBookingApi(options);
  options.resolveActiveRole = async () => null;
  assert.equal((await api(staff("/api/staff/bookings"))).status, 403);
  assert.equal((await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", { status: "confirmed" }))).status, 403);
  options.resolveActiveRole = async () => ({ role: "manager", active: false });
  assert.equal((await api(staff("/api/staff/bookings"))).status, 403);
  assert.equal(calls.lists, 0);
  assert.equal(calls.updates.length, 0);
});

test("staff list requires verified identity and returns only adapter-provided records", async () => {
  const { options, calls } = deps();
  const api = createBookingApi(options);
  const response = await api(staff("/api/staff/bookings"));
  assert.equal(response.status, 200);
  assert.equal(calls.lists, 1);
  assert.deepEqual((await response.json()).bookings, [{ id: "synthetic-id", patientName: "Synthetic patient", phone: "01000000000", status: "pending" }]);
});

test("status update ignores no client identity and delegates atomic audit to adapter", async () => {
  const { options, calls } = deps();
  const api = createBookingApi(options);
  const response = await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", {
    status: "confirmed",
    changedBySubject: "forged-subject",
  }));
  assert.equal(response.status, 400);
  assert.equal(calls.updates.length, 0);

  const valid = await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", { status: "confirmed" }));
  assert.equal(valid.status, 200);
  assert.deepEqual(calls.updates, [{
    bookingId: "synthetic-id",
    newStatus: "confirmed",
    allowedPreviousStatuses: ["pending"],
    changedBySubject: "synthetic-subject",
  }]);
});

test("status update maps missing bookings and concurrent conflicts safely", async () => {
  const { options } = deps();
  const api = createBookingApi(options);
  options.db.updateStatusWithAudit = async () => ({ kind: "not_found" });
  assert.equal((await api(staff("/api/staff/bookings/missing/status", "PATCH", { status: "confirmed" }))).status, 404);
  options.db.updateStatusWithAudit = async () => ({ kind: "conflict" });
  assert.equal((await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", { status: "confirmed" }))).status, 409);
});

test("unimplemented API paths return not found and never pretend success", async () => {
  const api = createBookingApi(deps().options);
  assert.equal((await api(new Request("https://ram-clinics-ui.pages.dev/api/unknown"))).status, 404);
});

test("status updates reject pending as a target and specify a safe transition policy", async () => {
  const { options, calls } = deps();
  const api = createBookingApi(options);
  const invalid = await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", { status: "pending" }));
  assert.equal(invalid.status, 400);
  assert.equal(calls.updates.length, 0);

  const cancelled = await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", { status: "cancelled" }));
  assert.equal(cancelled.status, 200);
  assert.deepEqual(calls.updates[0].allowedPreviousStatuses, ["pending", "confirmed"]);
});

test("public body is rejected when declared length exceeds the cap before reading", async () => {
  const { options, calls } = deps();
  const request = new Request("https://ram-clinics-ui.pages.dev/api/bookings", {
    method: "POST",
    headers: {
      origin: "https://ram-clinics-ui.pages.dev",
      "content-type": "application/json",
      "content-length": "9000",
    },
    body: JSON.stringify(booking),
  });
  const response = await createBookingApi(options)(request);
  assert.equal(response.status, 413);
  assert.equal(calls.creates.length, 0);
});


test("staff booking list rejects unsupported methods explicitly", async () => {
  const api = createBookingApi(deps().options);
  const response = await api(new Request("https://ram-clinics-ui.pages.dev/api/staff/bookings", { method: "POST" }));
  assert.equal(response.status, 405);
});

test("status update requires JSON content type before reading a mutation", async () => {
  const { options, calls } = deps();
  const api = createBookingApi(options);
  const request = new Request("https://ram-clinics-ui.pages.dev/api/staff/bookings/synthetic-id/status", {
    method: "PATCH",
    headers: { authorization: "Bearer synthetic-token", "content-type": "text/plain" },
    body: JSON.stringify({ status: "confirmed" }),
  });
  const response = await api(request);
  assert.equal(response.status, 415);
  assert.equal(calls.updates.length, 0);
});


test("staff routes reject a verifier result without a subject", async () => {
  const { options, calls } = deps();
  const api = createBookingApi(options);
  for (const malformedIdentity of [undefined, {}, { sub: "" }, { sub: 17 }]) {
    options.verifyFirebaseIdToken = async () => malformedIdentity;
    assert.equal((await api(staff("/api/staff/bookings"))).status, 401);
    assert.equal((await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", { status: "confirmed" }))).status, 401);
  }
  assert.equal(calls.lists, 0);
  assert.equal(calls.updates.length, 0);
});

test("staff routes fail closed when role resolution or database access is unavailable", async () => {
  const { options, calls } = deps();
  const api = createBookingApi(options);
  options.resolveActiveRole = undefined;
  assert.equal((await api(staff("/api/staff/bookings"))).status, 503);
  assert.equal((await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", { status: "confirmed" }))).status, 503);

  options.resolveActiveRole = async () => ({ role: "reception", active: true });
  options.db.listBookings = async () => { throw new Error("database unavailable"); };
  assert.equal((await api(staff("/api/staff/bookings"))).status, 503);
  options.db.updateStatusWithAudit = async () => { throw new Error("database unavailable"); };
  assert.equal((await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", { status: "confirmed" }))).status, 503);
  assert.equal(calls.updates.length, 0);
});

test("public booking rejects an unapproved origin without writing", async () => {
  const { options, calls } = deps();
  const request = new Request("https://ram-clinics-ui.pages.dev/api/bookings", {
    method: "POST",
    headers: {
      origin: "https://attacker.example",
      "content-type": "application/json",
      "content-length": String(new TextEncoder().encode(JSON.stringify(booking)).byteLength),
    },
    body: JSON.stringify(booking),
  });
  const response = await createBookingApi(options)(request);
  assert.equal(response.status, 403);
  assert.equal(calls.creates.length, 0);
});


test("public booking rejects an oversized streamed body even without Content-Length", async () => {
  const { options, calls } = deps();
  const oversized = JSON.stringify({ ...booking, patientName: "A".repeat(9000) });
  const request = new Request("https://ram-clinics-ui.pages.dev/api/bookings", {
    method: "POST",
    headers: {
      origin: "https://ram-clinics-ui.pages.dev",
      "content-type": "application/json",
    },
    body: oversized,
  });
  assert.equal(request.headers.has("content-length"), false);
  const response = await createBookingApi(options)(request);
  assert.equal(response.status, 413);
  assert.equal(calls.creates.length, 0);
});


test("status mutation denies an active but unauthorized doctor role", async () => {
  const { options, calls } = deps();
  const api = createBookingApi(options);
  options.resolveActiveRole = async () => ({ role: "doctor", active: true });
  const response = await api(staff("/api/staff/bookings/synthetic-id/status", "PATCH", { status: "confirmed" }));
  assert.equal(response.status, 403);
  assert.equal(calls.updates.length, 0);
});

test("status mutation rejects oversized streamed JSON without writing", async () => {
  const { options, calls } = deps();
  const body = JSON.stringify({ status: "confirmed", extra: "x".repeat(2000) });
  const request = new Request("https://ram-clinics-ui.pages.dev/api/staff/bookings/synthetic-id/status", {
    method: "PATCH",
    headers: {
      authorization: "Bearer synthetic-token",
      "content-type": "application/json",
    },
    body,
  });
  assert.equal(request.headers.has("content-length"), false);
  const response = await createBookingApi(options)(request);
  assert.equal(response.status, 413);
  assert.equal(calls.updates.length, 0);
});
