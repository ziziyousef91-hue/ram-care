import test from "node:test";
import assert from "node:assert/strict";
import { auditPatientReadiness, isPatientAuditRecordValid } from "../public/patient-readiness-audit.js";

const timestamp = "2026-12-10T07:00:00.000Z";
function validGroups() {
  const row = (id, data) => ({ id, data });
  return {
    contacts: [row("p1", { name: "Synthetic Patient", phone: "01000000000", updatedAt: timestamp })],
    admin: [row("p1", {
      address: "", age: "30", job: "", branch: "Test", type: "Nutrition",
      doctor: "Synthetic Doctor", stage: "New", updatedAt: timestamp
    })],
    medical: [row("p1", { history: "", diagnosis: "Synthetic", updatedAt: timestamp })],
    treatment: [row("p1", { treatmentPlan: "Synthetic plan", sessionsPlan: "", updatedAt: timestamp })],
    finance: [row("p1", { examFee: 100, medsCost: 0, payments: [], updatedAt: timestamp })],
    receptionNotes: [row("p1", { receptionNotes: "", updatedAt: timestamp })],
    bookings: [row("b1", {
      name: "Synthetic Patient", phone: "01000000000", branch: "Test", visitType: "Exam",
      date: "2099-01-01", time: "10:30", status: "Pending", arrived: false, updatedAt: timestamp
    })],
    legacyPatientRecords: 0
  };
}

test("a complete, schema-safe split record set passes the read-only readiness audit", () => {
  const result = auditPatientReadiness(validGroups());
  assert.equal(result.ready, true);
  assert.equal(result.noPatientRecords, false);
  assert.equal(result.incompletePatientSplits, 0);
  assert.deepEqual(result.invalid, {
    contacts: 0, admin: 0, medical: 0, treatment: 0, finance: 0, receptionNotes: 0, bookings: 0
  });
});

test("a contact cannot pass when private clinical fields are mixed into it", () => {
  const input = validGroups();
  input.contacts[0].data.diagnosis = "Synthetic private data";
  const result = auditPatientReadiness(input);
  assert.equal(result.ready, false);
  assert.equal(result.invalid.contacts, 1);
});

test("missing split documents are counted without returning patient IDs", () => {
  const input = validGroups();
  input.treatment = [];
  const result = auditPatientReadiness(input);
  assert.equal(result.ready, false);
  assert.equal(result.incompletePatientSplits, 1);
  assert.equal(Object.hasOwn(result, "patientIds"), false);
});

test("legacy combined records prevent a ready result", () => {
  const input = validGroups();
  input.legacyPatientRecords = 2;
  const result = auditPatientReadiness(input);
  assert.equal(result.ready, false);
  assert.equal(result.counts.legacyPatientRecords, 2);
});

test("invalid booking schema and invalid dates are flagged", () => {
  const input = validGroups();
  input.bookings[0].data.diagnosis = "Must not be in a booking";
  input.bookings[0].data.date = "not-a-date";
  const result = auditPatientReadiness(input);
  assert.equal(result.ready, false);
  assert.equal(result.invalid.bookings, 1);
});

test("duplicate payment identifiers and malformed finance records fail the audit", () => {
  const input = validGroups();
  const payment = {
    id: "pay_same", amount: 50, date: "2099-01-01", method: "Cash",
    reference: "", note: "", createdAt: timestamp, createdBy: "synthetic-admin"
  };
  input.finance[0].data.payments = [payment, { ...payment }];
  const result = auditPatientReadiness(input);
  assert.equal(result.ready, false);
  assert.equal(result.invalid.finance, 1);
});

test("an explicitly verified empty database is ready for a clean first launch", () => {
  const result = auditPatientReadiness({
    contacts: [],
    admin: [],
    medical: [],
    treatment: [],
    finance: [],
    receptionNotes: [],
    bookings: [],
    legacyPatientRecords: 0,
  });
  assert.equal(result.ready, true);
  assert.equal(result.cleanLaunchReady, true);
  assert.equal(result.auditComplete, true);
  assert.equal(result.noPatientRecords, true);
  assert.equal(result.incompletePatientSplits, 0);
  assert.deepEqual(result.invalid, {
    contacts: 0, admin: 0, medical: 0, treatment: 0, finance: 0, receptionNotes: 0, bookings: 0
  });
});

test("missing read results are not treated as proof that the database is empty", () => {
  const result = auditPatientReadiness({});
  assert.equal(result.ready, false);
  assert.equal(result.cleanLaunchReady, false);
  assert.equal(result.auditComplete, false);
  assert.equal(result.noPatientRecords, true);
  assert.equal(result.incompletePatientSplits, 0);
});

test("a clean launch cannot pass if a booking exists without patient records", () => {
  const input = {
    contacts: [],
    admin: [],
    medical: [],
    treatment: [],
    finance: [],
    receptionNotes: [],
    bookings: [{
      id: "booking-1",
      data: {
        name: "Synthetic Booking", phone: "01000000000", branch: "Test",
        visitType: "Exam", date: "2099-01-01", time: "10:00",
        status: "Pending", arrived: false,
      },
    }],
    legacyPatientRecords: 0,
  };
  const result = auditPatientReadiness(input);
  assert.equal(result.cleanLaunchReady, false);
  assert.equal(result.ready, false);
  assert.equal(result.noPatientRecords, true);
});


test("a booking linked to a patient stays valid for the public readiness audit", () => {
  const input = validGroups();
  input.bookings[0].data.patientId = "p1";
  const result = auditPatientReadiness(input);
  assert.equal(result.invalid.bookings, 0);
  assert.equal(result.ready, true);
});

test("the public readiness audit rejects malformed linked patient IDs", () => {
  const booking = validGroups().bookings[0].data;
  for (const patientId of ["", "not/a/document/id", "x".repeat(513)]) {
    assert.equal(isPatientAuditRecordValid("bookings", { ...booking, patientId }), false);
  }
});
