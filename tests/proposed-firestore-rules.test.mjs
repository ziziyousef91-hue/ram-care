import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-proposed-rules-tests";

function verifiedContext(env, uid, claims = {}) {
  return env.authenticatedContext(uid, { email_verified: true, ...claims });
}
const ADMIN_UID = "synthetic-test-admin-only";
const RECEPTION_UID = "synthetic-test-reception";
const DOCTOR_UID = "synthetic-test-doctor";
const NURSING_UID = "synthetic-test-nursing";
const INTERN_UID = "synthetic-test-intern";
const INACTIVE_UID = "synthetic-test-inactive";
const PATIENT_ID = "synthetic-patient-1";

test("proposed Firestore rules enforce direct per-role reads and writes", async () => {
  let env;
  try {
    const proposedRules = readFileSync(new URL("../firestore.roles-proposed.rules", import.meta.url), "utf8");
    assert.ok(
      proposedRules.includes('request.auth.token.get("admin", false) == true'),
      "proposed rules must require a trusted admin custom claim"
    );
    const emulatorRules = proposedRules;

    env = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: emulatorRules },
    });
    await env.clearFirestore();

    await env.withSecurityRulesDisabled(async context => {
      const db = context.firestore();
      await setDoc(doc(db, "ram_care_security_config", "managerRegistryV1"), {
        initialized: true,
        activeUids: [ADMIN_UID],
      });
      await setDoc(doc(db, "ram_care_admin_access", ADMIN_UID), { active: true });
      const profiles = [
        [RECEPTION_UID, { role: "reception", active: true }],
        [DOCTOR_UID, { role: "doctor", active: true }],
        [NURSING_UID, { role: "nursing", active: true }],
        [INTERN_UID, { role: "intern", active: true }],
        [INACTIVE_UID, { role: "reception", active: false }],
      ];
      for (const [uid, profile] of profiles) {
        await setDoc(doc(db, "ram_care_users", uid), profile);
      }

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
      await setDoc(doc(db, "ram_care_bookings", "synthetic-booking-1"), {
        name: "Synthetic Patient",
        phone: "01000000000",
        branch: "Test branch",
        visitType: "Exam",
        date: "2099-01-01",
        time: "10:00",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2026-12-10T00:00:00.000Z",
      });
      await setDoc(doc(db, "ram_care_patient_medical", PATIENT_ID), {
        history: "Synthetic private medical history",
        diagnosis: "Synthetic private diagnosis",
        updatedAt: "2026-12-10T00:00:00.000Z",
        updatedBy: DOCTOR_UID,
      });
      await setDoc(doc(db, "ram_care_patient_treatment", PATIENT_ID), {
        treatmentPlan: "Synthetic treatment plan",
        sessionsPlan: "Synthetic sessions plan",
        updatedAt: "2026-12-10T00:00:00.000Z",
        updatedBy: DOCTOR_UID,
      });
      await setDoc(doc(db, "ram_care_patient_admin", PATIENT_ID), {
        address: "Synthetic address",
        age: "30",
      });
      await setDoc(doc(db, "ram_care_patient_finance", PATIENT_ID), {
        examFee: 100,
        medsCost: 25,
      });
      await setDoc(doc(db, "ram_care_patient_reception_notes", PATIENT_ID), {
        receptionNotes: "Synthetic internal note",
        updatedAt: "2026-12-10T00:00:00.000Z",
      });
    });

    const reception = verifiedContext(env, RECEPTION_UID).firestore();
    const doctor = verifiedContext(env, DOCTOR_UID).firestore();
    const nursing = verifiedContext(env, NURSING_UID).firestore();
    const intern = verifiedContext(env, INTERN_UID).firestore();
    const inactive = verifiedContext(env, INACTIVE_UID).firestore();
    const admin = verifiedContext(env, ADMIN_UID, { admin: true, email_verified: true }).firestore();

    // Each account can only read its own safe profile; roles cannot self-promote.
    await assertSucceeds(getDoc(doc(reception, "ram_care_users", RECEPTION_UID)));
    await assertFails(getDoc(doc(reception, "ram_care_users", DOCTOR_UID)));
    await assertFails(setDoc(doc(reception, "ram_care_users", RECEPTION_UID), {
      role: "admin",
      active: true,
    }));

    // Allowed operational/clinical reads are intentionally different for each role.
    for (const db of [reception, doctor, nursing]) {
      await assertSucceeds(getDoc(doc(db, "ram_care_patient_contacts", PATIENT_ID)));
      await assertSucceeds(getDoc(doc(db, "ram_care_bookings", "synthetic-booking-1")));
      await assertSucceeds(getDocs(collection(db, "ram_care_patient_contacts")));
    }
    await assertSucceeds(getDoc(doc(doctor, "ram_care_patient_medical", PATIENT_ID)));
    await assertSucceeds(getDocs(collection(doctor, "ram_care_patient_medical")));
    await assertSucceeds(getDoc(doc(doctor, "ram_care_patient_treatment", PATIENT_ID)));
    await assertSucceeds(getDoc(doc(nursing, "ram_care_patient_treatment", PATIENT_ID)));

    // Sensitive collections must remain denied even if a staff client bypasses the UI.
    for (const db of [reception, doctor, nursing, intern]) {
      await assertFails(getDoc(doc(db, "ram_care_patient_admin", PATIENT_ID)));
      await assertFails(getDoc(doc(db, "ram_care_patient_finance", PATIENT_ID)));
      await assertFails(getDoc(doc(db, "ram_care_patient_reception_notes", PATIENT_ID)));
    }
    for (const db of [reception, nursing, intern]) {
      await assertFails(getDoc(doc(db, "ram_care_patient_medical", PATIENT_ID)));
      await assertFails(getDocs(collection(db, "ram_care_patient_medical")));
    }
    for (const db of [reception, intern]) {
      await assertFails(getDoc(doc(db, "ram_care_patient_treatment", PATIENT_ID)));
    }
    for (const db of [intern]) {
      await assertFails(getDoc(doc(db, "ram_care_patient_contacts", PATIENT_ID)));
      await assertFails(getDoc(doc(db, "ram_care_bookings", "synthetic-booking-1")));
    }
    await assertFails(getDoc(doc(inactive, "ram_care_patient_contacts", PATIENT_ID)));

    // Reception can create only schema-safe contacts/bookings, never add clinical fields.
    await assertSucceeds(setDoc(doc(reception, "ram_care_patient_contacts", "reception-new-contact"), {
      name: "Synthetic New Contact",
      phone: "01000000001",
      updatedAt: "2026-12-10T00:00:00.000Z",
    }));
    await assertFails(setDoc(doc(reception, "ram_care_patient_contacts", "reception-injected-contact"), {
      name: "Synthetic New Contact",
      phone: "01000000001",
      diagnosis: "Must be rejected",
    }));
    await assertSucceeds(setDoc(doc(reception, "ram_care_bookings", "reception-new-booking"), {
      name: "Synthetic New Contact",
      phone: "01000000001",
      branch: "Test branch",
      visitType: "Follow-up",
      date: "2099-01-02",
      time: "10:30",
      status: "في انتظار تأكيد الريسبشن",
      arrived: false,
    }));
    await assertFails(setDoc(doc(reception, "ram_care_bookings", "reception-injected-booking"), {
      name: "Synthetic New Contact",
      phone: "01000000001",
      branch: "Test branch",
      visitType: "Follow-up",
      date: "2099-01-02",
      time: "10:30",
      status: "في انتظار تأكيد الريسبشن",
      diagnosis: "Must be rejected",
    }));
    await assertFails(setDoc(doc(doctor, "ram_care_patient_contacts", "doctor-contact-forbidden"), {
      name: "Doctor Must Not Create Contacts",
      phone: "01000000002",
    }));
    await assertFails(updateDoc(doc(nursing, "ram_care_patient_treatment", PATIENT_ID), {
      treatmentPlan: "Nursing must not modify clinician's plan",
    }));

    // Doctors may update their own signed records, but cannot spoof another UID.
    await assertSucceeds(updateDoc(doc(doctor, "ram_care_patient_medical", PATIENT_ID), {
      diagnosis: "Doctor-owned synthetic update",
      updatedBy: DOCTOR_UID,
      updatedAt: "2026-12-10T00:05:00.000Z",
    }));
    await assertFails(updateDoc(doc(doctor, "ram_care_patient_medical", PATIENT_ID), {
      updatedBy: RECEPTION_UID,
    }));

    // Readiness is a server-controlled migration gate, not a client-side preference.
    await assertSucceeds(getDoc(doc(reception, "ram_care_security_config", "staffCollectionsV1")));
    await assertFails(getDocs(collection(reception, "ram_care_security_config")));
    await env.withSecurityRulesDisabled(async context => {
      await updateDoc(doc(context.firestore(), "ram_care_security_config", "staffCollectionsV1"), {
        contactsReady: false,
      });
    });
    await assertFails(getDoc(doc(reception, "ram_care_patient_contacts", PATIENT_ID)));
    await assertSucceeds(getDoc(doc(reception, "ram_care_bookings", "synthetic-booking-1")));

    // Only the specifically substituted synthetic admin may access finance.
    await assertSucceeds(getDoc(doc(admin, "ram_care_patient_finance", PATIENT_ID)));
    await assertSucceeds(getDoc(doc(admin, "ram_care_patient_reception_notes", PATIENT_ID)));
  } finally {
    await env?.cleanup();
  }
});
