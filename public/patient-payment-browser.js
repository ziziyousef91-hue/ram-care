// Admin-only patient payment recording. Firestore rules remain the authority.
import { doc, runTransaction } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

function validId(value) {
  return typeof value === "string" && value.trim().length > 0
    && value.length <= 512 && !value.includes("/")
    && value !== "." && value !== ".." && !/^__.*__$/.test(value);
}
function total(payments) {
  return payments.reduce((sum, item) => sum + Number(item.amount || 0), 0);
}

export async function recordPatientPaymentInBrowser(db, patientId, payment) {
  if (!validId(patientId)) throw new TypeError("Invalid patient ID.");
  if (!payment || typeof payment !== "object" || !validId(payment.id)) {
    throw new TypeError("Invalid payment ID.");
  }
  const amount = Number(payment.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
    throw new TypeError("Invalid payment amount.");
  }
  if (typeof payment.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(payment.date)) {
    throw new TypeError("Invalid payment date.");
  }
  if (typeof payment.method !== "string" || !payment.method.trim()) {
    throw new TypeError("Invalid payment method.");
  }

  const financeRef = doc(db, "ram_care_patient_finance", patientId);
  return runTransaction(db, async transaction => {
    const snapshot = await transaction.get(financeRef);
    if (!snapshot.exists()) throw new Error("Patient finance record does not exist.");
    const current = snapshot.data() || {};
    const existingPayments = Array.isArray(current.payments) ? current.payments : [];
    const duplicate = existingPayments.some(item => item && item.id === payment.id);
    if (duplicate) {
      return { duplicate: true, totalPaid: total(existingPayments) };
    }
    const normalized = {
      id: payment.id,
      amount: Math.round(amount * 100) / 100,
      date: payment.date,
      method: payment.method.trim().slice(0, 80),
      reference: typeof payment.reference === "string" ? payment.reference.slice(0, 160) : "",
      note: typeof payment.note === "string" ? payment.note.slice(0, 500) : "",
      createdAt: typeof payment.createdAt === "string" ? payment.createdAt : new Date().toISOString(),
      createdBy: typeof payment.createdBy === "string" ? payment.createdBy.slice(0, 160) : ""
    };
    const nextPayments = [...existingPayments, normalized];
    transaction.set(financeRef, {
      ...current,
      payments: nextPayments,
      updatedAt: new Date().toISOString()
    });
    return { duplicate: false, totalPaid: total(nextPayments) };
  });
}
