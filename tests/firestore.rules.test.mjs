import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-security-test";
const ADMIN_UID = "synthetic-test-admin-uid";
const LEGACY_MANAGER_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
const RECEPTION_UID = "synthetic-test-reception";
const DOCTOR_UID = "synthetic-test-doctor";
const SESSION_DOCTOR_UID = "synthetic-test-session-doctor";
const OTHER_SESSION_DOCTOR_UID = "synthetic-test-other-session-doctor";
const PATIENT_ID = "synthetic-test-patient";
const OTHER_PATIENT_ID = "synthetic-test-other-patient";
const PATIENT_UID = "synthetic-test-patient-user";
const OTHER_PATIENT_UID = "synthetic-test-other-patient-user";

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
    });
    await setDoc(doc(db, "ram_care_users", OTHER_PATIENT_UID), {
      role: "patient",
      active: true,
      patientId: OTHER_PATIENT_ID,
    });
    await setDoc(doc(db, "ram_care_security_config", "managerRegistryV1"), {
      initialized: true,
      activeUids: [ADMIN_UID],
    });
    await setDoc(doc(db, "ram_care_admin_access", ADMIN_UID), {
      active: true,
    });
    await setDoc(doc(db, "ram_care_security_config", "staffCollectionsV1"), {
      contactsReady: true,
      bookingsReady: true,
      medicalReady: true,
      treatmentReady: true,
    });
    await setDoc(doc(db, "ram_care_security_config", "sessionDoctorAccessV1"), {
      sessionsReady: false,
      invalidCount: 1,
      sessionsCount: 1,
    });
    await setDoc(doc(db, "ram_care_patient_contacts", PATIENT_ID), {
      name: "Synthetic Patient",
      phone: "01000000000",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_patient_contacts", OTHER_PATIENT_ID), {
      name: "Other Synthetic Patient",
      phone: "01000000001",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_patient_admin", PATIENT_ID), {
      address: "Test address",
      age: "30",
      job: "Test job",
      branch: "Test branch",
      type: "Nutrition",
      doctor: "Test doctor",
      stage: "Follow-up",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_patient_admin", OTHER_PATIENT_ID), {
      address: "Other address",
      age: "40",
      job: "Other job",
      branch: "Other branch",
      type: "Physiotherapy",
      doctor: "Other doctor",
      stage: "Follow-up",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_patient_treatment", PATIENT_ID), {
      treatmentPlan: "Synthetic patient plan",
      sessionsPlan: "Synthetic sessions plan",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_patient_treatment", OTHER_PATIENT_ID), {
      treatmentPlan: "Other patient plan",
      sessionsPlan: "Other sessions plan",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_patient_reception_notes", PATIENT_ID), {
      receptionNotes: "Internal synthetic note",
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_bookings", "synthetic-booking"), {
      name: "Synthetic Patient",
      phone: "01000000000",
      branch: "Synthetic Test Branch",
      visitType: "Exam",
      date: "2099-01-01",
      time: "10:00",
      status: "في انتظار تأكيد الريسبشن",
      arrived: false,
      patientId: PATIENT_ID,
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    await setDoc(doc(db, "ram_care_bookings", "other-synthetic-booking"), {
      name: "Other Synthetic Patient",
      phone: "01000000001",
      branch: "Other Test Branch",
      visitType: "Exam",
      date: "2099-01-02",
      time: "11:00",
      status: "في انتظار تأكيد الريسبشن",
      arrived: false,
      patientId: OTHER_PATIENT_ID,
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
    status: "في انتظار تأكيد الريسبشن",
  }));
});

