import test from "node:test";
import assert from "node:assert/strict";
import {
  PATIENT_COLLECTIONS,
  splitPatientRecord,
  composePatientRecord,
  validatePatientPart,
  summarizePatientFinance
} from "../patient-data-model.js";

test("splits all existing patient form fields into purpose-specific documents", () => {
  const source = {
    id: "pat_123",
    name: "مريض تجريبي",
    phone: "01000000000",
    address: "عنوان",
    age: "35",
    job: "موظف",
    branch: "الفرع الرئيسي",
    type: "تغذية علاجية",
    doctor: "د. رامز يسري",
    stage: "موجّه للطبيب للكشف",
    history: "تاريخ مرضي",
    diagnosis: "تشخيص",
    medsCost: 25,
    examFee: 100,
    payments: [{ amount: 40, date: "2026-12-09", method: "cash" }],
    balance: 85,
    treatment: "خطة علاج",
    sessionsPlan: "8 جلسات",
    receptionNotes: "ملاحظة",
    updatedAt: "2026-12-09T10:00:00.000Z"
  };
  const split = splitPatientRecord(source);
  assert.equal(split.id, "pat_123");
  assert.deepEqual(split.collections, PATIENT_COLLECTIONS);
  assert.deepEqual(split.documents.contacts, { name: "مريض تجريبي", phone: "01000000000" });
  assert.equal(split.documents.admin.address, "عنوان");
  assert.equal(split.documents.medical.diagnosis, "تشخيص");
  assert.equal(split.documents.treatment.treatmentPlan, "خطة علاج");
  assert.equal(split.documents.finance.examFee, 100);
  assert.deepEqual(split.documents.finance.payments, source.payments);
  assert.equal(split.documents.finance.balance, 85);
  assert.equal(split.documents.receptionNotes.notes, "ملاحظة");
  assert.equal("updatedAt" in split.documents.contacts, false);
  assert.equal("createdAt" in split.documents.finance, false);
  assert.equal(split.documents.admin.updatedAt, source.updatedAt);
  for (const payload of Object.values(split.documents)) {
    assert.equal(Object.hasOwn(payload, "id"), false);
  }
});

test("round-trips separated documents into the UI view model", () => {
  const source = {
    id: "pat_456", name: "سارة", phone: "011",
    address: "المنيا", age: "28", job: "معلمة", branch: "فرع التغذية العلاجية",
    type: "تخسيس", doctor: "دكتور", stage: "تم الكشف",
    history: "حساسية", diagnosis: "تشخيص", examFee: 80, medsCost: 20,
    treatment: "خطة", sessionsPlan: "4", receptionNotes: "اتصال",
    payments: [{ amount: 25, date: "2026-12-09", method: "cash" }],
    balance: 75,
    createdAt: "2026-12-01T09:00:00.000Z",
    createdBy: "test-admin",
    updatedAt: "2026-12-09T10:00:00.000Z",
    updatedBy: "test-admin"
  };
  const split = splitPatientRecord(source);
  const composed = composePatientRecord(split.id, split.documents);
  assert.deepEqual(composed, source);
});

test("rejects unknown fields instead of silently dropping them", () => {
  assert.throws(() => splitPatientRecord({ id: "pat_1", name: "مريض", phone: "010", diagnosis: "secret", leakedField: true }), /unsupported fields/);
  assert.throws(() => composePatientRecord("pat_1", { contacts: { name: "مريض", phone: "010", diagnosis: "secret" } }), /unsupported fields/);
});

test("rejects invalid IDs and unknown groups", () => {
  assert.throws(() => splitPatientRecord({ id: "bad/id", name: "م", phone: "1" }), /Firestore-safe/);
  assert.throws(() => validatePatientPart("unknown", {}), /Unknown patient data group/);
});

test("clinical, finance, and admin-only fields remain in separate groups", () => {
  const split = splitPatientRecord({
    id: "pat_789", name: "مريض", phone: "010",
    address: "عنوان", diagnosis: "تشخيص", examFee: 100,
    treatment: "خطة", receptionNotes: "ملاحظة"
  });
  assert.deepEqual(Object.keys(split.documents.contacts).sort(), ["name", "phone"]);
  assert.equal("diagnosis" in split.documents.contacts, false);
  assert.equal("examFee" in split.documents.contacts, false);
  assert.equal("address" in split.documents.contacts, false);
  assert.equal(split.documents.receptionNotes.notes, "ملاحظة");
  assert.equal("diagnosis" in split.documents.medical, true);
  assert.equal("examFee" in split.documents.finance, true);
  assert.equal("address" in split.documents.admin, true);
});


