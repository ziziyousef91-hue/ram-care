import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const EXPECTED_PROJECT_ID = "ram-care-security-test";
const activeProjectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
const confirmedProjectId = process.env.CONFIRM_PROJECT_ID;
const [uid, mode = "verify"] = process.argv.slice(2);

function stop(message) {
  console.error(message);
  process.exit(1);
}

if (activeProjectId !== EXPECTED_PROJECT_ID) {
  stop("Refusing to continue: GCLOUD_PROJECT/GOOGLE_CLOUD_PROJECT must be ram-care-security-test.");
}
if (confirmedProjectId !== EXPECTED_PROJECT_ID) {
  stop("Refusing to continue: set CONFIRM_PROJECT_ID=ram-care-security-test explicitly.");
}
if (!uid || !/^[A-Za-z0-9:_-]{1,128}$/.test(uid)) {
  stop("Usage: node functions/scripts/admin-claim.mjs <AUTH_UID> [verify|grant-admin]");
}
if (!["verify", "grant-admin"].includes(mode)) {
  stop("Mode must be either verify or grant-admin.");
}
if (mode === "grant-admin" && process.env.CONFIRM_ADMIN_CLAIM_UID !== uid) {
  stop("Refusing to grant administrator access: CONFIRM_ADMIN_CLAIM_UID must exactly match the requested UID.");
}

const app = initializeApp({
  credential: applicationDefault(),
  projectId: EXPECTED_PROJECT_ID,
}, "ram-clinics-admin-claim-tool");
const auth = getAuth(app);

try {
  let user = await auth.getUser(uid);

  if (mode === "grant-admin") {
    // Preserve any other custom claims; only add the reviewed admin claim.
    await auth.setCustomUserClaims(uid, {
      ...(user.customClaims || {}),
      admin: true,
    });
    user = await auth.getUser(uid);
    if (user.customClaims?.admin !== true) {
      throw new Error("Admin claim was not confirmed after the update.");
    }
  }

  console.log(JSON.stringify({
    projectId: EXPECTED_PROJECT_ID,
    uid,
    disabled: user.disabled,
    adminClaim: user.customClaims?.admin === true,
    mode,
  }, null, 2));
} catch (error) {
  console.error("Admin claim tool failed:", error?.code || error?.message || "unknown error");
  process.exitCode = 1;
}
