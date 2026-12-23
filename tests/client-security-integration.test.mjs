import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the visible app and installed PWA metadata use the RAM CLINICS brand", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const manifest = JSON.parse(readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8"));
  assert.match(html, /<title>RAM CLINICS \| إدارة العيادات<\/title>/);
  assert.match(html, /<h1>RAM CLINICS<\/h1>/);
  assert.match(html, /تسجيل الدخول إلى RAM CLINICS/);
  assert.match(html, /تظهر لكل حساب الواجهة والصلاحيات المعتمدة له/);
  assert.doesNotMatch(html, /RAM Care|رام كير/);
  assert.equal(manifest.name, "RAM CLINICS | إدارة العيادات");
  assert.equal(manifest.short_name, "RAM CLINICS");
});

test("the deployed Pages entrypoint aligns manager handoff with the hardened backend", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const moduleStart = html.indexOf('<script type="module">');
  const moduleEnd = html.indexOf("</script>", moduleStart);
  assert.ok(moduleStart >= 0 && moduleEnd > moduleStart, "Pages entrypoint must contain its module");
  const module = html.slice(moduleStart, moduleEnd);

  assert.match(html, /ترشيح حساب المدير الموثّق/);
  assert.doesNotMatch(html, /emailVerificationLink|passwordResetLink|managerVerifyLink|managerPasswordLink|managerCandidateLinks/);
  assert.ok(module.includes("getIdTokenResult(user, true)"));
  assert.ok(module.includes('callWorkerCallable("getManagerRegistryStatus", {})'));
  const api = readFileSync(new URL("../public/ram-clinics-api.js", import.meta.url), "utf8");
  assert.ok(api.includes("async function getManagerRegistryStatus(env, tokenClaims)"));
  assert.ok(api.includes('match[1] === "getManagerRegistryStatus"'));
  assert.ok(api.includes("tokenClaims?.admin !== true"));
  assert.ok(api.includes("isVerifiedAdminAccount(tokenClaims, user)"));
  assert.ok(api.includes("!data.activeUids.includes(uid) || !marker || marker.data?.active !== true"));
  assert.ok(module.includes("managerRegistryReady = true"));
  assert.ok(module.includes("data.awaitingManagerApproval !== true"));
  assert.ok(module.includes("Blocked app initialization: test-only Firebase project configured for an approved production host"));
});

