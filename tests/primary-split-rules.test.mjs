import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";

const ADMIN_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
let env;

test("primary split-model rules: admin-only patient admin and finance data", async t => {
  const rules = await readFile(new URL("../firestore.roles-proposed.rules", import.meta.url), "utf8");
  env = await initializeTestEnvironment({
    projectId: "demo-ram-care-primary-split-rules",
    firestore: { rules }
  });

  t.after(async () => { await env.cleanup(); });

  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "ram_care_users", "reception-1"), { role: "reception", active: true });
    await setDoc(doc(db, "ram_care_users", "doctor-1"), { role: "doctor", active: true });
    await setDoc(doc(db, "ram_care_patient_admin", "pat-test"), {
      address: "Test address", age: "32", branch: "الفرع الرئيسي", stage: "موجّه للطبيب للكشف"
    });
    await setDoc(doc(db, "ram_care_patient_finance", "pat-test"), {
      examFee: 100, medsCost: 25, payments: [{ amount: 25, date: "2026-12-09", method: "cash" }], balance: 100
    });
  });

  const adminDb = env.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  const receptionDb = env.authenticatedContext("reception-1").firestore();
  const doctorDb = env.authenticatedContext("doctor-1").firestore();

  await assertSucceeds(getDoc(doc(adminDb, "ram_care_patient_admin", "pat-test")));
  await assertSucceeds(getDoc(doc(adminDb, "ram_care_patient_finance", "pat-test")));

  await assertFails(getDoc(doc(receptionDb, "ram_care_patient_admin", "pat-test")));
  await assertFails(getDoc(doc(receptionDb, "ram_care_patient_finance", "pat-test")));
  await assertFails(getDoc(doc(doctorDb, "ram_care_patient_admin", "pat-test")));
  await assertFails(getDoc(doc(doctorDb, "ram_care_patient_finance", "pat-test")));

  await assertSucceeds(setDoc(doc(adminDb, "ram_care_patient_admin", "pat-new"), {
    address: "عنوان", age: 40, branch: "الفرع الرئيسي", stage: "موجّه للطبيب للكشف"
  }));
  await assertSucceeds(setDoc(doc(adminDb, "ram_care_patient_finance", "pat-new"), {
    examFee: 150, medsCost: 30, payments: [{ amount: 30, date: "2026-12-09", method: "cash" }], balance: 150
  }));

  await assertFails(setDoc(doc(adminDb, "ram_care_patient_admin", "pat-invalid"), {
    address: "عنوان", diagnosis: "لا يجوز وضع التشخيص هنا"
  }));
  await assertFails(setDoc(doc(adminDb, "ram_care_patient_finance", "pat-invalid"), {
    examFee: 100, patientName: "اسم غير مسموح داخل سجل المالية"
  }));
});
