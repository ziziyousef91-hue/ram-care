import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, query, where, setDoc, updateDoc } from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-security-test";
const ADMIN_UID = "synthetic-test-admin-uid";
const LEGACY_MANAGER_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
const RECEPTION_UID = "synthetic-test-reception";
const DOCTOR_UID = "synthetic-test-doctor";
const SESSION_DOCTOR_UID = "synthetic-test-session-doctor";
const OTHER_SESSION_DOCTOR_UID = "synthetic-other-session-doctor";
const PATIENT_ID = "synthetic-test-patient";
const OTHER_PATIENT_ID = "synthetic-other-patient";
const PATIENT_UID = "synthetic-patient-user";
const PENDING_PATIENT_UID = "synthetic-pending-patient-user";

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
    await setDoc(doc(db, "ram_care_users", SESSION_DOCTOR_UID), {
      role: "session_doctor",
      active: true,
    });
    await setDoc(doc(db, "ram_care_users", OTHER_SESSION_DOCTOR_UID), {
      role: "session_doctor",
      active: true,
    });
    await setDoc(doc(db, "ram_care_users", PATIENT_UID), {
      role: "patient",
      active: true,
      patientId: PATIENT_ID,
      email: "patient@example.test",
    });
    await setDoc(doc(db, "ram_care_users", PENDING_PATIENT_UID), {
      role: "patient",
      active: false,
      patientId: null,
      email: "pending@example.test",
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
    await setDoc(doc(db, "ram_care_patient_contacts", OTHER_PATIENT_ID), {
      name: "Other Synthetic Patient",
      phone: "01000000009",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    for (const patientId of [PATIENT_ID, OTHER_PATIENT_ID]) {
      await setDoc(doc(db, "ram_care_patient_admin", patientId), {
        address: "Synthetic address",
        age: "30",
        job: "Test job",
        branch: "Test branch",
        type: "Nutrition",
        doctor: "Test doctor",
        stage: "Follow-up",
        updatedAt: "2026-12-10T00:00:00.000Z",
      });
      await setDoc(doc(db, "ram_care_patient_treatment", patientId), {
        treatmentPlan: "Synthetic plan",
        sessionsPlan: "Synthetic sessions",
        updatedAt: "2026-12-10T00:00:00.000Z",
        updatedBy: DOCTOR_UID,
      });
      await setDoc(doc(db, "ram_care_patient_finance", patientId), {
        examFee: 100,
        medsCost: 25,
        payments: [{ id: "synthetic-payment", amount: 25, date: "2026-12-10", method: "cash" }],
        updatedAt: "2026-12-10T00:00:00.000Z",
      });
    }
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
    // Admin-only legacy/financial data remains accessible to the trusted admin.
    await setDoc(doc(db, "ram_care_sessions", "synthetic-session"), {
      id: "synthetic-session",
      patientName: "Synthetic Session Patient",
      type: "Physiotherapy",
      price: 200,
      doctor: "Synthetic Session Doctor",
      doctorUid: SESSION_DOCTOR_UID,
      docPercent: 50,
      docShare: 100,
      date: "2099-01-01",
      status: "لم تتم بعد",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_sessions", "other-session"), {
      id: "other-session",
      patientName: "Other Synthetic Patient",
      type: "Physiotherapy",
      price: 200,
      doctor: "Other Synthetic Doctor",
      doctorUid: OTHER_SESSION_DOCTOR_UID,
      docPercent: 50,
      docShare: 100,
      date: "2099-01-01",
      status: "لم تتم بعد",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_security_config", "sessionDoctorAccessV1"), {
      sessionsReady: true,
      invalidCount: 0,
      sessionsCount: 2,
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



test("a signed-in user may read only their own profile path before first-time bootstrap", async () => {
  const newPatient = testEnv.authenticatedContext("synthetic-first-time-patient", {
    email: "first-time@example.test",
    email_verified: true,
  }).firestore();
  await assertSucceeds(getDoc(doc(newPatient, "ram_care_users", "synthetic-first-time-patient")));
  await assertFails(getDoc(doc(newPatient, "ram_care_users", PATIENT_UID)));
});

test("server-owned admin marker revokes old admin token immediately and is never client-readable", async () => {
  const admin = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  await assertSucceeds(getDoc(doc(admin, "ram_care_patient_finance", PATIENT_ID)));

  await testEnv.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "ram_care_admin_access", ADMIN_UID), { active: false });
  });

  await assertFails(getDoc(doc(admin, "ram_care_patient_finance", PATIENT_ID)));
  await assertFails(getDoc(doc(admin, "ram_care_admin_access", ADMIN_UID)));
  await assertFails(setDoc(doc(admin, "ram_care_admin_access", ADMIN_UID), { active: true }));
});

test("session doctors can list and update status only for sessions assigned to their UID", async () => {
  const db = testEnv.authenticatedContext(SESSION_DOCTOR_UID).firestore();
  const ownSession = doc(db, "ram_care_sessions", "synthetic-session");
  await assertSucceeds(getDoc(ownSession));
  await assertFails(getDoc(doc(db, "ram_care_sessions", "other-session")));
  await assertFails(getDocs(collection(db, "ram_care_sessions")));
  const assigned = await getDocs(query(collection(db, "ram_care_sessions"), where("doctorUid", "==", SESSION_DOCTOR_UID)));
  assert.equal(assigned.size, 1);
  await assertSucceeds(updateDoc(ownSession, {
    status: "تمت",
    updatedAt: "2026-12-10T00:05:00.000Z",
  }));
  await assertFails(updateDoc(ownSession, {
    price: 9999,
  }));
  await assertSucceeds(getDoc(doc(db, "ram_care_security_config", "sessionDoctorAccessV1")));
});

test("a verified patient can read only the records linked to their own UID", async () => {
  const patient = testEnv.authenticatedContext(PATIENT_UID, {
    email: "patient@example.test",
    email_verified: true,
  }).firestore();
  await assertSucceeds(getDoc(doc(patient, "ram_care_users", PATIENT_UID)));
  await assertSucceeds(getDoc(doc(patient, "ram_care_patient_contacts", PATIENT_ID)));
  await assertSucceeds(getDoc(doc(patient, "ram_care_patient_admin", PATIENT_ID)));
  await assertSucceeds(getDoc(doc(patient, "ram_care_patient_medical", PATIENT_ID)));
  await assertSucceeds(getDoc(doc(patient, "ram_care_patient_treatment", PATIENT_ID)));
  await assertSucceeds(getDoc(doc(patient, "ram_care_patient_finance", PATIENT_ID)));

  await assertFails(getDoc(doc(patient, "ram_care_patient_contacts", OTHER_PATIENT_ID)));
  await assertFails(getDoc(doc(patient, "ram_care_patient_admin", OTHER_PATIENT_ID)));
  await assertFails(getDoc(doc(patient, "ram_care_patient_medical", OTHER_PATIENT_ID)));
  await assertFails(getDoc(doc(patient, "ram_care_patient_treatment", OTHER_PATIENT_ID)));
  await assertFails(getDoc(doc(patient, "ram_care_patient_finance", OTHER_PATIENT_ID)));
  await assertFails(getDocs(collection(patient, "ram_care_patient_contacts")));
  await assertFails(getDoc(doc(patient, "ram_care_bookings", "synthetic-booking")));
  await assertFails(updateDoc(doc(patient, "ram_care_patient_contacts", PATIENT_ID), {
    name: "Attempted patient-side edit",
  }));
  await assertFails(updateDoc(doc(patient, "ram_care_users", PATIENT_UID), {
    patientId: OTHER_PATIENT_ID,
  }));
});

test("a pending patient account gets no patient-record access", async () => {
  const pending = testEnv.authenticatedContext(PENDING_PATIENT_UID, {
    email: "pending@example.test",
    email_verified: true,
  }).firestore();
  await assertSucceeds(getDoc(doc(pending, "ram_care_users", PENDING_PATIENT_UID)));
  await assertFails(getDoc(doc(pending, "ram_care_patient_contacts", PATIENT_ID)));
  await assertFails(getDoc(doc(pending, "ram_care_patient_medical", PATIENT_ID)));
});
