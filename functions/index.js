import { assertApprovedFirebaseProject } from "./project-guard.js";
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
// The clinic owner explicitly approved this project ID on 2026-12-14.
// Every API still fails closed if deployed to another project or if a conflicting override is supplied.
const APPROVED_CLINIC_FIREBASE_PROJECT_ID = "ram-clinics-f55dd";
const configuredApproval = process.env.RAM_CLINICS_APPROVED_PROJECT_ID || "";
// No environment override can silently authorize a different Firebase project.
const approvedProjectId = !configuredApproval || configuredApproval === APPROVED_CLINIC_FIREBASE_PROJECT_ID
  ? APPROVED_CLINIC_FIREBASE_PROJECT_ID
  : "";

function approvedCallable(handler) {
  return async (request) => {
    assertApprovedFirebaseProject(HttpsError, runtimeProjectId, approvedProjectId);
    return handler(request);
  };
}

export const auditAndApproveStaffReadiness = onCall(
  approvedCallable(createReadinessHandler({
    db,
    auth: getAuth(),
    HttpsError,
    auditPatientReadiness,
  }))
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
    approvedProjectId,
  })
);

// A verified email and trusted admin approval are required before an account can access one patient record.
export const linkPatientAccountToRecord = onCall(
  approvedCallable(createPatientPortalLinkHandler({ db, auth: getAuth(), HttpsError }))
);

// Staff roles are assigned only by the trusted administrator to verified existing accounts.
export const linkStaffAccountToRole = onCall(
  approvedCallable(createStaffAccountLinkHandler({ db, auth: getAuth(), HttpsError }))
);

// Returns only safe scheduling fields for the currently linked, verified patient.
export const listMyPatientBookings = onCall(
  { region: "us-central1", maxInstances: 5 },
  approvedCallable(createPatientBookingsHandler({ db, HttpsError }))
);

// Session-doctor access stays closed until this trusted server-side audit passes.
export const auditAndApproveSessionDoctors = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  approvedCallable(createSessionReadinessHandler({ db, auth: getAuth(), HttpsError }))
);

export const listMyAssignedSessions = onCall(
  { region: "us-central1", maxInstances: 5, memory: "256MiB" },
  approvedCallable(createListMyAssignedSessionsHandler({ db, auth: getAuth(), HttpsError }))
);

export const updateMyAssignedSessionStatus = onCall(
  { region: "us-central1", maxInstances: 5, memory: "256MiB" },
  approvedCallable(createUpdateMyAssignedSessionStatusHandler({ db, auth: getAuth(), HttpsError }))
);

// One-time migration: only existing enabled admin-claim accounts explicitly listed by the current manager are marked active.
export const initializeManagerRegistry = onCall(
  { region: "us-central1", maxInstances: 1, memory: "256MiB" },
  approvedCallable(createInitializeManagerRegistryHandler({ db, auth: getAuth(), HttpsError, projectId: runtimeProjectId, approvedProjectId }))
);

export const createManagerCandidate = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  approvedCallable(createManagerCandidateHandler({ db, auth: getAuth(), HttpsError, projectId: runtimeProjectId, approvedProjectId }))
);

export const grantManagerRole = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  approvedCallable(createGrantManagerRoleHandler({ db, auth: getAuth(), HttpsError, projectId: runtimeProjectId, approvedProjectId }))
);

export const revokeManagerRole = onCall(
  { region: "us-central1", maxInstances: 3, memory: "256MiB" },
  approvedCallable(createRevokeManagerRoleHandler({ db, auth: getAuth(), HttpsError, projectId: runtimeProjectId, approvedProjectId }))
);
