const DEFAULT_MAX_DOCS_PER_COLLECTION = 5000;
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

export function createReadinessHandler({
  db,
  auth,
  HttpsError,
  auditPatientReadiness,
  maxDocsPerCollection = DEFAULT_MAX_DOCS_PER_COLLECTION,
}) {
  async function readAuditCollection(name) {
    const snapshot = await db.collection(name).limit(maxDocsPerCollection + 1).get();
    if (snapshot.size > maxDocsPerCollection) {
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

  return async function auditAndApproveStaffReadiness(request) {
    if (!request?.auth || request.auth.token?.admin !== true || typeof request.auth.uid !== "string") {
      throw new HttpsError("permission-denied", "Only an administrator with the trusted Firebase Auth admin claim may run this audit.");
    }
    if (!auth || typeof auth.getUser !== "function") {
      throw new HttpsError("internal", "Current administrator verification is unavailable; staff access remains closed.");
    }
    let caller;
    try {
      caller = await auth.getUser(request.auth.uid);
    } catch {
      throw new HttpsError("unauthenticated", "The administrator account could not be verified.");
    }
    if (caller.disabled === true || caller.customClaims?.admin !== true) {
      throw new HttpsError("permission-denied", "Current administrator access has been revoked or disabled.");
    }
    const adminMarker = await db.doc("ram_care_admin_access/" + request.auth.uid).get();
    if (adminMarker.exists && adminMarker.data()?.active !== true) {
      throw new HttpsError("permission-denied", "This administrator account has been revoked.");
    }

    let collections;
    try {
      collections = Object.fromEntries(await Promise.all(
        Object.entries(AUDIT_COLLECTIONS).map(async ([key, name]) => [key, await readAuditCollection(name)])
      ));
    } catch {
      try {
        await closeReadinessGate();
      } catch {
        throw new HttpsError("unavailable", "The audit could not complete and the readiness marker could not be closed. Keep staff access disabled until the marker is verified.");
      }
      throw new HttpsError("unavailable", "The server-side audit could not complete; the readiness gate was closed.");
    }

    const overLimit = Object.values(collections).some((result) => result.overLimit);
    if (overLimit) {
      try {
        await closeReadinessGate();
      } catch {
        throw new HttpsError("unavailable", "A collection exceeds the audit limit and the readiness marker could not be closed. Keep staff access disabled until the marker is verified.");
      }
      return {
        approved: false,
        reason: "collection_over_audit_limit",
        counts: Object.fromEntries(Object.entries(collections).map(([key, result]) => [key, result.count])),
        message: "At least one collection exceeds the safe audit limit; readiness was closed.",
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
      throw new HttpsError("unavailable", "The audit finished but the readiness marker could not be saved. Verify the marker before enabling staff access.");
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
  };
}
