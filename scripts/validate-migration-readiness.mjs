/**
 * Readiness gate for the local migration preview report.
 * Pure validation only: no Firebase connection, credentials, or database writes.
 * Collection readiness is separate from overall release readiness.
 */
const ARRAY_BLOCKERS = {
  patients: [
    "duplicateIds", "invalidDocumentIds", "invalidPatientFields", "blockedRecords",
    "invalidContactRecords", "unknownFields", "duplicatePhoneGroups",
  ],
  bookings: [
    "duplicateBookingIds", "invalidBookingIds", "blockedBookingRecords",
    "invalidBookings", "invalidBookingFields", "unknownBookingFields",
  ],
};

function list(report, key) {
  return Array.isArray(report?.[key]) ? report[key] : null;
}

function collectionReady(report, kind) {
  const inputCount = kind === "patients" ? report?.inputPatientCount : report?.inputBookingCount;
  const acceptedCount = kind === "patients" ? report?.acceptedPatientCount : report?.acceptedBookingCount;
  const reasons = [];

  if (!Number.isInteger(inputCount) || inputCount < 0) reasons.push("invalid-input-count");
  // An empty collection provides no records to structurally audit. It must not
  // become an automatic staff-readiness approval; require a separate human review.
  if (inputCount === 0) reasons.push("no-records-to-audit");
  if (!Number.isInteger(acceptedCount) || acceptedCount !== inputCount) reasons.push("input-accepted-count-mismatch");

  for (const key of ARRAY_BLOCKERS[kind]) {
    const entries = list(report, key);
    if (entries === null) reasons.push("missing-array:" + key);
    else if (entries.length) reasons.push(key);
  }

  const reconciledCount = kind === "patients" ? report?.contactCount : report?.bookingCount;
  if (!Number.isInteger(reconciledCount) || reconciledCount !== inputCount) {
    reasons.push(kind === "patients" ? "contact-count-mismatch" : "booking-count-mismatch");
  }

  return { ready: reasons.length === 0, reasons };
}

function countIsZero(value) {
  return Number.isInteger(value) && value === 0;
}

export function validateMigrationReadiness(report) {
  if (!report || typeof report !== "object" || Array.isArray(report)) {
    throw new TypeError("Migration report must be an object.");
  }

  const patients = collectionReady(report, "patients");
  const bookings = collectionReady(report, "bookings");

  const invalidFinanceRecords = list(report, "invalidFinanceRecords");
  const sideCounts = report.inputCollectionCounts;
  const manualReview = {
    receptionNotes: report.receptionNotesForReviewCount,
    adminFields: report.adminFieldsForReviewCount,
    invalidFinanceRecords: invalidFinanceRecords === null ? null : invalidFinanceRecords.length,
    sessionsNotMigrated: sideCounts?.sessions,
    subscriptionsNotMigrated: sideCounts?.subs,
    inventoryNotMigrated: sideCounts?.inventory,
  };
  const manualReviewReasons = Object.entries(manualReview)
    .filter(([, count]) => !countIsZero(count))
    .map(([key]) => key);

  const staffCollectionsReady = patients.ready && bookings.ready;
  const productionReleaseReady = staffCollectionsReady && manualReviewReasons.length === 0;

  return {
    staffCollectionsReady,
    collections: { contacts: patients, bookings },
    productionReleaseReady,
    manualReview,
    manualReviewReasons,
    explanation: productionReleaseReady
      ? "All report checks passed. This result is not authorization to deploy rules or write production data."
      : "Not ready. Keep staff readiness flags closed and do not migrate or write production data.",
  };
}
