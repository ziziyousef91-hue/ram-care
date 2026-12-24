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
  assert.ok(workflow.includes("runs-on: macos-26-intel"));
  assert.ok(workflow.includes("node-version: 22"));
  assert.ok(workflow.includes("Xcode_26*.app"));
  assert.ok(workflow.includes("grep -E '^Xcode 26"));
  assert.ok(workflow.includes("RAM-CLINICS-iOS-Simulator-Preview"));
  assert.ok(workflow.includes("RAM_CLINICS_IOS_GOOGLE_SERVICE_INFO_PLIST_BASE64"));
  assert.ok(workflow.includes("prepare-ios-native.mjs"));
  assert.doesNotMatch(workflow, /runs-on: xcode-27/);
});

test("notification module selects the matching plugin for iOS and Android shells", async () => {
  const source = await read("public/ram-clinics-notifications.js");
  const androidShell = JSON.parse(await read("mobile/package.json"));
  assert.ok(source.includes('platform === "ios" ? "8.7.0" : "9.0.0"'));
  assert.equal(androidShell.dependencies["@capacitor-firebase/messaging"], "9.0.0");
  assert.ok(source.includes("https://cdn.jsdelivr.net/npm/@capacitor-firebase/messaging@"));
});

test("iOS web payload excludes Cloudflare worker and backend source", async () => {
  const source = await read("scripts/prepare-ios-build.mjs");
  assert.ok(source.includes('"ram-clinics-api.js'));
  assert.ok(source.includes("Cloudflare Worker and backend implementation files must not be copied"));
});

test("iOS 8.7 native messaging setup uses the documented NotificationCenter bridge and APNs entitlements", async () => {
  const source = await read("scripts/prepare-ios-native.mjs");
  const workflow = await read(".github/workflows/ios-simulator-build.yml");
  assert.ok(source.includes('Notification.Name.init("didReceiveRemoteNotification")'));
  assert.ok(source.includes("object: completionHandler"));
  assert.ok(source.includes("userInfo: userInfo"));
  assert.ok(!source.includes("FirebaseMessagingPlugin.handleRemoteNotificationReceived"));
  assert.ok(source.includes('replace(/^import FirebaseMessagingPlugin'));
  assert.ok(source.includes("capacitorDidRegisterForRemoteNotifications"));
  assert.ok(source.includes("capacitorDidFailToRegisterForRemoteNotifications"));
  assert.ok(source.includes("aps-environment"));
  assert.ok(source.includes("App/App.Debug.entitlements"));
  assert.ok(source.includes("App/App.Release.entitlements"));
  assert.ok(source.includes("configuredBuildCount"));
  assert.ok(workflow.includes("RAM_CLINICS_IOS_GOOGLE_SERVICE_INFO_PLIST_BASE64"));
});

test("iOS preview keeps the approved app identity and official HTTPS origin", async () => {
  const config = JSON.parse(await read("mobile/ios-shell/capacitor.config.json"));
  assert.equal(config.appId, "com.ramclinics.app");
  assert.equal(config.appName, "RAM CLINICS");
  assert.equal(config.server.url, "https://ram-clinics-ui.pages.dev");
  assert.equal(config.server.cleartext, false);
  assert.deepEqual(config.plugins?.FirebaseMessaging?.presentationOptions, ["banner", "list", "badge", "sound"]);
});

test("the iOS runner watcher retries only cancellations before any macOS step starts", async () => {
  const buildWorkflow = await read(".github/workflows/ios-simulator-build.yml");
  const watcher = await read(".github/workflows/ios-runner-retry-watch.yml");
  assert.ok(buildWorkflow.includes(".github/workflows/ios-runner-retry-watch.yml"));
  assert.ok(watcher.includes("runs-on: ubuntu-latest"));
  assert.ok(watcher.includes("actions: write"));
  assert.ok(watcher.includes("max_retries=3"));
  assert.ok(watcher.includes('"$conclusion" == "cancelled"'));
  assert.ok(watcher.includes('"$runner_id" == "0"'));
  assert.ok(watcher.includes('"$step_count" == "0"'));
  assert.ok(watcher.includes("actions/jobs/${job_id}/rerun"));
  assert.ok(watcher.includes("timeout-minutes: 80"));
});
