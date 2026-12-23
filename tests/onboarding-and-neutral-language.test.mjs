import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname || path.dirname(new URL(import.meta.url).pathname), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("firestore.rules and firestore.roles-proposed.rules stay identical and lock all dedicated collections", () => {
  const rules = read("firestore.rules");
  const proposed = read("firestore.roles-proposed.rules");
  assert.equal(rules, proposed, "firestore.rules and firestore.roles-proposed.rules must match");

  // Server-only collections must be explicitly denied to all clients.
  for (const col of [
    "ram_care_onboarding_codes",
    "ram_care_public_booking_limits",
    "ram_care_booking_slot_locks",
    "ram_care_manager_candidates",
    "ram_care_notification_events",
  ]) {
    assert.match(rules, new RegExp(`match\\s+/${col}/[\\s\\S]*?allow\\s+read,\\s*write:\\s*if\\s+false;`),
      `${col} must be explicitly locked with allow read, write: if false;`);
  }

  // ram_care_patient_admin must enforce schema on create and update.
  assert.match(
    rules,
    /match\s+\/ram_care_patient_admin\/\{patientId\}[\s\S]*?allow\s+create,\s*update:\s*if\s+isAdmin\(\)\s*&&\s*safePatientAdminViewRecord\(request\.resource\.data\);/,
    "ram_care_patient_admin must validate safePatientAdminViewRecord on admin writes",
  );

  // Catch-all fallback must exclude every dedicated collection.
  const fallbackMatch = rules.match(/match\s+\/\{collectionName\}\/\{document=\*\*\}[\s\S]*?\}/);
  assert.ok(fallbackMatch, "Catch-all rule must exist");
  const fallbackBlock = fallbackMatch[0];
  for (const col of [
    "ram_care_users",
    "ram_care_security_config",
    "ram_care_bookings",
    "ram_care_booking_slot_locks",
    "ram_care_patient_contacts",
    "ram_care_patient_admin",
    "ram_care_patient_finance",
    "ram_care_patient_medical",
    "ram_care_patient_treatment",
    "ram_care_patient_reception_notes",
    "ram_care_public_booking_limits",
    "ram_care_onboarding_codes",
    "ram_care_sessions",
    "ram_care_admin_access",
    "ram_care_manager_candidates",
    "ram_care_notifications",
    "ram_care_push_tokens",
    "ram_care_notification_events",
  ]) {
    assert.ok(fallbackBlock.includes(`collectionName != "${col}"`),
      `Catch-all fallback must exclude ${col}`);
  }
});

test("Verified phone and email can access only role-authorized data; admin still requires verified email", () => {
  const rules = read("firestore.rules");
  const api = read("public/ram-clinics-api.js");
  assert.match(rules, /function hasVerifiedContactMethod\(\)[\s\S]*?email_verified[\s\S]*?phone_number/);
  assert.match(rules, /function hasActiveRole\(allowedRoles\)[\s\S]*?hasVerifiedContactMethod\(\)/);
  assert.match(rules, /function isLinkedPatient\(patientId\)[\s\S]*?hasVerifiedContactMethod\(\)/);
  assert.match(rules, /function isAdmin\(\)[\s\S]*?email_verified/);
  assert.match(api, /function hasVerifiedAuthContact\(user\)[\s\S]*?user\.phoneNumber/);
  assert.match(api, /async function requireBookingManagementAccess[\s\S]*?isVerifiedOnboardingIdentity\(tokenClaims, user\)/);
  assert.match(api, /async function listMyPatientBookings[\s\S]*?isVerifiedOnboardingIdentity\(claims, user\)/);
  assert.match(api, /async function requireSessionDoctor[\s\S]*?isVerifiedOnboardingIdentity\(claims, user\)/);
});

