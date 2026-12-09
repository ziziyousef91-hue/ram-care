/**
 * Browser adapter for the primary patient payment ledger.
 * Only the authenticated admin UI calls this module. Firestore rules remain
 * the server-side authority; this adapter never widens access.
 */
import { doc, runTransaction } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { PATIENT_COLLECTIONS, summarizePatientFinance } from "./patient-data-model.js";
import { appendPaymentIdempotently } from "./patient-payment-ledger.js";

function assertPatientId(patientId) {
  if (typeof patientId !== "string" || !patientId.trim() || patientId.length > 160 || patientId.includes("/")) {
    throw new TypeError("Patient ID must be a non-empty Firestore-safe string.");
  }
}

export async function recordPatientPaymentInBrowser(db, patientId, payment) {
  assertPatientId(patientId);
  if (!payment || typeof payment !== "object" || Array.isArray(payment)) {
    throw new TypeError("Payment must be an object.");
  }
  const contactRef = doc(db, PATIENT_COLLECTIONS.contacts, patientId);
  const financeRef = doc(db, PATIENT_COLLECTIONS.finance, patientId);
  return runTransaction(db, async transaction => {
    const contactSnapshot = await transaction.get(contactRef);
    if (!contactSnapshot.exists()) throw new Error("Patient contact record not found.");
    const financeSnapshot = await transaction.get(financeRef);
    const current = financeSnapshot.exists() ? financeSnapshot.data() : {};
    const result = appendPaymentIdempotently(current, payment);
    if (!result.duplicate) {
      const nextFinance = { ...current, payments: result.payments };
      nextFinance.balance = summarizePatientFinance(nextFinance).expectedBalance;
      transaction.set(financeRef, nextFinance);
    }
    return { duplicate: result.duplicate, totalPaid: result.totalPaid, paymentCount: result.payments.length };
  });
}
