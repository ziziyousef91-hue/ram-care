import test, { before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-security-roles-test";
const ADMIN_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
const TEST_UIDS = {
  reception: "test-reception-uid",
  doctor: "test-doctor-uid",
  nursing: "test-nursing-uid",
  intern: "test-intern-uid",
  inactiveReception: "test-inactive-reception-uid",
  contaminatedProfile: "test-contaminated-profile-uid",
};
let testEnv;

async function approveStaffCollections(flags = {}) {
  const db = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  await setDoc(doc(db, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: true,
    bookingsReady: true,
    medicalReady: true,
    treatmentReady: true,
    ...flags,
  });
}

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
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const profiles = [
      [TEST_UIDS.reception, { role: "reception", active: true }],
      [TEST_UIDS.doctor, { role: "doctor", active: true }],
      [TEST_UIDS.nursing, { role: "nursing", active: true }],
      [TEST_UIDS.intern, { role: "intern", active: true }],
      [TEST_UIDS.inactiveReception, { role: "reception", active: false }],
    ];
    for (const [uid, profile] of profiles) {
      await setDoc(doc(db, "ram_care_users", uid), profile);
    }
    await setDoc(doc(db, "ram_care_users", TEST_UIDS.contaminatedProfile), {
      role: "reception", active: true, privateNote: "must not be exposed to staff",
    });
    await setDoc(doc(db, "ram_care_patient_contacts", "patient-1"), {
      name: "Synthetic Patient", phone: "01000000000",
    });
    await setDoc(doc(db, "ram_care_patient_medical", "patient-1"), {
      diagnosis: "synthetic-only", history: "synthetic-only history",
    });
    await setDoc(doc(db, "ram_care_patient_treatment", "patient-1"), {
      treatmentPlan: "synthetic-only plan", medicationPlan: "synthetic-only medication plan",
    });
    await setDoc(doc(db, "ram_care_patient_reception_notes", "patient-1"), {
      notes: "synthetic-only note",
    });
    // Simulate historical/mistakenly-written documents containing fields that
    // would leak sensitive information if rules checked writes but not reads.
    await setDoc(doc(db, "ram_care_patient_contacts", "contaminated-contact"), {
      name: "Synthetic Patient", phone: "01000000000", diagnosis: "must not be readable",
    });
    await setDoc(doc(db, "ram_care_bookings", "contaminated-booking"), {
      name: "Synthetic Patient", phone: "01000000000", branch: "test",
      visitType: "exam", date: "2099-01-01", time: "10:00", status: "مؤكد",
      diagnosis: "must not be readable",
    });
    await setDoc(doc(db, "ram_care_bookings", "malformed-booking"), {
      name: "Synthetic Patient", phone: "01000000000", branch: "test",
      visitType: "exam", date: "2099-01-01", time: "10:00", status: "مؤكد",
      arrived: "yes",
    });
    await setDoc(doc(db, "ram_care_patient_medical", "contaminated-medical"), {
      diagnosis: "synthetic", secretFinance: 12345,
    });
    await setDoc(doc(db, "ram_care_patient_medical", "nested-medical"), {
      diagnosis: { hiddenExtra: "must not be readable" },
    });
    await setDoc(doc(db, "ram_care_patient_treatment", "contaminated-treatment"), {
      treatmentPlan: "synthetic", diagnosis: "must not be readable",
    });
    await setDoc(doc(db, "ram_care_patient_treatment", "nested-treatment"), {
      treatmentPlan: { hiddenExtra: "must not be readable" },
    });
    await setDoc(doc(db, "ram_care_patient_reception_notes", "contaminated-note"), {
      notes: "synthetic note", diagnosis: "must not be readable",
    });
    await setDoc(doc(db, "ram_care_bookings", "booking-1"), {
      name: "Synthetic Patient", phone: "01000000000", branch: "test",
      visitType: "follow-up", date: "2099-01-01", time: "10:00",
      status: "مؤكد", arrived: false,
    });
    await setDoc(doc(db, "ram_care_patients", "legacy-patient-1"), {
      name: "Synthetic Patient", phone: "01000000000", diagnosis: "legacy test data",
    });
    await setDoc(doc(db, "ram_care_sessions", "legacy-session-1"), {
      patientName: "Synthetic Patient", price: 100, docShare: 50,
    });
    await setDoc(doc(db, "ram_care_subscriptions", "legacy-sub-1"), {
      patientName: "Synthetic Patient", total: 1000, paid: 500,
    });
    await setDoc(doc(db, "ram_care_inventory", "legacy-inventory-1"), {
      item: "synthetic item", qty: 1, price: 10,
    });
  });
});

