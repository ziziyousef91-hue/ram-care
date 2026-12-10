import { splitPatientRecord, validatePatientPart } from "./patient-data-model.js";

// Shared client-side offline queue envelope validation.
// This prevents accidental cross-account replay; Firestore rules remain the security boundary.
export const OFFLINE_QUEUE_SCHEMA_VERSION = 1;

const DATA_TYPES = new Set(["patients", "bookings", "sessions", "subs", "inventory", "contacts", "medical", "treatment"]);
const STORAGE_TYPES = new Set([...DATA_TYPES, "pending_operations"]);

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function nonEmptyString(value, maxLength = 512) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}
function validDocumentId(value) {
  return nonEmptyString(value, 512)
    && new TextEncoder().encode(value).length <= 1500
    && !value.includes("/")
    && value !== "."
    && value !== ".."
    && !/^__.*__$/.test(value);
}
function validTimestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}
function validDateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function validTime(value) {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}
function stringValue(value, maxLength = 10000) {
  return typeof value === "string" && value.length <= maxLength;
}
function numberValue(value, { min = 0, max = Number.MAX_SAFE_INTEGER, integer = false } = {}) {
  return typeof value === "number" && Number.isFinite(value)
    && value >= min && value <= max && (!integer || Number.isInteger(value));
}
function onlyKnownKeys(value, allowedKeys) {
  return plainObject(value) && Object.keys(value).every(key => allowedKeys.has(key));
}

const RECORD_SCHEMAS = {
  patients: {
    keys: ["id", "name", "phone", "address", "age", "job", "branch", "type", "doctor",
      "examFee", "stage", "history", "diagnosis", "medsCost", "sessionsPlan",
      "treatment", "receptionNotes", "updatedAt", "clinicalNotes", "medicationPlan",
      "payments", "balance", "createdAt", "createdBy", "updatedBy"],
    required: ["name", "phone", "branch", "type", "examFee", "stage", "medsCost", "updatedAt"],
    nonEmpty: ["name", "phone", "branch", "type", "stage"],
    strings: {
      name: 150, phone: 30, address: 500, job: 150, branch: 120, type: 120,
      doctor: 150, stage: 200, history: 10000, diagnosis: 10000,
      sessionsPlan: 5000, treatment: 10000, receptionNotes: 10000,
      clinicalNotes: 10000, medicationPlan: 10000, createdBy: 200, updatedBy: 200
    },
    numbers: {
      examFee: { min: 0 }, medsCost: { min: 0 },
      balance: { min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }
    },
    special: {
      age: value => value === "" || (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) && Number(value) >= 1 && Number(value) <= 120) || numberValue(value, { min: 1, max: 120 }),
      updatedAt: validTimestamp,
      createdAt: validTimestamp,
      payments: value => {
        try { validatePatientPart("finance", { payments: value }); return true; }
        catch { return false; }
      }
    }
  },
  bookings: {
    keys: ["id", "name", "phone", "branch", "visitType", "date", "time", "status", "arrived", "updatedAt"],
    required: ["name", "phone", "branch", "visitType", "date", "time", "status", "arrived", "updatedAt"],
    nonEmpty: ["name", "phone", "branch", "visitType", "date", "time", "status"],
    strings: { name: 150, phone: 30, branch: 120, visitType: 80, date: 30, time: 30, status: 80 },
    special: {
      date: validDateOnly,
      time: validTime,
      arrived: value => typeof value === "boolean",
      updatedAt: validTimestamp
    }
  },
  sessions: {
    keys: ["id", "patientName", "type", "price", "doctor", "docPercent", "docShare", "date", "status", "updatedAt"],
    required: ["patientName", "type", "price", "doctor", "docPercent", "docShare", "date", "status", "updatedAt"],
    nonEmpty: ["patientName", "type", "date", "status"],
    strings: { patientName: 150, type: 120, doctor: 150, date: 30, status: 80 },
    numbers: {
      price: { min: 0 }, docPercent: { min: 0, max: 100 }, docShare: { min: 0 }
    },
    special: { date: validDateOnly, updatedAt: validTimestamp }
  },
  subs: {
    keys: ["id", "patientName", "type", "count", "total", "paid", "remaining", "staff",
      "staffPercent", "staffShare", "slots", "updatedAt"],
    required: ["patientName", "type", "count", "total", "paid", "remaining", "staff",
      "staffPercent", "staffShare", "slots", "updatedAt"],
    nonEmpty: ["patientName", "type"],
    strings: { patientName: 150, type: 120, staff: 150 },
    numbers: {
      count: { min: 1, max: 60, integer: true }, total: { min: 0 }, paid: { min: 0 },
      remaining: { min: 0 }, staffPercent: { min: 0, max: 100 }, staffShare: { min: 0 }
    },
    special: {
      slots: value => Array.isArray(value) && value.length <= 200
        && value.every(slot => onlyKnownKeys(slot, new Set(["index", "done", "date"]))
          && numberValue(slot.index, { min: 1, max: 200, integer: true })
          && typeof slot.done === "boolean"
          && (slot.date === "" || validDateOnly(slot.date))),
      updatedAt: validTimestamp
    }
  },
  contacts: {
    keys: ["id", "name", "phone"],
    required: ["name", "phone"],
    nonEmpty: ["name", "phone"],
    strings: { name: 150, phone: 30 },
  },
  medical: {
    keys: ["id", "history", "diagnosis", "clinicalNotes", "updatedAt", "updatedBy"],
    required: ["updatedAt", "updatedBy"],
    nonEmpty: ["updatedBy"],
    strings: { history: 10000, diagnosis: 10000, clinicalNotes: 10000, updatedBy: 200 },
    special: { updatedAt: validTimestamp },
  },
  treatment: {
    keys: ["id", "medicationPlan", "treatmentPlan", "sessionsPlan", "updatedAt", "updatedBy"],
    required: ["updatedAt", "updatedBy"],
    nonEmpty: ["updatedBy"],
    strings: { medicationPlan: 10000, treatmentPlan: 10000, sessionsPlan: 5000, updatedBy: 200 },
    special: { updatedAt: validTimestamp },
  },
  inventory: {
    keys: ["id", "category", "name", "price", "qty", "updatedAt"],
    required: ["category", "name", "price", "qty", "updatedAt"],
    nonEmpty: ["category", "name"],
    strings: { category: 120, name: 200 },
    numbers: { price: { min: 0 }, qty: { min: 0, integer: true } },
    special: { updatedAt: validTimestamp }
  }
};

