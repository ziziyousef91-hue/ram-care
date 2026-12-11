import { initializeApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";

initializeApp();
const db = getFirestore();

const ADMIN_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
const MAX_DOCS_PER_COLLECTION = 5000;
const MARKER_PATH = "ram_care_security_config/staffCollectionsV1";

function hasOnlyKeys(data, allowed, required = []) {
  const keys = Object.keys(data ?? {});
  return keys.every((key) => allowed.includes(key))
    && required.every((key) => Object.hasOwn(data ?? {}, key));
}
function isBoundedString(value, max, allowEmpty = false) {
  return typeof value === "string" && value.length <= max
    && (allowEmpty || value.trim().length > 0);
}
function isUpdatedAt(value) {
  return value === undefined || value instanceof Timestamp
    || (typeof value === "string" && value.length <= 100);
}
function isContact(data) {
  return hasOnlyKeys(data, ["name", "phone", "updatedAt"], ["name", "phone"])
    && isBoundedString(data.name, 150)
    && isBoundedString(data.phone, 30)
    && isUpdatedAt(data.updatedAt);
}
function isRealCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function isBooking(data) {
  return hasOnlyKeys(data,
    ["name", "phone", "branch", "visitType", "date", "time", "status", "arrived", "updatedAt"],
    ["name", "phone", "branch", "visitType", "date", "time", "status"])
    && isBoundedString(data.name, 150)
    && isBoundedString(data.phone, 30)
    && isBoundedString(data.branch, 120)
    && isBoundedString(data.visitType, 80)
    && isRealCalendarDate(data.date)
    && typeof data.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(data.time)
    && isBoundedString(data.status, 80, true)
    && (data.arrived === undefined || typeof data.arrived === "boolean")
    && isUpdatedAt(data.updatedAt);
}
function isMedical(data) {
  return hasOnlyKeys(data, ["history", "diagnosis", "clinicalNotes", "updatedAt", "updatedBy"])
    && ["history", "diagnosis", "clinicalNotes"].every((key) =>
      data[key] === undefined || isBoundedString(data[key], 10000, true))
    && isUpdatedAt(data.updatedAt)
    && (data.updatedBy === undefined || isBoundedString(data.updatedBy, 200));
}
function isTreatment(data) {
  return hasOnlyKeys(data, ["medicationPlan", "treatmentPlan", "sessionsPlan", "updatedAt", "updatedBy"])
    && ["medicationPlan", "treatmentPlan"].every((key) =>
      data[key] === undefined || isBoundedString(data[key], 10000, true))
    && (data.sessionsPlan === undefined || isBoundedString(data.sessionsPlan, 5000, true))
    && isUpdatedAt(data.updatedAt)
    && (data.updatedBy === undefined || isBoundedString(data.updatedBy, 200));
}

const COLLECTIONS = [
  { key: "contactsReady", name: "ram_care_patient_contacts", validate: isContact },
  { key: "bookingsReady", name: "ram_care_bookings", validate: isBooking },
  { key: "medicalReady", name: "ram_care_patient_medical", validate: isMedical },
  { key: "treatmentReady", name: "ram_care_patient_treatment", validate: isTreatment },
];

async function auditCollection({ name, validate }) {
  const snapshot = await db.collection(name).limit(MAX_DOCS_PER_COLLECTION + 1).get();
  if (snapshot.size > MAX_DOCS_PER_COLLECTION) {
    return { ready: false, reason: "collection_over_audit_limit", count: snapshot.size };
  }
  let invalidCount = 0;
  for (const doc of snapshot.docs) {
    if (!validate(doc.data())) invalidCount += 1;
  }
  return {
    ready: invalidCount === 0,
    reason: invalidCount === 0 ? "schema_valid" : "invalid_documents",
    count: snapshot.size,
    invalidCount,
  };
}

// The callable is the only intended client entry point for readiness approval.
// Admin SDK writes bypass Firestore Rules; ordinary client writes are denied by rules.
export const auditAndApproveStaffReadiness = onCall(async (request) => {
  if (!request.auth || request.auth.uid !== ADMIN_UID) {
    throw new HttpsError("permission-denied", "Only the configured clinic administrator may run this audit.");
  }

  const results = {};
  let allReady = true;
  try {
    for (const collection of COLLECTIONS) {
      const result = await auditCollection(collection);
      results[collection.key] = result;
      allReady = allReady && result.ready;
    }
  } catch {
    // A failed/incomplete server read must never leave the gate open.
    const closed = Object.fromEntries(COLLECTIONS.map(({ key }) => [key, false]));
    await db.doc(MARKER_PATH).set(closed);
    throw new HttpsError("unavailable", "Readiness audit could not complete; staff access remains closed.");
  }

  const marker = Object.fromEntries(COLLECTIONS.map(({ key }) => [key, allReady && results[key].ready]));
  await db.doc(MARKER_PATH).set(marker);

  return {
    approved: allReady,
    collections: results,
    marker,
    message: allReady
      ? "All audited collections passed server-side schema checks."
      : "Readiness was not approved. Invalid or over-limit collections remain closed.",
  };
});
