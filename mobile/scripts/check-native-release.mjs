import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const html = await readFile(new URL("../../public/index.html", import.meta.url), "utf8");
const capacitor = JSON.parse(await readFile(new URL("../capacitor.config.json", import.meta.url), "utf8"));
const workflow = await readFile(
  new URL("../../.github/workflows/mobile-release-build.yml", import.meta.url),
  "utf8",
);

assert.equal(capacitor.appId, "com.ramclinics.app", "The approved launch package ID is required.");
assert.equal(capacitor.appName, "RAM CLINICS", "The store display name must remain RAM CLINICS.");
assert.equal(capacitor.webDir, "../public", "Capacitor must retain the reviewed web source.");
assert.equal(capacitor.server?.url, "https://ram-clinics-ui.pages.dev/", "Native release must load only the official HTTPS host.");
assert.equal(capacitor.server?.cleartext, false, "Cleartext HTTP must remain disabled.");
assert.match(html, /const approvedProductionHosts = new Set\(\["ram-clinics-ui\.pages\.dev"\]\)/,
  "The official production host must remain explicit.");
assert.match(html, /projectId: "ram-clinics-f55dd"/,
  "The approved production Firebase project must be configured.");
assert.match(html, /const approvedProductionFirebaseProjectId = "ram-clinics-f55dd"/,
  "The production Firebase project must be explicitly approved.");
assert.match(html, /firebaseConfig\.projectId !== approvedProductionFirebaseProjectId/,
  "The production project guard must remain enforced.");
assert.match(workflow, /bundleRelease/, "The workflow must produce an Android App Bundle.");
assert.doesNotMatch(workflow, /play.*publish|google-play-publisher/i,
  "The workflow must not publish to Google Play without human approval.");
assert.match(workflow, /ANDROID_KEYSTORE_BASE64/, "The workflow must require a protected signing key.");
assert.match(workflow, /if: github\.ref == 'refs\/heads\/ram-care-security-launch-2026-12-09'/,
  "Release signing must only run from the application branch.");
assert.match(workflow, /name: android-release/,
  "Release signing must use the protected Android release environment.");

console.log("Native release configuration checks passed.");