test("owner signup is self-service, requires email verification, and never grants manager authority", () => {
  const owner = readFileSync(new URL("../public/manager-signup.html", import.meta.url), "utf8");
  const patient = readFileSync(new URL("../public/patient.html", import.meta.url), "utf8");
  const staff = readFileSync(new URL("../public/staff-request.html", import.meta.url), "utf8");
  const booking = readFileSync(new URL("../public/booking.html", import.meta.url), "utf8");

  assert.match(owner, /createUserWithEmailAndPassword/);
  assert.match(owner, /sendEmailVerification/);
  assert.match(owner, /signInWithEmailAndPassword/);
  assert.match(owner, /reload\(/);
  assert.match(owner, /id="ownerExistingForm"/);
  assert.match(owner, /id="showExistingAccountButton"/);
  assert.match(owner, /تم إرسال رسالة تأكيد جديدة إلى البريد الإلكتروني/);
  assert.match(owner, /ownerEmail/);
  assert.match(owner, /ownerPasswordAgain/);
  assert.ok(owner.includes('firebaseConfig.projectId === "ram-care-security-test"'));
  assert.match(owner, /manager access|صلاحية المدير/);
  assert.doesNotMatch(owner, /setCustomUserClaims|grantManagerRole|managerRegistryV1/);
  const signupStart = owner.indexOf('form.addEventListener("submit"');
  const signupFlow = signupStart >= 0 ? owner.slice(signupStart) : "";
  assert.ok(signupStart >= 0
    && signupFlow.indexOf("await sendEmailVerification(credential.user") < signupFlow.indexOf("await signOut(auth)"),
    "the signup flow must send verification before signing out the newly created account");
  assert.ok(patient.includes('firebaseConfig.projectId === "ram-care-security-test"'));
  assert.ok(staff.includes('firebaseConfig.projectId === "ram-care-security-test"'));
  assert.ok(booking.includes('const ENDPOINT = "/api/ram-clinics/public-booking"'));
  assert.ok(booking.includes('const APPROVED_PUBLIC_BOOKING_PROJECT_ID = "ram-clinics-f55dd"'));
  assert.ok(booking.includes("const endpointProjectId = ENDPOINT ==="));
  assert.ok(booking.includes('const endpointIsTestOnly = endpointProjectId === "ram-care-security-test"'));
  assert.ok(booking.includes("if (!approvedHost || endpointIsTestOnly || !endpointMatchesApprovedProject)"));
  assert.ok(booking.includes("endpointProjectId === APPROVED_PUBLIC_BOOKING_PROJECT_ID"));
  assert.doesNotMatch(booking, /cloudfunctions\.net\/submitPublicBooking/);
});

test("all public auth pages use one Firebase client project and fail closed on the test project", () => {
  const pages = [
    readFileSync(new URL("../public/index.html", import.meta.url), "utf8"),
    readFileSync(new URL("../public/manager-signup.html", import.meta.url), "utf8"),
    readFileSync(new URL("../public/patient.html", import.meta.url), "utf8"),
    readFileSync(new URL("../public/staff-request.html", import.meta.url), "utf8"),
  ];
  const configs = pages.map((html) => {
    const match = html.match(/const firebaseConfig = \{([\s\S]*?)\n\s*\};/);
    assert.ok(match, "every auth page must define an explicit Firebase client config");
    return match[1].replace(/\s+/g, " ").trim();
  });
  assert.ok(configs.every((config) => config === configs[0]),
    "admin, owner, patient, and staff auth pages must target the same Firebase project");
  assert.ok(pages[0].includes('firebaseConfig.projectId === "ram-care-security-test"'));
  assert.ok(pages[1].includes('firebaseConfig.projectId === "ram-care-security-test"'));
  assert.ok(pages[2].includes('firebaseConfig.projectId === "ram-care-security-test"'));
  assert.ok(pages[3].includes('firebaseConfig.projectId === "ram-care-security-test"'));
  assert.ok(pages[0].includes("Blocked app initialization: test-only Firebase project configured for an approved production host"));
  assert.ok(pages[1].includes("تم إيقاف إنشاء الحسابات"));
  assert.ok(pages[2].includes("تم إيقاف تسجيل الدخول وإنشاء الحسابات"));
  assert.ok(pages[3].includes("لن يتم إنشاء حسابات"));
});

test("public booking Cloud Function requires an explicitly approved non-test Firebase project", () => {
  const index = readFileSync(new URL("../functions/index.js", import.meta.url), "utf8");
  const booking = readFileSync(new URL("../functions/public-booking.js", import.meta.url), "utf8");
  const projectGuard = readFileSync(new URL("../functions/project-guard.js", import.meta.url), "utf8");

  assert.match(index, /const APPROVED_CLINIC_FIREBASE_PROJECT_ID = "ram-clinics-f55dd"/);
  assert.match(index, /const configuredApproval = process\.env\.RAM_CLINICS_APPROVED_PROJECT_ID \|\| ""/);
  assert.match(index, /const approvedProjectId = !configuredApproval \|\| configuredApproval === APPROVED_CLINIC_FIREBASE_PROJECT_ID/);
  assert.match(index, /\? APPROVED_CLINIC_FIREBASE_PROJECT_ID\s*:\s*""/);
  assert.match(index, /createPublicBookingHandler\(\{[\s\S]*?projectId: runtimeProjectId,[\s\S]*?approvedProjectId/);
  const callableBlocks = [...index.matchAll(/export const [A-Za-z0-9_]+ = onCall\([\s\S]*?\n\);/g)]
    .map(match => match[0]);
  assert.equal(callableBlocks.length, 11);
  assert.ok(callableBlocks.every(block => block.includes("approvedCallable(")));
  assert.match(booking, /getFirebaseProjectApprovalFailure\(projectId, approvedProjectId\)/);
  assert.match(projectGuard, /const TEST_ONLY_FIREBASE_PROJECT_ID = "ram-care-security-test"/);
  assert.match(projectGuard, /runtimeProjectId === TEST_ONLY_FIREBASE_PROJECT_ID/);
  assert.match(projectGuard, /!explicitlyApprovedProjectId/);
  assert.match(projectGuard, /runtimeProjectId !== explicitlyApprovedProjectId/);
  assert.match(projectGuard, /process\.env\.RAM_CLINICS_APPROVED_PROJECT_ID/);
  assert.match(booking, /return sendJson\(response, 503/);
});

test("the embedded RAM CLINICS browser module parses as JavaScript", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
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

test("staff role handling validates profiles and uses the separated data model", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const module = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1] || "";
  assert.ok(module.includes("getIdTokenResult(user, true)"));
  assert.ok(module.includes('callWorkerCallable("getManagerRegistryStatus", {})'));
  assert.match(module, /getDoc\(doc\(db, "ram_care_users", user\.uid\)\)/);
  assert.match(module, /validStaffProfile\(profile\)/);
  assert.ok(module.includes("getIdTokenResult(user, true)"));
  assert.ok(module.includes('callWorkerCallable("getManagerRegistryStatus", {})'));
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
  assert.match(module, /enqueueOperationsBatch\(queued\)/);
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
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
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
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const options = [...html.matchAll(/<option value="((?:[01]\d|2[0-3]):[0-5]\d)">(\d{2}:\d{2} م)<\/option>/g)]
    .map(match => [match[1], match[2]]);
  assert.equal(options.length, 11);
  assert.deepEqual(options.find(([, label]) => label === "07:00 م"), ["19:00", "07:00 م"]);

  const module = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1] || "";
  assert.match(module, /function normalizeBookingTime\(value\)/);
  assert.match(module, /normalizeBookingTime\(b\.time\) === normalizeBookingTime\(time\)/);
  assert.match(module, /formatBookingTime\(b\.time\)/);
});