test("validates finance amounts and payment collection shape", () => {
  assert.equal(validatePatientPart("finance", {
    examFee: 100, medsCost: 25, balance: -10,
    payments: [{ amount: 50, date: "2026-12-09", method: "cash" }]
  }), true);
  for (const field of ["examFee", "medsCost"]) {
    for (const value of [-1, "100", Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => validatePatientPart("finance", { [field]: value }), /finite non-negative number/);
    }
  }
  for (const value of ["10", Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => validatePatientPart("finance", { balance: value }), /balance must be a finite number/);
  }
  assert.throws(() => validatePatientPart("finance", { payments: { amount: 20 } }), /payments must be an array/);
});

test("split and compose both enforce finance value validation", () => {
  assert.throws(() => splitPatientRecord({
    id: "pat_bad_fee", name: "مريض", phone: "010", examFee: -1
  }), /examFee must be a finite non-negative number/);
  assert.throws(() => composePatientRecord("pat_bad_balance", {
    finance: { balance: Number.POSITIVE_INFINITY }
  }), /balance must be a finite number/);
});


test("rejects overflowing charge totals during reconciliation", () => {
  assert.throws(() => summarizePatientFinance({
    examFee: Number.MAX_VALUE,
    medsCost: Number.MAX_VALUE,
    payments: []
  }), /total charges must remain finite/);
});

test("reconciles finance totals without mutating the source record", () => {
  const source = {
    examFee: 100,
    medsCost: 25,
    payments: [
      { id: "pay-1", amount: 40, date: "2026-12-09", method: "cash" },
      { id: "pay-2", amount: 10.25, date: "2026-12-09", method: "card" }
    ],
    balance: 74.75
  };
  const before = structuredClone(source);
  assert.deepEqual(summarizePatientFinance(source), {
    examFee: 100,
    medsCost: 25,
    totalCharges: 125,
    totalPaid: 50.25,
    expectedBalance: 74.75,
    recordedBalance: 74.75,
    balanceMatches: true
  });
  assert.deepEqual(source, before);
});

test("flags a recorded balance mismatch and supports overpayment balances", () => {
  assert.equal(summarizePatientFinance({
    examFee: 100, medsCost: 50, payments: [{ amount: 25, date: "2026-12-09", method: "cash" }], balance: 100
  }).balanceMatches, false);
  const overpaid = summarizePatientFinance({
    examFee: 100, medsCost: 0, payments: [{ amount: 120, date: "2026-12-09", method: "cash" }], balance: -20
  });
  assert.equal(overpaid.expectedBalance, -20);
  assert.equal(overpaid.balanceMatches, true);
});

test("split and compose reject invalid payment ledger entries at model boundaries", () => {
  const validPatient = {
    id: "pat_payments",
    name: "مريض",
    phone: "010",
    payments: [{ id: "pay-1", amount: 10, date: "2026-12-09", method: "cash" }]
  };
  assert.doesNotThrow(() => splitPatientRecord(validPatient));

  const invalidPayments = [
    [{ id: "pay-1", amount: -1, date: "2026-12-09", method: "cash" }],
    [{ id: "pay-1", amount: 10, date: "", method: "cash" }],
    [
      { id: "duplicate", amount: 10, date: "2026-12-09", method: "cash" },
      { id: "duplicate", amount: 5, date: "2026-12-09", method: "card" }
    ],
    [
      { id: "large-1", amount: Number.MAX_VALUE, date: "2026-12-09", method: "cash" },
      { id: "large-2", amount: Number.MAX_VALUE, date: "2026-12-09", method: "cash" }
    ]
  ];

  for (const payments of invalidPayments) {
    assert.throws(() => splitPatientRecord({ ...validPatient, payments }));
    assert.throws(() => composePatientRecord("pat_payments", { finance: { payments } }));
  }
});

test("rejects malformed or duplicate-ID payment entries during reconciliation", () => {
  const base = { examFee: 100, medsCost: 0 };
  assert.throws(() => summarizePatientFinance({
    ...base, payments: [{ amount: -1, date: "2026-12-09", method: "cash" }]
  }), /payment amount must be a finite non-negative number/);
  assert.throws(() => summarizePatientFinance({
    ...base, payments: [{ amount: 10, date: "", method: "cash" }]
  }), /payment date must be a non-empty string/);
  assert.throws(() => summarizePatientFinance({
    ...base, payments: [
      { id: "same", amount: 10, date: "2026-12-09", method: "cash" },
      { id: "same", amount: 10, date: "2026-12-09", method: "cash" }
    ]
  }), /duplicate payment ID/);
  assert.throws(() => summarizePatientFinance({
    ...base, payments: [{ amount: 10, date: "2026-12-09", method: "cash", hiddenClinicalData: "x" }]
  }), /unsupported fields/);
});
