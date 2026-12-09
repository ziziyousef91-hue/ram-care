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
