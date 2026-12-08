import test from "node:test";
import assert from "node:assert/strict";
import {
  createQueueOperation,
  getUserStorageKey,
  isValidQueueOperation,
  parsePendingQueue,
  serializePendingQueue,
  validateRecordPayload,
} from "../offline-queue-security.js";

const ADMIN_UID = "admin-test-uid";
const OTHER_UID = "other-test-uid";
const TIME = "2026-12-08T00:00:00.000Z";

function patientRecord(id, overrides = {}) {
  return {
    id, name: "Synthetic Patient", phone: "01000000000", address: "", age: "32",
    job: "", branch: "Main", type: "Physical therapy", doctor: "Dr Test",
    examFee: 100, stage: "new", history: "", diagnosis: "", medsCost: 0,
    sessionsPlan: "", treatment: "", receptionNotes: "", updatedAt: TIME,
    ...overrides,
  };
}

test("user-scoped keys cannot collide across accounts or data domains", () => {
  assert.notEqual(getUserStorageKey(ADMIN_UID, "patients"), getUserStorageKey(OTHER_UID, "patients"));
  assert.notEqual(getUserStorageKey(ADMIN_UID, "patients"), getUserStorageKey(ADMIN_UID, "bookings"));
  assert.throws(() => getUserStorageKey("", "patients"), /UID/);
  assert.throws(() => getUserStorageKey(ADMIN_UID, "unknown"), /Unknown/);
});

test("queue operations are bound to one UID and validate operation shape", () => {
  const op = createQueueOperation(ADMIN_UID, "upsert", "patients", "patient-1", patientRecord("patient-1"), TIME);
  assert.equal(isValidQueueOperation(op, ADMIN_UID), true);
  assert.equal(isValidQueueOperation(op, OTHER_UID), false);
  assert.equal(isValidQueueOperation({ ...op, item: { id: "different-id" } }, ADMIN_UID), false);
  assert.equal(isValidQueueOperation({ ...op, op: "wipe" }, ADMIN_UID), false);
  assert.equal(isValidQueueOperation({ ...op, hiddenExtra: "not allowed" }, ADMIN_UID), false);
});

test("a queue envelope round-trips only for its authenticated owner", () => {
  const operations = [
    createQueueOperation(ADMIN_UID, "upsert", "patients", "patient-1", patientRecord("patient-1"), TIME),
    createQueueOperation(ADMIN_UID, "delete", "bookings", "booking-1", null, TIME),
  ];
  const raw = serializePendingQueue(ADMIN_UID, operations);
  const parsed = parsePendingQueue(raw, ADMIN_UID);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, "current");
  assert.deepEqual(parsed.operations, operations);
  assert.deepEqual(parsePendingQueue(raw, OTHER_UID), {
    ok: false, kind: "invalid", reason: "owner-mismatch"
  });
  const tamperedEnvelope = JSON.parse(raw);
  tamperedEnvelope.hiddenExtra = "not allowed";
  assert.deepEqual(parsePendingQueue(JSON.stringify(tamperedEnvelope), ADMIN_UID), {
    ok: false, kind: "invalid", reason: "invalid-envelope"
  });
});

test("queue serialization refuses mixed-owner and malformed operations", () => {
  const mine = createQueueOperation(ADMIN_UID, "delete", "patients", "patient-1", null, TIME);
  const theirs = createQueueOperation(OTHER_UID, "delete", "patients", "patient-2", null, TIME);
  assert.throws(() => serializePendingQueue(ADMIN_UID, [mine, theirs]), /invalid/);
  assert.equal(parsePendingQueue(JSON.stringify({ schemaVersion: 99, ownerUid: ADMIN_UID, operations: [] }), ADMIN_UID).ok, false);
  assert.equal(parsePendingQueue("not-json", ADMIN_UID).ok, false);
});