test("reception can work with contact data but not clinical or legacy combined records", async () => {
  await approveStaffCollections();
  const db = testEnv.authenticatedContext(TEST_UIDS.reception).firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_contacts", "patient-1")));
  await assertFails(getDoc(doc(db, "ram_care_patient_reception_notes", "patient-1")));
  await assertFails(getDoc(doc(db, "ram_care_patient_medical", "patient-1")));
  await assertFails(getDoc(doc(db, "ram_care_patient_treatment", "patient-1")));
  await assertFails(getDoc(doc(db, "ram_care_patients", "legacy-patient-1")));
  await assertSucceeds(setDoc(doc(db, "ram_care_patient_contacts", "new-patient"), {
    name: "New Synthetic Patient", phone: "01000000001",
  }));
  await assertFails(setDoc(doc(db, "ram_care_patient_contacts", "leak-test"), {
    name: "Synthetic Patient", phone: "01000000000", address: "must be rejected",
  }));
  await assertFails(setDoc(doc(db, "ram_care_patient_contacts", "leak-test-2"), {
    name: "Synthetic Patient", phone: "01000000000", diagnosis: "must be rejected",
  }));
  await assertFails(setDoc(doc(db, "ram_care_patient_medical", "patient-1"), {
    diagnosis: "reception must not write this",
  }));
  await assertFails(updateDoc(doc(db, "ram_care_users", TEST_UIDS.reception), { role: "admin" }));
  await assertFails(setDoc(doc(db, "ram_care_users", TEST_UIDS.reception), {
    role: "reception", active: true, privateNote: "must be rejected",
  }));
});

test("doctor can read contacts and manage clinical data, but cannot edit contacts or read legacy combined records", async () => {
  await approveStaffCollections();
  const db = testEnv.authenticatedContext(TEST_UIDS.doctor).firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_contacts", "patient-1")));
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_medical", "patient-1")));
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_treatment", "patient-1")));
  await assertSucceeds(updateDoc(doc(db, "ram_care_patient_medical", "patient-1"), {
    diagnosis: "updated synthetic diagnosis", updatedBy: TEST_UIDS.doctor,
  }));
  await assertFails(updateDoc(doc(db, "ram_care_patient_medical", "patient-1"), {
    diagnosis: "spoofed updater", updatedBy: "some-other-user",
  }));
  await assertFails(setDoc(doc(db, "ram_care_patient_medical", "missing-updater"), {
    diagnosis: "missing audit actor",
  }));
  await assertSucceeds(setDoc(doc(db, "ram_care_patient_treatment", "doctor-treatment"), {
    treatmentPlan: "synthetic doctor plan", updatedBy: TEST_UIDS.doctor,
  }));
  await assertFails(setDoc(doc(db, "ram_care_patient_treatment", "spoofed-treatment"), {
    treatmentPlan: "synthetic spoofed plan", updatedBy: "some-other-user",
  }));
  await assertFails(updateDoc(doc(db, "ram_care_patient_contacts", "patient-1"), {
    phone: "01099999999",
  }));
  await assertFails(getDoc(doc(db, "ram_care_patients", "legacy-patient-1")));
});

test("nursing can read the treatment plan but not diagnosis/history, and cannot edit clinical data", async () => {
  await approveStaffCollections();
  const db = testEnv.authenticatedContext(TEST_UIDS.nursing).firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_contacts", "patient-1")));
  await assertFails(getDoc(doc(db, "ram_care_patient_medical", "patient-1")));
  await assertSucceeds(getDoc(doc(db, "ram_care_patient_treatment", "patient-1")));
  await assertFails(setDoc(doc(db, "ram_care_patient_reception_notes", "patient-1"), {
    notes: "synthetic nursing follow-up",
  }));
  await assertFails(updateDoc(doc(db, "ram_care_patient_medical", "patient-1"), {
    diagnosis: "unauthorized edit",
  }));
  await assertFails(updateDoc(doc(db, "ram_care_patient_treatment", "patient-1"), {
    treatmentPlan: "unauthorized edit",
  }));
  await assertFails(getDoc(doc(db, "ram_care_patients", "legacy-patient-1")));
});

