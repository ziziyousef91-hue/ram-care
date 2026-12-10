import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const htmlPath = resolve(root, "public/index.html");
const html = readFileSync(htmlPath, "utf8");

test("Cloudflare Pages public entrypoint exists and is the RAM CLINICS app", () => {
  assert.match(html, /<title>RAM CLINICS\\s*\\|/i);
  assert.match(html, /tabSettings|الإعدادات/);
  assert.match(html, /approvedProductionHosts/);
  assert.match(html, /getIdTokenResult\\(user,\\s*true\\)/);
  assert.match(html, /tokenResult\\?\\.claims\\?\\.admin\\s*===\\s*true/);
});

test("all relative JavaScript modules imported by the public entrypoint exist", () => {
  const imports = [...html.matchAll(/from\\s+["'](\\.\\/[^"']+\\.js)["']/g)].map(match => match[1]);
  assert.ok(imports.length > 0, "expected relative JavaScript imports in public entrypoint");
  for (const specifier of imports) {
    const path = resolve(root, "public", specifier.slice(2));
    assert.ok(existsSync(path), `missing public entrypoint dependency: ${specifier}`);
  }
});

test("the public entrypoint does not use the retired combined patient collection", () => {
  assert.doesNotMatch(html, /collection\\(db,\\s*["']ram_care_patients["']\\)/);
  assert.match(html, /ram_care_patient_contacts/);
  assert.match(html, /ram_care_patient_medical/);
  assert.match(html, /ram_care_patient_finance/);
});
