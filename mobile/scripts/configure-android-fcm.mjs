import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { access } from "node:fs/promises";

const appId = "com.ramclinics.app";
const projectId = "ram-clinics-f55dd";
const projectNumber = "571061190162";
const appDir = new URL("../android/app/", import.meta.url);
const rootGradleUrl = new URL("../android/build.gradle", import.meta.url);
const appGradleUrl = new URL("../android/app/build.gradle", import.meta.url);
const googleServicesUrl = new URL("../android/app/google-services.json", import.meta.url);

try {
  await access(googleServicesUrl);
} catch {
  console.log("Android Firebase Messaging setup skipped: google-services.json was not supplied.");
  process.exit(0);
}

let config;
try {
  config = JSON.parse(await readFile(googleServicesUrl, "utf8"));
} catch {
  throw new Error("google-services.json is not valid JSON.");
}
assert.equal(config.project_info?.project_id, projectId, "Firebase Android config must point to the approved production project.");
assert.equal(String(config.project_info?.project_number), projectNumber, "Firebase Android config must use the approved project number.");
assert.ok(
  Array.isArray(config.client) && config.client.some(client => client.client_info?.android_client_info?.package_name === appId),
  "google-services.json must include Android package com.ramclinics.app."
);

let rootGradle = await readFile(rootGradleUrl, "utf8");
if (!rootGradle.includes("com.google.gms:google-services:")) {
  const buildscriptDependencies = /(buildscript\s*\{[\s\S]*?dependencies\s*\{)/u;
  if (buildscriptDependencies.test(rootGradle)) {
    rootGradle = rootGradle.replace(buildscriptDependencies, "$1\n        classpath 'com.google.gms:google-services:4.5.0'");
  } else {
    rootGradle = "buildscript {\n    repositories { google(); mavenCentral() }\n    dependencies { classpath 'com.google.gms:google-services:4.5.0' }\n}\n\n" + rootGradle;
  }
  await writeFile(rootGradleUrl, rootGradle);
}

let appGradle = await readFile(appGradleUrl, "utf8");
if (!appGradle.includes("com.google.gms.google-services")) {
  appGradle = appGradle.trimEnd() + "\n\napply plugin: 'com.google.gms.google-services'\n";
  await writeFile(appGradleUrl, appGradle);
}
console.log("Android Firebase Messaging configured for the approved RAM CLINICS Firebase project.");
