/**
 * Readiness gate for the local migration preview report.
 * Pure validation only: no Firebase connection, credentials, or database writes.
 * Collection readiness is separate from overall release readiness.
 */
const ARRAY_BLOCKERS = {
  patients: [
    "duplicateIds",
    "invalidDocumentIds",
    "invalidPatientFields",
    "blockedRecords",
    "invalidContactRecords",
    "unknownFields",
    "duplicatePhoneGroups",
  ],
  bookings: [
    "duplicateBookingIds",
    "invalidBookingIds",
    "blockedBookingRecords",
    "invalidBookings",
    "invalidBookingFields",
    "unknownBookingFields",
  ],
};

function list(report, key) {
  return Array.isArray(report?.[key]) ? report[key] : [];
}

function collectionReady(report, kind) {
  const inputCount = kind === "patients"
    ? report?.inputPatientCount
    : report?.inputBookingCount;
  const acceptedCount = kind === "patients"
    ? report?.acceptedPatientCount
    : report?.acceptedBookingCount;
  const reasons = [];

  if (!Number.isInteger(inputCount) || inputCount < 0) reasons.push("invalid-input-count");
  if (!Number.isInteger(acceptedCount) || acceptedCount !== inputCount) reasons.push("input-accepted-count-mismatch");

  for (const key of ARRAY_BLOCKERS[kind]) {
    if (list(report, key).length) reasons.push(key);
  }

  if (kind === "patients" && report?.contactCount !== inputCount) {
    reasons.push("contact-count-mismatch");
  }
  if (kind === "bookings" && report?.bookingCount !== inputCount) {
    reasons.push("booking-count-mismatch");
  }

  return { ready: reasons.length === 0, reasons };
}

export function validateMigrationReadiness(report) {
  if (!report || typeof report !== "object" || Array.isArray(report)) {
    throw new TypeError("Migration report must be an object.");
  }

  const patients = collectionReady(report, "patients");
  const bookings = collectionReady(report, "bookings");

  const manualReview = {
    receptionNotes: Number(report.receptionNotesForReviewCount ?? 0),
    adminFields: Number(report.adminFieldsForReviewCount ?? 0),
    invalidFinanceRecords: list(report, "invalidFinanceRecords").length,
    sessionsNotMigrated: Number(report.inputCollectionCounts?.sessions ?? 0),
    subscriptionsNotMigrated: Number(report.inputCollectionCounts?.subs ?? 0),
    inventoryNotMigrated: Number(report.inputCollectionCounts?.inventory ?? 0),
  };
  const manualReviewReasons = Object.entries(manualReview)
    .filter(([, count]) => !Number.isFinite(count) || count !== 0)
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
