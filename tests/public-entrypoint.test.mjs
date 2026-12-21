import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const htmlPath = resolve(root, "public/index.html");
const html = readFileSync(htmlPath, "utf8");

test("Cloudflare Pages public entrypoint exists and uses trusted administrator claims", () => {
  assert.match(html, /<title>RAM CLINICS\s*\|/i);
  assert.match(html, /tabSettings|الإعدادات/);
  assert.match(html, /approvedProductionHosts/);
  assert.match(html, /getIdTokenResult/);
  assert.match(html, /tokenResult\?\.claims\?\.admin\s*===\s*true/);
  assert.doesNotMatch(html, /if\s*\(user\.uid\s*===\s*LEGACY_CACHE_ADMIN_UID\)/);
});

test("UI, production Firestore rules, and proposed role rules share the trusted admin claim", () => {
  const rulesPath = resolve(root, "firestore.rules");
  const proposedRulesPath = resolve(root, "firestore.roles-proposed.rules");
  assert.ok(existsSync(rulesPath), "production Firestore rules must exist");
  assert.ok(existsSync(proposedRulesPath), "proposed role rules must exist");
  const rules = readFileSync(rulesPath, "utf8");
  const proposedRules = readFileSync(proposedRulesPath, "utf8");
  assert.match(html, /tokenResult\?\.claims\?\.admin\s*===\s*true/);
  assert.match(rules, /request\.auth\.token\.get\(["\']admin["\'],\s*false\)\s*==\s*true/);
  assert.match(proposedRules, /request\.auth\.token\.get\(["\']admin["\'],\s*false\)\s*==\s*true/);
  assert.doesNotMatch(html, /if\s*\(user\.uid\s*===\s*ADMIN_UID\)/);
  assert.doesNotMatch(rules, /request\.auth\.uid\s*==\s*["']1Z9LchbFtFhu26Xh452rG0419Ox1["']/);
});

test("all relative JavaScript modules imported by the public entrypoint exist", () => {
  const imports = [...html.matchAll(/from\s+["'](\.\/[^"']+\.js)["']/g)].map(match => match[1]);
  assert.ok(imports.length > 0, "expected relative JavaScript imports in public entrypoint");
  for (const specifier of imports) {
    const path = resolve(root, "public", specifier.slice(2));
    assert.ok(existsSync(path), `missing public entrypoint dependency: ${specifier}`);
  }
});

test("the public entrypoint does not use the retired combined patient collection", () => {
  assert.doesNotMatch(html, /collection\(db,\s*["']ram_care_patients["']\)/);
  assert.match(html, /ram_care_patient_contacts/);
  assert.match(html, /ram_care_patient_medical/);
  assert.match(html, /ram_care_patient_finance/);
  assert.match(html, /await getDocsFromServer\(collection\(db, name\)\)/,
    "the read-only readiness audit must fetch fresh records from Firestore server");
});


test("patient contact limits and installed app cache match the reviewed public entrypoint", () => {
  assert.match(html, /id="patName"[^>]*maxlength="150"/);
  assert.match(html, /id="patPhone"[^>]*maxlength="30"/);
  assert.match(html, /id="bkName"[^>]*maxlength="150"/);
  assert.match(html, /id="bkPhone"[^>]*maxlength="30"/);

  const manifestPath = resolve(root, "public/manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.name, "RAM CLINICS | إدارة العيادات");
  assert.equal(manifest.short_name, "RAM CLINICS");

  const serviceWorker = readFileSync(resolve(root, "public/sw.js"), "utf8");
  assert.match(serviceWorker, /CACHE_NAME\s*=\s*"ram-care-cache-v\d+"/);
  const cacheVersion = serviceWorker.match(/CACHE_NAME\s*=\s*"ram-care-cache-v(\d+)"/);
  assert.ok(cacheVersion && Number(cacheVersion[1]) > 12,
    "the manager-signup addition must invalidate earlier installed PWA caches");
  assert.match(serviceWorker, /"\.\/manager-signup\.html"/,
    "the buyer-owned manager signup page must be cached by the installed PWA");
  assert.match(serviceWorker, /"\.\/patient-data-model\.js"/);
  assert.match(serviceWorker, /"\.\/patient-payment-browser\.js"/);
  assert.match(serviceWorker, /"\.\/payment-attempt\.js"/);
  assert.match(serviceWorker, /"\.\/patient-readiness-audit\.js"/);
});

test("staff readiness approval is separate, admin-only, confirmed, and re-audited before writing", () => {
  assert.match(html, /id="approveStaffReadinessBtn"[^>]*disabled/);
  assert.match(html, /approveStaffReadinessBtn\.addEventListener\("click"/);
  assert.match(html, /currentRole !== "admin" \|\| !activeUserUid/);
  assert.match(html, /window\.confirm\("هل تؤكدين اعتماد مجموعات التواصل/);
  assert.match(html, /const freshAudit = await auditStaffReadinessFromServer\(\)/);
  assert.match(html, /freshAudit\.ready !== true \|\| freshAudit\.auditComplete !== true/);
  assert.match(html, /callServerReadinessAudit\(\{\}\)/, "approval must delegate the readiness marker write to the server callable");
  assert.doesNotMatch(html, /setDoc\(doc\(db, "ram_care_security_config", "staffCollectionsV1"\)/, "the browser must never write the server-owned readiness marker");
  assert.match(html, /هذا لا ينشر قواعد Firebase ولا يفعّل حسابات الموظفين وحده/);
});

test("entrypoint links patient and staff portals while role access requires manager approval", () => {
  assert.match(html, /تظهر لكل حساب الواجهة والصلاحيات المعتمدة له/);
  assert.match(html, /href="\.\/booking\.html"/);
  assert.match(html, /href="\.\/patient\.html"/);
  assert.match(html, /href="\.\/staff-request\.html"/);
  assert.match(html, /id="patientAccountLinkPanel"/);
  assert.match(html, /id="staffAccountLinkPanel"/);
  assert.match(html, /اعتماد أدوار الموظفين يتم من نموذج اعتماد الأدوار أدناه فقط/);
  assert.match(html, /لا يحصل أي حساب موظف على صلاحية قبل تأكيد البريد وموافقة المدير على الدور/);
  assert.match(html, /النسخ الاحتياطي والاستعادة متاحان للمدير فقط/);
  const privacy = readFileSync(resolve(root, "public/privacy.html"), "utf8");
  assert.match(privacy, /إنشاء حساب دخول عام لا يمنح أي دور أو وصول إلى سجلات العيادة تلقائيًا/);
  assert.match(privacy, /تربط العيادة الحساب بملف المريض بعد التحقق من الهوية/);
  assert.ok(html.includes('href="./manager-signup.html"'), "login page should link to buyer-owned manager signup");
});


test("staff navigation exposes only approved role-specific sections", () => {
  const accessStart = html.indexOf("const STAFF_ALLOWED_TABS = Object.freeze({");
  const roleFunctionStart = html.indexOf("function roleCanAccessTab(role, targetId) {", accessStart);
  assert.ok(accessStart >= 0 && roleFunctionStart > accessStart, "role-aware tab allowlist must exist");
  const accessBlock = html.slice(accessStart, roleFunctionStart);
  assert.ok(accessBlock.includes('reception: Object.freeze(["tabPatients", "tabBookings", "tabSettings", "tabProfile"])'));
  assert.ok(accessBlock.includes('doctor: Object.freeze(["tabPatients", "tabBookings", "tabSettings", "tabProfile"])'));
  assert.ok(accessBlock.includes('nursing: Object.freeze(["tabPatients", "tabBookings", "tabSettings", "tabProfile"])'));
  assert.ok(accessBlock.includes('intern: Object.freeze(["tabSettings", "tabProfile"])'));
  const legacyStaffRoles = accessBlock.split("session_doctor:")[0];
  assert.doesNotMatch(legacyStaffRoles, /tabSessions|tabSubscriptions|tabInventory|tabReports/,
    "legacy staff roles must not receive sessions or unapproved data sections");
  assert.ok(accessBlock.includes('session_doctor: Object.freeze(["tabSessions", "tabSettings", "tabProfile"])'),
    "session doctors should receive only sessions and settings");
  assert.ok(html.includes('if (btn.style.display === "none")'));
  assert.ok(accessBlock.includes('"tabProfile"'), "staff may access only the appearance profile in addition to their prior tabs");
  assert.doesNotMatch(accessBlock, /tabReports|tabInventory|tabSubscriptions/, "appearance profile must not expand staff data access");
  assert.ok(html.includes('const allowed = roleCanAccessTab(currentRole, targetId);'));
  assert.ok(html.includes('document.getElementById("sessionFormPanel").style.display = isAdmin ? "block" : "none";'));
  assert.ok(html.includes('document.getElementById("subFormPanel").style.display = isAdmin ? "block" : "none";'));
  assert.ok(html.includes('document.getElementById("invFormPanel").style.display = isAdmin ? "block" : "none";'));
});
test("manager setup links are never generated or displayed in the handoff UI", () => {
  assert.match(html, /function clearManagerCandidateDetails\(\)/);
  assert.match(html, /function clearLocalStateWhileLoggedOut\(\)\s*\{\s*clearManagerCandidateDetails\(\);/);
  assert.match(html, /id="managerCandidateDetails"/);
  assert.doesNotMatch(html, /managerVerifyLink|managerPasswordLink|managerCandidateLinks|emailVerificationLink|passwordResetLink/);
  assert.match(html, /clearManagerCandidateDetails\(\);\s*result\.textContent = "جارٍ التحقق من حساب المالك وتسجيل الترشيح/);
  assert.match(html, /data\.awaitingManagerApproval !== true/);
});
test("manager registry bootstrap is explicit, one-time, and requires a reviewed UID list", () => {
  assert.match(html, /id="managerRegistryInitForm"/);
  assert.match(html, /callServerInitializeManagerRegistry = \(data = \{\}\) => callWorkerCallable\("initializeManagerRegistry", data\)/);
  assert.match(html, /fetch\("\/api\/ram-clinics\/callable\/" \+ encodeURIComponent\(name\)/);
  assert.match(html, /const idToken = await user\.getIdToken\(\)/);
  assert.match(html, /managerRegistryInitForm\.addEventListener\("submit"/);
  assert.ok(html.includes('rawOtherUids.split(/[\\s,;]+/u).filter(Boolean);'));
  assert.ok(html.includes('const managerUids = [activeUserUid, ...otherUids];'));
  assert.ok(html.includes("const confirmed = window.confirm("));
  assert.match(html, /id="managerRegistryConfirmComplete" type="checkbox" required/);
  assert.ok(html.includes('document.getElementById("managerRegistryConfirmComplete").checked'));
  assert.ok(html.includes('managerUids.join("\\n")'));
  assert.ok(html.includes("هذه عملية لمرة واحدة فقط"));
  assert.ok(html.includes("أي مدير غير مُدرج سيفقد صلاحية المدير بعد التهيئة"));
  assert.ok(html.includes("فحص الاتصال الحي بخادم RAM CLINICS وقاعدة Firestore"));
  assert.ok(html.includes("A successful live connection check to the RAM CLINICS server and Firestore is required before setup"));
  assert.ok(!html.includes("Cloud Functions واعتماد المشروع صراحةً"));
  assert.match(html, /functions\/already-exists/);
  assert.match(html, /data\.managerCount !== managerUids\.length/);
});

test("offline queue acknowledges only the operation that actually completed", () => {
  assert.match(html, /removeProcessedQueueOperation\(pendingOperations, op\)/);
  assert.doesNotMatch(html, /pendingOperations\.shift\(\)/);
  const queueModule = readFileSync(resolve(root, "public/offline-queue-security.js"), "utf8");
  assert.match(queueModule, /export function removeProcessedQueueOperation/);
  assert.match(queueModule, /operations\.indexOf\(processedOperation\)/);
});


test("legacy root entrypoint only redirects to the reviewed public app", () => {
  const rootHtml = readFileSync(resolve(root, "index.html"), "utf8");
  assert.match(rootHtml, /<meta name="robots" content="noindex, nofollow"/);
  assert.match(rootHtml, /http-equiv="refresh" content="0; url=\.\/public\/index\.html"/);
  assert.ok(rootHtml.includes('window.location.replace("./public/index.html")'));
  assert.ok(rootHtml.includes('href="./public/index.html"'));
  assert.doesNotMatch(rootHtml, /const firebaseConfig|initializeApp\(|<script type="module">|ADMIN_UID/);

  const rootWorker = readFileSync(resolve(root, "sw.js"), "utf8");
  assert.ok(rootWorker.includes("self.registration.unregister()"));
  assert.match(rootWorker, /ram-care-cache-v\(\?:\[1-6\]\)/);
  assert.doesNotMatch(rootWorker, /caches\.delete\(key\).*ram-care-cache-v(?:1[2-9]|\d{3,})/s);
});
