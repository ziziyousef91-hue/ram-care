import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const browserAdapter = readFileSync(new URL("../patient-payment-browser.js", import.meta.url), "utf8");

test("primary app and browser payment adapter parse as JavaScript modules", () => {
  const match = html.match(/<script type="module">([\s\S]*?)<\/script>/i);
  assert.ok(match, "primary app module script must exist");
  const dir = mkdtempSync(join(tmpdir(), "ram-care-ui-syntax-"));
  try {
    for (const [name, source] of [["index-inline.mjs", match[1]], ["payment-adapter.mjs", browserAdapter]]) {
      const path = join(dir, name);
      writeFileSync(path, source);
      const result = spawnSync(process.execPath, ["--check", path], { encoding: "utf8" });
      assert.equal(result.status, 0, name + " syntax error:\n" + result.stderr + result.stdout);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("payment entry form and ledger display remain admin-only in the primary UI", () => {
  assert.match(html, /id="patientPaymentPanel" style="display:none;"/);
  assert.match(html, /id="patientPaymentForm"/);
  assert.match(html, /id="paymentPatientId"/);
  assert.match(html, /id="paymentAmount"/);
  assert.match(html, /isAdmin && isAdminAuthenticated/);
  assert.match(html, /!isUserAuthenticated \|\| !isAdminAuthenticated \|\| currentRole !== "admin"/);
  assert.match(html, /currentRole === "admin" \? `<div class="meta">إجمالي الدفعات المسجلة/);
  assert.match(html, /recordPatientPaymentInBrowser\(db, patientId, payment\)/);
});

test("payment adapter uses a transaction and verifies patient contact exists", () => {
  assert.match(browserAdapter, /runTransaction\(db, async transaction =>/);
  assert.match(browserAdapter, /if \(!contactSnapshot\.exists\(\)\) throw new Error\("Patient contact record not found\."/);
  assert.match(browserAdapter, /appendPaymentIdempotently\(current, payment\)/);
  assert.match(browserAdapter, /transaction\.set\(financeRef, nextFinance\)/);
  assert.doesNotMatch(browserAdapter, /nextFinance\.balance\s*=/, "payment entry must not overwrite the ambiguous legacy balance field");
});