test("linked patients can read only their own approved profile, treatment plan and linked bookings", async () => {
  const db = testEnv.authenticatedContext(PATIENT_UID).firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_users", PATIENT_UID)));
  await assertFails(getDoc(doc(db, "ram_care_users", OTHER_PATIENT_UID)));

  await assertSucceeds(getDoc(doc(db, "ram_care_patient_contacts", PATIENT_ID)));
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_admin", PATIENT_ID)));
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_treatment", PATIENT_ID)));
  await assertFails(getDoc(doc(db, "ram_care_patient_contacts", OTHER_PATIENT_ID)));
  await assertFails(getDoc(doc(db, "ram_care_patient_admin", OTHER_PATIENT_ID)));
  await assertFails(getDoc(doc(db, "ram_care_patient_treatment", OTHER_PATIENT_ID)));

  await assertSucceeds(getDoc(doc(db, "ram_care_bookings", "synthetic-booking")));
  await assertFails(getDoc(doc(db, "ram_care_bookings", "other-synthetic-booking")));
  await assertFails(getDocs(query(
    collection(db, "ram_care_bookings"),
    where("patientId", "==", PATIENT_ID)
  ))); // Patient lists are returned only by the trusted callable, never broad client reads.

  await assertFails(getDoc(doc(db, "ram_care_patient_medical", PATIENT_ID)));
  await assertFails(getDoc(doc(db, "ram_care_patient_finance", PATIENT_ID)));
  await assertFails(getDoc(doc(db, "ram_care_patient_reception_notes", PATIENT_ID)));
  await assertFails(getDoc(doc(db, "ram_care_sessions", "synthetic-session")));

  await assertFails(setDoc(doc(db, "ram_care_users", PATIENT_UID), {
    role: "patient", active: true, patientId: OTHER_PATIENT_ID,
  }));
  await assertFails(setDoc(doc(db, "ram_care_patient_contacts", PATIENT_ID), {
    name: "Attempted takeover", phone: "01000000002",
  }));
  await assertFails(setDoc(doc(db, "ram_care_bookings", "patient-created-booking"), {
    name: "Synthetic Patient",
    phone: "01000000000",
    branch: "Test",
    visitType: "Exam",
    date: "2099-01-03",
    time: "12:00",
    status: "في انتظار تأكيد الريسبشن",
    patientId: PATIENT_ID,
  }));
});

function syntheticSession(id, doctorUid) {
  return {
    id,
    patientName: "Synthetic Patient",
    type: "Physiotherapy",
    price: 200,
    doctor: "Synthetic Session Doctor",
    doctorUid,
    docPercent: 50,
    docShare: 100,
    date: "2099-01-01",
    status: "لم تتم بعد",
    updatedAt: "2026-12-10T10:00:00.000Z",
  };
}

test("session doctors stay blocked while the session readiness marker is closed", async () => {
  const db = testEnv.authenticatedContext(SESSION_DOCTOR_UID).firestore();
  await assertFails(getDoc(doc(db, "ram_care_sessions", "synthetic-session")));
  await assertFails(getDocs(query(
    collection(db, "ram_care_sessions"),
    where("doctorUid", "==", SESSION_DOCTOR_UID)
  )));
  await assertFails(setDoc(doc(db, "ram_care_security_config", "sessionDoctorAccessV1"), {
    sessionsReady: true, invalidCount: 0, sessionsCount: 0,
  }));
});

test("session-doctor clients cannot read or write raw session docs, even after readiness passes", async () => {
  await testEnv.withSecurityRulesDisabled(async context => {
    const adminDb = context.firestore();
    await setDoc(doc(adminDb, "ram_care_sessions", "synthetic-session"),
      syntheticSession("synthetic-session", SESSION_DOCTOR_UID));
    await setDoc(doc(adminDb, "ram_care_sessions", "other-session"),
      syntheticSession("other-session", OTHER_SESSION_DOCTOR_UID));
    await setDoc(doc(adminDb, "ram_care_security_config", "sessionDoctorAccessV1"), {
      sessionsReady: true, invalidCount: 0, sessionsCount: 2,
    });
  });

  const db = testEnv.authenticatedContext(SESSION_DOCTOR_UID).firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_security_config", "sessionDoctorAccessV1")));
  await assertFails(getDoc(doc(db, "ram_care_sessions", "synthetic-session")));
  await assertFails(getDoc(doc(db, "ram_care_sessions", "other-session")));
  await assertFails(getDocs(collection(db, "ram_care_sessions")));
  await assertFails(getDocs(query(
    collection(db, "ram_care_sessions"),
    where("doctorUid", "==", SESSION_DOCTOR_UID)
  )));
  await assertFails(updateDoc(doc(db, "ram_care_sessions", "synthetic-session"), {
    status: "تمت",
    updatedAt: "2026-12-10T11:00:00.000Z",
  }));
  await assertFails(setDoc(doc(db, "ram_care_sessions", "injected-session"),
    syntheticSession("injected-session", SESSION_DOCTOR_UID)));

  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true, email_verified: true }).firestore();
  await assertSucceeds(getDoc(doc(adminDb, "ram_care_sessions", "synthetic-session")));
});

test("newly registered but unlinked users can check only their own missing profile", async () => {
  const unlinkedUid = "synthetic-unlinked-patient";
  const db = testEnv.authenticatedContext(unlinkedUid).firestore();
  const own = await assertSucceeds(getDoc(doc(db, "ram_care_users", unlinkedUid)));
  assert.equal(own.exists(), false);
  await assertFails(getDoc(doc(db, "ram_care_users", PATIENT_UID)));
  await assertFails(getDoc(doc(db, "ram_care_patient_contacts", PATIENT_ID)));
  await assertFails(getDocs(collection(db, "ram_care_patient_contacts")));
});

