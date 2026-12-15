import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (path) => readFileSync(join(here, "..", path), "utf8");
const dashboard = read("public/index.html");
const patient = read("public/patient.html");
const themeJs = read("public/ram-clinics-themes.js");
const themeCss = read("public/ram-clinics-themes.css");
const wellnessSvg = read("public/wellness-pink.svg");
const serviceWorker = read("public/sw.js");
const expectedThemes = ["classic", "calm", "dark", "luxury", "pink"];

test("dashboard exposes five themes only inside the profile section", () => {
  assert.match(dashboard, /id="tabProfile"/);
  assert.equal((dashboard.match(/data-theme-choice="/g) || []).length, 5);
  for (const theme of expectedThemes) assert.match(dashboard, new RegExp('data-theme-choice="' + theme + '"'));
  assert.match(dashboard, /data-tab="tabProfile"/);
  assert.match(dashboard, /STAFF_ALLOWED_TABS/);
});

test("theme choice is scoped to the verified account UID and never opens automatically", () => {
  assert.match(themeJs, /THEME_KEY_PREFIX \+ currentUid/);
  assert.match(themeJs, /ram-clinics:authenticated/);
  assert.match(themeJs, /ram-clinics:signed-out/);
  assert.match(themeJs, /No picker is opened automatically after authentication/);
  const authHandler = themeJs.match(/window\.addEventListener\("ram-clinics:authenticated"[\s\S]*?\n  \}\);/);
  assert.ok(authHandler, "authenticated-event handler exists");
  assert.doesNotMatch(authHandler[0], /openProfile/);
});

test("patient portal has the same optional five-theme picker", () => {
  assert.match(patient, /theme-portal-picker/);
  assert.equal((patient.match(/data-theme-choice="/g) || []).length, 5);
  assert.match(patient, /ram-clinics:authenticated/);
  assert.match(patient, /ram-clinics-themes\.css/);
});

test("all themes define the clinic and patient portal palette aliases", () => {
  for (const theme of expectedThemes) {
    assert.match(themeCss, new RegExp('data-theme="' + theme + '"'));
  }
  for (const alias of ["--bg", "--card", "--primary", "--page", "--panel", "--ink", "--line", "--teal", "--deep"]) {
    assert.ok(themeCss.includes(alias), "expected CSS variable " + alias);
  }
});

test("wellness background uses neutral white line art and does not embed people or remote images", () => {
  assert.match(wellnessSvg, /stroke="#fff"/);
  assert.match(wellnessSvg, /Measuring tape|measuring tape/i);
  assert.match(wellnessSvg, /Apple|apple/i);
  assert.doesNotMatch(wellnessSvg, /<image\b|<foreignObject\b/i);
  assert.doesNotMatch(wellnessSvg, /https?:\/(?!\/www\.w3\.org)/i);
});

test("theme assets are included in the versioned offline cache", () => {
  assert.match(serviceWorker, /ram-care-cache-v21/);
  for (const asset of ["ram-clinics-themes.css", "ram-clinics-themes.js", "wellness-pink.svg"]) {
    assert.ok(serviceWorker.includes(asset), "offline cache missing " + asset);
  }
});
