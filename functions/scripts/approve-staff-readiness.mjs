#!/usr/bin/env node
// One-time, operator-run readiness audit for projects that cannot deploy Cloud Functions.
// Default mode is READ-ONLY. Marker writes require --apply plus an exact project confirmation.
// Never prints document IDs or field values, and never writes patient records.
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { auditPatientReadiness } from "../readiness-audit.js";

const EXPECTED_PROJECT = "ram-care-security-test";
const MAX_DOCS_PER_COLLECTION = 5000;
const MARKER_PATH = "ram_care_security_config/staffCollectionsV1";
const COLLECTIONS = Object.freeze({
  contacts: "ram_care_patient_contacts",
  admin: "ram_care_patient_admin",
  medical: "ram_care_patient_medical",
  treatment: "ram_care_patient_treatment",
  finance: "ram_care_patient_finance",
  receptionNotes: "ram_care_patient_reception_notes",
  bookings: "ram_care_bookings",
  legacy: "ram_care_patients",
});

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
function hasArg(name) {
  return process.argv.includes(name);
}
async function closeReadinessGate(db) {
  await db.doc(MARKER_PATH).set({
    contactsReady: false,
    bookingsReady: false,
    medicalReady: false,
    treatmentReady: false,
  });
}

function safePrint(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

async function main() {
  const project = argValue("--project");
  const apply = hasArg("--apply");
  const confirmedProject = argValue("--confirm-project");

  if (project !== EXPECTED_PROJECT) {
    throw new Error(`Refusing to run: pass --project ${EXPECTED_PROJECT} explicitly.`);
  }
  if (apply && confirmedProject !== EXPECTED_PROJECT) {
    throw new Error(`Refusing to write: --apply also requires --confirm-project ${EXPECTED_PROJECT}.`);
  }
  if (!apply && confirmedProject) {
    throw new Error("Refusing ambiguous arguments: --confirm-project is only valid with --apply.");
  }

  const app = initializeApp({
    credential: applicationDefault(),
    projectId: EXPECTED_PROJECT,
  }, "ram-clinics-readiness-audit");
  const db = getFirestore(app);

  try {
    const snapshots = {};
    const overLimit = [];
    try {
      for (const [key, collectionName] of Object.entries(COLLECTIONS)) {
        const snap = await db.collection(collectionName).limit(MAX_DOCS_PER_COLLECTION + 1).get();
        if (snap.size > MAX_DOCS_PER_COLLECTION) {
          overLimit.push(key);
          snapshots[key] = { count: snap.size, rows: [] };
        } else {
          snapshots[key] = {
            count: snap.size,
            rows: snap.docs.map(doc => ({ id: doc.id, data: doc.data() })),
          };
        }
      }
    } catch {
      if (apply) {
        try { await closeReadinessGate(db); } catch {}
      }
      throw new Error(apply
        ? "Collection read failed; the script attempted to close the readiness gate. Verify the marker before enabling staff access."
        : "Collection read failed; no writes were attempted.");
    }

    if (overLimit.length) {
      if (apply) await closeReadinessGate(db);
      safePrint({
        project: EXPECTED_PROJECT,
        approved: false,
        reason: "collection_over_audit_limit",
        collectionsOverLimit: overLimit,
        markerWritten: apply,
        note: apply
          ? "Audit exceeded the safe limit; the readiness marker was closed."
          : "Read-only audit only. No readiness marker was written.",
      });
      process.exitCode = 2;
      return;
    }

    const audit = auditPatientReadiness({
      contacts: snapshots.contacts.rows,
      admin: snapshots.admin.rows,
      medical: snapshots.medical.rows,
      treatment: snapshots.treatment.rows,
      finance: snapshots.finance.rows,
      receptionNotes: snapshots.receptionNotes.rows,
      bookings: snapshots.bookings.rows,
      legacyPatientRecords: snapshots.legacy.count,
    });

    const report = {
      project: EXPECTED_PROJECT,
      mode: apply ? "apply" : "read-only",
      approved: audit.ready === true && audit.auditComplete === true,
      cleanLaunchReady: audit.cleanLaunchReady,
      auditComplete: audit.auditComplete,
      counts: audit.counts,
      invalid: audit.invalid,
      incompletePatientSplits: audit.incompletePatientSplits,
      markerWritten: false,
    };

    if (!report.approved) {
      if (apply) {
        await closeReadinessGate(db);
        report.markerWritten = true;
      }
      safePrint({
        ...report,
        note: apply
          ? "Audit did not pass; the readiness marker was closed."
          : "Read-only audit only. No readiness marker was written; do not enable staff access.",
      });
      process.exitCode = 2;
      return;
    }

    if (apply) {
      try {
        await db.doc(MARKER_PATH).set({
          contactsReady: true,
          bookingsReady: true,
          medicalReady: true,
          treatmentReady: true,
        });
      } catch {
        try { await closeReadinessGate(db); } catch {}
        throw new Error("The audit passed but the readiness marker write failed; the script attempted to close the gate. Verify the marker before enabling staff access.");
      }
      report.markerWritten = true;
      report.note = "Audit passed and the readiness marker was written. Verify the app with a staff test account before handoff.";
    } else {
      report.note = "Read-only audit passed. Re-run with --apply and --confirm-project ram-care-security-test only when you intentionally want to open the staff readiness gate.";
    }

    safePrint(report);
  } finally {
    await app.delete();
  }
}

main().catch(error => {
  // Do not print SDK errors that could contain resource paths or configuration details.
  process.stderr.write(`Readiness audit stopped safely: ${error?.message || "unknown error"}\n`);
  process.exitCode = 1;
});