test("Worker API implements hashed single-use patient and staff invite-code onboarding", () => {
  const api = read("public/ram-clinics-api.js");
  for (const fn of [
    "createPatientInviteCode",
    "redeemPatientInviteCode",
    "createStaffInviteCode",
    "redeemStaffInviteCode",
    "generateOnboardingCode",
    "hashOnboardingCode",
    "validateOnboardingCodeFormat",
  ]) {
    assert.ok(api.includes(`function ${fn}`), `Worker API must define ${fn}`);
    if (fn.endsWith("InviteCode")) {
      assert.ok(api.includes(`case "${fn}": return ${fn}(`), `handleCallable must route ${fn}`);
    }
  }

  // Codes are stored hashed (SHA-256), never plaintext.
  assert.match(api, /crypto\.subtle\.digest\("SHA-256"/);
  assert.match(api, /ONBOARDING_CODES_PREFIX\s*\+\s*codeHash/);

  // Atomic commit marks code used AND creates profile only if absent.
  assert.match(api, /used:\s*true,\s*usedByUid:\s*user\.uid/);
  assert.match(api, /makeWrite\(profilePath,\s*\{\s*role:\s*"patient",\s*active:\s*true,\s*patientId:\s*record\.patientId\s*\},\s*null,\s*\{\s*createOnly:\s*true\s*\}\)/);
  assert.match(api, /makeWrite\(profilePath,\s*\{\s*role:\s*record\.role,\s*active:\s*true\s*\},\s*null,\s*\{\s*createOnly:\s*true\s*\}\)/);

  // Admin gate on invite creation; verified email or phone and expiry checks on redemption.
  assert.match(api, /async function createPatientInviteCode[\s\S]*?await requireCurrentAdmin\(env,\s*claims\)/);
  assert.match(api, /async function createStaffInviteCode[\s\S]*?await requireCurrentAdmin\(env,\s*claims\)/);
  assert.match(api, /function isVerifiedPhoneIdentity\(claims, user\)[\s\S]*?claims\.phone_number[\s\S]*?user\.phoneNumber === claims\.phone_number/);
  assert.match(api, /async function redeemPatientInviteCode[\s\S]*?isVerifiedOnboardingIdentity\(claims, user\)/);
  assert.match(api, /async function redeemStaffInviteCode[\s\S]*?isVerifiedOnboardingIdentity\(claims, user\)/);
  assert.match(api, /record\.boundEmail && \(!emailVerified \|\| normalizeEmail\(record\.boundEmail\) !== userEmail\)/);
  assert.match(api, /record\.role === "session_doctor"[\s\S]*?SESSION_MARKER_PATH/);
});

test("patient and staff portals expose invite-code redemption without client-side role selection", () => {
  const patientHtml = read("public/patient.html");
  assert.ok(patientHtml.includes('id="patientInviteForm"'));
  assert.ok(patientHtml.includes('id="patientInviteCode"'));
  assert.ok(patientHtml.includes("/api/ram-clinics/callable/redeemPatientInviteCode"));

  const staffHtml = read("public/staff-request.html");
  assert.ok(staffHtml.includes('id="staffInviteForm"'));
  assert.ok(staffHtml.includes('id="staffInviteCode"'));
  assert.ok(staffHtml.includes("/api/ram-clinics/callable/redeemStaffInviteCode"));
  // Staff must never have a role dropdown on the self-registration page.
  assert.ok(!/<select[^>]*role/i.test(staffHtml), "staff-request.html must not allow self-selecting a role");
});

test("user-facing Arabic copy avoids feminine-addressed second-person imperatives", () => {
  const forbidden = /(?<![أ-ي])(استخدمي|سجّلي|سجلي|جرّبي|جربي|اضغطي|أضيفي|اضيفي|عدّلي|عدلي|احفظي|تأكدي|تاكدي|راجعي|اختاري|أدخلي|ادخلي|ابدئي|أرسلي|ارسلي|حدّدي|حددي|املئي|تواصلي|تحقّقي|تحققي|افتحي|أغلقي|اغلقي|انتظري|احذفي|فعّلي|فعلي|عطّلي|عطلي|حمّلي|حملي|شاركي|أعيدي|اعيدي|أنشئي|انشئي|غيّري|غيري|أكّدي|أكدي|اكدي|تريدين|تتحكمين|تملكينه|لا تتابعي|لا تنشئي|لا تشاركي|لا تُدخلي|لا تختاري|لا تهيّئي|حدّثي|اكتبي)(?![أ-ي])/;
  const files = [
    "public/booking.html",
    "public/patient.html",
    "public/staff-request.html",
    "public/manager-signup.html",
    "public/index.html",
    "public/account-deletion.html",
    "public/privacy.html",
    "public/ram-clinics-api.js",
  ];
  const violations = [];
  for (const rel of files) {
    const lines = read(rel).split(/\r?\n/);
    lines.forEach((line, idx) => {
      const m = line.match(forbidden);
      if (m) violations.push(`${rel}:${idx + 1}: ${m[0]}`);
    });
  }
  assert.deepEqual(violations, [], `Found gendered Arabic phrasing:\n${violations.join("\n")}`);
});

test("manager dashboard provides admin-only invite-code generation UI without innerHTML", () => {
  const indexHtml = read("public/index.html");
  assert.ok(indexHtml.includes('id="patientInviteCodePanel"'));
  assert.ok(indexHtml.includes('id="staffInviteCodePanel"'));
  assert.ok(indexHtml.includes('callWorkerCallable("createPatientInviteCode", data)'));
  assert.ok(indexHtml.includes('callWorkerCallable("createStaffInviteCode", data)'));
  assert.ok(indexHtml.includes("function showInviteCodeResult("));
  assert.ok(indexHtml.includes('copyBtn.textContent = "تم نسخ الرمز بنجاح"'));
  // Ensure the new panels remain hidden until admin authentication.
  assert.match(indexHtml, /patientInviteCodePanel\.style\.display\s*=\s*isAdmin\s*&&\s*isAdminAuthenticated\s*\?\s*"block"\s*:\s*"none"/);
  assert.match(indexHtml, /staffInviteCodePanel\.style\.display\s*=\s*isAdmin\s*&&\s*isAdminAuthenticated\s*\?\s*"block"\s*:\s*"none"/);
});
