import test from "node:test";
import assert from "node:assert/strict";
import { validateMigrationReadiness } from "../scripts/validate-migration-readiness.mjs";

function cleanReport() {
  return {
    inputPatientCount: 1,
    acceptedPatientCount: 1,
    contactCount: 1,
    inputBookingCount: 1,
    acceptedBookingCount: 1,
    bookingCount: 1,
    duplicateIds: [],
    invalidDocumentIds: [],
    invalidPatientFields: [],
    blockedRecords: [],
    invalidContactRecords: [],
    unknownFields: [],
    duplicatePhoneGroups: [],
    duplicateBookingIds: [],
    invalidBookingIds: [],
    blockedBookingRecords: [],
    invalidBookings: [],
    invalidBookingFields: [],
    unknownBookingFields: [],
    invalidFinanceRecords: [],
    receptionNotesForReviewCount: 0,
    adminFieldsForReviewCount: 0,
    inputCollectionCounts: { sessions: 0, subs: 0, inventory: 0 },
  };
}

test("clean synthetic report passes staff collection and release gates", () => {
  const result = validateMigrationReadiness(cleanReport());
  assert.equal(result.staffCollectionsReady, true);
  assert.equal(result.collections.contacts.ready, true);
  assert.equal(result.collections.bookings.ready, true);
  assert.equal(result.productionReleaseReady, true);
});

test("an empty dataset does not automatically approve staff readiness", () => {
  const report = cleanReport();
  report.inputPatientCount = 0;
  report.acceptedPatientCount = 0;
  report.contactCount = 0;
  report.inputBookingCount = 0;
  report.acceptedBookingCount = 0;
  report.bookingCount = 0;

  const result = validateMigrationReadiness(report);
  assert.equal(result.collections.contacts.ready, false);
  assert.equal(result.collections.bookings.ready, false);
  assert.equal(result.staffCollectionsReady, false);
  assert.equal(result.productionReleaseReady, false);
  assert.ok(result.collections.contacts.reasons.includes("no-records-to-audit"));
  assert.ok(result.collections.bookings.reasons.includes("no-records-to-audit"));
});

test("duplicate IDs and repeated phone candidates keep contacts readiness closed", () => {
  const report = cleanReport();
  report.duplicateIds = ["synthetic-duplicate"];
  report.duplicatePhoneGroups = [{ lastFourDigits: "0901", recordIds: ["p1", "p2"] }];
  const result = validateMigrationReadiness(report);
  assert.equal(result.collections.contacts.ready, false);
  assert.equal(result.staffCollectionsReady, false);
  assert.equal(result.productionReleaseReady, false);
  assert.ok(result.collections.contacts.reasons.includes("duplicateIds"));
});

test("unknown fields and malformed records keep the relevant collection gate closed", () => {
  const report = cleanReport();
  report.inputBookingCount = 2;
  report.acceptedBookingCount = 1;
  report.bookingCount = 1;
  report.unknownBookingFields = [{ id: "synthetic-booking", fields: ["diagnosis"] }];
  const result = validateMigrationReadiness(report);
  assert.equal(result.collections.bookings.ready, false);
  assert.ok(result.collections.bookings.reasons.includes("input-accepted-count-mismatch"));
  assert.ok(result.collections.bookings.reasons.includes("unknownBookingFields"));
});

test("manual-review queues and un-migrated legacy side collections block production release", () => {
  const report = cleanReport();
  report.receptionNotesForReviewCount = 1;
  report.adminFieldsForReviewCount = 2;
  report.inputCollectionCounts.sessions = 3;
  const result = validateMigrationReadiness(report);
  assert.equal(result.staffCollectionsReady, true);
  assert.equal(result.productionReleaseReady, false);
  assert.ok(result.manualReviewReasons.includes("receptionNotes"));
  assert.ok(result.manualReviewReasons.includes("adminFields"));
  assert.ok(result.manualReviewReasons.includes("sessionsNotMigrated"));
});

test("missing or inconsistent reconciliation counts fail closed", () => {
  const report = cleanReport();
  report.contactCount = 0;
  const result = validateMigrationReadiness(report);
  assert.equal(result.collections.contacts.ready, false);
  assert.equal(result.productionReleaseReady, false);
});

test("invalid report input is rejected", () => {
  assert.throws(() => validateMigrationReadiness(null), /must be an object/);
});

test("missing report arrays and review counters fail closed", () => {
  const report = cleanReport();
  delete report.unknownFields;
  delete report.receptionNotesForReviewCount;
  const result = validateMigrationReadiness(report);
  assert.equal(result.collections.contacts.ready, false);
  assert.equal(result.productionReleaseReady, false);
  assert.ok(result.collections.contacts.reasons.includes("missing-array:unknownFields"));
  assert.ok(result.manualReviewReasons.includes("receptionNotes"));
});
