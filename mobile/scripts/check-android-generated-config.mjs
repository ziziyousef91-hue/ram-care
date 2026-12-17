import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const appDir = new URL("../android/app/", import.meta.url);
const strings = await readFile(new URL("src/main/res/values/strings.xml", appDir), "utf8");
const manifest = await readFile(new URL("src/main/AndroidManifest.xml", appDir), "utf8");

assert.match(
  strings,
  /<string name="app_name">RAM CLINICS<\/string>/u,
  "The launcher name shown under the app icon must be exactly RAM CLINICS, with a space.",
);
assert.match(
  strings,
  /<string name="package_name">com\.ramclinics\.app<\/string>/u,
  "The generated Android package name must match the owner-approved package ID.",
);
assert.match(
  manifest,
  /android:label="@string\/app_name"/u,
  "The Android launcher must use the verified app_name resource.",
);

console.log("Verified Android launcher label: RAM CLINICS");
console.log("Verified Android package ID: com.ramclinics.app");
