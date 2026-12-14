import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

async function page(name) {
  return readFile(new URL(`../public/${name}`, import.meta.url), "utf8");
}

test("the published Pages root links to distinct portal pages in the public output directory", async () => {
  const app = await page("index.html");

  assert.match(app, /<title>RAM CLINICS \| إدارة العيادات<\/title>/);
  for (const route of ["booking.html", "patient.html", "staff-request.html", "manager-signup.html", "privacy.html"]) {
    assert.ok(app.includes(`href="./${route}"`), `main page should link to ./${route}`);
    assert.ok((await page(route)).length > 100, `public/${route} should exist and not be empty`);
  }
});

test("the public booking page is a separate no-password form and stays fail-closed until D1 and Turnstile are ready", async () => {
  const html = await page("booking.html");

  assert.match(html, /id="publicBookingForm"/);
  assert.match(html, /id="bookingSubmit" type="submit" disabled/,
    "public booking must default to disabled before runtime configuration and Turnstile verification");
  assert.match(html, /button:disabled\\s*\\{[^}]*cursor:not-allowed[^}]*background:#475569/,
    "blocked booking must look visibly disabled, not like an active primary action");
  assert.doesNotMatch(html, /id="ramLoginGate"/);
  assert.doesNotMatch(html, /submitPublicBooking|APPROVED_PUBLIC_BOOKING_PROJECT_ID/);
  assert.match(html, /const CONFIG_ENDPOINT = new URL\\("\\/api\\/booking-config", location\\.origin\\)\\.toString\\(\\);/);
  assert.match(html, /const ENDPOINT = new URL\\("\\/api\\/bookings", location\\.origin\\)\\.toString\\(\\);/);
  assert.match(html, /form\\.addEventListener\\("submit", function \\(event\\) \\{\\s*event\\.preventDefault\\(\\);\\s*\\}, true\\)/,
    "form navigation must be blocked before asynchronous configuration checks");
  assert.match(html, /if \\(!config \\|\\| config\\.enabled !== true \\|\\| !config\\.siteKey\\)/);
  assert.match(html, /window\\.turnstile\\.getResponse\\(widgetId\\)/);
  assert.match(html, /"x-turnstile-token": challengeToken/);
  assert.match(html, /credentials: "omit"/);

  const configGuardIndex = html.indexOf("if (!config || config.enabled !== true || !config.siteKey)");
  const bookingRequestIndex = html.indexOf("const response = await fetch(ENDPOINT");
  assert.ok(configGuardIndex >= 0 && bookingRequestIndex > configGuardIndex,
    "runtime configuration guard must precede any booking API submission");

  const turnstileCallbackIndex = html.indexOf("callback: function () {");
  const enableButtonIndex = html.indexOf("setButtonEnabled(true);", turnstileCallbackIndex);
  assert.ok(turnstileCallbackIndex >= 0 && enableButtonIndex > turnstileCallbackIndex,
    "only a successful Turnstile callback may enable submission");
});

test("patient portal requires a verified linked patient profile before showing records", async () => {
  const html = await page("patient.html");

  assert.match(html, /id="loginForm"/);
  assert.match(html, /id="registerForm"/);
  assert.doesNotMatch(html, /id="ramLoginGate"/);
  assert.match(html, /profile\?\.role !== "patient"/);
  assert.match(html, /profile\?\.active !== true/);
  assert.match(html, /typeof patientId !== "string"/);
});

test("staff account signup is allowlisted to the approved Firebase project", async () => {
  const html = await page("staff-request.html");

  assert.match(html, /id="staffRegisterForm"/);
  assert.match(html, /id="staffRegisterButton" type="submit" disabled/);
  assert.match(html, /const approvedFirebaseProjectId = "ram-clinics-f55dd"/);
  assert.match(html, /if \(!allowedHost\)/);
  assert.match(html, /الحساب لا يملك أي دور بعد/);
});

test("owner signup cannot grant manager access by itself", async () => {
  const html = await page("manager-signup.html");

  assert.match(html, /id="ownerSignupForm"/);
  assert.match(html, /id="ownerSignupSubmit" type="submit" disabled/);
  assert.match(html, /const approvedFirebaseProjectId = "ram-clinics-f55dd"/);
  assert.match(html, /لم تُمنح صلاحية المدير/);
  assert.doesNotMatch(html, /grantManagerRole/);
});

test("main dashboard login only initializes the explicitly approved Firebase project", async () => {
  const html = await page("index.html");

  assert.match(html, /const approvedProductionFirebaseProjectId = "ram-clinics-f55dd"/);
  assert.match(html, /firebaseConfig\.projectId !== approvedProductionFirebaseProjectId/);
  assert.match(html, /Blocked app initialization: Firebase project is not explicitly approved/);
  assert.match(html, /id="ramLoginSubmit" type="submit" disabled/,
    "the login button must default to disabled in static HTML, before any scripts load");

  const projectGuardIndex = html.indexOf("firebaseConfig.projectId !== approvedProductionFirebaseProjectId");
  const enableLoginIndex = html.indexOf("loginSubmit.disabled = false;");
  const loginHandlerIndex = html.indexOf('loginForm.addEventListener("submit", async e => {');
  assert.ok(projectGuardIndex >= 0 && enableLoginIndex > projectGuardIndex && enableLoginIndex < loginHandlerIndex,
    "login should only be enabled after the project guard and immediately before the configured submit handler");
});

test("the staff dashboard is inert and hidden from assistive technology until authorization succeeds", async () => {
  const html = await page("index.html");

  assert.match(html, /id="ramAppShell" class="container" inert aria-hidden="true"/);
  assert.match(html, /id="drawerBackdrop" class="drawer-backdrop" inert aria-hidden="true"/);
  assert.match(html, /id="sideDrawer" class="side-drawer" aria-label="قائمة الأقسام" inert aria-hidden="true"/);
  assert.match(html, /function setDashboardLocked\(locked\)/);
  assert.match(html, /node\.inert = Boolean\(locked\)/);
  assert.equal((html.match(/setDashboardLocked\(false\);/g) || []).length, 2,
    "both validated admin and validated staff paths should unlock the dashboard");
  assert.equal((html.match(/setDashboardLocked\(true\);/g) || []).length, 5,
    "initial load and all four signed-out/revocation paths should lock the dashboard");
});

test("the static preview build marker identifies this build as non-production", async () => {
  const marker = JSON.parse(await page("review-build.json"));

  assert.equal(marker.app, "RAM CLINICS");
  assert.equal(marker.purpose, "preview-build-verification-only");
  assert.equal(marker.buildId, "ram-clinics-preview-dashboard-lock-2026-12-14-v1");
  assert.equal(marker.productionReady, false);
  assert.equal(marker.clinicDataAccess, "disabled");
});

test("the PWA refreshes cached HTML after the fail-closed booking change", async () => {
  const worker = await page("sw.js");

  assert.match(worker, /const CACHE_NAME = "ram-care-cache-v19"/);
  assert.match(worker, /"\.\/icon\.svg\?v=ram-gold-r-20261214"/);
  assert.match(worker, /"\.\/icon-192\.png\?v=ram-gold-r-20261214"/);
  assert.doesNotMatch(worker, /"\.\/icon-512\.png"/);
  assert.match(worker, /"\.\/index\.html"/);
  assert.match(worker, /"\.\/booking\.html"/);
  assert.match(worker, /key !== CACHE_NAME/);
  assert.match(worker, /caches\.delete\(key\)/);
});