test("unverified or malformed patient profiles do not gain cross-record access", async () => {
  const malformedUid = "synthetic-malformed-patient";
  await testEnv.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "ram_care_users", malformedUid), {
      role: "patient",
      active: true,
      patientId: OTHER_PATIENT_ID,
      extra: "not allowed",
    });
  });
  const db = testEnv.authenticatedContext(malformedUid).firestore();
  await assertFails(getDoc(doc(db, "ram_care_patient_contacts", OTHER_PATIENT_ID)));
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

test("admin claims are denied when the manager registry is missing", async () => {
  await testEnv.withSecurityRulesDisabled(async context => {
    await deleteDoc(doc(context.firestore(), "ram_care_security_config", "managerRegistryV1"));
  });
  const db = testEnv.authenticatedContext(ADMIN_UID, {
    admin: true,
    email_verified: true,
  }).firestore();
  await assertFails(getDoc(doc(db, "ram_care_patient_finance", PATIENT_ID)));
  await assertFails(getDoc(doc(db, "ram_care_sessions", "synthetic-session")));
});

test("admin claims are denied when the live token does not confirm the email", async () => {
  const db = testEnv.authenticatedContext(ADMIN_UID, {
    admin: true,
    email_verified: false,
  }).firestore();
  await assertFails(getDoc(doc(db, "ram_care_patient_finance", PATIENT_ID)));
  await assertFails(getDoc(doc(db, "ram_care_admin_access", ADMIN_UID)));
});

test("manager candidate approval records remain server-only", async () => {
  const db = testEnv.authenticatedContext(ADMIN_UID, { admin: true, email_verified: true }).firestore();
  await assertFails(getDoc(doc(db, "ram_care_manager_candidates", "synthetic-candidate")));
  await assertFails(setDoc(doc(db, "ram_care_manager_candidates", "synthetic-candidate"), {
    email: "candidate@example.test",
    createdBy: ADMIN_UID,
    status: "pending",
  }));
});

test("revoked manager marker overrides a stale admin token and remains server-owned", async () => {
  await testEnv.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "ram_care_admin_access", ADMIN_UID), {
      active: false,
    });
  });
  const staleAdmin = testEnv.authenticatedContext(ADMIN_UID, { admin: true, email_verified: true }).firestore();
  await assertFails(getDoc(doc(staleAdmin, "ram_care_patient_finance", PATIENT_ID)));
  await assertFails(getDoc(doc(staleAdmin, "ram_care_admin_access", ADMIN_UID)));
  await assertFails(setDoc(doc(staleAdmin, "ram_care_admin_access", ADMIN_UID), { active: true }));
});

test("active manager marker permits admin access but cannot be changed from a browser client", async () => {
  await testEnv.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "ram_care_admin_access", ADMIN_UID), {
      active: true,
    });
    await setDoc(doc(context.firestore(), "ram_care_admin_access", "synthetic-other-manager"), {
      active: true,
    });
  });
  const db = testEnv.authenticatedContext(ADMIN_UID, { admin: true, email_verified: true }).firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_finance", PATIENT_ID)));
  await assertSucceeds(getDoc(doc(db, "ram_care_admin_access", ADMIN_UID)));
  await assertFails(getDoc(doc(db, "ram_care_admin_access", "synthetic-other-manager")));
  await assertFails(setDoc(doc(db, "ram_care_admin_access", ADMIN_UID), { active: false }));
});