test("interns, inactive staff, and staff with contaminated profiles have no access", async () => {
  const internDb = testEnv.authenticatedContext(TEST_UIDS.intern).firestore();
  const inactiveDb = testEnv.authenticatedContext(TEST_UIDS.inactiveReception).firestore();
  const contaminatedProfileDb = testEnv.authenticatedContext(TEST_UIDS.contaminatedProfile).firestore();
  await assertFails(getDoc(doc(contaminatedProfileDb, "ram_care_users", TEST_UIDS.contaminatedProfile)));
  await assertFails(getDoc(doc(contaminatedProfileDb, "ram_care_patient_contacts", "patient-1")));
  for (const collectionName of [
    "ram_care_patient_contacts",
    "ram_care_patient_medical",
    "ram_care_patient_treatment",
    "ram_care_patient_reception_notes",
  ]) {
    await assertFails(getDoc(doc(internDb, collectionName, "patient-1")));
    await assertFails(getDoc(doc(inactiveDb, collectionName, "patient-1")));
  }
});


test("reception can manage booking-only records but cannot smuggle medical or financial fields", async () => {
  await approveStaffCollections();
  const db = testEnv.authenticatedContext(TEST_UIDS.reception).firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_bookings", "booking-1")));
  await assertSucceeds(setDoc(doc(db, "ram_care_bookings", "booking-2"), {
    name: "Synthetic New Patient", phone: "01000000002", branch: "test",
    visitType: "exam", date: "2099-01-02", time: "11:00", status: "مؤكد",
    arrived: false,
  }));
  await assertSucceeds(updateDoc(doc(db, "ram_care_bookings", "booking-1"), {
    status: "ملغي",
  }));
  await assertFails(setDoc(doc(db, "ram_care_bookings", "booking-leak"), {
    name: "Synthetic Patient", phone: "01000000000", branch: "test",
    visitType: "exam", date: "2099-01-03", time: "12:00", status: "مؤكد",
    diagnosis: "must be rejected",
  }));
  for (const [collectionName, recordId] of [
    ["ram_care_patients", "legacy-patient-1"],
    ["ram_care_sessions", "legacy-session-1"],
    ["ram_care_subscriptions", "legacy-sub-1"],
    ["ram_care_inventory", "legacy-inventory-1"],
  ]) {
    await assertFails(getDoc(doc(db, collectionName, recordId)));
  }
});

test("medical and treatment fields reject nested objects on staff writes", async () => {
  await approveStaffCollections();
  const db = testEnv.authenticatedContext(TEST_UIDS.doctor).firestore();
  await assertFails(setDoc(doc(db, "ram_care_patient_medical", "nested-write"), {
    diagnosis: { hiddenExtra: "must be rejected" },
  }));
  await assertFails(setDoc(doc(db, "ram_care_patient_treatment", "nested-write"), {
    treatmentPlan: { hiddenExtra: "must be rejected" },
  }));
  await assertFails(setDoc(doc(db, "ram_care_bookings", "malformed-write"), {
    name: "Synthetic Patient", phone: "01000000000", branch: "test",
    visitType: "exam", date: "2099-01-04", time: "12:00", status: "مؤكد",
    arrived: "yes",
  }));
});

test("staff cannot create or escalate role profiles, list all staff, or self-grant admin via auth claims", async () => {
  const db = testEnv.authenticatedContext(TEST_UIDS.reception, {
    role: "admin",
    isAdmin: true,
  }).firestore();
  await assertFails(setDoc(doc(db, "ram_care_users", "reception-created-admin"), {
    role: "admin", active: true,
  }));
  await assertFails(updateDoc(doc(db, "ram_care_users", TEST_UIDS.reception), {
    role: "admin", active: true,
  }));
  await assertFails(getDoc(doc(db, "ram_care_users", TEST_UIDS.doctor)));
  await assertFails(getDocs(collection(db, "ram_care_users")));
  await assertFails(getDoc(doc(db, "ram_care_patient_medical", "patient-1")));
  await assertFails(getDoc(doc(db, "ram_care_patient_treatment", "patient-1")));
  await assertFails(getDoc(doc(db, "ram_care_inventory", "legacy-inventory-1")));
});

