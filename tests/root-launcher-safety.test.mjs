import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("repository-root entrypoint redirects to the reviewed public app without Firebase authority", () => {
  const html = readFileSync(resolve(root, "index.html"), "utf8");
  assert.match(html, /<title>RAM CLINICS<\/title>/i);
  assert.match(html, /http-equiv="refresh" content="0; url=\.\/public\/index\.html"/i);
  assert.match(html, /window\.location\.replace\("\.\/public\/index\.html"\)/);
  assert.doesNotMatch(html, /firebaseConfig|projectId\s*:|ADMIN_UID|ram-care-clinic-7496f|AIza[0-9A-Za-z_-]{20,}/i);
});

test("repository-root service worker retires only the obsolete root cache and unregisters", () => {
  const worker = readFileSync(resolve(root, "sw.js"), "utf8");
  assert.match(worker, /RETIRED_ROOT_CACHE_NAMES\s*=\s*\/\^ram-care-cache-v\(\?:\[1-6\]\)\$\//);
  assert.match(worker, /\.filter\(\(name\) => RETIRED_ROOT_CACHE_NAMES\.test\(name\)\)/);
  assert.match(worker, /self\.registration\.unregister\(\)/);
  assert.doesNotMatch(worker, /addEventListener\(["']fetch["']/);
  const publicWorker = readFileSync(resolve(root, "public/sw.js"), "utf8");
  const publicVersion = publicWorker.match(/CACHE_NAME\s*=\s*["']ram-care-cache-v(\d+)["']/);
  assert.ok(publicVersion && Number(publicVersion[1]) > 12, "the public PWA cache remains independently versioned");
});

test("root and public app manifests use the same RAM CLINICS identity", () => {
  const rootManifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
  const publicManifest = JSON.parse(readFileSync(resolve(root, "public/manifest.json"), "utf8"));
  assert.equal(rootManifest.name, publicManifest.name);
  assert.equal(rootManifest.short_name, publicManifest.short_name);
  assert.equal(rootManifest.short_name, "RAM CLINICS");
});

test("public clinic app blocks unapproved hosts and the test Firebase project before initialization", () => {
  const html = readFileSync(resolve(root, "public/index.html"), "utf8");
  const hostGuard = html.indexOf('if (!approvedProductionHosts.has(location.hostname) && !isApprovedNativeShell)');
  const testProjectGuard = html.indexOf('&& firebaseConfig.projectId === "ram-care-security-test"');
  const initialize = html.indexOf("const app = initializeApp(firebaseConfig);");

  assert.ok(hostGuard >= 0, "the public app retains an explicit approved-host guard");
  assert.ok(testProjectGuard > hostGuard, "the test-project guard runs after the host guard");
  assert.ok(initialize > testProjectGuard, "Firebase cannot initialize before the test-project guard");
  assert.match(html.slice(hostGuard, testProjectGuard), /throw new Error\("Blocked Firebase production initialization/);
  assert.match(html.slice(testProjectGuard, initialize), /throw new Error\("Blocked app initialization: test-only Firebase project/);
});

test("owner signup blocks the test Firebase project before initializing Auth", () => {
  const html = readFileSync(resolve(root, "public/manager-signup.html"), "utf8");
  const hostGuard = html.indexOf("if (!allowedHost)");
  const testProjectGuard = html.indexOf('firebaseConfig.projectId === "ram-care-security-test"');
  const initialize = html.indexOf('const app = initializeApp(firebaseConfig, "ramClinicsOwnerSignupPortal");');

  assert.ok(hostGuard >= 0, "owner signup retains an approved-host guard");
  assert.ok(testProjectGuard > hostGuard, "the signup test-project guard follows the host guard");
  assert.ok(initialize > testProjectGuard, "Auth cannot initialize before the test-project guard");
  assert.match(html.slice(hostGuard, testProjectGuard), /نسخة معاينة غير متصلة/);
  assert.match(html.slice(testProjectGuard, initialize), /إعداد هذه النسخة ما زال يشير إلى مشروع Firebase اختباري/);
});

