import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the visible app and installed PWA metadata use the RAM CLINICS brand", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  assert.match(html, /<title>RAM CLINICS \| إدارة العيادات<\/title>/);
  assert.match(html, /<h1>RAM CLINICS<\/h1>/);
  assert.match(html, /تسجيل الدخول إلى RAM CLINICS/);
  assert.match(html, /حساب المدير أو الموظف المفعّل/);
  assert.doesNotMatch(html, /RAM Care|رام كير/);
  assert.equal(manifest.name, "RAM CLINICS | إدارة العيادات");
  assert.equal(manifest.short_name, "RAM CLINICS");
});

test("the embedded RAM CLINICS browser module parses as JavaScript", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  assert.ok(match, "index.html must contain its main module script");

  const directory = mkdtempSync(join(tmpdir(), "ram-care-module-check-"));
  const scriptPath = join(directory, "index-module.mjs");
  try {
    writeFileSync(scriptPath, match[1], "utf8");
    execFileSync(process.execPath, ["--check", scriptPath], { stdio: "pipe" });
  } catch (error) {
    const stderr = error?.stderr ? String(error.stderr) : String(error);
    assert.fail("index.html module has a syntax error:\n" + stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("login stays disabled until the approved-host guard and Firebase initialization complete", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const button = html.match(/<button id="ramLoginSubmit"[^>]*>/)?.[0] || "";
  assert.match(button, /\bdisabled\b/);
  assert.match(html, /button:disabled\s*\{[^}]*cursor:\s*not-allowed/);

  const module = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1] || "";
  const hostGuard = module.indexOf("if (!approvedProductionHosts.has(location.hostname))");
  const firebaseInit = module.indexOf("const app = initializeApp(firebaseConfig);");
  const enableLogin = module.indexOf("loginSubmit.disabled = false;");
  const loginHandler = module.indexOf('loginForm.addEventListener("submit"');
  assert.ok(hostGuard >= 0 && firebaseInit > hostGuard);
  assert.ok(enableLogin > firebaseInit && loginHandler > enableLogin);
  assert.ok(module.indexOf("submit.disabled = true;", hostGuard) < firebaseInit);
});


test("PWA entry points and service workers stay in sync after UI changes", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const publicHtml = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const publicWorker = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

  assert.equal(html, publicHtml, "the root and public application entry points must be identical");
  assert.equal(worker, publicWorker, "the root and public service workers must be identical");
  assert.match(worker, /const CACHE_NAME = "ram-care-cache-v\\d+";/);
});


test("staff role handling validates profiles and uses the separated data model", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const module = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1] || "";
  assert.match(module, /if \(hasTrustedAdminClaim\)/);
  assert.doesNotMatch(module, /user\.uid === ADMIN_UID \|\| hasTrustedAdminClaim/);
  assert.match(module, /getDoc\(doc\(db, "ram_care_users", user\.uid\)\)/);
  assert.match(module, /validStaffProfile\(profile\)/);
  assert.match(module, /queueRestoreBlocked/);
  assert.match(module, /serializePendingQueue\(activeUserUid, pendingOperations\)/);
  assert.match(module, /getUserStorageKey\(activeUserUid, type\)/);
  assert.match(module, /isValidQueueOperation\(op, activeUserUid\)/);
  assert.match(module, /roleAllowsQueueOperation\(currentRole, op\.op, op\.type\)/);
  assert.match(module, /currentRole === "doctor" && !editingId/);
  assert.match(module, /Patient save rejected/);
  assert.match(module, /Booking save rejected/);
  assert.match(module, /ram_care_patient_contacts/);
  assert.match(module, /ram_care_patient_medical/);
  assert.match(module, /ram_care_patient_treatment/);
  assert.match(module, /updatedBy:\s*activeUserUid/);
  const backupImportStart = module.indexOf("const prepared = prepareBackupImport(parsed, activeUserUid);");
  const backupImportEnd = module.indexOf('console.error("Backup import rejected:"', backupImportStart);
  assert.ok(backupImportStart >= 0 && backupImportEnd > backupImportStart);
  const backupImport = module.slice(backupImportStart, backupImportEnd);
  assert.match(backupImport, /await runTransaction\(db, async transaction =>/);
  assert.match(backupImport, /transaction\.get\(entry\.ref\)/);
  assert.match(backupImport, /transaction\.set\(entry\.ref, entry\.payload\)/);
  assert.match(backupImport, /backup-restore-conflict/);
  assert.doesNotMatch(backupImport, /\{ merge: true \}/,
    "backup restore must reject existing IDs instead of overwriting records");
  assert.doesNotMatch(backupImport, /enqueueOperationsBatch\(/,
    "backup restore must not split writes between Firestore and the offline queue");
  assert.match(module, /const mergedById = new Map\(state\[key\]/);
  assert.match(module, /!pendingOperations\.length && !queueRestoreBlocked/);
  assert.match(module, /ستُشفّر النسخة الاحتياطية بكلمة مرور/);
});


test("proposed clinical Firestore rules bind write audit fields to the authenticated staff UID", () => {
  const rules = readFileSync(new URL("../firestore.roles-proposed.rules", import.meta.url), "utf8");
  const medical = rules.match(/function validMedicalRecord\(\) \{([\s\S]*?)\n    \}/)?.[1] || "";
  const treatment = rules.match(/function validTreatmentRecord\(\) \{([\s\S]*?)\n    \}/)?.[1] || "";
  assert.match(medical, /request\.resource\.data\.updatedBy == request\.auth\.uid/);
  assert.match(treatment, /request\.resource\.data\.updatedBy == request\.auth\.uid/);
});


test("staff browser sessions subscribe to their profile and clear records when access is revoked", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /function startStaffProfileListener\(uid, role, generation\)/);
  assert.match(html, /onSnapshot\(\s*doc\(db, "ram_care_users", uid\)/);
  assert.match(html, /profile\.active !== true \|\| profile\.role !== role/);
  assert.match(html, /error\?\.code === "permission-denied"/);
  assert.match(html, /clearSensitiveLocalData\(uid, false\)/);
  assert.match(html, /function startStaffReadinessListener\(uid, role, generation\)/);
  assert.match(html, /staffRoleHasReadyCollections\(role, readiness\)/);
  const rules = readFileSync(new URL("../firestore.roles-proposed.rules", import.meta.url), "utf8");
  assert.match(rules, /staffCollectionApproved\("contacts"\)/);
  assert.match(rules, /match \/ram_care_security_config\/\{documentId\}/);
  assert.match(rules, /safeStaffReadiness\(resource\.data\)/);
});


test("booking time values stay canonical for queue validation while labels remain Arabic", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const options = [...html.matchAll(/<option value="((?:[01]\d|2[0-3]):[0-5]\d)">(\d{2}:\d{2} م)<\/option>/g)]
    .map(match => [match[1], match[2]]);
  assert.equal(options.length, 11);
  assert.deepEqual(options.find(([, label]) => label === "07:00 م"), ["19:00", "07:00 م"]);

  const module = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1] || "";
  assert.match(module, /function normalizeBookingTime\(value\)/);
  assert.match(module, /normalizeBookingTime\(b\.time\) === normalizeBookingTime\(time\)/);
  assert.match(module, /formatBookingTime\(b\.time\)/);
});
