import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { auditPatientReadiness } from "./readiness-audit.js";

initializeApp();
const db = getFirestore();

const ADMIN_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
const MAX_DOCS_PER_COLLECTION = 5000;
const MARKER_PATH = "ram_care_security_config/staffCollectionsV1";
const AUDIT_COLLECTIONS = {
  contacts: "ram_care_patient_contacts",
  admin: "ram_care_patient_admin",
  medical: "ram_care_patient_medical",
  treatment: "ram_care_patient_treatment",
  finance: "ram_care_patient_finance",
  receptionNotes: "ram_care_patient_reception_notes",
  bookings: "ram_care_bookings",
  legacy: "ram_care_patients",
};

async function readAuditCollection(name) {
  const snapshot = await db.collection(name).limit(MAX_DOCS_PER_COLLECTION + 1).get();
  if (snapshot.size > MAX_DOCS_PER_COLLECTION) {
    return { overLimit: true, rows: [], count: snapshot.size };
  }
  return {
    overLimit: false,
    count: snapshot.size,
    rows: snapshot.docs.map((record) => ({ id: record.id, data: record.data() })),
  };
}

async function closeReadinessGate() {
  await db.doc(MARKER_PATH).set({
    contactsReady: false,
    bookingsReady: false,
    medicalReady: false,
    treatmentReady: false,
  });
}

export const auditAndApproveStaffReadiness = onCall(async (request) => {
  if (!request.auth || request.auth.uid !== ADMIN_UID) {
    throw new HttpsError("permission-denied", "Only the configured clinic administrator may run this audit.");
  }

  let collections;
  try {
    collections = Object.fromEntries(await Promise.all(
      Object.entries(AUDIT_COLLECTIONS).map(async ([key, name]) => [key, await readAuditCollection(name)])
    ));
  } catch {
    try { await closeReadinessGate(); } catch { /* preserve the original unavailable error */ }
    throw new HttpsError("unavailable", "The server-side readiness audit could not complete; staff access remains closed.");
  }

  const overLimit = Object.values(collections).some((result) => result.overLimit);
  if (overLimit) {
    await closeReadinessGate();
    return {
      approved: false,
      reason: "collection_over_audit_limit",
      counts: Object.fromEntries(Object.entries(collections).map(([key, result]) => [key, result.count])),
      message: "At least one collection exceeds the safe audit limit; readiness remains closed.",
    };
  }

  const audit = auditPatientReadiness({
    contacts: collections.contacts.rows,
    admin: collections.admin.rows,
    medical: collections.medical.rows,
    treatment: collections.treatment.rows,
    finance: collections.finance.rows,
    receptionNotes: collections.receptionNotes.rows,
    bookings: collections.bookings.rows,
    legacyPatientRecords: collections.legacy.count,
  });
  const approved = audit.ready === true && audit.auditComplete === true;
  const marker = {
    contactsReady: approved,
    bookingsReady: approved,
    medicalReady: approved,
    treatmentReady: approved,
  };

  try {
    await db.doc(MARKER_PATH).set(marker);
  } catch {
    throw new HttpsError("unavailable", "The audit finished but the readiness marker could not be saved.");
  }

  return {
    approved,
    cleanLaunchReady: audit.cleanLaunchReady,
    counts: audit.counts,
    invalid: audit.invalid,
    incompletePatientSplits: audit.incompletePatientSplits,
    marker,
    message: approved
      ? "The full server-side audit passed."
      : "Server-side audit did not pass; staff readiness remains closed.",
  };
});
