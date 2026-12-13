import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { HttpsError, onCall, onRequest } from "firebase-functions/v2/https";
import { auditPatientReadiness } from "./readiness-audit.js";
import { createReadinessHandler } from "./readiness-handler.js";
import { createPublicBookingHandler } from "./public-booking.js";
import { createPatientPortalLinkHandler } from "./patient-portal-handler.js";
import { createStaffAccountLinkHandler } from "./staff-portal-handler.js";
import { createSessionReadinessHandler } from "./session-readiness.js";
import { createListMyAssignedSessionsHandler, createUpdateMyAssignedSessionStatusHandler } from "./session-doctor-handler.js";
import { createInitializeManagerRegistryHandler, createManagerCandidateHandler, createGrantManagerRoleHandler, createRevokeManagerRoleHandler } from "./manager-access.js";
import { createPatientBookingsHandler } from "./patient-bookings-handler.js";

const adminApp = initializeApp();
const db = getFirestore(adminApp);
const runtimeProjectId = process.env.GCLOUD_PROJECT
  || process.env.GCP_PROJECT
  || process.env.GOOGLE_CLOUD_PROJECT
  || adminApp.options.projectId
  || "";
// Set only after the clinic-owned production Firebase project has been verified.
// Manager mutations remain disabled when this explicit approval is absent or mismatched.
const approvedManagerProjectId = process.env.RAM_CLINICS_MANAGER_PROJECT_ID || "";
const approvedBookingProjectId = process.env.RAM_CLINICS_BOOKING_PROJECT_ID || "";

export const auditAndApproveStaffReadiness = onCall(
  createReadinessHandler({
    db,
    auth: getAuth(),
    HttpsError,
    auditPatientReadiness,
  })
);

// Public form submissions pass through this strict server-side validator.
// Firestore client rules remain closed to unauthenticated writes.
// Add preview origins only in the isolated test project's environment.
// Example: RAM_CLINICS_PUBLIC_BOOKING_EXTRA_ORIGINS=https://feature-ram-clinics-role-ses.ram-clinics-ui.pages.dev
const publicBookingExtraOrigins = (process.env.RAM_CLINICS_PUBLIC_BOOKING_EXTRA_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

export const submitPublicBooking = onRequest(
  { region: "us-central1", maxInstances: 5, memory: "256MiB" },
  createPublicBookingHandler({
    db,
    allowedOrigins: publicBookingExtraOrigins,
    projectId: runtimeProjectId,
    approvedProjectId: approvedBookingProjectId,
  })
);

// A verified email and trusted admin approval are required before an account can access one patient record.
export const linkPatientAccountToRecord = onCall(
  createPatientPortalLinkHandler({ db, auth: getAuth(), HttpsError })
);

// Staff roles are assigned only by the trusted administrator to verified existing accounts.
export const linkStaffAccountToRole = onCall(
  createStaffAccountLinkHandler({ db, auth: getAuth(), HttpsError })
);

// Returns only safe scheduling fields for the currently linked, verified patient.
export const listMyPatientBookings = onCall(
  { region: "us-central1", maxInstances: 5 },
  createPatientBookingsHandler({ db, HttpsError })
);

// Session-doctor access stays closed until this trusted server-side audit passes.
export const auditAndApproveSessionDoctors = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  createSessionReadinessHandler({ db, auth: getAuth(), HttpsError })
);

export const listMyAssignedSessions = onCall(
  { region: "us-central1", maxInstances: 5, memory: "256MiB" },
  createListMyAssignedSessionsHandler({ db, auth: getAuth(), HttpsError })
);

export const updateMyAssignedSessionStatus = onCall(
  { region: "us-central1", maxInstances: 5, memory: "256MiB" },
  createUpdateMyAssignedSessionStatusHandler({ db, auth: getAuth(), HttpsError })
);

// One-time migration: only existing enabled admin-claim accounts explicitly listed by the current manager are marked active.
export const initializeManagerRegistry = onCall(
  { region: "us-central1", maxInstances: 1, memory: "256MiB" },
  createInitializeManagerRegistryHandler({ db, auth: getAuth(), HttpsError, projectId: runtimeProjectId, approvedProjectId: approvedManagerProjectId })
);

export const createManagerCandidate = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  createManagerCandidateHandler({ db, auth: getAuth(), HttpsError, projectId: runtimeProjectId, approvedProjectId: approvedManagerProjectId })
);

export const grantManagerRole = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  createGrantManagerRoleHandler({ db, auth: getAuth(), HttpsError, projectId: runtimeProjectId, approvedProjectId: approvedManagerProjectId })
);

export const revokeManagerRole = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  createRevokeManagerRoleHandler({ db, auth: getAuth(), HttpsError, projectId: runtimeProjectId, approvedProjectId: approvedManagerProjectId })
);
