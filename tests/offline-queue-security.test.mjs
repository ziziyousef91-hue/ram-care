import test from "node:test";
import assert from "node:assert/strict";
import {
  createQueueOperation,
  getUserStorageKey,
  isValidQueueOperation,
  parsePendingQueue,
  serializePendingQueue,
  validateRecordPayload,
  prepareBackupImport,
  removeProcessedQueueOperation,
} from "../public/offline-queue-security.js";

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
function bookingRecord(id, overrides = {}) {
  return {
    id, name: "Synthetic Patient", phone: "01000000000", branch: "Main",
    visitType: "exam", date: "2026-12-09", time: "10:00", status: "مؤكد",
    arrived: false, updatedAt: TIME, ...overrides,
  };
}
function sessionRecord(id, overrides = {}) {
  return {
    id, patientName: "Synthetic Patient", type: "PT", price: 100, doctor: "Dr Test",
    doctorUid: "session-doctor-test-uid", docPercent: 50, docShare: 50,
    date: "2026-12-09", status: "لم تتم بعد", updatedAt: TIME, ...overrides,
  };
}
function subscriptionRecord(id, overrides = {}) {
  return {
    id, patientName: "Synthetic Patient", type: "PT", count: 1, total: 100, paid: 50,
    remaining: 50, staff: "Staff Test", staffPercent: 50, staffShare: 50,
    slots: [{ index: 1, done: false, date: "" }], updatedAt: TIME, ...overrides,
  };
}
function inventoryRecord(id, overrides = {}) {
  return {
    id, category: "medical", name: "Bandage", price: 10, qty: 5, updatedAt: TIME,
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
  assert.throws(() => createQueueOperation(ADMIN_UID, "delete", "patients", "bad/id", null, TIME), /Invalid/);
  assert.equal(validateRecordPayload("patients", "bad/id", patientRecord("bad/id")), false);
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

test("canonical payload schemas reject unknown fields, malformed values, and nested data leaks", () => {
  assert.equal(validateRecordPayload("patients", "p-1", patientRecord("p-1", {
    diagnosis: "test-only", examFee: 100
  })), true);
  assert.equal(validateRecordPayload("patients", "p-1", patientRecord("p-1", {
    diagnosis: "test-only", secretField: "must be rejected"
  })), false);
  assert.equal(validateRecordPayload("patients", "p-1", patientRecord("p-1", { age: "999" })), false);
  assert.equal(validateRecordPayload("subs", "sub-1", subscriptionRecord("sub-1", {
    count: 61, slots: Array.from({ length: 61 }, (_, index) => ({ index: index + 1, done: false, date: "" }))
  })), false);

  assert.equal(validateRecordPayload("bookings", "b-1", bookingRecord("b-1", { arrived: "yes" })), false);
  assert.equal(validateRecordPayload("bookings", "b-1", bookingRecord("b-1", { date: "2099-99-99" })), false);
  assert.equal(validateRecordPayload("sessions", "s-1", sessionRecord("s-1", { price: -10 })), false);
  assert.equal(validateRecordPayload("sessions", "s-1", sessionRecord("s-1", { docShare: 49 })), false);
  assert.equal(validateRecordPayload("subs", "sub-1", subscriptionRecord("sub-1", {
    slots: [{ index: 1, done: false, date: "", diagnosis: "no" }]
  })), false);
  assert.equal(validateRecordPayload("subs", "sub-1", subscriptionRecord("sub-1", {
    slots: [], count: 0
  })), false);
  assert.equal(validateRecordPayload("inventory", "i-1", inventoryRecord("i-1", {
    secretFinance: 100
  })), false);
  assert.throws(() => createQueueOperation(ADMIN_UID, "upsert", "patients", "p-1", patientRecord("p-1", {
    privateExtra: "reject"
  }), TIME), /Invalid/);
});

test("session records require a safe assigned doctor UID", () => {
  assert.equal(validateRecordPayload("sessions", "s-uid", sessionRecord("s-uid")), true);
  assert.equal(validateRecordPayload("sessions", "s-uid", sessionRecord("s-uid", { doctorUid: "" })), false);
  assert.equal(validateRecordPayload("sessions", "s-uid", sessionRecord("s-uid", { doctorUid: "bad/uid" })), false);
  assert.equal(validateRecordPayload("sessions", "s-uid", sessionRecord("s-uid", { doctorUid: undefined })), false);
});

test("session records require a safe assigned doctor UID", () => {
  assert.equal(validateRecordPayload("sessions", "s-uid", sessionRecord("s-uid")), true);
  assert.equal(validateRecordPayload("sessions", "s-uid", sessionRecord("s-uid", { doctorUid: "" })), false);
  assert.equal(validateRecordPayload("sessions", "s-uid", sessionRecord("s-uid", { doctorUid: "bad/uid" })), false);
  assert.equal(validateRecordPayload("sessions", "s-uid", sessionRecord("s-uid", { doctorUid: undefined })), false);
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

test("separated staff payload schemas enforce domain-specific field allowlists", () => {
  const contact = { id: "p-1", name: "Synthetic Patient", phone: "01000000000" };
  const medical = { id: "p-1", history: "history", diagnosis: "diagnosis", updatedAt: TIME, updatedBy: ADMIN_UID };
  const treatment = { id: "p-1", treatmentPlan: "plan", sessionsPlan: "4", updatedAt: TIME, updatedBy: ADMIN_UID };

  assert.equal(validateRecordPayload("contacts", "p-1", contact), true);
  assert.equal(validateRecordPayload("contacts", "p-1", { ...contact, diagnosis: "must not leak" }), false);
  assert.equal(validateRecordPayload("medical", "p-1", medical), true);
  assert.equal(validateRecordPayload("medical", "p-1", { ...medical, secretFinance: 250 }), false);
  assert.equal(validateRecordPayload("treatment", "p-1", treatment), true);
  assert.equal(validateRecordPayload("treatment", "p-1", { ...treatment, history: "must not leak" }), false);
  assert.equal(isValidQueueOperation(createQueueOperation(ADMIN_UID, "upsert", "contacts", "p-1", contact, TIME), ADMIN_UID), true);
  assert.equal(isValidQueueOperation(createQueueOperation(ADMIN_UID, "upsert", "medical", "p-1", medical, TIME), ADMIN_UID), true);
  assert.equal(isValidQueueOperation(createQueueOperation(ADMIN_UID, "upsert", "treatment", "p-1", treatment, TIME), ADMIN_UID), true);
});


test("acknowledging an in-flight upsert does not discard its newer delete", () => {
  const inFlightUpsert = createQueueOperation(
    ADMIN_UID, "upsert", "bookings", "booking-race-1", bookingRecord("booking-race-1"), TIME
  );
  const newerDelete = createQueueOperation(
    ADMIN_UID, "delete", "bookings", "booking-race-1", null, TIME
  );

  // The upsert was sent to Firestore; meanwhile the user replaced it in the live queue
  // with a delete for the same document. Its acknowledgement must not remove that delete.
  const currentQueue = [newerDelete];
  const afterAcknowledgement = removeProcessedQueueOperation(currentQueue, inFlightUpsert);
  assert.deepEqual(afterAcknowledgement, [newerDelete]);
  assert.equal(afterAcknowledgement[0].op, "delete");
  assert.equal(afterAcknowledgement[0].id, inFlightUpsert.id);
});

test("acknowledging a queued operation removes only its exact instance and preserves order", () => {
  const first = createQueueOperation(ADMIN_UID, "delete", "bookings", "booking-1", null, TIME);
  const processed = createQueueOperation(ADMIN_UID, "delete", "bookings", "booking-2", null, TIME);
  const third = createQueueOperation(ADMIN_UID, "delete", "bookings", "booking-3", null, TIME);
  assert.deepEqual(removeProcessedQueueOperation([first, processed, third], processed), [first, third]);
});

test("missing queues are distinct from corrupted queues", () => {
  assert.deepEqual(parsePendingQueue(null, ADMIN_UID), {
    ok: true, kind: "missing", operations: []
  });
  assert.deepEqual(parsePendingQueue("{broken", ADMIN_UID), {
    ok: false, kind: "invalid", reason: "invalid-json"
  });
});


test("backup import preflight validates every record before returning any operations", () => {
  const patient = patientRecord("import-patient-1");
  const booking = bookingRecord("import-booking-1");
  const prepared = prepareBackupImport({
    patients: [patient],
    bookings: [booking],
    sessions: [],
    subs: [],
    inventory: [],
  }, ADMIN_UID, TIME);

  assert.deepEqual(prepared.imported.patients, [patient]);
  assert.deepEqual(prepared.imported.bookings, [booking]);
  assert.equal(prepared.operations.length, 2);
  assert.ok(prepared.operations.every(operation => operation.uid === ADMIN_UID
    && operation.op === "upsert" && operation.queuedAt === TIME));
  assert.equal(prepared.operations[0].type, "patients");
  assert.equal(prepared.operations[1].type, "bookings");
  // The helper is pure: preflight leaves the supplied backup untouched.
  assert.deepEqual(patient, patientRecord("import-patient-1"));
});

test("backup import rejects unknown collections, invalid collection values, duplicates, and bad schemas", () => {
  const valid = patientRecord("import-patient-valid");
  assert.throws(
    () => prepareBackupImport({ patients: [valid], patientMedical: [] }, ADMIN_UID, TIME),
    /unknown collections/
  );
  assert.throws(
    () => prepareBackupImport({ patients: valid }, ADMIN_UID, TIME),
    /not an array/
  );
  assert.throws(
    () => prepareBackupImport({ patients: [valid, { ...valid }] }, ADMIN_UID, TIME),
    /duplicate IDs/
  );
  assert.throws(
    () => prepareBackupImport({
      patients: [patientRecord("import-patient-bad", { unexpectedMedicalField: "must not be dropped" })]
    }, ADMIN_UID, TIME),
    /strict schema/
  );
  assert.throws(
    () => prepareBackupImport({ patients: [{ ...valid, phone: 123 }] }, ADMIN_UID, TIME),
    /strict schema/
  );
  assert.throws(
    () => prepareBackupImport({}, ADMIN_UID, TIME),
    /no recognized collections/
  );
  assert.throws(
    () => prepareBackupImport({ patients: [valid] }, "", TIME),
    /owner UID/
  );
});
