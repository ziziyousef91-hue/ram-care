import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { normalizeEgyptPhone } from "../public/ram-clinics-phone-utils.mjs";

const ROOT = path.resolve(import.meta.dirname || path.dirname(new URL(import.meta.url).pathname), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("Egyptian mobile numbers normalize to E.164", () => {
  assert.equal(normalizeEgyptPhone("01012345678"), "+201012345678");
  assert.equal(normalizeEgyptPhone("010 1234 5678"), "+201012345678");
  assert.equal(normalizeEgyptPhone("+201012345678"), "+201012345678");
  assert.equal(normalizeEgyptPhone("201012345678"), "+201012345678");
  assert.equal(normalizeEgyptPhone("00201012345678"), "+201012345678");
  assert.equal(normalizeEgyptPhone("٠١٠١٢٣٤٥٦٧٨"), "+201012345678");
  assert.equal(normalizeEgyptPhone("۰۱۰۱۲۳۴۵۶۷۸"), "+201012345678");
});

test("phone formatter rejects malformed and non-Egyptian numbers", () => {
  for (const value of ["", "0101234567", "01912345678", "+14155552671", "01012+345678"]) {
    assert.throws(() => normalizeEgyptPhone(value), TypeError);
  }
});

test("management, patient, staff and owner screens offer safe phone authentication/linking", () => {
  const index = read("public/index.html");
  const patient = read("public/patient.html");
  const staff = read("public/staff-request.html");
  const owner = read("public/manager-signup.html");
  for (const html of [index, patient, staff, owner]) {
    assert.ok(html.includes("normalizeEgyptPhone"), "screen must normalize phone input before Firebase auth");
    assert.ok(html.includes("RecaptchaVerifier"), "screen must use Firebase App Verification for SMS");
  }
  assert.ok(index.includes("signInWithPhoneNumber") && index.includes("linkWithPhoneNumber"));
  assert.ok(patient.includes("signInWithPhoneNumber") && patient.includes("linkWithPhoneNumber"));
  assert.ok(staff.includes("signInWithPhoneNumber"));
  assert.ok(owner.includes("linkWithPhoneNumber"));
  assert.ok(owner.includes('String(user.email || "").trim().toLowerCase() === "ramclinics8080@gmail.com"'),
    "phone linking on owner setup must remain restricted to the verified owner account");
});

test("phone-only identity can redeem unbound invite codes but cannot bypass email-bound codes", () => {
  const api = read("public/ram-clinics-api.js");
  assert.match(api, /function isVerifiedPhoneIdentity\(claims, user\)[\s\S]*?user\.phoneNumber === claims\.phone_number/);
  assert.match(api, /function isVerifiedOnboardingIdentity\(claims, user\)[\s\S]*?isVerifiedPhoneIdentity\(claims, user\)/);
  assert.match(api, /phoneNumber: user\.phoneNumber \|\| ""/);
  assert.match(api, /phoneNumber: target\.phoneNumber \|\| ""/);
  assert.match(api, /function hasVerifiedAuthContact\(user\)[\s\S]*?user\.phoneNumber/);
  assert.match(api, /record\.boundEmail && \(!emailVerified \|\| normalizeEmail\(record\.boundEmail\) !== userEmail\)/);
  assert.match(api, /async function redeemPatientInviteCode[\s\S]*?user\.customClaims\.admin === true/);
  assert.match(api, /async function redeemStaffInviteCode[\s\S]*?user\.customClaims\.admin === true/);
  assert.match(api, /async function createManagerCandidate[\s\S]*?!user\.emailVerified/);
  assert.match(api, /async function grantManagerRole[\s\S]*?!target\.emailVerified/);
});

test("existing email accounts are guided to link phone and patient profiles cannot be duplicated", () => {
  const index = read("public/index.html");
  const patient = read("public/patient.html");
  const staff = read("public/staff-request.html");
  const api = read("public/ram-clinics-api.js");
  assert.ok(index.includes("ادخل بالإيميل أولًا ثم اربط الرقم من الملف الشخصي"));
  assert.ok(patient.includes("لتجنب إنشاء حساب مكرر"));
  assert.ok(staff.includes("لتجنب حساب منفصل"));
  assert.match(api, /async function redeemPatientInviteCode[\s\S]*?fsQueryEqual\(env, "ram_care_users", "patientId", record\.patientId, 1\)/);
  assert.match(api, /const patientLinkPath = "ram_care_patient_account_links" \+?\s*\/\s*record\.patientId/);
  assert.match(api, /makeWrite\(patientLinkPath, \{ patientId: record\.patientId, uid: user\.uid, createdAt: nowIso \}, null, \{ createOnly: true \}\)/);
  assert.match(api, /ملف المريض مرتبط بحساب آخر بالفعل/);
});

test("existing email login remains available and roles stay independent from sign-in method", () => {
  const index = read("public/index.html");
  const patient = read("public/patient.html");
  const staff = read("public/staff-request.html");
  assert.ok(index.includes("signInWithEmailAndPassword"));
  assert.ok(patient.includes("signInWithEmailAndPassword"));
  assert.ok(staff.includes("createUserWithEmailAndPassword"));
  assert.match(read("public/ram-clinics-api.js"), /Role comes strictly from the server-stored invite record, never from client input/);
});
