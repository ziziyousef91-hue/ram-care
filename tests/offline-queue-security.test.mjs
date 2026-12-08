import test from "node:test";
import assert from "node:assert/strict";
import {
  createQueueOperation,
  getUserStorageKey,
  isValidQueueOperation,
  parsePendingQueue,
  serializePendingQueue,
} from "../offline-queue-security.js";

const ADMIN_UID = "admin-test-uid";
const OTHER_UID = "other-test-uid";
const TIME = "2026-12-08T00:00:00.000Z";

test("user-scoped keys cannot collide across accounts or data domains", () => {
  assert.notEqual(getUserStorageKey(ADMIN_UID, "patients"), getUserStorageKey(OTHER_UID, "patients"));
  assert.notEqual(getUserStorageKey(ADMIN_UID, "patients"), getUserStorageKey(ADMIN_UID, "bookings"));
  assert.throws(() => getUserStorageKey("", "patients"), /UID/);
  assert.throws(() => getUserStorageKey(ADMIN_UID, "unknown"), /Unknown/);
});

test("queue operations are bound to one UID and validate operation shape", () => {
  const op = createQueueOperation(ADMIN_UID, "upsert", "patients", "patient-1", {
    id: "patient-1", name: "Synthetic"
  }, TIME);
  assert.equal(isValidQueueOperation(op, ADMIN_UID), true);
  assert.equal(isValidQueueOperation(op, OTHER_UID), false);
  assert.equal(isValidQueueOperation({ ...op, item: { id: "different-id" } }, ADMIN_UID), false);
  assert.equal(isValidQueueOperation({ ...op, op: "wipe" }, ADMIN_UID), false);
});

test("a queue envelope round-trips only for its authenticated owner", () => {
  const operations = [
    createQueueOperation(ADMIN_UID, "upsert", "patients", "patient-1", { id: "patient-1" }, TIME),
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
    item: { id: "patient-1", name: "Synthetic" }, queuedAt: TIME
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

test("missing queues are distinct from corrupted queues", () => {
  assert.deepEqual(parsePendingQueue(null, ADMIN_UID), {
    ok: true, kind: "missing", operations: []
  });
  assert.deepEqual(parsePendingQueue("{broken", ADMIN_UID), {
    ok: false, kind: "invalid", reason: "invalid-json"
  });
});
