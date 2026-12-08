import test from "node:test";
import assert from "node:assert/strict";
import { splitPatientBackup } from "../scripts/split-patient-backup.mjs";

test("splits a synthetic combined patient record into least-privilege documents", () => {
  const result = splitPatientBackup({
    patients: [{
      id: "patient-test-1",
      name: "Synthetic Patient",
      phone: "01000000000",
      address: "synthetic address",
      age: "40",
      job: "synthetic job",
      branch: "test",
      type: "synthetic specialty",
      doctor: "synthetic doctor",
      examFee: 150,
      stage: "synthetic stage",
      history: "synthetic medical history",
      diagnosis: "synthetic diagnosis",
      medsCost: 75,
      sessionsPlan: "four synthetic sessions",
      treatment: "synthetic treatment plan",
      receptionNotes: "please call before arrival",
      updatedAt: "2099-01-01T00:00:00.000Z",
    }],
    bookings: [{ id: "booking-1" }],
    sessions: [{ id: "session-1" }],
    subs: [],
    inventory: [],
  });

  assert.deepEqual(result.contacts, [{
    id: "patient-test-1",
    data: { name: "Synthetic Patient", phone: "01000000000" },
  }]);
  assert.deepEqual(result.medical, [{
    id: "patient-test-1",
    data: { history: "synthetic medical history", diagnosis: "synthetic diagnosis" },
  }]);
  assert.deepEqual(result.treatment, [{
    id: "patient-test-1",
    data: { treatmentPlan: "synthetic treatment plan", sessionsPlan: "four synthetic sessions" },
  }]);
  assert.deepEqual(result.finance, [{
    id: "patient-test-1",
    data: { examFee: 150, medsCost: 75 },
  }]);
  assert.deepEqual(result.receptionNotesForReview, [{
    id: "patient-test-1", data: { notes: "please call before arrival" },
  }]);
  assert.equal(result.report.acceptedPatientCount, 1);
  assert.equal(result.report.contactCount, 1);
  assert.equal(result.report.medicalCount, 1);
  assert.equal(result.report.treatmentCount, 1);
  assert.equal(result.report.financeCount, 1);
  assert.equal(result.report.receptionNotesForReviewCount, 1);
  assert.equal(result.report.inputCollectionCounts.bookings, 1);
  assert.deepEqual(result.bookings, []);
  assert.equal(result.report.inputBookingCount, 1);
  assert.equal(result.report.acceptedBookingCount, 0);
  assert.equal(result.report.blockedBookingRecords[0].reason, "invalid-booking-fields");

  // Contact docs contain only name/phone; diagnosis, finance, and notes are never copied there.
  assert.deepEqual(Object.keys(result.contacts[0].data).sort(), ["name", "phone"]);
});

test("blocks duplicate IDs, missing IDs and records with unknown fields instead of guessing", () => {
  const result = splitPatientBackup({
    patients: [
      { id: "duplicate", name: "A", phone: "01000000001" },
      { id: "duplicate", name: "B", phone: "01000000002" },
      { name: "Missing ID", phone: "01000000003" },
      { id: "unknown", name: "Unknown", phone: "01000000004", unexpectedClinicalField: "do not map" },
    ],
  });

  assert.equal(result.contacts.length, 0);
  assert.equal(result.report.acceptedPatientCount, 0);
  assert.deepEqual(result.report.duplicateIds, ["duplicate"]);
  assert.equal(result.report.blockedRecords.length, 4);
  assert.deepEqual(result.report.unknownFields, [{
    recordIndex: 4, id: "unknown", fields: ["unexpectedClinicalField"],
  }]);
});

test("flags incomplete contact records and invalid financial amounts for manual review", () => {
  const result = splitPatientBackup({
    patients: [
      { id: "missing-phone", name: "Synthetic", diagnosis: "test diagnosis" },
      { id: "bad-finance", name: "Synthetic", phone: "01000000005", examFee: -2 },
    ],
  });

  assert.equal(result.contacts.length, 1);
  assert.equal(result.medical.length, 1);
  assert.equal(result.finance.length, 0);
  assert.deepEqual(result.report.invalidContactRecords, [{
    recordIndex: 1, id: "missing-phone", missing: ["phone"],
  }]);
  assert.deepEqual(result.report.invalidFinanceRecords, [{
    recordIndex: 2, id: "bad-finance", fields: ["examFee"],
  }]);
});

