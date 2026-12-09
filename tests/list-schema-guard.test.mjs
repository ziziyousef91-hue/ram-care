import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { collection, doc, getDocs, setDoc } from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-list-schema-guard";
const STAFF_UID = "list-schema-doctor";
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
    await setDoc(doc(db, "ram_care_users", STAFF_UID), { role: "doctor", active: true });
    await setDoc(doc(db, "ram_care_security_config", "staffCollectionsV1"), {
      contactsReady: true, bookingsReady: true, medicalReady: true, treatmentReady: true,
    });
  });
});

test("staff list succeeds when all contact documents match the approved schema", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "ram_care_patient_contacts", "valid"), {
      name: "Synthetic Patient", phone: "01000000000",
    });
  });
  const db = env.authenticatedContext(STAFF_UID).firestore();
  await assertSucceeds(getDocs(collection(db, "ram_care_patient_contacts")));
});

test("staff list fails closed when a contact document contains an unapproved clinical field", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "ram_care_patient_contacts", "valid"), {
      name: "Synthetic Patient", phone: "01000000000",
    });
    await setDoc(doc(ctx.firestore(), "ram_care_patient_contacts", "malformed"), {
      name: "Synthetic Patient 2", phone: "01000000001",
      diagnosis: "SYNTHETIC_SECRET_MUST_NOT_LEAK",
    });
  });
  const db = env.authenticatedContext(STAFF_UID).firestore();
  await assertFails(getDocs(collection(db, "ram_care_patient_contacts")));
});

test("staff list fails closed for malformed booking documents", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "ram_care_bookings", "malformed"), {
      name: "Synthetic Patient", phone: "01000000000", branch: "Main",
      visitType: "Consultation", date: "2026-12-09", time: "10:00",
      status: "Confirmed", diagnosis: "SYNTHETIC_SECRET_MUST_NOT_LEAK",
    });
  });
  const db = env.authenticatedContext("list-schema-reception", { }).firestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "ram_care_users", "list-schema-reception"), { role: "reception", active: true });
  });
  await assertFails(getDocs(collection(db, "ram_care_bookings")));
});

test("staff list fails closed for malformed medical and treatment documents", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "ram_care_patient_medical", "malformed"), {
      diagnosis: "Synthetic diagnosis", unexpectedFinanceField: 999,
    });
    await setDoc(doc(db, "ram_care_patient_treatment", "malformed"), {
      treatmentPlan: "Synthetic plan", diagnosis: "SYNTHETIC_SECRET_MUST_NOT_LEAK",
    });
  });
  const doctorDb = env.authenticatedContext(STAFF_UID).firestore();
  await assertFails(getDocs(collection(doctorDb, "ram_care_patient_medical")));
  const nursingUid = "list-schema-nursing";
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "ram_care_users", nursingUid), { role: "nursing", active: true });
  });
  const nursingDb = env.authenticatedContext(nursingUid).firestore();
  await assertFails(getDocs(collection(nursingDb, "ram_care_patient_treatment")));
});
