import test from "node:test";
import assert from "node:assert/strict";
import { auditPatientReadiness, isPatientAuditRecordValid } from "../readiness-audit.js";
import { createReadinessHandler } from "../readiness-handler.js";

class TestHttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const ADMIN_UID = "synthetic-test-admin-uid";
const MARKER_PATH = "ram_care_security_config/staffCollectionsV1";
const COLLECTIONS = [
  "ram_care_patient_contacts",
  "ram_care_patient_admin",
  "ram_care_patient_medical",
  "ram_care_patient_treatment",
  "ram_care_patient_finance",
  "ram_care_patient_reception_notes",
  "ram_care_bookings",
  "ram_care_patients",
];

function fakeDb({ records = {}, markers = {}, failRead = null, failMarkerWrite = false } = {}) {
  const writes = [];
  const trustedMarkers = {
    "ram_care_security_config/managerRegistryV1": { initialized: true, activeUids: [ADMIN_UID] },
    ["ram_care_admin_access/" + ADMIN_UID]: { active: true },
    ...markers,
  };
  const db = {
    collection(name) {
      return {
        limit(limit) {
          return {
            async get() {
              if (name === failRead) throw new Error("synthetic read failure");
              const docs = (records[name] || []).map((row, i) => ({
                id: row.id || `synthetic-${i}`,
                data: () => row.data ?? row,
              }));
              return { size: docs.length, docs, requestedLimit: limit };
            },
          };
        },
      };
    },
    doc(path) {
      return {
        async get() {
          const value = trustedMarkers[path];
          return { exists: value !== undefined, data: () => value === undefined ? undefined : structuredClone(value) };
        },
        async set(data) {
          if (failMarkerWrite) throw new Error("synthetic marker write failure");
          writes.push({ path, data });
        },
      };
    },
  };
  return { db, writes };
}

function handlerFor(fake, options = {}) {
  const auth = {
    async getUser(uid) {
      if (uid !== ADMIN_UID) throw Object.assign(new Error("not found"), { code: "auth/user-not-found" });
      return { uid, emailVerified: true, disabled: false, customClaims: { admin: true } };
    },
  };
  return createReadinessHandler({
    db: fake.db,
    auth,
    HttpsError: TestHttpsError,
    auditPatientReadiness,
    ...options,
  });
}

test("fails closed without a trusted administrator custom claim", async () => {
  const fake = fakeDb();
  const handler = handlerFor(fake);
  const unauthorisedRequests = [
    {},
    { auth: { uid: ADMIN_UID } },
    { auth: { uid: ADMIN_UID, token: { admin: false } } },
    { auth: { uid: ADMIN_UID, token: { admin: "true" } } },
  ];
  for (const request of unauthorisedRequests) {
    await assert.rejects(handler(request), (error) => {
      assert.equal(error.code, "permission-denied");
      return true;
    });
  }
  assert.equal(fake.writes.length, 0);
});

test("rejects callers without the trusted admin claim before reading data", async () => {
  const fake = fakeDb();
  const handler = handlerFor(fake);
  await assert.rejects(handler({ auth: { uid: "synthetic-staff" } }), (error) => {
    assert.equal(error.code, "permission-denied");
    return true;
  });
  assert.equal(fake.writes.length, 0);
});

test("a revoked manager marker blocks the readiness audit before reading clinic collections", async () => {
  const fake = fakeDb({ markers: { ["ram_care_admin_access/" + ADMIN_UID]: { active: false } } });
  await assert.rejects(handlerFor(fake)({
    auth: { uid: ADMIN_UID, token: { admin: true } },
  }), error => error.code === "permission-denied");
  assert.equal(fake.writes.length, 0);
});

test("approves a verified empty first-launch database and writes only server-owned readiness flags", async () => {
  const fake = fakeDb();
  const result = await handlerFor(fake)({ auth: { uid: ADMIN_UID, token: { admin: true } } });
  assert.equal(result.approved, true);
  assert.equal(result.cleanLaunchReady, true);
  assert.deepEqual(result.marker, {
    contactsReady: true,
    bookingsReady: true,
    medicalReady: true,
    treatmentReady: true,
  });
  assert.deepEqual(fake.writes, [{ path: MARKER_PATH, data: result.marker }]);
});

