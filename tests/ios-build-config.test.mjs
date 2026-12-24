import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = relativePath => readFile(new URL("../" + relativePath, import.meta.url), "utf8");

test("the isolated iOS shell pins a mutually compatible Capacitor 8 toolchain", async () => {
  const shell = JSON.parse(await read("mobile/ios-shell/package.json"));
  assert.equal(shell.dependencies["@capacitor/core"], "8.0.0");
  assert.equal(shell.dependencies["@capacitor/ios"], "8.0.0");
  assert.equal(shell.devDependencies["@capacitor/cli"], "8.0.0");
  assert.equal(shell.dependencies["@capacitor-firebase/messaging"], "8.7.0");
  assert.equal(shell.devDependencies["@capacitor/assets"], "4.0.0");
});

test("iOS simulator CI uses the standard macOS 26 Intel runner and checks Xcode 26", async () => {
  const workflow = await read(".github/workflows/ios-simulator-build.yml");
  assert.match(workflow, /runs-on: macos-26-intel/);
  assert.match(workflow, /node-version: 22/);
  assert.match(workflow, /Xcode_26\\*\\.app/);
  assert.match(workflow, /\\^Xcode 26/);
  assert.match(workflow, /RAM-CLINICS-iOS-Simulator-Preview/);
  assert.match(workflow, /RAM_CLINICS_IOS_GOOGLE_SERVICE_INFO_PLIST_BASE64/);
  assert.match(workflow, /prepare-ios-native\\.mjs/);
  assert.doesNotMatch(workflow, /runs-on: xcode-27/);
});

test("notification module selects the matching plugin for iOS and Android shells", async () => {
  const source = await read("public/ram-clinics-notifications.js");
  const androidShell = JSON.parse(await read("mobile/package.json"));
  assert.match(source, /platform === "ios" \\? "8\\.7\\.0" : "9\\.0\\.0"/);
  assert.equal(androidShell.dependencies["@capacitor-firebase/messaging"], "9.0.0");
  assert.match(source, /https:\\/\\/cdn\\.jsdelivr\\.net\\/npm\\/@capacitor-firebase\\/messaging@/);
});

test("iOS web payload excludes Cloudflare worker and backend source", async () => {
  const source = await read("scripts/prepare-ios-build.mjs");
  assert.ok(source.includes('"ram-clinics-api.js'));
  assert.ok(source.includes("Cloudflare Worker and backend implementation files must not be copied"));
});

test("iOS native messaging setup wires the Firebase plugin bridge and APNs entitlements", async () => {
  const source = await read("scripts/prepare-ios-native.mjs");
  const workflow = await read(".github/workflows/ios-simulator-build.yml");
  assert.match(source, /import FirebaseMessagingPlugin/);
  assert.match(source, /capacitorDidRegisterForRemoteNotifications/);
  assert.match(source, /capacitorDidFailToRegisterForRemoteNotifications/);
  assert.match(source, /handleRemoteNotificationReceived/);
  assert.match(source, /aps-environment/);
  assert.match(source, /BUNDLE_ID/);
  assert.match(source, /PROJECT_ID/);
  assert.match(workflow, /RAM_CLINICS_IOS_GOOGLE_SERVICE_INFO_PLIST_BASE64/);
});

test("iOS preview keeps the approved app identity and official HTTPS origin", async () => {
  const config = JSON.parse(await read("mobile/ios-shell/capacitor.config.json"));
  assert.equal(config.appId, "com.ramclinics.app");
  assert.equal(config.appName, "RAM CLINICS");
  assert.equal(config.server.url, "https://ram-clinics-ui.pages.dev");
  assert.equal(config.server.cleartext, false);
  assert.deepEqual(config.plugins?.FirebaseMessaging?.presentationOptions, ["banner", "list", "badge", "sound"]);
});
