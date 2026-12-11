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


test("root and public deployment entry points keep security guards and all local dependencies", async () => {
  const entryPoints = [
    { label: "root", path: "index.html" },
    { label: "public", path: "public/index.html" },
  ];
  const criticalImports = [
    /from "\.\/offline-queue-security\.js";/,
    /from "\.\/patient-data-model\.js";/,
    /from "\.\/patient-payment-browser\.js";/,
    /from "\.\/backup-crypto\.js";/,
  ];

  for (const entry of entryPoints) {
    const html = await read(entry.path);
    assert.match(html, /const approvedProductionHosts = new Set\(\["ram-clinics-ui\.pages\.dev"\]\);/, entry.label + " entry point must use the approved production host allowlist");
    assert.match(html, /approvedProductionHosts\.has\(location\.hostname\)/, entry.label + " entry point must block unapproved preview hosts");
    assert.match(html, /getIdTokenResult/);
    assert.match(html, /hasTrustedAdminClaim/);
    assert.match(html, /hasTrustedAdminClaim = tokenResult\?\.claims\?\.admin === true/, entry.label + " entry point must derive elevated access from the verified Firebase admin claim");
    assert.match(html, /projectId:\s*"ram-care-clinic-7496f"/, entry.label + " entry point must point at the intended Firebase project");
    assert.ok(html.indexOf("approvedProductionHosts.has(location.hostname)") < html.indexOf("initializeApp(firebaseConfig)"), entry.label + " entry point must block unapproved hosts before initializing Firebase");
    assert.equal(html.includes('collection(db, "ram_care_patients")'), false, entry.label + " entry point must not read the retired combined patient collection");
    for (const importPattern of criticalImports) {
      assert.match(html, importPattern, entry.label + " entry point is missing a required local module import");
    }
  }

  for (const prefix of ["", "public/"]) {
    const model = await read(prefix + "patient-data-model.js");
    const browserPayments = await read(prefix + "patient-payment-browser.js");
    const ledger = await read(prefix + "patient-payment-ledger.js");
    const offlineQueue = await read(prefix + "offline-queue-security.js");
    const backupCrypto = await read(prefix + "backup-crypto.js");
    const serviceWorker = await read(prefix + "sw.js");
    const manifest = await read(prefix + "manifest.json");
    const icon = await read(prefix + "icon.svg");

    assert.match(model, /export function splitPatientRecord/);
    assert.match(model, /export function composePatientRecord/);
    assert.match(browserPayments, /export async function recordPatientPaymentInBrowser/);
    assert.match(browserPayments, /from "\.\/patient-payment-ledger\.js";/);
    assert.match(ledger, /export function appendPaymentIdempotently/);
    assert.match(ledger, /from "\.\/patient-data-model\.js";/);
    assert.match(offlineQueue, /export function getUserStorageKey/);
    assert.match(backupCrypto, /export async function encryptBackup/);
    assert.match(serviceWorker, /ram-care-cache-v\\d+/);
    for (const moduleName of ["patient-data-model.js", "patient-payment-browser.js", "patient-payment-ledger.js"]) {
      assert.ok(serviceWorker.includes('"./' + moduleName + '"'), prefix + "sw.js must precache " + moduleName);
    }
    assert.match(manifest, /RAM CLINICS/);
    assert.match(icon, /RAM CLINICS|RAM Clinics/);
  }

  const root = await read("index.html");
  const publicHtml = await read("public/index.html");
  const rootProjectId = root.match(/projectId:\s*"([^"]+)"/)?.[1];
  const publicProjectId = publicHtml.match(/projectId:\s*"([^"]+)"/)?.[1];
  const rootAdminUid = root.match(/const ADMIN_UID = "([^"]+)"/)?.[1];
  const publicAdminUid = publicHtml.match(/const ADMIN_UID = "([^"]+)"/)?.[1];
  assert.ok(rootProjectId, "root entry point must define a Firebase project ID");
  assert.equal(publicProjectId, rootProjectId, "public and root entry points must target the same Firebase project");
  assert.equal(rootAdminUid, "1Z9LchbFtFhu26Xh452rG0419Ox1", "root entry point must retain the approved production manager UID, not a test-project UID");
  assert.equal(publicAdminUid, rootAdminUid, "public and root entry points must authorize the same manager identity");
});


test("primary app exposes an in-app settings section without changing Firebase privileges", async () => {
  const root = await read("index.html");
  const publicHtml = await read("public/index.html");
  for (const [label, html] of [["root", root], ["public", publicHtml]]) {
    assert.match(html, /data-tab="tabSettings">7\. الإعدادات/);
    assert.match(html, /id="tabSettings" class="tab-section"/);
    assert.match(html, /id="settingsThemeBtn"/);
    assert.match(html, /id="settingsSyncStatus"/);
    assert.match(html, /إعدادات قاعدة البيانات لا يتم من هذه الشاشة/);
    assert.match(html, /RAM CLINICS/);
  }
  assert.equal(root, publicHtml, "root and public entry points must stay identical");
});


test("backup restore is one bounded create-only transaction across all imported domains", async () => {
  const root = await read("index.html");
  const publicHtml = await read("public/index.html");
  assert.equal(root, publicHtml, "root and public entry points must stay identical");
  const start = root.indexOf("const prepared = prepareBackupImport(parsed, activeUserUid);");
  const end = root.indexOf('console.error("Backup import rejected:"', start);
  assert.ok(start >= 0 && end > start, "backup import handler must be present");
  const importHandler = root.slice(start, end);
  assert.match(importHandler, /if \(pendingOperations\.length\)/);
  assert.match(importHandler, /const totalWriteCount = splitWriteCount \+ operationalWriteCount/);
  assert.match(importHandler, /if \(totalWriteCount === 0\)/);
  assert.match(importHandler, /if \(totalWriteCount > 500\)/);
  assert.match(importHandler, /await runTransaction\(db, async transaction =>/);
  assert.match(importHandler, /transaction\.get\(entry\.ref\)/);
  assert.match(importHandler, /snapshot\.exists\(\)/);
  assert.match(importHandler, /transaction\.set\(entry\.ref, entry\.payload\)/);
  assert.doesNotMatch(importHandler, /\{ merge: true \}/,
    "backup restore must reject conflicts rather than overwrite existing records");
  assert.doesNotMatch(importHandler, /enqueueOperationsBatch\(/,
    "backup restore must not split writes between Firestore and a separate offline queue");
});


test("backup rollback deletes only unchanged records created by the latest in-session import", async () => {
  const root = await read("index.html");
  const publicHtml = await read("public/index.html");
  assert.equal(root, publicHtml, "root and public entry points must stay identical");
  assert.match(root, /id="rollbackBackupImportBtn"/);
  assert.match(root, /function stableBackupJson\(value\)/);
  const start = root.indexOf('document.getElementById("rollbackBackupImportBtn").onclick');
  const end = root.indexOf("// ========== تحديث الإحصائيات والواجهة ==========", start);
  assert.ok(start >= 0 && end > start, "rollback handler must be present");
  const handler = root.slice(start, end);
  assert.match(handler, /await runTransaction\(db, async transaction =>/);
  assert.match(handler, /stableBackupJson\(snapshot\.data\(\)\)/);
  assert.match(handler, /transaction\.delete\(entry\.ref\)/);
  assert.match(handler, /backup-rollback-conflict/);
  assert.doesNotMatch(handler, /enqueueOperationsBatch\(/);
  assert.match(root, /lastBackupImportJournal = null/);
});
