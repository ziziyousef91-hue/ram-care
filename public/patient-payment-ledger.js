/**
 * Pure, idempotent patient payment ledger helpers.
 *
 * This module never writes to Firestore. Callers must persist the returned
 * finance payload with a transaction or atomic write appropriate to their app.
 */
import { validatePatientPart, summarizePatientFinance } from "./patient-data-model.js";

const PAYMENT_FIELDS = [
  "id", "amount", "date", "method", "reference", "note", "createdAt", "createdBy"
];

function paymentFingerprint(payment) {
  return JSON.stringify(PAYMENT_FIELDS
    .filter(field => Object.hasOwn(payment, field))
    .map(field => [field, payment[field]]));
}

/**
 * Add one payment to a finance record without duplicating a retried request.
 * Same ID + same contents is an idempotent no-op; same ID + different contents
 * is a conflict and must be reviewed instead of silently overwriting history.
 */
export function appendPaymentIdempotently(financeRecord, payment) {
  validatePatientPart("finance", financeRecord);
  validatePatientPart("finance", {
    payments: [payment],
    ...(Object.hasOwn(financeRecord, "examFee") ? { examFee: financeRecord.examFee } : {}),
    ...(Object.hasOwn(financeRecord, "medsCost") ? { medsCost: financeRecord.medsCost } : {}),
    ...(Object.hasOwn(financeRecord, "balance") ? { balance: financeRecord.balance } : {})
  });

  if (typeof payment.id !== "string" || !payment.id.trim()) {
    throw new TypeError("Payment ID is required for idempotent ledger writes.");
  }

  const existingPayments = financeRecord.payments ?? [];
  const existing = existingPayments.find(item => item.id === payment.id);
  if (existing) {
    if (paymentFingerprint(existing) !== paymentFingerprint(payment)) {
      throw new Error("Payment ID conflict: an existing payment has different contents.");
    }
    return Object.freeze({
      duplicate: true,
      payments: existingPayments.map(item => ({ ...item })),
      totalPaid: summarizePatientFinance({ ...financeRecord, payments: existingPayments }).totalPaid
    });
  }

  const payments = [...existingPayments, { ...payment }];
  const summary = summarizePatientFinance({ ...financeRecord, payments });
  return Object.freeze({
    duplicate: false,
    payments,
    totalPaid: summary.totalPaid
  });
}