test("closes the readiness marker when an audit collection exceeds the safe limit", async () => {
  const fake = fakeDb({
    records: { ram_care_patient_contacts: [{ id: "synthetic-1" }, { id: "synthetic-2" }] },
  });
  const result = await handlerFor(fake, { maxDocsPerCollection: 1 })({ auth: { uid: ADMIN_UID, token: { admin: true } } });
  assert.equal(result.approved, false);
  assert.equal(result.reason, "collection_over_audit_limit");
  assert.deepEqual(fake.writes.at(-1), {
    path: MARKER_PATH,
    data: { contactsReady: false, bookingsReady: false, medicalReady: false, treatmentReady: false },
  });
});

test("attempts to close readiness after a collection read failure and reports unavailable", async () => {
  const fake = fakeDb({ failRead: "ram_care_patient_medical" });
  await assert.rejects(handlerFor(fake)({ auth: { uid: ADMIN_UID, token: { admin: true } } }), (error) => {
    assert.equal(error.code, "unavailable");
    assert.match(error.message, /readiness gate was closed/);
    return true;
  });
  assert.deepEqual(fake.writes, [{
    path: MARKER_PATH,
    data: { contactsReady: false, bookingsReady: false, medicalReady: false, treatmentReady: false },
  }]);
});

test("does not claim the gate was closed when the marker write also fails", async () => {
  const fake = fakeDb({ failRead: "ram_care_patient_medical", failMarkerWrite: true });
  await assert.rejects(handlerFor(fake)({ auth: { uid: ADMIN_UID, token: { admin: true } } }), (error) => {
    assert.equal(error.code, "unavailable");
    assert.match(error.message, /marker could not be closed/);
    return true;
  });
});

test("reports unavailable if a completed audit cannot save its marker", async () => {
  const fake = fakeDb({ failMarkerWrite: true });
  await assert.rejects(handlerFor(fake)({ auth: { uid: ADMIN_UID, token: { admin: true } } }), (error) => {
    assert.equal(error.code, "unavailable");
    assert.match(error.message, /could not be saved/);
    return true;
  });
});


function validLinkedBooking(overrides = {}) {
  return {
    name: "Synthetic Patient",
    phone: "01000000000",
    branch: "Test",
    visitType: "Exam",
    date: "2099-01-01",
    time: "10:30",
    status: "Pending",
    patientId: "synthetic-patient-1",
    updatedAt: "2026-12-10T07:00:00.000Z",
    ...overrides,
  };
}

test("server readiness accepts a schema-safe booking linked to a patient record", () => {
  assert.equal(isPatientAuditRecordValid("bookings", validLinkedBooking()), true);
});

test("server readiness rejects malformed optional patient IDs on linked bookings", () => {
  for (const patientId of ["", "not/a/document/id", "x".repeat(513)]) {
    assert.equal(isPatientAuditRecordValid("bookings", validLinkedBooking({ patientId })), false);
  }
});

test("linked bookings do not keep an otherwise clean patient store from becoming ready", () => {
  const timestamp = "2026-12-10T07:00:00.000Z";
  const row = (id, data) => ({ id, data });
  const input = {
    contacts: [row("p1", { name: "Synthetic Patient", phone: "01000000000", updatedAt: timestamp })],
    admin: [row("p1", {
      address: "", age: "30", job: "", branch: "Test", type: "Nutrition",
      doctor: "Synthetic Doctor", stage: "New", updatedAt: timestamp,
    })],
    medical: [row("p1", { history: "", diagnosis: "Synthetic", updatedAt: timestamp })],
    treatment: [row("p1", { treatmentPlan: "Synthetic plan", sessionsPlan: "", updatedAt: timestamp })],
    finance: [row("p1", { examFee: 100, medsCost: 0, payments: [], updatedAt: timestamp })],
    receptionNotes: [row("p1", { receptionNotes: "", updatedAt: timestamp })],
    bookings: [row("b1", validLinkedBooking({ patientId: "p1", updatedAt: timestamp }))],
    legacyPatientRecords: 0,
  };
  const result = auditPatientReadiness(input);
  assert.equal(result.invalid.bookings, 0);
  assert.equal(result.ready, true);
});
