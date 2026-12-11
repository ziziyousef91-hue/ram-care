import test, { before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, deleteDoc } from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-security-test";
const ADMIN_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
const PROTECTED_COLLECTIONS = [
  "ram_care_patients",
  "ram_care_bookings",
  "ram_care_sessions",
  "ram_care_subscriptions",
  "ram_care_inventory",
  "ram_care_users",
  "ram_care_patient_contacts",
  "ram_care_patient_medical",
];

let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync("firestore.rules", "utf8"),
    },
  });
});

after(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

test("unauthenticated users cannot read or write protected collections", async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  for (const collectionName of PROTECTED_COLLECTIONS) {
    const ref = doc(db, collectionName, "security-test-record");
    await assertFails(getDoc(ref));
    await assertFails(setDoc(ref, { testOnly: true }));
    await assertFails(deleteDoc(ref));
  }
});

test("a non-admin user stays blocked even if the client supplies a fake admin role", async () => {
  const db = testEnv.authenticatedContext("employee-test-uid", {
    role: "admin",
    isAdmin: true,
  }).firestore();
  for (const collectionName of PROTECTED_COLLECTIONS) {
    const ref = doc(db, collectionName, "security-test-record");
    await assertFails(getDoc(ref));
    await assertFails(setDoc(ref, { testOnly: true, role: "admin" }));
  }
});

test("a known manager UID without the trusted admin claim remains denied", async () => {
  const db = testEnv.authenticatedContext(ADMIN_UID).firestore();
  for (const collectionName of PROTECTED_COLLECTIONS) {
    const ref = doc(db, collectionName, "security-test-record");
    await assertFails(getDoc(ref));
    await assertFails(setDoc(ref, { testOnly: true }));
    await assertFails(deleteDoc(ref));
  }
});

test("only a token with the trusted admin claim can read, create, update, and delete records", async () => {
  const db = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  for (const collectionName of PROTECTED_COLLECTIONS) {
    const ref = doc(db, collectionName, "security-test-record");
    await assertSucceeds(setDoc(ref, { testOnly: true, version: 1 }));
    await assertSucceeds(getDoc(ref));
    await assertSucceeds(setDoc(ref, { testOnly: true, version: 2 }));
    await assertSucceeds(deleteDoc(ref));
  }
});
