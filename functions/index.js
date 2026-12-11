import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { auditPatientReadiness } from "./readiness-audit.js";
import { createReadinessHandler } from "./readiness-handler.js";

initializeApp();
const db = getFirestore();

export const auditAndApproveStaffReadiness = onCall(
  createReadinessHandler({
    db,
    HttpsError,
    auditPatientReadiness,
    adminUid: process.env.READINESS_ADMIN_UID,
  })
);
