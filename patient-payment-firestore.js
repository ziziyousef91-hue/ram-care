/**
 * Transaction-backed patient payment ledger writes.
 *
 * Use only with the primary split-model finance document and a stable payment ID.
 * This module is not wired into the live UI and must be exercised against an
 * isolated Firestore emulator before any production release.
 */
import { doc, runTransaction } from "firebase/firestore";
import { PATIENT_COLLECTIONS, summarizePatientFinance } from "./patient-data-model.js";
import { appendPaymentIdempotently } from "./patient-payment-ledger.js";

function assertPatientId(patientId) {
  if (typeof patientId !== "string" || !patientId.trim() || patientId.length > 160 || patientId.includes("/")) {
    throw new TypeError("Patient ID must be a non-empty Firestore-safe string.");
  }
}

/**
 * Atomically append a payment to a patient's finance document.
 * Concurrent attempts for the same ID are serialized by Firestore transaction
 * retries. An identical retry is a no-op; a conflicting reuse of the ID fails.
 */
export async function recordPatientPayment(db, patientId, payment) {
  assertPatientId(patientId);
  if (!payment || typeof payment !== "object" || Array.isArray(payment)) {
    throw new TypeError("Payment must be an object.");
  }

  const contactRef = doc(db, PATIENT_COLLECTIONS.contacts, patientId);
  const financeRef = doc(db, PATIENT_COLLECTIONS.finance, patientId);
  return runTransaction(db, async transaction => {
    // Refuse orphan financial records: a payment must target an existing patient
    // in the primary split model, not just any caller-supplied document ID.
    const contactSnapshot = await transaction.get(contactRef);
    if (!contactSnapshot.exists()) {
      throw new Error("Patient contact record not found.");
    }

    const snapshot = await transaction.get(financeRef);
    const current = snapshot.exists() ? snapshot.data() : {};
    const result = appendPaymentIdempotently(current, payment);

    if (!result.duplicate) {
      const nextFinance = { ...current, payments: result.payments };
      const summary = summarizePatientFinance(nextFinance);
      nextFinance.balance = summary.expectedBalance;
      transaction.set(financeRef, nextFinance);
    }

    return {
      duplicate: result.duplicate,
      totalPaid: result.totalPaid,
      paymentCount: result.payments.length
    };
  });
}
