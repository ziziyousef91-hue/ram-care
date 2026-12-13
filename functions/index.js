import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { HttpsError, onCall, onRequest } from "firebase-functions/v2/https";
import { auditPatientReadiness } from "./readiness-audit.js";
import { createReadinessHandler } from "./readiness-handler.js";
import { createPublicBookingHandler } from "./public-booking.js";
import { createSessionReadinessHandler } from "./session-readiness.js";
import {
  createEnsurePatientProfileHandler,
  createListAccountUsersHandler,
  createTeamAccountHandler,
  createSetAccountAccessHandler,
  createDeletePatientAccountHandler,
  createManagerCandidateHandler,
  createGrantManagerRoleHandler,
  createRevokeManagerRoleHandler,
} from "./account-access.js";

initializeApp();
const db = getFirestore();
const authAdmin = getAuth();

export const auditAndApproveStaffReadiness = onCall(
  createReadinessHandler({
    db,
    auth: authAdmin,
    HttpsError,
    auditPatientReadiness,
  })
);

// Public form submissions pass through this strict server-side validator.
// Firestore client rules remain closed to unauthenticated writes.
export const submitPublicBooking = onRequest(
  { region: "us-central1", maxInstances: 5, memory: "256MiB" },
  createPublicBookingHandler({ db })
);

// Account tools are all callable functions. Every manager operation rechecks the trusted admin claim on the server.
export const ensurePatientProfile = onCall(
  { region: "us-central1", maxInstances: 10, memory: "256MiB" },
  createEnsurePatientProfileHandler({ db, auth: authAdmin, HttpsError })
);

export const listAccountUsers = onCall(
  { region: "us-central1", maxInstances: 5, memory: "256MiB" },
  createListAccountUsersHandler({ db, auth: authAdmin, HttpsError })
);

export const createTeamAccount = onCall(
  { region: "us-central1", maxInstances: 5, memory: "256MiB" },
  createTeamAccountHandler({ db, auth: authAdmin, HttpsError })
);

export const setAccountAccess = onCall(
  { region: "us-central1", maxInstances: 5, memory: "256MiB" },
  createSetAccountAccessHandler({ db, auth: authAdmin, HttpsError })
);

export const deletePatientAccount = onCall(
  { region: "us-central1", maxInstances: 5, memory: "256MiB" },
  createDeletePatientAccountHandler({ db, auth: authAdmin, HttpsError })
);

// Session-doctor access is closed until a trusted server audit approves every record.
export const auditAndApproveSessionDoctors = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  createSessionReadinessHandler({ db, auth: authAdmin, HttpsError })
);

export const createManagerCandidate = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  createManagerCandidateHandler({ db, auth: authAdmin, HttpsError })
);

export const grantManagerRole = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  createGrantManagerRoleHandler({ db, auth: authAdmin, HttpsError })
);

export const revokeManagerRole = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  createRevokeManagerRoleHandler({ db, auth: authAdmin, HttpsError })
);
