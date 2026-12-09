import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
} from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-legacy-isolation";
const ADMIN_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
const STAFF = {
  reception: "legacy-check-reception",
  doctor: "legacy-check-doctor",
  nursing: "legacy-check-nursing",
  intern: "legacy-check-intern",
};
const LEGACY_COLLECTIONS = [
  "ram_care_patients",
  "ram_care_sessions",
  "ram_care_subscriptions",
  "ram_care_inventory",
];

let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync("firestore.roles-proposed.rules", "utf8"),
    },
  });
});

after(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

test("proposed staff rules keep legacy patient and operational collections admin-only", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();

    for (const [role, uid] of Object.entries(STAFF)) {
      await setDoc(doc(db, "ram_care_users", uid), { role, active: true });
    }

    await setDoc(doc(db, "ram_care_security_config", "staffCollectionsV1"), {
      contactsReady: true,
      bookingsReady: true,
      medicalReady: true,
      treatmentReady: true,
    });

    for (const collectionName of LEGACY_COLLECTIONS) {
      await setDoc(doc(db, collectionName, "synthetic-legacy-record"), {
        name: "Synthetic legacy record",
        diagnosis: "SYNTHETIC_SECRET_MUST_REMAIN_ADMIN_ONLY",
      });
    }

    await setDoc(doc(db, "ram_care_patient_finance", "synthetic-finance-record"), {
      examFee: 200,
      medsCost: 25,
    });
  });

  for (const [role, uid] of Object.entries(STAFF)) {
    const db = testEnv.authenticatedContext(uid).firestore();

    for (const collectionName of LEGACY_COLLECTIONS) {
      await assertFails(
        getDoc(doc(db, collectionName, "synthetic-legacy-record")),
        role + " must not read legacy collection " + collectionName,
      );
      await assertFails(
        getDocs(collection(db, collectionName)),
        role + " must not list legacy collection " + collectionName,
      );
      await assertFails(
        setDoc(doc(db, collectionName, "staff-write-attempt"), {
          name: "Unauthorized synthetic write",
        }),
        role + " must not write legacy collection " + collectionName,
      );
    }

    await assertFails(
      getDoc(doc(db, "ram_care_patient_finance", "synthetic-finance-record")),
      role + " must not read finance records",
    );
  }

  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  await assertSucceeds(
    getDoc(doc(adminDb, "ram_care_patients", "synthetic-legacy-record")),
  );
  await assertSucceeds(
    getDoc(doc(adminDb, "ram_care_patient_finance", "synthetic-finance-record")),
  );
});
