import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const projectId = process.env.GCLOUD_PROJECT || "";
const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || "";
const uid = process.argv[2];

if (!projectId.startsWith("demo-")) {
  throw new Error("Refusing to update test identity unless GCLOUD_PROJECT starts with demo-.");
}
if (!emulatorHost) {
  throw new Error("Refusing to update test identity unless FIREBASE_AUTH_EMULATOR_HOST is configured.");
}
if (!uid || uid.length > 128) {
  throw new Error("A valid synthetic Auth Emulator UID is required.");
}

const app = initializeApp({ projectId }, `ram-clinics-emulator-verify-${process.pid}`);
try {
  await getAuth(app).updateUser(uid, { emailVerified: true });
  console.log(`Verified synthetic account email in the Auth Emulator for ${uid}.`);
} finally {
  await deleteApp(app);
}
