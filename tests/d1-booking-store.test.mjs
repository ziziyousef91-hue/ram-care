import test from "node:test";
import assert from "node:assert/strict";
import { createD1BookingStore } from "../prototype/cloudflare-d1/d1-booking-store.mjs";

function fakeD1({ changes = 1, existing = true, rows = [] } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const call = { sql, values: [] };
      calls.push(call);
      return {
        bind(...values) {
          call.values = values;
          return {
            async run() { return { meta: { changes } }; },
            async all() { return { results: rows }; },
            async first() { return existing ? { request_id: "synthetic-id" } : null; },
          };
        },
      };
    },
  };
}

const validBooking = {
  patientName: "Synthetic patient",
  phone: "01000000000",
  branch: "الفرع الرئيسي",
  visitType: "كشف جديد",
  preferredDate: "2030-01-15",
  preferredTime: "17:00",
  consent: true,
  status: "pending",
  createdAt: "2030-01-01T10:00:00.000Z",
  consentAt: "2030-01-01T10:00:00.000Z",
};

test("D1 store creates only a pending request and never accepts a client-chosen ID", async () => {
  const db = fakeD1();
  const store = createD1BookingStore(db, {
    makeId: () => "server-generated-id",
    now: () => "2030-01-01T10:00:00.000Z",
  });
  const result = await store.createBooking(validBooking);
  assert.deepEqual(result, {
    id: "server-generated-id",
    status: "pending",
    createdAt: "2030-01-01T10:00:00.000Z",
  });
  assert.match(db.calls[0].sql, /INSERT INTO booking_requests/);
  assert.equal(db.calls[0].values[0], "server-generated-id");
  assert.equal(db.calls[0].sql.includes("internalSecret"), false);
});

test("D1 store lists only explicit staff-safe fields and caps result limit", async () => {
  const db = fakeD1({ rows: [{ id: "synthetic-id", status: "pending" }] });
  const store = createD1BookingStore(db);
  assert.deepEqual(await store.listBookings({ limit: 1000 }), [{ id: "synthetic-id", status: "pending" }]);
  assert.match(db.calls[0].sql, /SELECT request_id AS id, patient_name AS patientName, phone/);
  assert.equal(db.calls[0].values[0], 100);
});

test("D1 store rejects forged transition policy before issuing SQL", async () => {
  const db = fakeD1();
  const store = createD1BookingStore(db);
  const result = await store.updateStatusWithAudit({
    bookingId: "synthetic-id",
    newStatus: "confirmed",
    allowedPreviousStatuses: ["cancelled"],
    changedBySubject: "verified-subject",
  });
  assert.deepEqual(result, { kind: "invalid_transition" });
  assert.equal(db.calls.length, 0);
});

test("D1 store uses conditional status update and verified subject, then distinguishes conflict/missing", async () => {
  const db = fakeD1({ changes: 0, existing: true });
  const store = createD1BookingStore(db, { now: () => "2030-01-01T10:01:00.000Z" });
  const result = await store.updateStatusWithAudit({
    bookingId: "synthetic-id",
    newStatus: "confirmed",
    allowedPreviousStatuses: ["pending"],
    changedBySubject: "verified-subject",
  });
  assert.deepEqual(result, { kind: "conflict" });
  assert.match(db.calls[0].sql, /WHERE request_id = \? AND status IN \(\?\)/);
  assert.deepEqual(db.calls[0].values, [
    "confirmed", "verified-subject", "2030-01-01T10:01:00.000Z", "synthetic-id", "pending",
  ]);

  const missingDb = fakeD1({ changes: 0, existing: false });
  const missing = await createD1BookingStore(missingDb).updateStatusWithAudit({
    bookingId: "missing-id",
    newStatus: "cancelled",
    allowedPreviousStatuses: ["pending", "confirmed"],
    changedBySubject: "verified-subject",
  });
  assert.deepEqual(missing, { kind: "not_found" });
});


test("D1 store refuses missing consent or a non-pending initial status before SQL", async () => {
  for (const invalid of [
    { ...validBooking, consent: false },
    { ...validBooking, consent: undefined },
    { ...validBooking, status: "confirmed" },
    { ...validBooking, status: "cancelled" },
  ]) {
    const db = fakeD1();
    const store = createD1BookingStore(db);
    await assert.rejects(() => store.createBooking(invalid), TypeError);
    assert.equal(db.calls.length, 0);
  }
});
