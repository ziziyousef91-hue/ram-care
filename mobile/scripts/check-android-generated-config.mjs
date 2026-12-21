import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const appDir = new URL("../android/app/", import.meta.url);
const strings = await readFile(new URL("src/main/res/values/strings.xml", appDir), "utf8");
const manifest = await readFile(new URL("src/main/AndroidManifest.xml", appDir), "utf8");
const gradle = await readFile(new URL("build.gradle", appDir), "utf8");

assert.ok(
  strings.includes('<string name="app_name">RAM CLINICS</string>'),
  "The app label must be exactly RAM CLINICS, with a space.",
);
assert.ok(
  strings.includes('<string name="title_activity_main">RAM CLINICS</string>'),
  "The launcher activity label must also be exactly RAM CLINICS, with a space.",
);
const applicationIdLine = gradle.split(/\r?\n/u).find(line => line.trimStart().startsWith("applicationId"));
assert.ok(
  applicationIdLine?.includes('"com.ramclinics.app"'),
  "The generated Android applicationId must match com.ramclinics.app.",
);
assert.ok(
  manifest.includes('android:label="@string/app_name"'),
  "The Android application must use the verified app_name resource.",
);
assert.ok(
  manifest.includes('android:label="@string/title_activity_main"'),
  "The launcher activity must use the verified title_activity_main resource.",
);

assert.doesNotMatch(
  manifest,
  /<meta-data\\b(?=[^>]*\\bandroid:name="firebase_messaging_installation_id_enabled")(?=[^>]*\\bandroid:value="true")[^>]*>/su,
  "Firebase Installation IDs must stay disabled while the client/Worker use legacy FCM registration tokens.",
);

console.log("Verified Android display name: RAM CLINICS");
console.log("Verified Android package ID: com.ramclinics.app");
