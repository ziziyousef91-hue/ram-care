import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-security-test";
const ADMIN_UID = "synthetic-test-admin-uid";
const LEGACY_MANAGER_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
const RECEPTION_UID = "synthetic-test-reception";
const DOCTOR_UID = "synthetic-test-doctor";
const PATIENT_ID = "synthetic-test-patient";

let testEnv;

before(async () => {
  const deployableRules = readFileSync("firestore.rules", "utf8");
  const reviewedRoleRules = readFileSync("firestore.roles-proposed.rules", "utf8");
  assert.equal(
    deployableRules,
    reviewedRoleRules,
    "deployable firestore.rules must match the separately reviewed and tested role rules"
  );

  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: deployableRules },
  });
});

after(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "ram_care_users", RECEPTION_UID), {
      role: "reception",
      active: true,
    });
    await setDoc(doc(db, "ram_care_users", DOCTOR_UID), {
      role: "doctor",
      active: true,
    });
    await setDoc(doc(db, "ram_care_security_config", "staffCollectionsV1"), {
      contactsReady: true,
      bookingsReady: true,
      medicalReady: true,
      treatmentReady: true,
    });
    await setDoc(doc(db, "ram_care_patient_contacts", PATIENT_ID), {
      name: "Synthetic Patient",
      phone: "01000000000",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_bookings", "synthetic-booking"), {
      name: "Synthetic Patient",
      phone: "01000000000",
      branch: "Synthetic Test Branch",
      visitType: "Exam",
      date: "2099-01-01",
      time: "10:00",
      status: "Pending",
      arrived: false,
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_patient_medical", PATIENT_ID), {
      history: "Synthetic test history",
      diagnosis: "Synthetic test diagnosis",
      updatedAt: "2026-12-10T00:00:00.000Z",
      updatedBy: DOCTOR_UID,
    });
    await setDoc(doc(db, "ram_care_patient_finance", PATIENT_ID), {
      examFee: 100,
      medsCost: 25,
    });
    await setDoc(doc(db, "ram_care_sessions", "synthetic-session"), {
      testOnly: true,
    });
  });
});

test("unauthenticated users cannot read or write protected clinic records", async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(db, "ram_care_patient_contacts", PATIENT_ID)));
  await assertFails(getDoc(doc(db, "ram_care_bookings", "synthetic-booking")));
  await assertFails(setDoc(doc(db, "ram_care_bookings", "unauth-booking"), {
    name: "Synthetic Patient",
    phone: "01000000000",
    branch: "Test",
    visitType: "Exam",
    date: "2099-01-01",
    time: "10:00",
    status: "Pending",
  }));
});

test("reception can read its own profile and approved operations data, but not clinical or finance data", async () => {
  const db = testEnv.authenticatedContext(RECEPTION_UID).firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_users", RECEPTION_UID)));
  await assertFails(getDoc(doc(db, "ram_care_users", DOCTOR_UID)));
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_contacts", PATIENT_ID)));
  await assertSucceeds(getDoc(doc(db, "ram_care_bookings", "synthetic-booking")));
  await assertFails(getDoc(doc(db, "ram_care_patient_medical", PATIENT_ID)));
  await assertFails(getDoc(doc(db, "ram_care_patient_finance", PATIENT_ID)));
  await assertFails(setDoc(doc(db, "ram_care_users", RECEPTION_UID), {
    role: "admin",
    active: true,
  }));
  await assertFails(setDoc(doc(db, "ram_care_patient_contacts", "injected-contact"), {
    name: "Synthetic Contact",
    phone: "01000000001",
    diagnosis: "Must be rejected",
  }));
});

test("doctor can read clinical data and cannot impersonate another user in updates", async () => {
  const db = testEnv.authenticatedContext(DOCTOR_UID).firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_medical", PATIENT_ID)));
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_contacts", PATIENT_ID)));
  await assertFails(getDoc(doc(db, "ram_care_patient_finance", PATIENT_ID)));
  await assertSucceeds(updateDoc(doc(db, "ram_care_patient_medical", PATIENT_ID), {
    diagnosis: "Synthetic doctor update",
    updatedBy: DOCTOR_UID,
    updatedAt: "2026-12-10T00:05:00.000Z",
  }));
  await assertFails(updateDoc(doc(db, "ram_care_patient_medical", PATIENT_ID), {
    updatedBy: RECEPTION_UID,
  }));
});

test("client-provided admin-like fields and the legacy manager UID do not grant administrator access", async () => {
  const fakeAdmin = testEnv.authenticatedContext("synthetic-fake-admin", {
    role: "admin",
    isAdmin: true,
  }).firestore();
  const legacyManager = testEnv.authenticatedContext(LEGACY_MANAGER_UID).firestore();
  for (const db of [fakeAdmin, legacyManager]) {
    await assertFails(getDoc(doc(db, "ram_care_patient_finance", PATIENT_ID)));
    await assertFails(getDoc(doc(db, "ram_care_sessions", "synthetic-session")));
  }
});

test("only a trusted admin custom claim unlocks legacy and financial records", async () => {
  const db = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_finance", PATIENT_ID)));
  await assertSucceeds(getDoc(doc(db, "ram_care_sessions", "synthetic-session")));
  await assertSucceeds(getDocs(collection(db, "ram_care_users")));
  // The readiness marker is server-owned; even the admin client cannot mutate it.
  await assertFails(setDoc(doc(db, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: false,
    bookingsReady: false,
    medicalReady: false,
    treatmentReady: false,
  }));
});
