import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyDeployedPages } from "../scripts/verify-pages-release.mjs";

const BASE_URL = "https://ram-clinics-ui.pages.dev/";
const PROJECT_ID = "clinic-owned-prod-2026";

function authPage(route, { configuredProjectId = PROJECT_ID, allowlistProjectId = PROJECT_ID } = {}) {
  const config = `const firebaseConfig = { projectId: "${configuredProjectId}" };`;
  let title = "RAM CLINICS | إدارة العيادات";
  let body = "";
  let allowlistName = "approvedFirebaseProjectId";
  let hostSetup = 'const isApprovedNativeShell = typeof window.Capacitor?.isNativePlatform === "function" && window.Capacitor.isNativePlatform() && location.hostname === "localhost" && window.RAM_CLINICS_NATIVE_RELEASE === true;\nconst allowedHost = location.hostname === "ram-clinics-ui.pages.dev" || isApprovedNativeShell;';
  let hostGuard = "if (!allowedHost) {";
  let testProjectGuard = 'else if (firebaseConfig.projectId === "ram-care-security-test") {';
  let projectGuard = 'else if (!approvedFirebaseProjectId || firebaseConfig.projectId !== approvedFirebaseProjectId) {';
  let initialize = 'const app = initializeApp(firebaseConfig, "ramClinicsOwnerSignupPortal");';

  if (route === "/") {
    body = '<form id="ramLoginForm"></form>';
    allowlistName = "approvedProductionFirebaseProjectId";
    hostSetup = 'const approvedProductionHosts = new Set(["ram-clinics-ui.pages.dev"]);\nconst isApprovedNativeShell = typeof window.Capacitor?.isNativePlatform === "function" && window.Capacitor.isNativePlatform() && location.hostname === "localhost" && window.RAM_CLINICS_NATIVE_RELEASE === true;'
    hostGuard = "if (!approvedProductionHosts.has(location.hostname) && !isApprovedNativeShell) {";
    testProjectGuard = 'if ((approvedProductionHosts.has(location.hostname) || isApprovedNativeShell)\n      && firebaseConfig.projectId === "ram-care-security-test") {';
    projectGuard = 'if ((approvedProductionHosts.has(location.hostname) || isApprovedNativeShell)\n      && (!approvedProductionFirebaseProjectId || firebaseConfig.projectId !== approvedProductionFirebaseProjectId)) {';
    initialize = "const app = initializeApp(firebaseConfig);";
  } else if (route === "/manager-signup.html") {
    body = '<form id="ownerSignupForm"></form>';
  } else if (route === "/patient.html") {
    title = "بوابة المريض | RAM CLINICS";
    body = '<button id="loginButton"></button>';
    initialize = 'const app = initializeApp(firebaseConfig, "ramClinicsPatientPortal");';
  } else if (route === "/staff-request.html") {
    title = "طلب حساب موظف | RAM CLINICS";
    body = '<button id="staffRegisterButton"></button>';
    initialize = 'const app = initializeApp(firebaseConfig, "ramClinicsStaffRequestPortal");';
  }

  return `<!doctype html><html><head><title>${title}</title></head><body>${body}<a href="./account-deletion.html">Account deletion</a><script>
${config}
const ${allowlistName} = "${allowlistProjectId}";
${hostSetup}
${hostGuard} throw new Error("blocked"); }
${testProjectGuard} throw new Error("test-only project"); }
${projectGuard} throw new Error("unapproved project"); }
${initialize}
</script></body></html>`;
}

function bookingPage({ endpoint = "/api/ram-clinics/public-booking", allowlistProjectId = PROJECT_ID } = {}) {
  return `<!doctype html><html><head><title>RAM CLINICS | حجز موعد</title></head><body>
<button id="bookingSubmit" disabled></button>
<script>
const ENDPOINT = "${endpoint}";
const APPROVED_PUBLIC_BOOKING_PROJECT_ID = "${allowlistProjectId}";
const approvedHost = location.hostname === "ram-clinics-ui.pages.dev";
const endpointIsTestOnly = ENDPOINT.includes("ram-care-security-test");
const endpointMatchesApprovedProject = Boolean(APPROVED_PUBLIC_BOOKING_PROJECT_ID);
if (!approvedHost || endpointIsTestOnly || !endpointMatchesApprovedProject) { return; }
async function checkBookingReadiness() {
 const readinessResponse = await fetch("/api/ram-clinics/health");
 const readinessBody = { bookingReady: true, readinessScope: "live", liveFirestoreVerified: true };
 if (!readinessResponse.ok || readinessBody.readinessScope !== "live" || readinessBody.liveFirestoreVerified !== true || readinessBody.bookingReady !== true) return;
}
async function submit() { await fetch(ENDPOINT); }
</script></body></html>`;
}