test("blocks invalid Firestore document IDs and reports duplicate phone candidates without merging", () => {
  const result = splitPatientBackup({
    patients: [
      { id: "valid-1", name: "Synthetic A", phone: "01000000001" },
      { id: "valid-2", name: "Synthetic B", phone: "+20 1000000001" },
      { id: "not/a/document-id", name: "Synthetic C", phone: "01000000003" },
      { id: "__reserved__", name: "Synthetic D", phone: "01000000004" },
    ],
  });

  assert.equal(result.contacts.length, 2);
  assert.deepEqual(result.report.duplicatePhoneGroups, [{
    lastFourDigits: "0001",
    recordIds: ["valid-1", "valid-2"],
  }]);
  assert.deepEqual(result.report.invalidDocumentIds, [
    { recordIndex: 3, id: "not/a/document-id", reason: "invalid-firestore-document-id" },
    { recordIndex: 4, id: "__reserved__", reason: "invalid-firestore-document-id" },
  ]);
  assert.ok(result.report.blockedRecords.some(record => record.id === "not/a/document-id" && record.reason === "invalid-document-id"));
  assert.ok(result.report.blockedRecords.some(record => record.id === "__reserved__" && record.reason === "invalid-document-id"));
});

test("normalizes safe booking previews without retaining the legacy id field in the document body", () => {
  const result = splitPatientBackup({
    patients: [],
    bookings: [{
      id: "booking-test-1",
      name: "Synthetic Patient",
      phone: "01000000000",
      branch: "Main",
      visitType: "follow-up",
      date: "2026-12-09",
      time: "10:30",
      status: "مؤكد",
      arrived: false,
      updatedAt: "2026-12-08T10:00:00.000Z",
    }],
  });

  assert.deepEqual(result.bookings, [{
    id: "booking-test-1",
    data: {
      name: "Synthetic Patient",
      phone: "01000000000",
      branch: "Main",
      visitType: "follow-up",
      date: "2026-12-09",
      time: "10:30",
      status: "مؤكد",
      arrived: false,
      updatedAt: "2026-12-08T10:00:00.000Z",
    },
  }]);
  assert.equal(Object.hasOwn(result.bookings[0].data, "id"), false);
  assert.equal(result.report.bookingCount, 1);
  assert.equal(result.report.acceptedBookingCount, 1);
});

test("blocks malformed, duplicate-ID and unknown-field bookings instead of guessing", () => {
  const result = splitPatientBackup({
    patients: [],
    bookings: [
      { id: "duplicate", name: "A", phone: "01000000001", branch: "Main", visitType: "exam", date: "2026-12-09", time: "10:00", status: "مؤكد", arrived: false, updatedAt: "2026-12-08T10:00:00.000Z" },
      { id: "duplicate", name: "B", phone: "01000000002", branch: "Main", visitType: "exam", date: "2026-12-09", time: "10:30", status: "مؤكد", arrived: false, updatedAt: "2026-12-08T10:00:00.000Z" },
      { id: "malformed", name: "C", phone: "01000000003", branch: "Main", visitType: "exam", date: "2099-99-99", time: "25:90", status: "مؤكد", arrived: false, updatedAt: "not-a-date" },
      { id: "unknown", name: "D", phone: "01000000004", branch: "Main", visitType: "exam", date: "2026-12-09", time: "10:00", status: "مؤكد", arrived: false, updatedAt: "2026-12-08T10:00:00.000Z", diagnosis: "must not leak" },
      { id: "bad/id", name: "E", phone: "01000000005", branch: "Main", visitType: "exam", date: "2026-12-09", time: "10:00", status: "مؤكد", arrived: false, updatedAt: "2026-12-08T10:00:00.000Z" },
    ],
  });

  assert.deepEqual(result.report.duplicateBookingIds, ["duplicate"]);
  assert.equal(result.bookings.length, 0);
  assert.ok(result.report.blockedBookingRecords.some(record => record.id === "duplicate" && record.reason === "duplicate-id"));
  assert.ok(result.report.blockedBookingRecords.some(record => record.id === "malformed" && record.reason === "invalid-booking-fields"));
  assert.ok(result.report.unknownBookingFields.some(record => record.id === "unknown" && record.fields.includes("diagnosis")));
  assert.ok(result.report.invalidBookingIds.some(record => record.id === "bad/id"));
});

test("rejects non-object backups and a missing patients array", () => {
  assert.throws(() => splitPatientBackup(null), /Backup must be a JSON object/);
  assert.throws(() => splitPatientBackup({}), /must contain a patients array/);
});
