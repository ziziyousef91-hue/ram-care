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
      { id: "coerced-finance", name: "Synthetic", phone: "01000000006", examFee: [] },
    ],
  });

  assert.equal(result.contacts.length, 2);
  assert.equal(result.medical.length, 1);
  assert.equal(result.finance.length, 0);
  assert.deepEqual(result.report.invalidContactRecords, [{
    recordIndex: 1, id: "missing-phone", missing: ["phone"],
  }]);
  assert.deepEqual(result.report.invalidFinanceRecords, [
    { recordIndex: 2, id: "bad-finance", fields: ["examFee"] },
    { recordIndex: 3, id: "coerced-finance", fields: ["examFee"] },
  ]);
});

test("blocks known fields with malformed types instead of coercing them to lossy strings", () => {
  const result = splitPatientBackup({
    patients: [
      { id: "bad-history", name: "Synthetic", phone: "01000000601", history: { episodes: ["must preserve"] } },
      { id: "bad-treatment", name: "Synthetic", phone: "01000000602", treatment: ["must", "not", "flatten"] },
      { id: "bad-name", name: { first: "Synthetic" }, phone: "01000000603" },
      { id: "bad-age", name: "Synthetic", phone: "01000000604", age: { years: 30 } },
      { id: "good-record", name: "Synthetic Good", phone: "01000000605", history: "safe history" },
    ],
  });

  assert.equal(result.report.acceptedPatientCount, 1);
  assert.deepEqual(result.contacts, [{ id: "good-record", data: { name: "Synthetic Good", phone: "01000000605" } }]);
  assert.deepEqual(result.medical, [{ id: "good-record", data: { history: "safe history" } }]);
  assert.equal(result.treatment.some(item => ["bad-history", "bad-treatment", "bad-name", "bad-age"].includes(item.id)), false);
  assert.deepEqual(result.report.invalidPatientFields.map(item => ({ id: item.id, fields: item.fields })), [
    { id: "bad-history", fields: ["history"] },
    { id: "bad-treatment", fields: ["treatment"] },
    { id: "bad-name", fields: ["name"] },
    { id: "bad-age", fields: ["age"] },
  ]);
  assert.ok(result.report.blockedRecords.every(record => record.reason === "invalid-known-field-values"));
});

