import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { collection, doc, getDocs, setDoc } from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-list-schema-guard";
const DOCTOR_UID = "list-schema-doctor";
const ADMIN_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync("firestore.roles-proposed.rules", "utf8") },
  });
});
after(async () => env?.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "ram_care_users", DOCTOR_UID), { role: "doctor", active: true });
    await setDoc(doc(db, "ram_care_security_config", "staffCollectionsV1"), {
      contactsReady: false, bookingsReady: false, medicalReady: false, treatmentReady: false,
    });
  });
});

test("staff cannot list a domain before its migration audit is approved", async () => {
  const db = env.authenticatedContext(DOCTOR_UID).firestore();
  await assertFails(getDocs(collection(db, "ram_care_patient_contacts")));
  await assertFails(getDocs(collection(db, "ram_care_patient_medical")));
});

test("staff list works after an approved readiness marker and valid records", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "ram_care_security_config", "staffCollectionsV1"), {
      contactsReady: true, bookingsReady: false, medicalReady: true, treatmentReady: false,
    });
    await setDoc(doc(db, "ram_care_patient_contacts", "valid"), {
      name: "Synthetic Patient", phone: "01000000000",
    });
    await setDoc(doc(db, "ram_care_patient_medical", "valid"), {
      diagnosis: "Synthetic diagnosis", updatedBy: DOCTOR_UID,
    });
  });
  const db = env.authenticatedContext(DOCTOR_UID).firestore();
  await assertSucceeds(getDocs(collection(db, "ram_care_patient_contacts")));
  await assertSucceeds(getDocs(collection(db, "ram_care_patient_medical")));
});

test("staff cannot write a contact record with unapproved clinical fields", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "ram_care_security_config", "staffCollectionsV1"), {
      contactsReady: true, bookingsReady: false, medicalReady: false, treatmentReady: false,
    });
  });
  const db = env.authenticatedContext("list-schema-reception").firestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "ram_care_users", "list-schema-reception"), {
      role: "reception", active: true,
    });
  });
  await assertFails(setDoc(doc(db, "ram_care_patient_contacts", "bad"), {
    name: "Synthetic Patient", phone: "01000000000",
    diagnosis: "SYNTHETIC_SECRET_MUST_NOT_LEAK",
  }));
});

test("only the admin can change the migration readiness marker", async () => {
  const staffDb = env.authenticatedContext(DOCTOR_UID).firestore();
  await assertFails(setDoc(doc(staffDb, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: true, bookingsReady: true, medicalReady: true, treatmentReady: true,
  }));
  const adminDb = env.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  await assertSucceeds(setDoc(doc(adminDb, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: true, bookingsReady: true, medicalReady: true, treatmentReady: true,
  }));
});