test("staff cannot read existing contact, booking, medical, treatment, or note documents with extra fields", async () => {
  const receptionDb = testEnv.authenticatedContext(TEST_UIDS.reception).firestore();
  const doctorDb = testEnv.authenticatedContext(TEST_UIDS.doctor).firestore();
  const nursingDb = testEnv.authenticatedContext(TEST_UIDS.nursing).firestore();

  await assertFails(getDoc(doc(receptionDb, "ram_care_patient_contacts", "contaminated-contact")));
  // Rules do not filter lists: one contaminated document must make the whole query fail.
  await assertFails(getDocs(collection(receptionDb, "ram_care_patient_contacts")));
  await assertFails(getDocs(collection(receptionDb, "ram_care_bookings")));
  // Once lists are enabled, direct gets must still reject malformed documents.
  await approveStaffCollections();
  await assertFails(getDoc(doc(receptionDb, "ram_care_bookings", "contaminated-booking")));
  await assertFails(getDoc(doc(receptionDb, "ram_care_bookings", "malformed-booking")));
  await assertFails(deleteDoc(doc(receptionDb, "ram_care_bookings", "malformed-booking")));
  await assertFails(deleteDoc(doc(receptionDb, "ram_care_bookings", "contaminated-booking")));
  await assertFails(getDoc(doc(receptionDb, "ram_care_patient_reception_notes", "contaminated-note")));
  await assertFails(getDoc(doc(doctorDb, "ram_care_patient_medical", "contaminated-medical")));
  await assertFails(getDoc(doc(doctorDb, "ram_care_patient_medical", "nested-medical")));
  await assertFails(getDoc(doc(nursingDb, "ram_care_patient_treatment", "contaminated-treatment")));
  await assertFails(getDoc(doc(nursingDb, "ram_care_patient_treatment", "nested-treatment")));
});

test("admin retains access to legacy data and controls staff profiles", async () => {
  const db = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  await assertSucceeds(getDoc(doc(db, "ram_care_patients", "legacy-patient-1")));
  await assertSucceeds(updateDoc(doc(db, "ram_care_users", TEST_UIDS.reception), { active: false }));
  await assertSucceeds(setDoc(doc(db, "ram_care_patient_medical", "patient-2"), {
    diagnosis: "synthetic admin-created record",
  }));
  await assertFails(setDoc(doc(db, "ram_care_users", "bad-profile"), {
    role: "reception", active: true, unexpected: "not allowed",
  }));
});


test("withdrawing readiness blocks staff writes to the matching collection", async () => {
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  const receptionDb = testEnv.authenticatedContext(TEST_UIDS.reception).firestore();
  const doctorDb = testEnv.authenticatedContext(TEST_UIDS.doctor).firestore();
  await approveStaffCollections({ contactsReady: false });

  await assertFails(setDoc(doc(receptionDb, "ram_care_patient_contacts", "blocked-contact"), {
    name: "Blocked synthetic contact", phone: "01000000901",
  }));
  await assertSucceeds(setDoc(doc(receptionDb, "ram_care_bookings", "ready-booking"), {
    name: "Ready synthetic booking", phone: "01000000902", branch: "test",
    visitType: "exam", date: "2099-01-05", time: "13:00", status: "مؤكد",
  }));

  await assertSucceeds(updateDoc(doc(adminDb, "ram_care_security_config", "staffCollectionsV1"), {
    bookingsReady: false,
  }));
  await assertFails(setDoc(doc(receptionDb, "ram_care_bookings", "blocked-booking"), {
    name: "Blocked synthetic booking", phone: "01000000903", branch: "test",
    visitType: "exam", date: "2099-01-06", time: "14:00", status: "مؤكد",
  }));

  await assertSucceeds(updateDoc(doc(adminDb, "ram_care_security_config", "staffCollectionsV1"), {
    medicalReady: false,
  }));
  await assertFails(setDoc(doc(doctorDb, "ram_care_patient_medical", "blocked-medical"), {
    diagnosis: "synthetic blocked diagnosis", updatedBy: TEST_UIDS.doctor,
  }));

  await assertSucceeds(updateDoc(doc(adminDb, "ram_care_security_config", "staffCollectionsV1"), {
    treatmentReady: false,
  }));
  await assertFails(setDoc(doc(doctorDb, "ram_care_patient_treatment", "blocked-treatment"), {
    treatmentPlan: "synthetic blocked treatment", updatedBy: TEST_UIDS.doctor,
  }));
});

