import test from "node:test";
import assert from "node:assert/strict";
import { splitPatientRecord, composePatientRecord, PATIENT_DOCUMENT_GROUPS } from "../public/patient-data-model.js";

test("patient fields are split into six purpose-specific documents", () => {
  const patient = {
    id: "pat_test_1", name: "Test Patient", phone: "01000000000",
    address: "Test address", age: "35", job: "Test job", branch: "Main",
    type: "Nutrition", doctor: "Dr Test", stage: "New",
    history: "History", diagnosis: "Diagnosis", treatment: "Plan",
    sessionsPlan: "Sessions", examFee: 100, medsCost: 25,
    receptionNotes: "Call after 5", updatedAt: "2026-12-10T00:00:00.000Z"
  };
  const split = splitPatientRecord(patient);
  assert.equal(split.id, patient.id);
  assert.deepEqual(Object.keys(split.documents).sort(), [...PATIENT_DOCUMENT_GROUPS].sort());
  assert.equal(split.documents.contacts.name, patient.name);
  assert.equal(split.documents.contacts.phone, patient.phone);
  assert.equal("history" in split.documents.contacts, false);
  assert.equal("diagnosis" in split.documents.admin, false);
  assert.equal("phone" in split.documents.medical, false);
  assert.equal("examFee" in split.documents.medical, false);
  assert.equal(split.documents.finance.examFee, 100);
  assert.equal(split.documents.receptionNotes.receptionNotes, patient.receptionNotes);
});

test("split then compose preserves the supported patient fields", () => {
  const patient = {
    id: "pat_test_2", name: "Second Patient", phone: "01111111111",
    address: "Street", age: "42", job: "Teacher", branch: "Main",
    type: "Physio", doctor: "Dr A", stage: "Follow-up",
    history: "Asthma", diagnosis: "Pain", treatment: "Exercise",
    sessionsPlan: "Six sessions", examFee: 150, medsCost: 40,
    receptionNotes: "Prefers morning", updatedAt: "2026-12-10T01:00:00.000Z"
  };
  const split = splitPatientRecord(patient);
  const composed = composePatientRecord(split.id, split.documents);
  for (const key of Object.keys(patient)) assert.deepEqual(composed[key], patient[key], key);
});

test("payment data is normalized and invalid patient IDs are rejected", () => {
  const split = splitPatientRecord({
    id: "pat_test_3", name: "Third", examFee: "12.345", medsCost: -4,
    payments: [{ id: "pay_1", amount: "10.129", date: "2026-12-10", method: "Cash", reference: "x", note: "n" }]
  });
  assert.equal(split.documents.finance.examFee, 12.35);
  assert.equal(split.documents.finance.medsCost, 0);
  assert.equal(split.documents.finance.payments[0].amount, 10.13);
  assert.throws(() => splitPatientRecord({ id: "bad/id", name: "Invalid" }), /invalid document ID/i);
});

test("contact fields are capped to the exact Firestore rule limits", () => {
  const name = "N".repeat(180);
  const phone = "1".repeat(45);
  const split = splitPatientRecord({ id: "pat_contact_limits", name, phone });
  assert.equal(split.documents.contacts.name.length, 150);
  assert.equal(split.documents.contacts.phone.length, 30);
  const composed = composePatientRecord("pat_contact_limits", split.documents);
  assert.equal(composed.name.length, 150);
  assert.equal(composed.phone.length, 30);
});
