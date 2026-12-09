import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(resolve(root, path), "utf8");

test("Wrangler config creates only an isolated static preview", () => {
  const config = JSON.parse(read("wrangler.jsonc"));
  assert.equal(config.name, "ram-clinics-ui-preview");
  assert.equal(config.compatibility_date, "2026-12-09");
  assert.equal(config.assets?.directory, "./public");
  assert.equal(config.assets?.not_found_handling, "404-page");
  assert.deepEqual(config.previews, {});
  assert.equal("main" in config, false, "preview should not run a Worker script");
  assert.equal("routes" in config, false, "preview must not publish production routes");
  assert.equal("workers_dev" in config, false, "preview config must not alter production routing");
});

test("the preview contains only the required static app files", () => {
  const required = [
    "public/index.html",
    "public/manifest.json",
    "public/sw.js",
    "public/privacy.html",
    "public/icon.svg",
    "public/backup-crypto.js",
    "public/offline-queue-security.js",
  ];
  for (const path of required) assert.equal(existsSync(resolve(root, path)), true, path + " must exist");
  assert.equal(existsSync(resolve(root, "public/firestore.rules")), false);
  assert.equal(existsSync(resolve(root, "public/package.json")), false);
  assert.equal(existsSync(resolve(root, "public/tests")), false);
});

test("preview HTML never contains production Firebase credentials or admin UID", () => {
  const html = read("public/index.html");
  assert.ok(html.includes('apiKey: "preview-disabled"'));
  assert.ok(html.includes('projectId: "ram-clinics-preview-disabled"'));
  assert.ok(!html.includes("ram-care-clinic-7496f"));
  assert.ok(!html.includes("AIzaSyDRxpc9fLbB0NfZ7xrOpyjCdcHbFSbWIrU"));
  assert.ok(!html.includes("1Z9LchbFtFhu26Xh452rG0419Ox1"));
});

test("preview sign-in is blocked before any Firebase sign-in call", () => {
  const html = read("public/index.html");
  assert.ok(html.includes('id="previewShowUiBtn"'));
  const start = html.indexOf('loginForm.addEventListener("submit"');
  assert.notEqual(start, -1);
  const end = html.indexOf("function clearSensitiveLocalData", start);
  const handler = html.slice(start, end);
  const guard = handler.indexOf("window.RAM_CLINICS_PREVIEW_ONLY === true");
  const authCall = handler.indexOf("signInWithEmailAndPassword");
  assert.ok(guard >= 0, "preview guard must exist");
  assert.ok(authCall > guard, "preview guard must precede Firebase sign-in");
  assert.ok(html.includes('window.RAM_CLINICS_PREVIEW_ONLY = true;'));
  assert.ok(html.includes("معاينة شكلية فقط — لا اتصال ببيانات العيادة"));
  assert.ok(html.includes('event.stopImmediatePropagation()'));
});

test("all local module imports and manifest icons exist", () => {
  const html = read("public/index.html");
  for (const match of html.matchAll(/from\s+["'](\.\/[^"']+)["']/g)) {
    assert.equal(existsSync(resolve(root, "public", match[1].slice(2))), true, match[1]);
  }
  const manifest = JSON.parse(read("public/manifest.json"));
  assert.equal(manifest.short_name, "RAM Clinics");
  assert.ok(manifest.icons.some(icon => icon.src === "./icon.svg" && icon.sizes === "any"));
  assert.equal(existsSync(resolve(root, "public/icon.svg")), true);
});

test("service-worker cache references available preview assets", () => {
  const sw = read("public/sw.js");
  const cache = sw.match(/const FILES_TO_CACHE = \[([\s\S]*?)\];/);
  assert.ok(cache, "precache list must exist");
  for (const path of [
    "./index.html", "./manifest.json", "./privacy.html", "./icon.svg",
    "./backup-crypto.js", "./offline-queue-security.js",
  ]) {
    assert.ok(cache[1].includes(path), path + " must be precached");
    assert.equal(existsSync(resolve(root, "public", path.slice(2))), true, path + " must exist");
  }
});
