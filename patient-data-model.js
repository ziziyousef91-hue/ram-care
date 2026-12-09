/**
 * RAM Clinics primary patient data model.
 *
 * Pure, testable mapping for the new role-separated Firestore model.
 * This module does not read/write Firestore and deliberately does not map
 * anything to the retired ram_care_patients collection.
 */

export const PATIENT_COLLECTIONS = Object.freeze({
  contacts: "ram_care_patient_contacts",
  admin: "ram_care_patient_admin",
  medical: "ram_care_patient_medical",
  treatment: "ram_care_patient_treatment",
  finance: "ram_care_patient_finance",
  receptionNotes: "ram_care_patient_reception_notes"
});

const FIELD_GROUPS = Object.freeze({
  contacts: ["name", "phone"],
  admin: ["address", "age", "job", "branch", "type", "doctor", "stage"],
  medical: ["history", "diagnosis", "clinicalNotes"],
  treatment: ["medicationPlan", "treatmentPlan", "sessionsPlan"],
  finance: ["examFee", "medsCost", "payments", "balance"],
  receptionNotes: ["notes"]
});

const LEGACY_TO_NEW = Object.freeze({
  contacts: { name: "name", phone: "phone" },
  admin: {
    address: "address", age: "age", job: "job", branch: "branch",
    type: "type", doctor: "doctor", stage: "stage"
  },
  medical: {
    history: "history", diagnosis: "diagnosis", clinicalNotes: "clinicalNotes"
  },
  treatment: {
    medicationPlan: "medicationPlan", treatment: "treatmentPlan",
    sessionsPlan: "sessionsPlan"
  },
  finance: { examFee: "examFee", medsCost: "medsCost", payments: "payments", balance: "balance" },
  receptionNotes: { receptionNotes: "notes" }
});

const COMMON_METADATA = ["updatedAt", "updatedBy"];

function copyDefined(source, fields) {
  const result = {};
  for (const field of fields) {
    if (Object.hasOwn(source, field) && source[field] !== undefined) {
      result[field] = source[field];
    }
  }
  return result;
}

function assertObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(label + " must be a plain object.");
  }
}

function validateKnownFields(record, allowed, label) {
  const unknown = Object.keys(record).filter(key => !allowed.has(key));
  if (unknown.length) {
    throw new TypeError(label + " contains unsupported fields: " + unknown.join(", "));
  }
}

function normalizePatientId(id) {
  if (typeof id !== "string" || !id.trim() || id.length > 160 || id.includes("/")) {
    throw new TypeError("Patient ID must be a non-empty Firestore-safe string.");
  }
  return id;
}

/** Validate payment ledger entries before they can enter any model payload. */
function validatePaymentEntries(payments) {
  const seenIds = new Set();
  let totalPaid = 0;
  const allowedPaymentFields = new Set([
    "id", "amount", "date", "method", "reference", "note", "createdAt", "createdBy"
  ]);

  for (let index = 0; index < payments.length; index += 1) {
    const payment = payments[index];
    assertObject(payment, "Patient finance payment at index " + index);
    validateKnownFields(payment, allowedPaymentFields, "Patient finance payment at index " + index);

    if (typeof payment.amount !== "number" || !Number.isFinite(payment.amount) || payment.amount < 0) {
      throw new TypeError("Patient finance payment amount must be a finite non-negative number.");
    }
    if (typeof payment.date !== "string" || !payment.date.trim() || payment.date.length > 30) {
      throw new TypeError("Patient finance payment date must be a non-empty string up to 30 characters.");
    }
    if (typeof payment.method !== "string" || !payment.method.trim() || payment.method.length > 50) {
      throw new TypeError("Patient finance payment method must be a non-empty string up to 50 characters.");
    }
    if (Object.hasOwn(payment, "id")) {
      if (typeof payment.id !== "string" || !payment.id.trim() || payment.id.length > 160) {
        throw new TypeError("Patient finance payment ID must be a non-empty string up to 160 characters.");
      }
      if (seenIds.has(payment.id)) {
        throw new TypeError("Patient finance contains duplicate payment ID: " + payment.id);
      }
      seenIds.add(payment.id);
    }

    totalPaid += payment.amount;
    if (!Number.isFinite(totalPaid)) {
      throw new TypeError("Patient finance total payments must remain finite.");
    }
  }

  return totalPaid;
}

/**
 * Split a legacy-shaped form/view object into purpose-specific document payloads.
 * The returned payloads exclude document IDs; use the same stable patient ID
 * as the document ID in each collection.
 */