test("staff list queries require an approved schema-audit marker and work for clean collections", async () => {
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  const receptionDb = testEnv.authenticatedContext(TEST_UIDS.reception).firestore();
  const doctorDb = testEnv.authenticatedContext(TEST_UIDS.doctor).firestore();
  const nursingDb = testEnv.authenticatedContext(TEST_UIDS.nursing).firestore();

  // Lists remain denied while malformed historical documents might be present.
  await assertFails(getDocs(collection(receptionDb, "ram_care_patient_contacts")));
  await assertFails(getDocs(collection(receptionDb, "ram_care_bookings")));

  // Simulate an audited clean migration by removing malformed fixtures before approving lists.
  for (const [collectionName, recordId] of [
    ["ram_care_patient_contacts", "contaminated-contact"],
    ["ram_care_bookings", "contaminated-booking"],
    ["ram_care_bookings", "malformed-booking"],
    ["ram_care_patient_medical", "contaminated-medical"],
    ["ram_care_patient_medical", "nested-medical"],
    ["ram_care_patient_treatment", "contaminated-treatment"],
    ["ram_care_patient_treatment", "nested-treatment"],
  ]) {
    await assertSucceeds(deleteDoc(doc(adminDb, collectionName, recordId)));
  }

  await assertSucceeds(setDoc(doc(adminDb, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: true,
    bookingsReady: true,
    medicalReady: true,
    treatmentReady: true,
  }));

  await assertSucceeds(getDocs(collection(receptionDb, "ram_care_patient_contacts")));
  await assertSucceeds(getDocs(collection(receptionDb, "ram_care_bookings")));
  await assertSucceeds(getDocs(collection(doctorDb, "ram_care_patient_medical")));
  await assertSucceeds(getDocs(collection(nursingDb, "ram_care_patient_treatment")));

  // The marker cannot be given an unknown field, even by the manager.
  await assertFails(setDoc(doc(adminDb, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: true,
    bookingsReady: true,
    medicalReady: true,
    treatmentReady: true,
    unexpected: "must be rejected",
  }));

  await assertSucceeds(updateDoc(doc(adminDb, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: false,
  }));
  await assertFails(getDocs(collection(receptionDb, "ram_care_patient_contacts")));
  // The readiness gate must protect direct document reads as well as list queries.
  await assertFails(getDoc(doc(receptionDb, "ram_care_patient_contacts", "patient-1")));
});

test("deactivating a staff profile blocks subsequent contact reads and writes", async () => {
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  const staffDb = testEnv.authenticatedContext(TEST_UIDS.reception).firestore();
  await approveStaffCollections();
  await assertSucceeds(getDoc(doc(staffDb, "ram_care_patient_contacts", "patient-1")));
  await assertSucceeds(updateDoc(doc(adminDb, "ram_care_users", TEST_UIDS.reception), { active: false }));
  await assertFails(getDoc(doc(staffDb, "ram_care_patient_contacts", "patient-1")));
  await assertFails(setDoc(doc(staffDb, "ram_care_patient_contacts", "revoked-write"), {
    name: "Blocked Synthetic Patient", phone: "01000000999",
  }));
});