test("invalid IDs are not silently coerced to strings", () => {
  const result = splitPatientBackup({
    patients: [{ id: 123, name: "Synthetic Patient", phone: "01000000606" }],
    bookings: [{ id: 456, name: "Synthetic Patient", phone: "01000000607" }],
  });

  assert.equal(result.contacts.length, 0);
  assert.equal(result.bookings.length, 0);
  assert.deepEqual(result.report.invalidDocumentIds, [
    { recordIndex: 1, id: "123", reason: "invalid-firestore-document-id" },
  ]);
  assert.deepEqual(result.report.invalidBookingIds, [
    { recordIndex: 1, id: "456", reason: "invalid-firestore-document-id" },
  ]);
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

test("blocks wrong-typed legacy booking fields instead of coercing them to strings", () => {
  const result = splitPatientBackup({
    patients: [],
    bookings: [
      { id: "object-name", name: { given: "Synthetic" }, phone: "01000000701", branch: "Main", visitType: "exam", date: "2026-12-09", time: "10:00", status: "مؤكد", arrived: false, updatedAt: "2026-12-08T10:00:00.000Z" },
      { id: "numeric-phone", name: "Synthetic", phone: 10000000702, branch: "Main", visitType: "exam", date: "2026-12-09", time: "10:30", status: "مؤكد", arrived: false, updatedAt: "2026-12-08T10:00:00.000Z" },
      { id: "string-arrived", name: "Synthetic", phone: "01000000703", branch: "Main", visitType: "exam", date: "2026-12-09", time: "11:00", status: "مؤكد", arrived: "false", updatedAt: "2026-12-08T10:00:00.000Z" },
      { id: "clean-booking", name: "Synthetic", phone: "01000000704", branch: "Main", visitType: "exam", date: "2026-12-09", time: "11:30", status: "مؤكد", arrived: false, updatedAt: "2026-12-08T10:00:00.000Z" },
    ],
  });

  assert.deepEqual(result.bookings.map(item => item.id), ["clean-booking"]);
  assert.deepEqual(result.report.invalidBookingFields.map(item => ({ id: item.id, fields: item.fields })), [
    { id: "object-name", fields: ["name"] },
    { id: "numeric-phone", fields: ["phone"] },
    { id: "string-arrived", fields: ["arrived"] },
  ]);
  assert.ok(result.report.blockedBookingRecords
    .filter(item => item.id !== "clean-booking")
    .every(item => item.reason === "invalid-known-field-values"));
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


test("local synthetic migration rehearsal reconciles split counts, IDs, allowlists and manual-review records", () => {
  const backup = {
    patients: [
      {
        id: "patient-a",
        name: "Synthetic Patient A",
        phone: "01000000111",
        address: "Synthetic address only",
        age: 40,
        job: "Synthetic job",
        branch: "Synthetic branch",
        type: "Synthetic specialty",
        doctor: "Synthetic doctor",
        examFee: 200,
        stage: "Synthetic stage",
        history: "Synthetic history",
        diagnosis: "Synthetic diagnosis",
        medsCost: 35,
        sessionsPlan: "3 synthetic sessions",
        treatment: "Synthetic treatment plan",
        receptionNotes: "Synthetic note for manual review",
        updatedAt: "2099-01-01T00:00:00.000Z",
      },
      { id: "patient-b", name: "Synthetic Patient B", phone: "+20 1000000111" },
      { id: "duplicate", name: "Synthetic Duplicate A", phone: "01000000222" },
      { id: "duplicate", name: "Synthetic Duplicate B", phone: "01000000333" },
      { id: "unknown", name: "Synthetic Unknown", phone: "01000000444", unexpectedClinicalField: "must be blocked" },
      { id: "invalid/id", name: "Synthetic Invalid ID", phone: "01000000555" },
    ],
    bookings: [
      {
        id: "booking-clean",
        name: "Synthetic Patient A",
        phone: "01000000111",
        branch: "Synthetic branch",
        visitType: "exam",
        date: "2099-01-01",
        time: "07:00 م",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2098-12-01T10:00:00.000Z",
      },
      {
        id: "booking-duplicate",
        name: "Synthetic Patient A",
        phone: "01000000111",
        branch: "Synthetic branch",
        visitType: "exam",
        date: "2099-01-02",
        time: "10:00",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2098-12-01T10:00:00.000Z",
      },
      {
        id: "booking-duplicate",
        name: "Synthetic Patient B",
        phone: "01000000111",
        branch: "Synthetic branch",
        visitType: "exam",
        date: "2099-01-02",
        time: "10:30",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2098-12-01T10:00:00.000Z",
      },
      {
        id: "booking-malformed",
        name: "Synthetic Patient A",
        phone: "01000000111",
        branch: "Synthetic branch",
        visitType: "exam",
        date: "2099-02-30",
        time: "25:00",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2098-12-01T10:00:00.000Z",
      },
      {
        id: "booking-unknown",
        name: "Synthetic Patient A",
        phone: "01000000111",
        branch: "Synthetic branch",
        visitType: "exam",
        date: "2099-01-03",
        time: "11:00",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2098-12-01T10:00:00.000Z",
        diagnosis: "must never enter reception bookings",
      },
      {
        id: "booking/bad",
        name: "Synthetic Patient A",
        phone: "01000000111",
        branch: "Synthetic branch",
        visitType: "exam",
        date: "2099-01-03",
        time: "11:00",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2098-12-01T10:00:00.000Z",
      },
    ],
    sessions: [{ id: "session-synthetic-1" }, { id: "session-synthetic-2" }],
    subs: [{ id: "subscription-synthetic-1" }],
    inventory: [{ id: "inventory-synthetic-1" }],
  };

  const result = splitPatientBackup(backup);

  // Every accepted domain must reconcile to the preview report and preserve IDs.
  assert.equal(result.report.inputPatientCount, 6);
  assert.equal(result.report.acceptedPatientCount, 2);
  assert.equal(result.report.contactCount, 2);
  assert.equal(result.report.medicalCount, 1);
  assert.equal(result.report.treatmentCount, 1);
  assert.equal(result.report.financeCount, 1);
  assert.equal(result.report.receptionNotesForReviewCount, 1);
  assert.equal(result.report.adminFieldsForReviewCount, 1);
  assert.deepEqual(result.contacts.map(item => item.id), ["patient-a", "patient-b"]);
  assert.deepEqual(result.medical.map(item => item.id), ["patient-a"]);
  assert.deepEqual(result.treatment.map(item => item.id), ["patient-a"]);
  assert.deepEqual(result.finance.map(item => item.id), ["patient-a"]);

  // Repeated phones remain separate patients and are only reported for manual review.
  assert.deepEqual(result.report.duplicatePhoneGroups, [{
    lastFourDigits: "0111",
    recordIds: ["patient-a", "patient-b"],
  }]);
  assert.deepEqual(result.report.duplicateIds, ["duplicate"]);
  assert.deepEqual(result.report.invalidDocumentIds, [{
    recordIndex: 6, id: "invalid/id", reason: "invalid-firestore-document-id",
  }]);
  assert.ok(result.report.unknownFields.some(item => item.id === "unknown"
    && item.fields.includes("unexpectedClinicalField")));

  // Sensitive/admin fields cannot leak into the reception contact or booking payload.
  for (const item of result.contacts) {
    assert.deepEqual(Object.keys(item.data).sort(), ["name", "phone"]);
    assert.equal(Object.hasOwn(item.data, "diagnosis"), false);
    assert.equal(Object.hasOwn(item.data, "address"), false);
  }
  assert.deepEqual(Object.keys(result.medical[0].data).sort(), ["diagnosis", "history"]);
  assert.deepEqual(Object.keys(result.treatment[0].data).sort(), ["sessionsPlan", "treatmentPlan"]);
  assert.deepEqual(Object.keys(result.finance[0].data).sort(), ["examFee", "medsCost"]);
  assert.deepEqual(Object.keys(result.receptionNotesForReview[0].data), ["notes"]);
  assert.ok(result.adminFieldsForReview.some(item => item.id === "patient-a"));

  // Only the one fully valid booking survives; the rest are reported, never guessed.
  assert.equal(result.report.inputBookingCount, 6);
  assert.equal(result.report.acceptedBookingCount, 1);
  assert.equal(result.report.bookingCount, 1);
  assert.deepEqual(result.bookings.map(item => item.id), ["booking-clean"]);
  assert.equal(result.bookings[0].data.time, "19:00",
    "known Arabic 12-hour booking times should normalize to canonical 24-hour storage");
  assert.deepEqual(Object.keys(result.bookings[0].data).sort(), [
    "arrived", "branch", "date", "name", "phone", "status", "time", "updatedAt", "visitType",
  ]);
  assert.deepEqual(result.report.duplicateBookingIds, ["booking-duplicate"]);
  assert.ok(result.report.invalidBookings.some(item => item.id === "booking-malformed"
    && item.invalid.includes("date") && item.invalid.includes("time")));
  assert.ok(result.report.unknownBookingFields.some(item => item.id === "booking-unknown"
    && item.fields.includes("diagnosis")));
  assert.ok(result.report.invalidBookingIds.some(item => item.id === "booking/bad"));

  // Non-migrated domains are counted but never emitted as new collections by this preview tool.
  assert.deepEqual(result.report.inputCollectionCounts, {
    bookings: 6,
    sessions: 2,
    subs: 1,
    inventory: 1,
  });
  assert.equal(Object.hasOwn(result, "sessions"), false);
  assert.equal(Object.hasOwn(result, "subs"), false);
  assert.equal(Object.hasOwn(result, "inventory"), false);
  assert.equal(result.report.notes.some(note => note.includes("No Firebase connection")), true);
});