export function splitPatientRecord(patient) {
  assertObject(patient, "Patient");
  normalizePatientId(patient.id);
  const allowed = new Set([
    "id", ...Object.values(LEGACY_TO_NEW).flatMap(group => Object.keys(group)),
    ...COMMON_METADATA, "createdAt", "createdBy"
  ]);
  validateKnownFields(patient, allowed, "Patient");

  const documents = {};
  for (const [group, mapping] of Object.entries(LEGACY_TO_NEW)) {
    const payload = {};
    for (const [sourceKey, targetKey] of Object.entries(mapping)) {
      if (Object.hasOwn(patient, sourceKey) && patient[sourceKey] !== undefined) {
        payload[targetKey] = patient[sourceKey];
      }
    }
    // Firestore requires a notes field for each reception-notes document.
    if (group === "receptionNotes" && !Object.hasOwn(payload, "notes")) payload.notes = "";
    // Keep each payload aligned with the Firestore allowlist for that group.
    // Contact documents are intentionally limited to name/phone; created metadata
    // belongs only to the admin and reception-notes documents.
    if (group !== "contacts") {
      for (const key of COMMON_METADATA) {
        if (Object.hasOwn(patient, key) && patient[key] !== undefined) payload[key] = patient[key];
      }
    }
    if (["admin", "receptionNotes"].includes(group)) {
      if (Object.hasOwn(patient, "createdAt") && patient.createdAt !== undefined) payload.createdAt = patient.createdAt;
      if (Object.hasOwn(patient, "createdBy") && patient.createdBy !== undefined) payload.createdBy = patient.createdBy;
    }
    validatePatientPart(group, payload);
    documents[group] = payload;
  }

  return { id: patient.id, collections: PATIENT_COLLECTIONS, documents };
}

/**
 * Compose the view model from separate documents. Missing documents are treated
 * as empty, but unknown fields are rejected to prevent silent data loss.
 */
export function composePatientRecord(id, parts = {}) {
  normalizePatientId(id);
  assertObject(parts, "Patient parts");
  const output = { id };
  const reverseGroups = {
    contacts: { name: "name", phone: "phone" },
    admin: { address: "address", age: "age", job: "job", branch: "branch", type: "type", doctor: "doctor", stage: "stage" },
    medical: { history: "history", diagnosis: "diagnosis", clinicalNotes: "clinicalNotes" },
    treatment: { medicationPlan: "medicationPlan", treatmentPlan: "treatment", sessionsPlan: "sessionsPlan" },
    finance: { examFee: "examFee", medsCost: "medsCost", payments: "payments", balance: "balance" },
    receptionNotes: { notes: "receptionNotes" }
  };
  for (const [group, mapping] of Object.entries(reverseGroups)) {
    const record = parts[group] ?? {};
    assertObject(record, "Patient " + group);
    const allowed = new Set([...FIELD_GROUPS[group], ...COMMON_METADATA, "createdAt", "createdBy"]);
    validateKnownFields(record, allowed, "Patient " + group);
    validatePatientPart(group, record);
    for (const [sourceKey, targetKey] of Object.entries(mapping)) {
      if (Object.hasOwn(record, sourceKey) && record[sourceKey] !== undefined) {
        output[targetKey] = record[sourceKey];
      }
    }
    for (const key of [...COMMON_METADATA, "createdAt", "createdBy"]) {
      if (Object.hasOwn(record, key) && record[key] !== undefined && !Object.hasOwn(output, key)) {
        output[key] = record[key];
      }
    }
  }
  return output;
}

/** Validate a single group payload against its explicit field allowlist. */
export function validatePatientPart(group, record) {
  if (!Object.hasOwn(FIELD_GROUPS, group)) throw new TypeError("Unknown patient data group: " + group);
  assertObject(record, "Patient " + group);
  validateKnownFields(record, new Set([...FIELD_GROUPS[group], ...COMMON_METADATA, "createdAt", "createdBy"]), "Patient " + group);

  if (group === "finance") {
    for (const field of ["examFee", "medsCost"]) {
      if (Object.hasOwn(record, field)
        && (typeof record[field] !== "number" || !Number.isFinite(record[field]) || record[field] < 0)) {
        throw new TypeError("Patient finance " + field + " must be a finite non-negative number.");
      }
    }
    if (Object.hasOwn(record, "balance")
      && (typeof record.balance !== "number" || !Number.isFinite(record.balance))) {
      throw new TypeError("Patient finance balance must be a finite number.");
    }
    if (Object.hasOwn(record, "payments") && !Array.isArray(record.payments)) {
      throw new TypeError("Patient finance payments must be an array.");
    }
    if (Object.hasOwn(record, "payments")) {
      validatePaymentEntries(record.payments);
    }
  }

  return true;
}

/**
 * Calculate a read-only finance reconciliation summary.
 * This deliberately does not write a balance or mutate payment history.
 */
export function summarizePatientFinance(record) {
  validatePatientPart("finance", record);
  const examFee = record.examFee ?? 0;
  const medsCost = record.medsCost ?? 0;
  const payments = record.payments ?? [];
  const totalPaid = validatePaymentEntries(payments);

  const roundMoney = value => Math.round((value + Number.EPSILON) * 100) / 100;
  const rawTotalCharges = examFee + medsCost;
  if (!Number.isFinite(rawTotalCharges)) {
    throw new TypeError("Patient finance total charges must remain finite.");
  }
  const totalCharges = roundMoney(rawTotalCharges);
  const roundedTotalPaid = roundMoney(totalPaid);
  const expectedBalance = roundMoney(totalCharges - roundedTotalPaid);
  const recordedBalance = Object.hasOwn(record, "balance") ? roundMoney(record.balance) : null;

  return Object.freeze({
    examFee: roundMoney(examFee),
    medsCost: roundMoney(medsCost),
    totalCharges,
    totalPaid: roundedTotalPaid,
    expectedBalance,
    recordedBalance,
    balanceMatches: recordedBalance === null ? null : Math.abs(recordedBalance - expectedBalance) < 0.01
  });
}