export function validateRecordPayload(type, id, item) {
  const schema = RECORD_SCHEMAS[type];
  if (!schema || !plainObject(item) || !validDocumentId(id) || item.id !== id) return false;
  if (!onlyKnownKeys(item, new Set(schema.keys))) return false;
  if (!(schema.required || []).every(key => Object.hasOwn(item, key))) return false;
  if (!(schema.nonEmpty || []).every(key => nonEmptyString(item[key], schema.strings?.[key] ?? 10000))) return false;
  for (const [key, maxLength] of Object.entries(schema.strings || {})) {
    if (Object.hasOwn(item, key) && !stringValue(item[key], maxLength)) return false;
  }
  for (const [key, options] of Object.entries(schema.numbers || {})) {
    if (Object.hasOwn(item, key) && !numberValue(item[key], options)) return false;
  }
  for (const [key, validator] of Object.entries(schema.special || {})) {
    if (Object.hasOwn(item, key) && !validator(item[key])) return false;
  }
  if (type === "sessions" && item.docShare !== Math.round(item.price * item.docPercent / 100)) return false;
  if (type === "subs") {
    if (!Array.isArray(item.slots) || item.slots.length !== item.count) return false;
    if (!item.slots.every((slot, index) => slot.index === index + 1)) return false;
    if (item.remaining !== Math.max(0, item.total - item.paid)) return false;
    if (item.staffShare !== Math.round(item.total * item.staffPercent / 100)) return false;
  }
  return true;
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
  if (!onlyKnownKeys(entry, new Set(["schemaVersion", "uid", "op", "type", "id", "item", "queuedAt"]))) return false;
  if (entry.schemaVersion !== OFFLINE_QUEUE_SCHEMA_VERSION || entry.uid !== expectedUid) return false;
  if (!nonEmptyString(expectedUid, 256) || !DATA_TYPES.has(entry.type)) return false;
  if (entry.op !== "upsert" && entry.op !== "delete") return false;
  if (!validDocumentId(entry.id) || !validTimestamp(entry.queuedAt)) return false;
  if (entry.op === "delete") return entry.item === null;
  return validateRecordPayload(entry.type, entry.id, entry.item);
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

  if (!onlyKnownKeys(parsed, new Set(["schemaVersion", "ownerUid", "operations"]))) return { ok: false, kind: "invalid", reason: "invalid-envelope" };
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

// Strict, all-or-nothing preflight for the five legacy collections supported by the
// admin backup importer. No state or storage is mutated by this function.
const BACKUP_IMPORT_TYPES = new Set(["patients", "bookings", "sessions", "subs", "inventory"]);

export function prepareBackupImport(parsed, uid, queuedAt = new Date().toISOString()) {
  if (!nonEmptyString(uid, 256)) throw new TypeError("A valid backup import owner UID is required.");
  if (!plainObject(parsed)) throw new TypeError("Backup root must be an object.");
  const keys = Object.keys(parsed);
  if (!keys.length) throw new TypeError("Backup contains no recognized collections.");

  const unknownKeys = keys.filter(key => !BACKUP_IMPORT_TYPES.has(key));
  if (unknownKeys.length) {
    throw new TypeError("Backup contains unknown collections: " + unknownKeys.join(", "));
  }

  const imported = {};
  const operations = [];
  for (const type of keys) {
    if (!Array.isArray(parsed[type])) {
      throw new TypeError("Backup collection is not an array: " + type);
    }
    const seenIds = new Set();
    imported[type] = parsed[type].map((item, index) => {
      if (!plainObject(item) || typeof item.id !== "string" || !item.id.trim()
          || item.id !== item.id.trim()) {
        throw new TypeError("Backup contains an invalid record in " + type + " at index " + index + ".");
      }
      const id = item.id;
      if (seenIds.has(id)) {
        throw new TypeError("Backup contains duplicate IDs in " + type + ": " + id);
      }
      seenIds.add(id);
      if (!validateRecordPayload(type, id, item)) {
        throw new TypeError("Backup record failed the strict schema for " + type + ": " + id);
      }
      // Primary patient backups are composed from six split documents. Validate
      // that shape too; the generic queue schema alone cannot prove the fields
      // will map safely back into the split collections.
      if (type === "patients") {
        try { splitPatientRecord(item); }
        catch { throw new TypeError("Backup patient failed the split-model schema: " + id); }
      }
      const copy = { ...item };
      operations.push(createQueueOperation(uid, "upsert", type, id, copy, queuedAt));
      return copy;
    });
  }

  return { imported, operations };
}
