import test from "node:test";
import assert from "node:assert/strict";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { recordPatientPayment } from "../patient-payment-firestore.js";

const PROJECT_ID = "demo-ram-care-security-test";

test("Firestore transaction records concurrent retries of one payment exactly once", async () => {
  const testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID });
  const patientId = "payment-txn-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  const payment = {
    id: "payment-stable-concurrent-001",
    amount: 25.5,
    date: "2026-12-09",
    method: "cash",
    reference: "synthetic-concurrency-test"
  };

  try {
    await testEnv.withSecurityRulesDisabled(async context => {
      const db = context.firestore();
      const contactRef = doc(db, "ram_care_patient_contacts", patientId);
      const financeRef = doc(db, "ram_care_patient_finance", patientId);
      await setDoc(contactRef, { name: "Synthetic Patient", phone: "01000000000" });
      await setDoc(financeRef, {
        examFee: 100,
        medsCost: 20,
        payments: [],
        balance: 120
      });

      const results = await Promise.all(
        Array.from({ length: 8 }, () => recordPatientPayment(db, patientId, { ...payment }))
      );

      assert.equal(results.filter(result => !result.duplicate).length, 1,
        "exactly one concurrent request should append the payment");
      assert.equal(results.filter(result => result.duplicate).length, 7,
        "all other concurrent retries should be treated as duplicates");

      const saved = await getDoc(financeRef);
      assert.equal(saved.data().payments.length, 1);
      assert.equal(saved.data().payments[0].id, payment.id);
      assert.equal(saved.data().balance, 120,
        "new ledger entries must preserve the legacy balance until its meaning is explicitly migrated");

      await assert.rejects(
        recordPatientPayment(db, patientId, { ...payment, amount: 99 }),
        /Payment ID conflict/
      );

      const afterConflict = await getDoc(financeRef);
      assert.equal(afterConflict.data().payments.length, 1,
        "a conflicting retry must not change the ledger");
      assert.equal(afterConflict.data().payments[0].amount, 25.5);
      assert.equal(afterConflict.data().balance, 120,
        "conflicting retries must not change the legacy balance");

      const orphanPatientId = patientId + "-missing-contact";
      await assert.rejects(
        recordPatientPayment(db, orphanPatientId, { ...payment, id: "orphan-payment-001" }),
        /Patient contact record not found/
      );
      const orphanFinance = await getDoc(doc(db, "ram_care_patient_finance", orphanPatientId));
      assert.equal(orphanFinance.exists(), false,
        "payments for unknown patients must not create orphan finance records");
    });
  } finally {
    await testEnv.cleanup();
  }
});
