import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");

test("primary app does not connect to the retired combined patient collection", async () => {
  const html = await read("index.html");
  assert.equal(html.includes('collection(db, "ram_care_patients")'), false);
  assert.match(html, /adminPatientCollections/);
  assert.match(html, /composePatientRecord\(id/);
  assert.match(html, /splitPatientRecord\(item\)/);
});

test("primary patient saves use an atomic split write and online-only guard", async () => {
  const html = await read("index.html");
  assert.match(html, /const batch = writeBatch\(db\)/);
  assert.match(html, /batch\.set\(doc\(db, adminPatientCollections\[group\], item\.id\), payload, \{ merge: true \}\)/);
  assert.match(html, /Patient writes are online-only until the split-model offline queue is verified/);
});

test("legacy patient offline operations cannot replay into the primary app", async () => {
  const html = await read("index.html");
  assert.match(html, /op\.type === "patients" \|\| !Array\.isArray\(state\[op\.type\]\)/);
  assert.match(html, /op\.type === "patients" \|\| !queueCols\[op\.type\]/);
});

test("primary patient delete removes only separated documents, never the retired collection", async () => {
  const html = await read("index.html");
  assert.match(html, /for \(const collectionName of Object\.values\(adminPatientCollections\)\) batch\.delete\(doc\(db, collectionName, id\)\)/);
  assert.equal(html.includes('doc(db, "ram_care_patients", id)'), false);
});


test("public deployment output mirrors the secured primary app and all local modules", async () => {
  const deploymentFiles = [
    "index.html",
    "sw.js",
    "manifest.json",
    "icon.svg",
    "offline-queue-security.js",
    "backup-crypto.js",
    "patient-data-model.js",
    "patient-payment-browser.js",
    "patient-payment-ledger.js",
  ];

  for (const path of deploymentFiles) {
    assert.equal(
      await read("public/" + path),
      await read(path),
      "public/" + path + " must match the reviewed root app file",
    );
  }

  const publicHtml = await read("public/index.html");
  assert.match(publicHtml, /approvedProductionHosts/);
  assert.match(publicHtml, /getIdTokenResult/);
  assert.equal(publicHtml.includes('collection(db, "ram_care_patients")'), false);
});
