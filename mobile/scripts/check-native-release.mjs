import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const html = await readFile(new URL("../../public/index.html", import.meta.url), "utf8");
const capacitor = JSON.parse(await readFile(new URL("../capacitor.config.json", import.meta.url), "utf8"));
const workflow = await readFile(
  new URL("../../.github/workflows/mobile-release-build.yml", import.meta.url),
  "utf8",
);
const mobilePackage = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const notificationModule = await readFile(
  new URL("../../public/ram-clinics-notifications.js", import.meta.url),
  "utf8",
);
const messagingSetup = await readFile(new URL("./configure-android-fcm.mjs", import.meta.url), "utf8");
const generatedAndroidCheck = await readFile(
  new URL("./check-android-generated-config.mjs", import.meta.url),
  "utf8",
);

// Preserve the reviewed native identity and official production host.
assert.equal(capacitor.appId, "com.ramclinics.app", "The approved launch package ID is required.");
assert.equal(capacitor.appName, "RAM CLINICS", "The store display name must remain RAM CLINICS.");
assert.equal(capacitor.webDir, "../public", "Capacitor must retain the reviewed web source.");
assert.equal(
  capacitor.server?.url,
  "https://ram-clinics-ui.pages.dev/",
  "Native release must load only the official HTTPS host.",
);
assert.equal(capacitor.server?.cleartext, false, "Cleartext HTTP must remain disabled.");
assert.match(
  html,
  /const approvedProductionHosts = new Set\(\["ram-clinics-ui\.pages\.dev"\]\)/,
  "The official production host must remain explicit.",
);
assert.match(html, /projectId: "ram-clinics-f55dd"/,
  "The approved production Firebase project must be configured.");
assert.match(html, /const approvedProductionFirebaseProjectId = "ram-clinics-f55dd"/,
  "The production Firebase project must be explicitly approved.");
assert.match(html, /firebaseConfig\.projectId !== approvedProductionFirebaseProjectId/,
  "The production project guard must remain enforced.");

// Keep the notification plugin and lifecycle cleanup requirements.
assert.equal(
  mobilePackage.dependencies?.["@capacitor-firebase/messaging"],
  "9.0.0",
  "Native push must use the Capacitor 9-compatible Firebase Messaging plugin.",
);
assert.deepEqual(
  capacitor.plugins?.FirebaseMessaging?.presentationOptions,
  ["alert", "badge", "sound"],
  "Native foreground notifications must have explicit presentation options.",
);
assert.match(notificationModule, /ram_care_push_tokens/,
  "The app must store push registrations in the user-scoped collection.");
assert.match(notificationModule, /RAM_CLINICS_PUSH_CLEANUP/,
  "The app must clean up device registration on sign-out.");
assert.match(messagingSetup, /ram-clinics-f55dd/,
  "The Android messaging setup must verify the approved Firebase project.");

// Ensure the generated Android project keeps the approved app identity.
assert.ok(
  workflow.includes("node scripts/check-android-generated-config.mjs"),
  "The Android release workflow must verify the generated launcher name and package ID.",
);
assert.ok(generatedAndroidCheck.includes('<string name="app_name">RAM CLINICS</string>'));
assert.ok(generatedAndroidCheck.includes('<string name="title_activity_main">RAM CLINICS</string>'));
assert.ok(generatedAndroidCheck.includes("applicationId"));
assert.ok(generatedAndroidCheck.includes("com.ramclinics.app"));
assert.ok(generatedAndroidCheck.includes('android:label="@string/app_name"'));
assert.ok(generatedAndroidCheck.includes('android:label="@string/title_activity_main"'));
assert.ok(generatedAndroidCheck.includes("Firebase Installation IDs must stay disabled"));
assert.ok(workflow.includes("Re-verify Android manifest and FCM token compatibility mode"));

// Require Firebase Messaging configuration from a protected secret, validate it,
// and never commit the generated google-services.json file.
assert.match(workflow, /GOOGLE_SERVICES_JSON_BASE64/,
  "The release workflow must support Firebase Android configuration without committing the config file.");
assert.ok(workflow.includes('test -n "$GOOGLE_SERVICES_JSON_BASE64"'),
  "A store release must fail closed when the Firebase Android config secret is absent.");
assert.ok(workflow.includes("node scripts/configure-android-fcm.mjs"),
  "A store release must validate the Firebase project and Android package before building.");

// Require an explicit owner-approved package ID at release time.
if (process.env.REQUIRE_NATIVE_RELEASE_APPROVAL === "true") {
  assert.equal(
    process.env.ANDROID_PACKAGE_ID_OWNER_APPROVED,
    capacitor.appId,
    "Store release requires an explicit owner-approved GitHub Actions variable matching the configured Android package ID.",
  );
}
assert.match(workflow, /REQUIRE_NATIVE_RELEASE_APPROVAL: "true"/,
  "The release workflow must require owner approval.");
assert.match(workflow, /ANDROID_PACKAGE_ID_OWNER_APPROVED/,
  "The release workflow must pass the owner-approved package ID to the release check.");

// Retain release safety gates while producing both signed artifacts.
assert.match(workflow, /bundleRelease/, "The workflow must produce an Android App Bundle.");
assert.match(workflow, /assembleRelease/, "The workflow must produce an installable APK.");
assert.doesNotMatch(workflow, /play.*publish|google-play-publisher/i,
  "The workflow must not publish to Google Play without human approval.");
assert.match(workflow, /ANDROID_KEYSTORE_BASE64/,
  "The workflow must require a protected signing key.");
assert.match(workflow, /if: github\.ref == 'refs\/heads\/ram-care-security-launch-2026-12-09'/,
  "Release signing must only run from the application branch.");
assert.match(workflow, /name: android-release/,
  "Release signing must use the protected Android release environment.");

console.log("Native release and notifications configuration checks passed.");
