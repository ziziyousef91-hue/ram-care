import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const projectId = process.env.GCLOUD_PROJECT || "";
const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || "";
const uid = process.argv[2];

if (!projectId.startsWith("demo-")) {
  throw new Error("Refusing to set test claims unless GCLOUD_PROJECT starts with demo-.");
}
if (!emulatorHost) {
  throw new Error("Refusing to set test claims unless FIREBASE_AUTH_EMULATOR_HOST is configured.");
}
if (!uid || uid.length > 128) {
  throw new Error("A valid synthetic Auth Emulator UID is required.");
}

const app = initializeApp({ projectId }, `ram-clinics-emulator-claims-${process.pid}`);
try {
  // This helper is guarded to demo-* projects and the Auth Emulator only.
  // Seed the account's verification state as well as the test-only admin claim,
  // matching the verified-email requirements in the reviewed rules.
  await getAuth(app).updateUser(uid, { emailVerified: true });
  await getAuth(app).setCustomUserClaims(uid, { admin: true });
  console.log(`Assigned a verified synthetic admin account in the Auth Emulator for ${uid}.`);
} finally {
  await deleteApp(app);
}
