import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const html = await readFile(new URL("../../public/index.html", import.meta.url), "utf8");
const workflow = await readFile(new URL("../../.github/workflows/mobile-preview-build.yml", import.meta.url), "utf8");
const capacitor = JSON.parse(await readFile(new URL("../capacitor.config.json", import.meta.url), "utf8"));
const generatedAndroidCheck = await readFile(new URL("./check-android-generated-config.mjs", import.meta.url), "utf8");

assert.match(html, /const approvedProductionHosts = new Set\(\["ram-clinics-ui\.pages\.dev"\]\)/,
  "Only the official Pages host should be allowed by the production host guard.");
assert.match(html, /window\.Capacitor\.isNativePlatform\(\)/,
  "Native access must require Capacitor's native-platform check.");
assert.match(html, /location\.hostname === "localhost"/,
  "Native access must require the expected local WebView hostname.");
assert.match(html, /window\.RAM_CLINICS_NATIVE_RELEASE === true/,
  "Native access must require the explicit release-build marker.");
assert.match(html, /firebaseConfig\.projectId === "ram-care-security-test"/,
  "The production page must reject the test-only Firebase project.");
assert.equal(capacitor.appName, "RAM CLINICS", "Product name must remain RAM CLINICS.");
assert.equal(capacitor.appId, "com.ramclinics.app", "The owner-approved Android package ID must remain stable.");
assert.ok(workflow.includes("node scripts/check-android-generated-config.mjs"),
  "The debug preview must verify the generated Android launcher name and package ID.");
assert.ok(generatedAndroidCheck.includes('<string name="app_name">RAM CLINICS</string>'));
assert.ok(generatedAndroidCheck.includes('<string name="title_activity_main">RAM CLINICS</string>'));
assert.ok(generatedAndroidCheck.includes('applicationId'));
assert.ok(generatedAndroidCheck.includes('com.ramclinics.app'));
assert.ok(generatedAndroidCheck.includes('android:label="@string/app_name"'));
assert.ok(generatedAndroidCheck.includes('android:label="@string/title_activity_main"'));
assert.equal(capacitor.webDir, "../public", "Capacitor must package the reviewed production web files.");
assert.doesNotMatch(workflow, /RAM_CLINICS_NATIVE_RELEASE\s*=\s*true/,
  "The debug-preview workflow must never unlock live Firebase in the native shell.");
assert.match(workflow, /assembleDebug/, "This workflow must remain a debug preview, not a release build.");
assert.doesNotMatch(workflow, /bundleRelease|assembleRelease|play.*publish/i,
  "The preview workflow must not create or publish a store release.");

console.log("Native preview gate checks passed; production Firebase remains locked in the debug APK.");
