import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Capacitor wrapper packages the existing public app and does not use a remote live URL", () => {
  const config = JSON.parse(read("../mobile/capacitor.config.json"));
  const pkg = JSON.parse(read("../mobile/package.json"));

  assert.equal(config.appName, "RAM CLINICS");
  assert.equal(config.appId, "com.ramclinics.app");
  assert.equal(config.webDir, "../public");
  assert.equal(config.server, undefined, "the shell must load packaged files rather than a remote website");
  assert.equal(pkg.engines?.node, ">=24");

  assert.equal(pkg.devDependencies?.["@capawesome/capacitor-assets"], "5.0.1");
  const logo = read("../mobile/assets/logo.svg");
  assert.match(logo, /RAM CLINICS/);
  assert.match(logo, /width="1024" height="1024"/);

  for (const name of ["@capacitor/core", "@capacitor/android", "@capacitor/ios", "@capacitor/cli"]) {
    const version = pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
    assert.equal(version, "9.2.0", "Capacitor dependencies must be pinned to the reviewed version: " + name);
  }
});

test("live Firebase host guards only allow native localhost when Capacitor identifies the platform", () => {
  for (const path of ["../public/index.html", "../public/patient.html", "../public/staff-request.html", "../public/manager-signup.html"]) {
    const html = read(path);
    assert.match(html, /window\.Capacitor\?\.isNativePlatform/);
    assert.match(html, /location\.hostname\s*===\s*["']localhost["']/);
    assert.match(html, /isApprovedNativeShell/);
    assert.match(html, /window\.RAM_CLINICS_NATIVE_RELEASE === true/);
  }
});

test("mobile preview workflow builds a debug-signed Android preview and unsigned iOS simulator output without store deployment", () => {
  const workflow = read("../.github/workflows/mobile-preview-build.yml");
  assert.match(workflow, /capacitor-assets generate --android/);
  assert.match(workflow, /capacitor-assets generate --ios/);
  assert.match(workflow, /assembleDebug/);
  assert.match(workflow, /debug-signed preview APK/);
  assert.match(workflow, /ram-clinics-android-debug-preview/);
  assert.match(workflow, /xcodebuild/);
  assert.match(workflow, /actions\/upload-artifact/);
  assert.match(workflow, /CODE_SIGNING_ALLOWED=NO/);
  assert.match(workflow, /CODE_SIGNING_ALLOWED=NO/);
  assert.doesNotMatch(workflow, /RAM_CLINICS_NATIVE_RELEASE\\s*=\\s*true/,
    "preview builds must never set the production-native opt-in marker");
  assert.doesNotMatch(workflow, /fastlane supply|altool --upload|pilot upload|play-publisher|firebase deploy|wrangler pages deploy/i);
});