test("finance, sessions, subscriptions, and inventory remain manager-only", async () => {
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  const receptionDb = testEnv.authenticatedContext(TEST_UIDS.reception).firestore();
  const doctorDb = testEnv.authenticatedContext(TEST_UIDS.doctor).firestore();
  const nursingDb = testEnv.authenticatedContext(TEST_UIDS.nursing).firestore();
  const internDb = testEnv.authenticatedContext(TEST_UIDS.intern).firestore();

  // All fixtures are synthetic. These collections stay closed to staff until
  // dedicated schemas, workflows, and role policies have been reviewed.
  const protectedFixtures = [
    ["ram_care_patient_finance", "finance-test", {
      examFee: 100, medsCost: 50, payments: [{ amount: 25, date: "2099-01-01" }], balance: 125,
    }],
    ["ram_care_sessions", "session-test", {
      patientName: "Synthetic Patient", price: 100, status: "scheduled",
    }],
    ["ram_care_subscriptions", "subscription-test", {
      patientName: "Synthetic Patient", total: 1000, paid: 250, remaining: 750,
    }],
    ["ram_care_inventory", "inventory-test", {
      name: "Synthetic item", qty: 3, price: 10,
    }],
  ];

  for (const [collectionName, recordId, payload] of protectedFixtures) {
    const adminRef = doc(adminDb, collectionName, recordId);
    await assertSucceeds(setDoc(adminRef, payload));
    await assertSucceeds(getDoc(adminRef));
    for (const staffDb of [receptionDb, doctorDb, nursingDb, internDb]) {
      await assertFails(getDoc(doc(staffDb, collectionName, recordId)));
      await assertFails(setDoc(doc(staffDb, collectionName, "unauthorized-" + recordId), payload));
      await assertFails(getDocs(collection(staffDb, collectionName)));
    }
  }
});


test("manager finance writes reject negative costs, non-list payments, and unknown fields", async () => {
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  const financeRef = doc(adminDb, "ram_care_patient_finance", "finance-schema-test");

  await assertSucceeds(setDoc(financeRef, {
    examFee: 100,
    medsCost: 50,
    payments: [{ amount: 25, date: "2099-01-01", method: "cash" }],
    balance: 125,
  }));

  await assertFails(setDoc(doc(adminDb, "ram_care_patient_finance", "negative-exam"), {
    examFee: -1,
    medsCost: 0,
    payments: [],
    balance: 0,
  }));
  await assertFails(setDoc(doc(adminDb, "ram_care_patient_finance", "negative-meds"), {
    examFee: 0,
    medsCost: -1,
    payments: [],
    balance: 0,
  }));
  await assertFails(setDoc(doc(adminDb, "ram_care_patient_finance", "payments-not-list"), {
    examFee: 0,
    medsCost: 0,
    payments: { amount: 25 },
    balance: 0,
  }));
  await assertFails(setDoc(doc(adminDb, "ram_care_patient_finance", "unexpected-field"), {
    examFee: 0,
    medsCost: 0,
    payments: [],
    balance: 0,
    patientDiagnosis: "must not be stored in finance",
  }));
});


test("manager reception-note writes enforce the restricted schema", async () => {
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();

  await assertSucceeds(setDoc(doc(adminDb, "ram_care_patient_reception_notes", "valid-note-schema"), {
    notes: "Synthetic operational note",
    updatedAt: "2099-01-01T10:00:00.000Z",
    updatedBy: ADMIN_UID,
  }));

  await assertFails(setDoc(doc(adminDb, "ram_care_patient_reception_notes", "unknown-field-note"), {
    notes: "Synthetic operational note",
    diagnosis: "must be rejected",
  }));

  await assertFails(setDoc(doc(adminDb, "ram_care_patient_reception_notes", "invalid-note-type"), {
    notes: { text: "must be a string" },
  }));

  await assertFails(setDoc(doc(adminDb, "ram_care_patient_reception_notes", "oversized-note"), {
    notes: "x".repeat(10001),
  }));
});


test("admin authorization requires the trusted custom claim; a matching UID alone is insufficient", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "ram_care_patient_admin", "synthetic-admin-check"), {
      displayName: "Synthetic test record",
      note: "No real patient data",
    });
  });

  const uidOnlyDb = testEnv.authenticatedContext(ADMIN_UID).firestore();
  const claimedAdminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  const doctorWithoutClaim = testEnv.authenticatedContext(TEST_UIDS.doctor).firestore();
  const recordPath = ["ram_care_patient_admin", "synthetic-admin-check"];

  await assertFails(getDoc(doc(uidOnlyDb, ...recordPath)));
  await assertSucceeds(getDoc(doc(claimedAdminDb, ...recordPath)));
  await assertFails(getDoc(doc(doctorWithoutClaim, ...recordPath)));
});