function accountDeletionPage() {
  return `<!doctype html><html><head><title>طلب حذف الحساب - RAM CLINICS</title></head><body>
<section id="arabic">لا تنفّذ حذف الحساب أو السجلات تلقائيًا</section>
<section id="english">This page does not automatically delete accounts or records.</section>
<a href="mailto:ramclinics8080@gmail.com?subject=Account%20Deletion">Request deletion</a>
</body></html>`;
}
function createFixtureFetch({ overrides = {}, statusByPath = {} } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const parsed = new URL(url);
    calls.push({ path: parsed.pathname, options });
    const html = overrides[parsed.pathname] ?? (
      parsed.pathname === "/booking.html" ? bookingPage()
        : parsed.pathname === "/account-deletion.html" ? accountDeletionPage()
          : authPage(parsed.pathname)
    );
    const status = statusByPath[parsed.pathname] ?? 200;
    return new Response(html, {
      status,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  };
  return { fetchImpl, calls };
}

test("release gate accepts six distinct served routes with matching project guards and account deletion guidance", async () => {
  const { fetchImpl, calls } = createFixtureFetch();
  const result = await verifyDeployedPages({ baseUrl: BASE_URL, expectedProjectId: PROJECT_ID, fetchImpl });

  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.checkedPages.length, 6);
  assert.equal(calls.length, 6);
  assert.ok(calls.some(call => call.path === "/account-deletion.html"));
  assert.ok(calls.every(call => call.options.cache === "no-store"));
  assert.deepEqual(result.errors, []);
});

test("release gate never approves the test-only Firebase project or fetches pages without an expected project", async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => { fetchCalls += 1; throw new Error("must not fetch"); };

  const testProjectResult = await verifyDeployedPages({
    baseUrl: BASE_URL,
    expectedProjectId: "ram-care-security-test",
    fetchImpl,
  });
  const missingProjectResult = await verifyDeployedPages({
    baseUrl: BASE_URL,
    expectedProjectId: "",
    fetchImpl,
  });

  assert.equal(testProjectResult.ok, false);
  assert.match(testProjectResult.errors.map(item => item.message).join("\n"), /test-only Firebase project/);
  assert.equal(missingProjectResult.ok, false);
  assert.match(missingProjectResult.errors.map(item => item.message).join("\n"), /--expected-project-id/);
  assert.equal(fetchCalls, 0);
});

test("release gate rejects stale same-HTML fallback pages", async () => {
  const stale = '<!doctype html><html><head><title>RAM CLINICS | إدارة العيادات</title></head><body>old test app</body></html>';
  const { fetchImpl } = createFixtureFetch({
    overrides: {
      "/": stale,
      "/manager-signup.html": stale,
      "/patient.html": stale,
      "/staff-request.html": stale,
      "/booking.html": stale,
      "/account-deletion.html": stale,
    },
  });
  const result = await verifyDeployedPages({ baseUrl: BASE_URL, expectedProjectId: PROJECT_ID, fetchImpl });

  assert.equal(result.ok, false);
  assert.ok(result.errors.some(item => item.route === "/manager-signup.html" && /Missing expected page/.test(item.message)));
  assert.ok(result.errors.some(item => item.route === "/booking.html" && /Missing expected booking marker/.test(item.message)));
  assert.ok(result.errors.some(item => item.route === "/account-deletion.html" && /Missing expected account deletion marker/.test(item.message)));
});

test("release gate rejects a client config that differs from the intended clinic project", async () => {
  const { fetchImpl } = createFixtureFetch({
    overrides: { "/patient.html": authPage("/patient.html", { configuredProjectId: "other-clinic-prod-2026" }) },
  });
  const result = await verifyDeployedPages({ baseUrl: BASE_URL, expectedProjectId: PROJECT_ID, fetchImpl });

  assert.equal(result.ok, false);
  assert.ok(result.errors.some(item => item.route === "/patient.html" && /client project does not match/.test(item.message)));
});

test("release gate rejects booking that lacks a fail-closed Worker readiness check", async () => {
  const unguarded = bookingPage().replace(
    'if (!readinessResponse.ok || readinessBody.readinessScope !== "live" || readinessBody.liveFirestoreVerified !== true || readinessBody.bookingReady !== true) return;',
    "",
  );
  const { fetchImpl } = createFixtureFetch({ overrides: { "/booking.html": unguarded } });
  const result = await verifyDeployedPages({ baseUrl: BASE_URL, expectedProjectId: PROJECT_ID, fetchImpl });

  assert.equal(result.ok, false);
  assert.ok(result.errors.some(item => item.route === "/booking.html"
    && /does not require live Firestore verification/.test(item.message)));
});

