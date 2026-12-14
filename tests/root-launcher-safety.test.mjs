import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("repository-root entrypoint redirects to the reviewed public app without Firebase authority", () => {
  const html = readFileSync(resolve(root, "index.html"), "utf8");
  assert.match(html, /<title>RAM CLINICS<\/title>/i);
  assert.match(html, /http-equiv="refresh" content="0; url=\.\/public\/index\.html"/i);
  assert.match(html, /window\.location\.replace\("\.\/public\/index\.html"\)/);
  assert.doesNotMatch(html, /firebaseConfig|projectId\s*:|ADMIN_UID|ram-care-clinic-7496f|AIza[0-9A-Za-z_-]{20,}/i);
});

test("repository-root service worker retires only the obsolete root cache and unregisters", () => {
  const worker = readFileSync(resolve(root, "sw.js"), "utf8");
  assert.match(worker, /RETIRED_ROOT_CACHE_NAMES\s*=\s*\/\^ram-care-cache-v\(\?:\[1-6\]\)\$\//);
  assert.match(worker, /\.filter\(\(name\) => RETIRED_ROOT_CACHE_NAMES\.test\(name\)\)/);
  assert.match(worker, /self\.registration\.unregister\(\)/);
  assert.doesNotMatch(worker, /addEventListener\(["']fetch["']/);
  const publicWorker = readFileSync(resolve(root, "public/sw.js"), "utf8");
  const publicVersion = publicWorker.match(/CACHE_NAME\s*=\s*["']ram-care-cache-v(\d+)["']/);
  assert.ok(publicVersion && Number(publicVersion[1]) > 12, "the public PWA cache remains independently versioned");
});

test("root and public app manifests use the same RAM CLINICS identity", () => {
  const rootManifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
  const publicManifest = JSON.parse(readFileSync(resolve(root, "public/manifest.json"), "utf8"));
  assert.equal(rootManifest.name, publicManifest.name);
  assert.equal(rootManifest.short_name, publicManifest.short_name);
  assert.equal(rootManifest.short_name, "RAM CLINICS");
});

test("public clinic app blocks unapproved hosts and the test Firebase project before initialization", () => {
  const html = readFileSync(resolve(root, "public/index.html"), "utf8");
  const hostGuard = html.indexOf('if (!approvedProductionHosts.has(location.hostname) && !isApprovedNativeShell)');
  const testProjectGuard = html.indexOf('&& firebaseConfig.projectId === "ram-care-security-test"');
  const approvedProjectGuard = html.indexOf("!approvedProductionFirebaseProjectId || firebaseConfig.projectId !== approvedProductionFirebaseProjectId");
  const initialize = html.indexOf("const app = initializeApp(firebaseConfig);");

  assert.ok(hostGuard >= 0, "the public app retains an explicit approved-host guard");
  assert.ok(testProjectGuard > hostGuard, "the test-project guard runs after the host guard");
  assert.ok(approvedProjectGuard > testProjectGuard, "non-test projects must also match the explicit allowlist");
  assert.ok(initialize > approvedProjectGuard, "Firebase cannot initialize before project approval");
  assert.match(html, /const approvedProductionFirebaseProjectId = "ram-clinics-f55dd"/);
  assert.match(html.slice(hostGuard, testProjectGuard), /throw new Error\("Blocked Firebase production initialization/);
  assert.match(html.slice(testProjectGuard, approvedProjectGuard), /throw new Error\("Blocked app initialization: test-only Firebase project/);
  assert.match(html.slice(approvedProjectGuard, initialize), /not explicitly approved for this installation/);
});

test("clinic installation never imports unscoped legacy caches tied to a seller UID", () => {
  const html = readFileSync(resolve(root, "public/index.html"), "utf8");
  assert.equal(html.includes("LEGACY_CACHE_ADMIN_UID"), false);
  assert.equal(html.includes("1Z9LchbFtFhu26Xh452rG0419Ox1"), false);
  assert.equal(html.includes("localStorage.getItem(LEGACY_STORE_KEYS.pending)"), false);
  assert.equal(html.includes("localStorage.getItem(legacyKey)"), false);
  assert.ok(html.includes("parsePendingQueue(rawQueue, uid, { allowLegacy: false });"));
  assert.match(html, /Only read cache entries scoped to this authenticated UID/);
});
test("owner signup uses the explicit clinic Firebase project for identity creation only, without granting manager access", () => {
  const html = readFileSync(resolve(root, "public/manager-signup.html"), "utf8");
  const hostGuard = html.indexOf("if (!allowedHost)");
  const testProjectGuard = html.indexOf('firebaseConfig.projectId === "ram-care-security-test"');
  const approvedProjectGuard = html.indexOf("!approvedFirebaseProjectId || firebaseConfig.projectId !== approvedFirebaseProjectId");
  const initialize = html.indexOf('const app = initializeApp(firebaseConfig, "ramClinicsOwnerSignupPortal");');

  assert.ok(hostGuard >= 0, "owner signup retains an approved-host guard");
  assert.ok(testProjectGuard > hostGuard, "the signup test-project guard follows the host guard");
  assert.ok(approvedProjectGuard > testProjectGuard, "signup also requires explicit project approval");
  assert.ok(initialize > approvedProjectGuard, "Auth cannot initialize before project approval");
  assert.match(html, /const approvedFirebaseProjectId = "ram-clinics-f55dd"/);
  assert.match(html, /لا يمنحان صلاحية المدير/);
  assert.doesNotMatch(html, /setCustomUserClaims|grantManagerRole|managerRegistryV1/);
  assert.match(html.slice(hostGuard, testProjectGuard), /نسخة معاينة غير متصلة/);
  assert.match(html.slice(testProjectGuard, approvedProjectGuard), /إعداد هذه النسخة ما زال يشير إلى مشروع Firebase اختباري/);
  assert.match(html.slice(approvedProjectGuard, initialize), /لم يتم اعتماد مشروع Firebase/);
});

test("patient and staff portals reject every non-approved Firebase project before Auth initialization", () => {
  for (const [path, initializeSnippet] of [
    ["public/patient.html", 'const app = initializeApp(firebaseConfig, "ramClinicsPatientPortal");'],
    ["public/staff-request.html", 'const app = initializeApp(firebaseConfig, "ramClinicsStaffRequestPortal");'],
  ]) {
    const html = readFileSync(resolve(root, path), "utf8");
    const hostGuard = html.indexOf("if (!allowedHost)");
    const testProjectGuard = html.indexOf('firebaseConfig.projectId === "ram-care-security-test"');
    const approvedProjectGuard = html.indexOf("!approvedFirebaseProjectId || firebaseConfig.projectId !== approvedFirebaseProjectId");
    const initialize = html.indexOf(initializeSnippet);

    assert.ok(hostGuard >= 0, `${path} retains an approved-host guard`);
    assert.ok(testProjectGuard > hostGuard, `${path} blocks the test project`);
    assert.ok(approvedProjectGuard > testProjectGuard, `${path} requires an explicit project allowlist`);
    assert.ok(initialize > approvedProjectGuard, `${path} cannot initialize Auth before project approval`);
    assert.match(html, /const approvedFirebaseProjectId = "ram-clinics-f55dd"/);
  }
});

test("public booking stays disabled until same-origin D1 config and Turnstile are ready", () => {
  const html = readFileSync(resolve(root, "public/booking.html"), "utf8");
  const configEndpoint = html.indexOf('const CONFIG_ENDPOINT = new URL("/api/booking-config", location.origin).toString();');
  const endpoint = html.indexOf('const ENDPOINT = new URL("/api/bookings", location.origin).toString();');
  const submitListener = html.indexOf('form.addEventListener("submit", async function (event) {');
  const guard = html.indexOf("if (!config || config.enabled !== true || !config.siteKey)");
  const request = html.indexOf("const response = await fetch(ENDPOINT");

  assert.ok(html.includes('id="bookingSubmit" type="submit" disabled'),
    "the submit button is disabled in static HTML");
  assert.ok(configEndpoint >= 0, "booking runtime configuration is explicit and same-origin");
  assert.ok(endpoint > configEndpoint, "booking posts to the same-origin D1 API");
  assert.ok(submitListener >= 0 && guard > submitListener,
    "the runtime guard must execute inside the submission handler");
  assert.ok(request > guard, "the guard precedes the booking network request");
  assert.ok(html.includes("window.turnstile.getResponse(widgetId)"));
  assert.ok(html.includes('"x-turnstile-token": challengeToken'));
  assert.ok(html.includes("credentials: \"omit\""));
});

test("Cloudflare Pages serves standalone clinic portals directly from the configured public output", () => {
  const publicIndex = readFileSync(resolve(root, "public/index.html"), "utf8");
  const routeChecks = [
    ["manager-signup.html", "<title>إنشاء حساب مالك العيادة | RAM CLINICS</title>", "id=\"ownerSignupForm\""],
    ["patient.html", "<title>بوابة المريض | RAM CLINICS</title>", "id=\"loginForm\""],
    ["staff-request.html", "<title>طلب حساب موظف | RAM CLINICS</title>", "id=\"staffRegisterForm\""],
    ["booking.html", "<title>RAM CLINICS | حجز موعد</title>", "id=\"publicBookingForm\""],
    ["privacy.html", "<title>سياسة الخصوصية - RAM CLINICS</title>", "سياسة الخصوصية لتطبيق RAM CLINICS"],
  ];

  assert.equal(
    existsSync(resolve(root, "_redirects")),
    false,
    "do not keep a repository-root redirects file that points to /public/... when Pages publishes public/ directly",
  );

  for (const [filename, expectedTitle, uniqueMarker] of routeChecks) {
    const html = readFileSync(resolve(root, "public", filename), "utf8");
    assert.ok(html.toLowerCase().includes("<!doctype html"), "public/" + filename + " must be a standalone document");
    assert.ok(html.includes(expectedTitle), "public/" + filename + " must have its own page title");
    assert.ok(html.includes(uniqueMarker), "public/" + filename + " must contain its own page marker");
    assert.notEqual(html, publicIndex, "public/" + filename + " must not be the dashboard fallback document");
  }
});
