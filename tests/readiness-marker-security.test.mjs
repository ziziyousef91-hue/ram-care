import test, { before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, setDoc, getDoc, deleteDoc } from "firebase/firestore";

const PROJECT_ID = "demo-ram-clinics-readiness-marker-test";
const ADMIN_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
let env;

function verifiedContext(env, uid, claims = {}) {
  return env.authenticatedContext(uid, { email_verified: true, ...claims });
}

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
    await setDoc(doc(ctx.firestore(), "ram_care_users", "staff-test"), { role: "reception", active: true });
  });
});

test("even the admin client cannot create, update, or delete the readiness marker", async () => {
  const db = verifiedContext(env, ADMIN_UID, { admin: true }).firestore();
  const marker = doc(db, "ram_care_security_config", "staffCollectionsV1");
  const ready = { contactsReady: true, bookingsReady: true, medicalReady: true, treatmentReady: true };
  await assertFails(setDoc(marker, ready));
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "ram_care_security_config", "staffCollectionsV1"), ready);
  });
  await assertFails(setDoc(marker, { ...ready, contactsReady: false }));
  await assertFails(deleteDoc(marker));
});

test("staff cannot forge a readiness marker", async () => {
  const db = verifiedContext(env, "staff-test").firestore();
  await assertFails(setDoc(doc(db, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: true, bookingsReady: true, medicalReady: true, treatmentReady: true,
  }));
});

test("staff can read only an existing schema-safe marker", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "ram_care_security_config", "staffCollectionsV1"), {
      contactsReady: false, bookingsReady: false, medicalReady: false, treatmentReady: false,
    });
  });
  const db = verifiedContext(env, "staff-test").firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_security_config", "staffCollectionsV1")));
});