test("only a trusted admin custom claim unlocks legacy and financial records", async () => {
  const db = testEnv.authenticatedContext(ADMIN_UID, { admin: true, email_verified: true }).firestore();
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


test("booking status must be one of the supported workflow states", async () => {
  const db = testEnv.authenticatedContext(RECEPTION_UID).firestore();
  const valid = {
    name: "Synthetic Patient",
    phone: "01000000000",
    branch: "Test",
    visitType: "Exam",
    date: "2099-01-04",
    time: "13:00",
    status: "في انتظار تأكيد الريسبشن",
  };
  await assertSucceeds(setDoc(doc(db, "ram_care_bookings", "valid-status-booking"), valid));
  await assertFails(setDoc(doc(db, "ram_care_bookings", "invalid-status-booking"), {
    ...valid,
    status: "Confirmed",
  }));
});


test("notifications are recipient-scoped and only the recipient can mark them read", async () => {
  const ownNotification = {
    recipientUid: RECEPTION_UID,
    title: "تذكير بموعد",
    body: "لديك تحديث جديد.",
    type: "appointment",
    createdAt: new Date("2026-12-17T08:00:00.000Z"),
    readAt: null,
  };
  await testEnv.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "ram_care_notifications", "notice-for-reception"), ownNotification);
    await setDoc(doc(db, "ram_care_notifications", "notice-for-someone-else"), {
      ...ownNotification,
      recipientUid: "synthetic-other-user",
    });
  });

  const receptionDb = testEnv.authenticatedContext(RECEPTION_UID).firestore();
  const doctorDb = testEnv.authenticatedContext(DOCTOR_UID).firestore();
  await assertSucceeds(getDoc(doc(receptionDb, "ram_care_notifications", "notice-for-reception")));
  await assertFails(getDoc(doc(doctorDb, "ram_care_notifications", "notice-for-reception")));
  await assertSucceeds(getDocs(query(
    collection(receptionDb, "ram_care_notifications"),
    where("recipientUid", "==", RECEPTION_UID),
  )));
  await assertFails(updateDoc(doc(doctorDb, "ram_care_notifications", "notice-for-reception"), {
    readAt: new Date("2026-12-17T08:01:00.000Z"),
  }));
  await assertSucceeds(updateDoc(doc(receptionDb, "ram_care_notifications", "notice-for-reception"), {
    readAt: new Date("2026-12-17T08:02:00.000Z"),
  }));
  await assertFails(updateDoc(doc(receptionDb, "ram_care_notifications", "notice-for-reception"), {
    body: "تم تغيير محتوى الإشعار",
  }));
});

test("only a trusted manager can create schema-valid notifications", async () => {
  const receptionDb = testEnv.authenticatedContext(RECEPTION_UID).firestore();
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, {
    admin: true,
    email_verified: true,
  }).firestore();
  const notice = {
    recipientUid: RECEPTION_UID,
    title: "تحديث جديد",
    body: "لديك تحديث جديد.",
    type: "system",
    createdAt: new Date("2026-12-17T08:00:00.000Z"),
    readAt: null,
  };
  await assertFails(setDoc(doc(receptionDb, "ram_care_notifications", "staff-create"), notice));
  await assertSucceeds(setDoc(doc(adminDb, "ram_care_notifications", "admin-create"), notice));
  await assertFails(setDoc(doc(adminDb, "ram_care_notifications", "invalid-type"), {
    ...notice,
    type: "diagnosis",
  }));
  await assertFails(setDoc(doc(adminDb, "ram_care_notifications", "extra-clinical-field"), {
    ...notice,
    diagnosis: "synthetic-only test value",
  }));
});


test("push device tokens are private to each user's own device collection", async () => {
  const ownDb = testEnv.authenticatedContext(RECEPTION_UID).firestore();
  const otherDb = testEnv.authenticatedContext(DOCTOR_UID).firestore();
  const devicePath = doc(ownDb, "ram_care_push_tokens", RECEPTION_UID, "devices", "device-test");
  const device = {
    ownerUid: RECEPTION_UID,
    token: "synthetic-fcm-token-for-testing-only",
    platform: "android",
    updatedAt: new Date("2026-12-17T08:00:00.000Z"),
  };
  await assertSucceeds(setDoc(devicePath, device));
  await assertSucceeds(getDoc(devicePath));
  await assertFails(getDoc(doc(otherDb, "ram_care_push_tokens", RECEPTION_UID, "devices", "device-test")));
  await assertFails(setDoc(doc(ownDb, "ram_care_push_tokens", DOCTOR_UID, "devices", "device-test"), {
    ...device,
    ownerUid: DOCTOR_UID,
  }));
  await assertFails(setDoc(doc(ownDb, "ram_care_push_tokens", RECEPTION_UID, "devices", "bad-platform"), {
    ...device,
    platform: "unknown",
  }));
  await assertSucceeds(deleteDoc(devicePath));
});


test("notification delivery event markers are server-only even to a trusted admin client", async () => {
  await testEnv.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "ram_care_notification_events", "synthetic-event"), {
      type: "session-assignment",
      sessionId: "synthetic-session",
      recipientUid: SESSION_DOCTOR_UID,
      createdAt: new Date("2026-12-17T08:00:00.000Z"),
    });
  });
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, {
    admin: true,
    email_verified: true,
  }).firestore();
  const staffDb = testEnv.authenticatedContext(SESSION_DOCTOR_UID).firestore();
  await assertFails(getDoc(doc(adminDb, "ram_care_notification_events", "synthetic-event")));
  await assertFails(setDoc(doc(adminDb, "ram_care_notification_events", "client-event"), {
    type: "session-assignment",
  }));
  await assertFails(getDoc(doc(staffDb, "ram_care_notification_events", "synthetic-event")));
});
