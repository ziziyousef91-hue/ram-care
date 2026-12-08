// Shared client-side offline queue envelope validation.
// This prevents accidental cross-account replay; Firestore rules remain the security boundary.
export const OFFLINE_QUEUE_SCHEMA_VERSION = 1;

const DATA_TYPES = new Set(["patients", "bookings", "sessions", "subs", "inventory"]);
const STORAGE_TYPES = new Set([...DATA_TYPES, "pending_operations"]);

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function nonEmptyString(value, maxLength = 512) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}
function validTimestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export function getUserStorageKey(uid, type) {
  if (!nonEmptyString(uid, 256)) throw new TypeError("A valid user UID is required.");
  if (!STORAGE_TYPES.has(type)) throw new TypeError("Unknown user-scoped storage type.");
  return `ram_care_v3_${encodeURIComponent(uid)}_${type}`;
}

export function createQueueOperation(uid, op, type, id, item = null, queuedAt = new Date().toISOString()) {
  const entry = {
    schemaVersion: OFFLINE_QUEUE_SCHEMA_VERSION,
    uid,
    op,
    type,
    id,
    item: item == null ? null : { ...item },
    queuedAt
  };
  if (!isValidQueueOperation(entry, uid)) throw new TypeError("Invalid offline queue operation.");
  return entry;
}

export function isValidQueueOperation(entry, expectedUid) {
  if (!plainObject(entry)) return false;
  if (entry.schemaVersion !== OFFLINE_QUEUE_SCHEMA_VERSION || entry.uid !== expectedUid) return false;
  if (!nonEmptyString(expectedUid, 256) || !DATA_TYPES.has(entry.type)) return false;
  if (entry.op !== "upsert" && entry.op !== "delete") return false;
  if (!nonEmptyString(entry.id, 512) || !validTimestamp(entry.queuedAt)) return false;
  if (entry.op === "delete") return entry.item === null;
  return plainObject(entry.item) && entry.item.id === entry.id;
}

export function serializePendingQueue(uid, operations) {
  if (!nonEmptyString(uid, 256) || !Array.isArray(operations)) {
    throw new TypeError("Invalid queue owner or operations list.");
  }
  if (!operations.every(operation => isValidQueueOperation(operation, uid))) {
    throw new TypeError("Queue contains an invalid or differently owned operation.");
  }
  return JSON.stringify({
    schemaVersion: OFFLINE_QUEUE_SCHEMA_VERSION,
    ownerUid: uid,
    operations
  });
}

export function parsePendingQueue(raw, expectedUid, { allowLegacy = false } = {}) {
  if (!nonEmptyString(expectedUid, 256)) {
    return { ok: false, kind: "invalid", reason: "missing-owner" };
  }
  if (raw == null) return { ok: true, kind: "missing", operations: [] };

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, kind: "invalid", reason: "invalid-json" };
  }

  // Legacy queues are permitted only when the caller has independently established
  // that the current session is the old single-admin account.
  if (Array.isArray(parsed)) {
    if (!allowLegacy) return { ok: false, kind: "invalid", reason: "legacy-not-allowed" };
    const operations = [];
    for (const old of parsed) {
      if (!plainObject(old) || !DATA_TYPES.has(old.type) ||
          (old.op !== "upsert" && old.op !== "delete") ||
          !nonEmptyString(old.id, 512)) {
        return { ok: false, kind: "invalid", reason: "invalid-legacy-operation" };
      }
      if (old.op === "upsert" && (!plainObject(old.item) || old.item.id !== old.id)) {
        return { ok: false, kind: "invalid", reason: "invalid-legacy-item" };
      }
      if (old.op === "delete" && old.item != null) {
        return { ok: false, kind: "invalid", reason: "invalid-legacy-delete" };
      }
      const queuedAt = validTimestamp(old.queuedAt) ? old.queuedAt : new Date().toISOString();
      try {
        operations.push(createQueueOperation(expectedUid, old.op, old.type, old.id, old.item, queuedAt));
      } catch {
        return { ok: false, kind: "invalid", reason: "invalid-legacy-operation" };
      }
    }
    return { ok: true, kind: "legacy", operations };
  }

  if (!plainObject(parsed)) return { ok: false, kind: "invalid", reason: "invalid-envelope" };
  if (parsed.schemaVersion !== OFFLINE_QUEUE_SCHEMA_VERSION) {
    return { ok: false, kind: "invalid", reason: "unsupported-version" };
  }
  if (parsed.ownerUid !== expectedUid) {
    return { ok: false, kind: "invalid", reason: "owner-mismatch" };
  }
  if (!Array.isArray(parsed.operations) ||
      !parsed.operations.every(operation => isValidQueueOperation(operation, expectedUid))) {
    return { ok: false, kind: "invalid", reason: "invalid-operation-list" };
  }
  return { ok: true, kind: "current", operations: parsed.operations };
}
