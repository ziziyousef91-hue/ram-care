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
import { splitPatientBackup } from "../scripts/split-patient-backup.mjs";
import { validateMigrationReadiness } from "../scripts/validate-migration-readiness.mjs";

const PROJECT_ID = "demo-ram-care-migration-e2e";
const ADMIN_UID = "1Z9LchbFtFhu26Xh452rG0419Ox1";
const STAFF = {
  reception: "migration-reception-synthetic",
  doctor: "migration-doctor-synthetic",
  nursing: "migration-nursing-synthetic",
  intern: "migration-intern-synthetic",
  inactiveReception: "migration-inactive-reception-synthetic",
  malformedProfile: "migration-malformed-profile-synthetic",
  wrongRole: "migration-wrong-role-synthetic",
};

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

test("synthetic split payloads reconcile in the Firestore emulator and retain role boundaries", async () => {
  const sourceBackup = {
    patients: [
      {
        id: "synthetic-patient-a",
        name: "Synthetic Patient A",
        phone: "01000000901",
        address: "Synthetic-only address",
        age: 41,
        branch: "Synthetic branch",
        type: "Synthetic specialty",
        doctor: "Synthetic doctor",
        stage: "Synthetic stage",
        history: "Synthetic history",
        diagnosis: "Synthetic diagnosis",
        treatment: "Synthetic treatment plan",
        sessionsPlan: "Two synthetic sessions",
        examFee: 200,
        medsCost: 25,
        receptionNotes: "Synthetic note requiring review",
        updatedAt: "2099-01-01T00:00:00.000Z",
      },
      { id: "synthetic-duplicate", name: "Synthetic duplicate A", phone: "01000000902" },
      { id: "synthetic-duplicate", name: "Synthetic duplicate B", phone: "01000000903" },
      {
        id: "synthetic-unknown",
        name: "Synthetic unknown field",
        phone: "01000000904",
        unexpectedClinicalField: "must be blocked",
      },
      { id: "synthetic/invalid", name: "Synthetic invalid ID", phone: "01000000905" },
    ],
    bookings: [
      {
        id: "synthetic-booking-a",
        name: "Synthetic Patient A",
        phone: "01000000901",
        branch: "Synthetic branch",
        visitType: "exam",
        date: "2099-01-02",
        time: "07:30 م",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2098-12-01T10:00:00.000Z",
      },
      {
        id: "synthetic-booking-leak",
        name: "Synthetic Patient A",
        phone: "01000000901",
        branch: "Synthetic branch",
        visitType: "exam",
        date: "2099-01-02",
        time: "08:00",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2098-12-01T10:00:00.000Z",
        diagnosis: "must be blocked from bookings",
      },
    ],
  };

  const split = splitPatientBackup(sourceBackup);

  // Reconcile exactly what is eligible for emulator seeding; all other records stay review-only.
  assert.equal(split.report.inputPatientCount, 5);
  assert.equal(split.report.acceptedPatientCount, 1);
  assert.equal(split.report.contactCount, 1);
  assert.equal(split.report.medicalCount, 1);
  assert.equal(split.report.treatmentCount, 1);
  assert.equal(split.report.financeCount, 1);
  assert.equal(split.report.receptionNotesForReviewCount, 1);
  assert.deepEqual(split.contacts.map((item) => item.id), ["synthetic-patient-a"]);
  assert.deepEqual(split.medical.map((item) => item.id), ["synthetic-patient-a"]);
  assert.deepEqual(split.treatment.map((item) => item.id), ["synthetic-patient-a"]);
  assert.deepEqual(split.finance.map((item) => item.id), ["synthetic-patient-a"]);
  assert.deepEqual(split.bookings.map((item) => item.id), ["synthetic-booking-a"]);
  assert.equal(split.bookings[0].data.time, "19:30");
  assert.equal(split.report.blockedRecords.length, 4);
  assert.equal(split.report.blockedBookingRecords.length, 1);

  // Confirm the split field sets before writing any test fixture to the emulator.
  assert.deepEqual(Object.keys(split.contacts[0].data).sort(), ["name", "phone"]);
  assert.deepEqual(Object.keys(split.medical[0].data).sort(), ["diagnosis", "history"]);
  assert.deepEqual(Object.keys(split.treatment[0].data).sort(), ["sessionsPlan", "treatmentPlan"]);
  assert.deepEqual(Object.keys(split.finance[0].data).sort(), ["examFee", "medsCost"]);
  assert.deepEqual(Object.keys(split.bookings[0].data).sort(), [
    "arrived", "branch", "date", "name", "phone", "status", "time", "updatedAt", "visitType",
  ]);

  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();

    for (const [role, uid] of Object.entries(STAFF)) {
      if (["inactiveReception", "malformedProfile", "wrongRole"].includes(role)) continue;
      await setDoc(doc(db, "ram_care_users", uid), { role, active: true });
    }

    // The clinic owner is also the doctor: model the same synthetic UID as an active doctor
    // while isAdmin() grants the separate, explicit admin-only capability in this emulator test.
    await setDoc(doc(db, "ram_care_users", ADMIN_UID), { role: "doctor", active: true });
    await setDoc(doc(db, "ram_care_users", STAFF.inactiveReception), { role: "reception", active: false });
    await setDoc(doc(db, "ram_care_users", STAFF.malformedProfile), {
      role: "reception", active: true, unexpectedPrivilege: true,
    });
    await setDoc(doc(db, "ram_care_users", STAFF.wrongRole), { role: "patient", active: true });

    const seedSplit = async (collectionName, records) => {
      for (const record of records) {
        await setDoc(doc(db, collectionName, record.id), record.data);
      }
    };

    await seedSplit("ram_care_patient_contacts", split.contacts);
    await seedSplit("ram_care_bookings", split.bookings);
    await seedSplit("ram_care_patient_medical", split.medical);
    await seedSplit("ram_care_patient_treatment", split.treatment);
    await seedSplit("ram_care_patient_finance", split.finance);
    await seedSplit("ram_care_patient_reception_notes", split.receptionNotesForReview);

    // Legacy combined records stay synthetic and admin-only until migration is approved.
    await setDoc(doc(db, "ram_care_patients", "synthetic-legacy-combined"), {
      name: "Synthetic legacy patient",
      phone: "01000000999",
      history: "Synthetic legacy clinical history",
      diagnosis: "Synthetic legacy diagnosis",
      examFee: 200,
      medsCost: 25,
    });

    // Start closed: the source fixture contains duplicates and blocked records.
    // Dirty input must never be treated as readiness approval.
    await setDoc(doc(db, "ram_care_security_config", "staffCollectionsV1"), {
      contactsReady: false,
      bookingsReady: false,
      medicalReady: false,
      treatmentReady: false,
    });
  });

  const receptionDb = testEnv.authenticatedContext(STAFF.reception).firestore();
  const doctorDb = testEnv.authenticatedContext(STAFF.doctor).firestore();
  const nursingDb = testEnv.authenticatedContext(STAFF.nursing).firestore();
  const internDb = testEnv.authenticatedContext(STAFF.intern).firestore();
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, { admin: true }).firestore();
  const inactiveReceptionDb = testEnv.authenticatedContext(STAFF.inactiveReception).firestore();
  const malformedProfileDb = testEnv.authenticatedContext(STAFF.malformedProfile).firestore();
  const wrongRoleDb = testEnv.authenticatedContext(STAFF.wrongRole).firestore();

  // The dirty source backup must fail the validator and keep staff access closed.
  const dirtyReadiness = validateMigrationReadiness(split.report);
  assert.equal(dirtyReadiness.staffCollectionsReady, false);
  assert.equal(dirtyReadiness.productionReleaseReady, false);
  await assertFails(getDoc(doc(receptionDb, "ram_care_patient_contacts", "synthetic-patient-a")));
  await assertFails(getDoc(doc(receptionDb, "ram_care_bookings", "synthetic-booking-a")));
  // List queries must also stay closed for every staff domain until its own
  // readiness flag is approved; Firestore rules cannot filter unsafe documents
  // out of a list response after access has been granted.
  await assertFails(getDocs(collection(receptionDb, "ram_care_patient_contacts")));
  await assertFails(getDocs(collection(receptionDb, "ram_care_bookings")));
  await assertFails(getDocs(collection(doctorDb, "ram_care_patient_medical")));
  await assertFails(getDocs(collection(doctorDb, "ram_care_patient_treatment")));
  await assertFails(getDocs(collection(nursingDb, "ram_care_patient_treatment")));

  // This explicit admin-only override is test scaffolding for the role-boundary
  // matrix below, not a recommendation to approve a dirty migration in production.
  // The dirty-report assertions above verify the gate stays closed before this point.
  await assertSucceeds(setDoc(doc(adminDb, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: true,
    bookingsReady: true,
    medicalReady: true,
    treatmentReady: true,
  }));

  // Write-path checks: valid least-privilege writes succeed; role escalation and
  // clinical-field smuggling into reception-readable contacts are denied.
  await assertSucceeds(setDoc(doc(receptionDb, "ram_care_patient_contacts", "synthetic-contact-create"), {
    name: "Synthetic Contact Create",
    phone: "01000000111",
  }));
  await assertFails(setDoc(doc(receptionDb, "ram_care_patient_contacts", "synthetic-contact-leak"), {
    name: "Synthetic Contact Leak",
    phone: "01000000112",
    diagnosis: "must be rejected",
  }));
  await assertFails(setDoc(doc(doctorDb, "ram_care_patient_contacts", "synthetic-doctor-contact-write"), {
    name: "Synthetic Doctor Contact",
    phone: "01000000113",
  }));
  await assertSucceeds(setDoc(doc(doctorDb, "ram_care_patient_medical", "synthetic-doctor-medical-write"), {
    diagnosis: "Synthetic doctor-authored diagnosis",
    updatedBy: STAFF.doctor,
  }));
  await assertFails(setDoc(doc(doctorDb, "ram_care_patient_medical", "synthetic-doctor-forged-author"), {
    diagnosis: "Synthetic forged author",
    updatedBy: STAFF.nursing,
  }));
  await assertSucceeds(setDoc(doc(doctorDb, "ram_care_patient_treatment", "synthetic-doctor-treatment-write"), {
    treatmentPlan: "Synthetic treatment plan",
    updatedBy: STAFF.doctor,
  }));
  await assertFails(setDoc(doc(nursingDb, "ram_care_patient_treatment", "synthetic-nursing-treatment-write"), {
    treatmentPlan: "Nursing must not author this plan",
    updatedBy: STAFF.nursing,
  }));

  // Reception can read only the contact and booking payloads.
  await assertSucceeds(getDoc(doc(receptionDb, "ram_care_patient_contacts", "synthetic-patient-a")));
  await assertSucceeds(getDoc(doc(receptionDb, "ram_care_bookings", "synthetic-booking-a")));
  await assertSucceeds(getDocs(collection(receptionDb, "ram_care_patient_contacts")));
  await assertSucceeds(getDocs(collection(receptionDb, "ram_care_bookings")));
  await assertFails(getDoc(doc(receptionDb, "ram_care_patient_medical", "synthetic-patient-a")));
  await assertFails(getDoc(doc(receptionDb, "ram_care_patient_treatment", "synthetic-patient-a")));
  await assertFails(getDoc(doc(receptionDb, "ram_care_patient_finance", "synthetic-patient-a")));
  await assertFails(getDoc(doc(receptionDb, "ram_care_patient_reception_notes", "synthetic-patient-a")));

  // Doctors can read medical/treatment; nursing gets treatment but not diagnosis/history.
  await assertSucceeds(getDoc(doc(doctorDb, "ram_care_patient_medical", "synthetic-patient-a")));
  await assertSucceeds(getDoc(doc(doctorDb, "ram_care_patient_treatment", "synthetic-patient-a")));
  await assertSucceeds(getDocs(collection(doctorDb, "ram_care_patient_medical")));
  await assertSucceeds(getDoc(doc(nursingDb, "ram_care_patient_treatment", "synthetic-patient-a")));
  await assertFails(getDoc(doc(nursingDb, "ram_care_patient_medical", "synthetic-patient-a")));
  await assertFails(getDoc(doc(nursingDb, "ram_care_patient_finance", "synthetic-patient-a")));
  await assertFails(getDoc(doc(internDb, "ram_care_patient_contacts", "synthetic-patient-a")));
  await assertFails(getDoc(doc(internDb, "ram_care_bookings", "synthetic-booking-a")));

  // Inactive, malformed, and unapproved-role profiles never gain staff access.
  for (const db of [inactiveReceptionDb, malformedProfileDb, wrongRoleDb]) {
    await assertFails(getDoc(doc(db, "ram_care_patient_contacts", "synthetic-patient-a")));
    await assertFails(getDoc(doc(db, "ram_care_bookings", "synthetic-booking-a")));
    await assertFails(getDoc(doc(db, "ram_care_patient_medical", "synthetic-patient-a")));
    await assertFails(getDoc(doc(db, "ram_care_patient_treatment", "synthetic-patient-a")));
  }

  // Collection queries must enforce the same role boundaries as direct document reads.
  await assertFails(getDocs(collection(receptionDb, "ram_care_patient_medical")));
  await assertFails(getDocs(collection(receptionDb, "ram_care_patient_treatment")));
  await assertFails(getDocs(collection(receptionDb, "ram_care_patient_finance")));
  await assertFails(getDocs(collection(nursingDb, "ram_care_patient_medical")));
  await assertFails(getDocs(collection(nursingDb, "ram_care_patient_finance")));
  await assertFails(getDocs(collection(internDb, "ram_care_patient_contacts")));
  await assertFails(getDocs(collection(internDb, "ram_care_bookings")));

  for (const db of [inactiveReceptionDb, malformedProfileDb, wrongRoleDb]) {
    await assertFails(getDocs(collection(db, "ram_care_patient_contacts")));
    await assertFails(getDocs(collection(db, "ram_care_bookings")));
    await assertFails(getDocs(collection(db, "ram_care_patient_medical")));
    await assertFails(getDocs(collection(db, "ram_care_patient_treatment")));
  }

  // Legacy combined patient documents must remain admin-only for direct reads and collection queries.
  for (const db of [receptionDb, doctorDb, nursingDb, internDb, inactiveReceptionDb, malformedProfileDb, wrongRoleDb]) {
    await assertFails(getDoc(doc(db, "ram_care_patients", "synthetic-legacy-combined")));
    await assertFails(getDocs(collection(db, "ram_care_patients")));
  }
  await assertSucceeds(getDoc(doc(adminDb, "ram_care_patients", "synthetic-legacy-combined")));
  await assertSucceeds(getDocs(collection(adminDb, "ram_care_patients")));

  // The finance output is intentionally admin-only under the conservative fallback rule.
  await assertSucceeds(getDoc(doc(adminDb, "ram_care_patient_finance", "synthetic-patient-a")));
  await assertSucceeds(getDoc(doc(adminDb, "ram_care_patient_reception_notes", "synthetic-patient-a")));

  // Staff can inspect only their own safe profile and cannot grant themselves privileges.
  await assertSucceeds(getDoc(doc(receptionDb, "ram_care_users", STAFF.reception)));
  await assertFails(getDoc(doc(receptionDb, "ram_care_users", STAFF.doctor)));
  await assertFails(getDocs(collection(receptionDb, "ram_care_users")));
  await assertFails(setDoc(doc(receptionDb, "ram_care_users", STAFF.reception), {
    role: "admin",
    active: true,
  }));

  // Admin-controlled readiness flags act as a closed gate for staff reads and writes.
  await assertSucceeds(setDoc(doc(adminDb, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: false,
    bookingsReady: true,
    medicalReady: true,
    treatmentReady: true,
  }));
  await assertFails(getDoc(doc(receptionDb, "ram_care_patient_contacts", "synthetic-patient-a")));
  await assertFails(setDoc(doc(receptionDb, "ram_care_patient_contacts", "synthetic-contact-while-closed"), {
    name: "Synthetic Closed Gate",
    phone: "01000000114",
  }));
  await assertSucceeds(setDoc(doc(adminDb, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: true,
    bookingsReady: true,
    medicalReady: true,
    treatmentReady: true,
  }));
  await assertSucceeds(getDoc(doc(receptionDb, "ram_care_patient_contacts", "synthetic-patient-a")));

  // Booking writes are reception-only for staff and reject clinical-field smuggling.
  await assertSucceeds(setDoc(doc(receptionDb, "ram_care_bookings", "synthetic-reception-booking-create"), {
    name: "Synthetic Reception Booking",
    phone: "01000000115",
    branch: "Synthetic branch",
    visitType: "exam",
    date: "2099-02-01",
    time: "10:00",
    status: "pending",
  }));
  await assertFails(setDoc(doc(receptionDb, "ram_care_bookings", "synthetic-booking-clinical-leak"), {
    name: "Synthetic Booking Leak",
    phone: "01000000116",
    branch: "Synthetic branch",
    visitType: "exam",
    date: "2099-02-01",
    time: "10:30",
    status: "pending",
    diagnosis: "must be rejected",
  }));
  await assertFails(setDoc(doc(doctorDb, "ram_care_bookings", "synthetic-doctor-booking-write"), {
    name: "Synthetic Doctor Booking",
    phone: "01000000117",
    branch: "Synthetic branch",
    visitType: "exam",
    date: "2099-02-01",
    time: "11:00",
    status: "pending",
  }));

  // Only admin may alter the readiness marker; staff cannot reopen a closed gate.
  await assertFails(setDoc(doc(receptionDb, "ram_care_security_config", "staffCollectionsV1"), {
    contactsReady: true,
    bookingsReady: true,
    medicalReady: true,
    treatmentReady: true,
  }));
});