test("legacy array migration is opt-in and binds all upgraded operations to the approved UID", () => {
  const legacy = [{
    op: "upsert", type: "patients", id: "patient-1",
    item: patientRecord("patient-1"), queuedAt: TIME
  }];
  assert.equal(parsePendingQueue(JSON.stringify(legacy), ADMIN_UID).ok, false);
  const migrated = parsePendingQueue(JSON.stringify(legacy), ADMIN_UID, { allowLegacy: true });
  assert.equal(migrated.ok, true);
  assert.equal(migrated.kind, "legacy");
  assert.equal(migrated.operations[0].uid, ADMIN_UID);
  assert.equal(migrated.operations[0].schemaVersion, 1);
  assert.equal(parsePendingQueue(JSON.stringify([{ ...legacy[0], type: "not-a-collection" }]), ADMIN_UID, {
    allowLegacy: true
  }).ok, false);
});

test("canonical payload schemas reject unknown fields, malformed numbers, and nested data leaks", () => {
  assert.equal(validateRecordPayload("patients", "p-1", patientRecord("p-1", {
    diagnosis: "test-only", examFee: 100
  })), true);
  assert.equal(validateRecordPayload("patients", "p-1", patientRecord("p-1", {
    diagnosis: "test-only", secretField: "must be rejected"
  })), false);
  assert.equal(validateRecordPayload("patients", "p-1", patientRecord("p-1", { age: "999" })), false);
  assert.equal(validateRecordPayload("subs", "sub-1", { id: "sub-1", count: 61 }), false);
  assert.equal(validateRecordPayload("bookings", "b-1", {
    id: "b-1", name: "Synthetic", phone: "01000000000", arrived: "yes"
  }), false);
  assert.equal(validateRecordPayload("sessions", "s-1", {
    id: "s-1", price: -10
  }), false);
  assert.equal(validateRecordPayload("subs", "sub-1", {
    id: "sub-1", count: 1, slots: [{ index: 1, done: false, date: "", diagnosis: "no" }]
  }), false);
  assert.equal(validateRecordPayload("inventory", "i-1", {
    id: "i-1", price: 10, qty: 1, secretFinance: 100
  }), false);
  assert.throws(() => createQueueOperation(ADMIN_UID, "upsert", "patients", "p-1", patientRecord("p-1", {
    privateExtra: "reject"
  }), TIME), /Invalid/);
});

test("all current application record shapes pass their matching payload schema", () => {
  const records = [
    ["patients", "p-1", patientRecord("p-1", { name: "Patient", age: "9", phone: "01000000000", examFee: 100, branch: "Main", type: "Exam", stage: "new" })],
    ["bookings", "b-1", { id: "b-1", name: "Patient", phone: "01000000000", branch: "Main",
      visitType: "exam", date: "2026-12-09", time: "10:00", status: "مؤكد", arrived: false, updatedAt: TIME }],
    ["sessions", "s-1", { id: "s-1", patientName: "Patient", type: "PT", price: 100, doctor: "Dr",
      docPercent: 50, docShare: 50, date: "2026-12-09", status: "لم تتم بعد", updatedAt: TIME }],
    ["subs", "sub-1", { id: "sub-1", patientName: "Patient", type: "PT", count: 2, total: 200,
      paid: 100, remaining: 100, staff: "Staff", staffPercent: 50, staffShare: 100,
      slots: [{ index: 1, done: false, date: "" }, { index: 2, done: true, date: "2026-12-09" }],
      updatedAt: TIME }],
    ["inventory", "i-1", { id: "i-1", category: "medical", name: "Bandage", price: 10, qty: 5, updatedAt: TIME }]
  ];
  for (const [type, id, item] of records) {
    assert.equal(validateRecordPayload(type, id, item), true, type + " payload should pass");
    assert.equal(isValidQueueOperation(createQueueOperation(ADMIN_UID, "upsert", type, id, item, TIME), ADMIN_UID), true);
  }
});

test("missing queues are distinct from corrupted queues", () => {
  assert.deepEqual(parsePendingQueue(null, ADMIN_UID), {
    ok: true, kind: "missing", operations: []
  });
  assert.deepEqual(parsePendingQueue("{broken", ADMIN_UID), {
    ok: false, kind: "invalid", reason: "invalid-json"
  });
});