test("release gate rejects a public booking endpoint or allowlist that differs from the approved Worker configuration", async () => {
  for (const overrides of [
    { "/booking.html": bookingPage({ endpoint: "/api/unapproved-booking", allowlistProjectId: PROJECT_ID }) },
    { "/booking.html": bookingPage({ endpoint: "/api/ram-clinics/public-booking", allowlistProjectId: "another-clinic-prod" }) },
  ]) {
    const { fetchImpl } = createFixtureFetch({ overrides });
    const result = await verifyDeployedPages({ baseUrl: BASE_URL, expectedProjectId: PROJECT_ID, fetchImpl });

    assert.equal(result.ok, false);
    assert.ok(result.errors.some(item => item.route === "/booking.html" && /public booking endpoint/.test(item.message))
      || result.errors.some(item => item.route === "/booking.html" && /booking project allowlist/.test(item.message)));
  }
});

test("release gate rejects non-HTTPS and non-production host URLs before network requests", async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => { fetchCalls += 1; throw new Error("must not fetch"); };
  const httpResult = await verifyDeployedPages({
    baseUrl: "http://ram-clinics-ui.pages.dev/",
    expectedProjectId: PROJECT_ID,
    fetchImpl,
  });
  const previewResult = await verifyDeployedPages({
    baseUrl: "https://preview.ram-clinics-ui.pages.dev/",
    expectedProjectId: PROJECT_ID,
    fetchImpl,
  });

  assert.equal(httpResult.ok, false);
  assert.equal(previewResult.ok, false);
  assert.equal(fetchCalls, 0);
});

test("release gate rejects host/project guards moved after Firebase initialization or the booking request", async () => {
  const patientPage = authPage("/patient.html");
  const patientLateHostGuard = patientPage
    .replace('if (!allowedHost) { throw new Error("blocked"); }', "")
    .replace('const app = initializeApp(firebaseConfig, "ramClinicsPatientPortal");',
      'const app = initializeApp(firebaseConfig, "ramClinicsPatientPortal");\nif (!allowedHost) { throw new Error("blocked"); }');

  const staffPage = authPage("/staff-request.html");
  const staffLateProjectGuard = staffPage
    .replace('else if (firebaseConfig.projectId === "ram-care-security-test") { throw new Error("test-only project"); }', "")
    .replace('const app = initializeApp(firebaseConfig, "ramClinicsStaffRequestPortal");',
      'const app = initializeApp(firebaseConfig, "ramClinicsStaffRequestPortal");\nelse if (firebaseConfig.projectId === "ram-care-security-test") { throw new Error("test-only project"); }');

  const goodBooking = bookingPage();
  const bookingGuard = "if (!approvedHost || endpointIsTestOnly || !endpointMatchesApprovedProject) { return; }";
  const lateBookingGuard = goodBooking
    .replace(bookingGuard, "")
    .replace("async function submit() { await fetch(ENDPOINT); }",
      "async function submit() { await fetch(ENDPOINT); }\n" + bookingGuard);

  const { fetchImpl } = createFixtureFetch({
    overrides: {
      "/patient.html": patientLateHostGuard,
      "/staff-request.html": staffLateProjectGuard,
      "/booking.html": lateBookingGuard,
    },
  });
  const result = await verifyDeployedPages({ baseUrl: BASE_URL, expectedProjectId: PROJECT_ID, fetchImpl });

  assert.equal(result.ok, false);
  assert.ok(result.errors.some(item => item.route === "/patient.html" && /host guard.*after Firebase initialization/.test(item.message)));
  assert.ok(result.errors.some(item => item.route === "/staff-request.html" && /test-only project guard.*after Firebase initialization/.test(item.message)));
  assert.ok(result.errors.some(item => item.route === "/booking.html" && /guard.*after the endpoint request/.test(item.message)));
});

test("release verifier recognizes page markers and guard order in all reviewed HTML sources", async () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const sourceByRoute = {
    "/": "public/index.html",
    "/manager-signup.html": "public/manager-signup.html",
    "/patient.html": "public/patient.html",
    "/staff-request.html": "public/staff-request.html",
    "/booking.html": "public/booking.html",
    "/account-deletion.html": "public/account-deletion.html",
  };
  const overrides = Object.fromEntries(
    Object.entries(sourceByRoute).map(([route, path]) => [
      route,
      readFileSync(resolve(root, path), "utf8"),
    ]),
  );
  const { fetchImpl } = createFixtureFetch({ overrides });
  const result = await verifyDeployedPages({
    baseUrl: BASE_URL,
    expectedProjectId: PROJECT_ID,
    fetchImpl,
  });

  // Project-ID/allowlist errors are expected here because this test deliberately
  // does not approve a production Firebase project. Structural route and guard
  // errors are not expected when validating the checked-in source itself.
  const structuralErrors = result.errors.filter(item =>
    /Missing expected (?:page|booking) marker|guard.*(?:missing|after|order)|Firebase initialization is not visibly preceded/i
      .test(item.message));
  assert.deepEqual(structuralErrors, []);
});
