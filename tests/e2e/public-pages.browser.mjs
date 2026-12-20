import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const publicRoot = resolve(fileURLToPath(new URL("../../public", import.meta.url)));
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function buildLocalBookingFixture() {
  let html = readFileSync(resolve(publicRoot, "booking.html"), "utf8");
  const endpointPattern = /const ENDPOINT = "[^"]+";/;
  if (!endpointPattern.test(html)) {
    throw new Error("Booking test fixture injection point was not found: the reviewed booking endpoint");
  }
  html = html.replace(
    endpointPattern,
    'const ENDPOINT = "https://us-central1-demo-booking-e2e.cloudfunctions.net/submitPublicBooking";',
  );

  const replacements = [
    [
      'const APPROVED_PUBLIC_BOOKING_PROJECT_ID = "ram-clinics-f55dd";',
      'const APPROVED_PUBLIC_BOOKING_PROJECT_ID = "demo-booking-e2e";',
    ],
    [
      'const approvedHost = location.hostname === "ram-clinics-ui.pages.dev";',
      'const approvedHost = location.hostname === "ram-clinics-ui.pages.dev" || location.hostname === "127.0.0.1";',
    ],
  ];
  for (const [before, after] of replacements) {
    if (!html.includes(before)) throw new Error("Booking test fixture injection point was not found: " + before);
    html = html.replace(before, after);
  }
  return html;
}

function startPublicServer(localBookingFixture) {
  const server = createServer((request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url || "/", "http://127.0.0.1").pathname);
    } catch {
      response.writeHead(400).end("Bad request");
      return;
    }
    if (pathname === "/") pathname = "/index.html";
    const filePath = resolve(publicRoot, "." + pathname);
    if (filePath !== publicRoot && !filePath.startsWith(publicRoot + sep)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    if (!existsSync(filePath)) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }
    response.writeHead(200, {
      "content-type": mimeTypes[extname(filePath)] || "application/octet-stream",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(pathname === "/booking.html" ? localBookingFixture : readFileSync(filePath));
  });
  return server;
}

async function run() {
  const server = startPublicServer(buildLocalBookingFixture());
  let browser;
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address === "object" && address.port);

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ serviceWorkers: "block" });
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));

    await page.goto("http://127.0.0.1:" + address.port + "/", { waitUntil: "domcontentloaded" });
    await page.locator("#ramLoginMessage").waitFor({ state: "visible", timeout: 15000 });
    await page.waitForFunction(
      () => document.querySelector("#ramLoginMessage")?.textContent?.includes("نسخة معاينة غير متصلة ببيانات العيادة الحقيقية"),
      undefined,
      { timeout: 15000 }
    );

    assert.match(await page.title(), /^RAM CLINICS\s*\|/i, "Pages entrypoint should identify RAM CLINICS");
    const mainHtml = readFileSync(resolve(publicRoot, "index.html"), "utf8");
    assert.match(mainHtml, /ram_clinics_language_user_"\s*\+\s*nextUid/,
      "the main app should persist language separately for each authenticated user");
    assert.match(mainHtml, /setLanguageUser\(user\?\.uid\s*\|\|\s*null\)/,
      "the main app should switch language context when the authenticated user changes");
    assert.match(mainHtml, /ramLanguageSelectApp/,
      "the main app should expose the language selector inside the authenticated dashboard");
    assert.match(mainHtml, /document\.documentElement\.dir\s*=\s*ramCurrentLanguage\s*===\s*"ar"\s*\?\s*"rtl"\s*:\s*"ltr"/,
      "the main app should switch document direction with the selected language");
    assert.equal(await page.locator("#ramLoginSubmit").isDisabled(), true,
      "an unapproved Pages preview host must not allow production sign-in");
    assert.equal(await page.locator("#ramAppShell").evaluate(el => el.hasAttribute("inert")), true,
      "the clinic dashboard must be inert before authentication");
    assert.equal(await page.locator("#ramAppShell").getAttribute("aria-hidden"), "true",
      "the clinic dashboard must be hidden from assistive technology before authentication");
    assert.equal(await page.locator("#drawerBackdrop").evaluate(el => el.hasAttribute("inert")), true,
      "the drawer backdrop must remain inert before authentication");
    assert.equal(await page.locator("#sideDrawer").evaluate(el => el.hasAttribute("inert")), true,
      "the navigation drawer must remain inert before authentication");
    assert.match(await page.locator("#ramLoginMessage").innerText(),
      /لا تستخدمي بيانات دخول حقيقية هنا/,
      "preview should explicitly warn against entering real credentials");

    assert.equal(await page.locator(".hamburger-btn").count() > 0, true,
      "Pages entrypoint should include the main navigation control");
    assert.equal(await page.locator("#tabSettings").count(), 1,
      "settings navigation must exist in the reviewed Pages entrypoint");
    assert.match(await page.locator("#tabSettings").textContent(), /إعدادات|الإعدادات|اعدادات|Settings/i,
      "settings navigation should have a recognizable label");

    assert.equal(await page.locator('a[href="./booking.html"]').count(), 1,
      "the staff login screen should link to the separate public booking page");
    assert.equal(await page.locator('a[href="./patient.html"]').count(), 1,
      "the staff login screen should link to the patient account portal");
    assert.equal(await page.locator('a[href="./staff-request.html"]').count(), 1,
      "the login screen should link to staff account request, not self-assign roles");

    assert.equal(await page.locator('a[href="./manager-signup.html"]').count(), 1,
      "the login screen should link to the buyer-owned manager account signup page");
    assert.equal(await page.locator('a[href="./account-deletion.html"]').count(), 1,
      "the main page should expose account deletion guidance without hiding it in the privacy policy");

    const deletionPage = await browser.newPage({ serviceWorkers: "block" });
    await deletionPage.goto("http://127.0.0.1:" + address.port + "/account-deletion.html", { waitUntil: "domcontentloaded" });
    assert.match(await deletionPage.title(), /طلب حذف الحساب.*RAM CLINICS/i,
      "account deletion should have a dedicated public web page");
    assert.equal(await deletionPage.locator("#arabic").isVisible(), true,
      "account deletion page should default to Arabic");
    assert.equal(await deletionPage.locator("#english").isVisible(), false);
    assert.equal(await deletionPage.locator("#deleteRequestAr").getAttribute("href")
      .then(href => href.startsWith("mailto:ramclinics8080@gmail.com?subject=")), true,
      "account deletion request must point to the official clinic contact");
    await deletionPage.locator("#enButton").click();
    assert.equal(await deletionPage.locator("#english").isVisible(), true,
      "account deletion page should provide an English version");
    assert.match(await deletionPage.locator("#english").innerText(), /does not automatically delete accounts or records/i);
    assert.match(await deletionPage.locator("#english").innerText(), /Do not include your password or medical details/i);
    await deletionPage.close();

    const ownerSignupPage = await browser.newPage({ serviceWorkers: "block" });
    await ownerSignupPage.goto("http://127.0.0.1:" + address.port + "/manager-signup.html", { waitUntil: "domcontentloaded" });
    assert.match(await ownerSignupPage.title(), /RAM CLINICS/,
      "owner signup should have its own RAM CLINICS title");
    await ownerSignupPage.waitForFunction(
      () => document.querySelector("#ownerSignupNotice")?.textContent?.includes("نسخة معاينة غير متصلة بنظام الحسابات"),
      undefined,
      { timeout: 15000 }
    );
    assert.equal(await ownerSignupPage.locator("#ownerSignupSubmit").isDisabled(), true,
      "unapproved preview hosts must not create manager accounts");
    assert.match(await ownerSignupPage.locator("#ownerSignupNotice").innerText(),
      /نسخة معاينة غير متصلة بنظام الحسابات/,
      "owner signup should clearly block account creation on preview hosts");

    await ownerSignupPage.locator("#showExistingAccountButton").click();
    assert.equal(await ownerSignupPage.locator("#ownerSignupForm").isVisible(), false,
      "existing owners should be able to switch away from account creation");
    assert.equal(await ownerSignupPage.locator("#ownerExistingForm").isVisible(), true,
      "existing owners should have a separate verification-resend form");
    assert.equal(await ownerSignupPage.locator("#ownerExistingSubmit").isDisabled(), true,
      "preview hosts must not sign into Firebase to resend verification");
    await ownerSignupPage.locator("#backToOwnerSignupButton").click();
    assert.equal(await ownerSignupPage.locator("#ownerSignupForm").isVisible(), true,
      "owners should be able to return to the signup form");
    assert.equal(await ownerSignupPage.locator('a[href="./account-deletion.html"]').count(), 1,
      "owner account creation should also expose account deletion guidance");


    const unavailableBookingPage = await browser.newPage({ serviceWorkers: "block" });
    let unavailableSubmissionAttempted = false;
    await unavailableBookingPage.route("**/api/ram-clinics/health", route => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ service: "RAM CLINICS", ready: false, bookingReady: false }),
    }));
    await unavailableBookingPage.route("**/submitPublicBooking", async route => {
      unavailableSubmissionAttempted = true;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ success: false, message: "الخدمة غير متاحة" }),
      });
    });
    await unavailableBookingPage.goto("http://127.0.0.1:" + address.port + "/booking.html", { waitUntil: "domcontentloaded" });
    await unavailableBookingPage.locator("#bookingResult").getByText("خدمة الحجز غير متاحة مؤقتًا", { exact: false }).waitFor({ state: "visible" });
    assert.equal(await unavailableBookingPage.locator("#bookingSubmit").isDisabled(), true,
      "booking must remain disabled when the Worker readiness endpoint reports bookingReady=false");
    await unavailableBookingPage.locator("#publicBookingForm").evaluate(form => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    assert.equal(unavailableSubmissionAttempted, false,
      "an unavailable booking service must not send the user-entered payload");
    await unavailableBookingPage.close();

    const configurationOnlyBookingPage = await browser.newPage({ serviceWorkers: "block" });
    let configurationOnlySubmissionAttempted = false;
    await configurationOnlyBookingPage.route("**/api/ram-clinics/health", route => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        service: "RAM CLINICS",
        ready: true,
        bookingReady: true,
        readinessScope: "configuration-only",
        liveFirestoreVerified: false,
      }),
    }));
    await configurationOnlyBookingPage.route("**/submitPublicBooking", async route => {
      configurationOnlySubmissionAttempted = true;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ success: false, message: "الخدمة غير متاحة" }),
      });
    });
    await configurationOnlyBookingPage.goto(
      "http://127.0.0.1:" + address.port + "/booking.html",
      { waitUntil: "domcontentloaded" },
    );
    await configurationOnlyBookingPage.locator("#bookingResult")
      .getByText("خدمة الحجز غير متاحة مؤقتًا", { exact: false })
      .waitFor({ state: "visible" });
    assert.equal(await configurationOnlyBookingPage.locator("#bookingSubmit").isDisabled(), true,
      "configuration-only health must not enable public booking, even when bookingReady is incorrectly true");
    await configurationOnlyBookingPage.locator("#publicBookingForm").evaluate(form => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    assert.equal(configurationOnlySubmissionAttempted, false,
      "configuration-only health must not send a booking request");
    await configurationOnlyBookingPage.close();

    const bookingPage = await browser.newPage({ serviceWorkers: "block" });
    await bookingPage.route("**/api/ram-clinics/health", route => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ service: "RAM CLINICS", ready: true, bookingReady: true, readinessScope: "live", liveFirestoreVerified: true }),
    }));
    let submittedPayload = null;
    await bookingPage.route("**/submitPublicBooking", async route => {
      const request = route.request();
      const headers = request.headers();
      const origin = headers.origin || "*";
      const corsHeaders = {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "content-type",
        "Content-Type": "application/json",
        "Vary": "Origin",
      };
      if (request.method() === "OPTIONS") {
        await route.fulfill({ status: 204, headers: corsHeaders, body: "" });
        return;
      }
      submittedPayload = JSON.parse(request.postData() || "{}");
      await route.fulfill({
        status: 201,
        headers: corsHeaders,
        body: JSON.stringify({
          success: true,
          message: "تم استلام طلبك. الحجز غير نهائي حتى يتواصل معك الاستقبال لتأكيد الموعد.",
        }),
      });
    });

    await bookingPage.goto("http://127.0.0.1:" + address.port + "/booking.html", { waitUntil: "domcontentloaded" });
    await bookingPage.waitForFunction(
      () => document.querySelector("#bookingSubmit")?.disabled === false,
      undefined,
      { timeout: 15000 }
    );

    // Language choice must update RTL/LTR immediately and survive a full page reload.
    await bookingPage.locator("#ramLanguageSelect").selectOption("en");
    await bookingPage.waitForFunction(
      () => document.documentElement.lang === "en" && document.documentElement.dir === "ltr",
      undefined,
      { timeout: 5000 }
    );
    assert.equal(await bookingPage.evaluate(() => localStorage.getItem("ram_clinics_language_guest_v1")), "en",
      "English selection should be persisted for the public booking page");
    await bookingPage.reload({ waitUntil: "domcontentloaded" });
    await bookingPage.waitForFunction(
      () => document.documentElement.lang === "en" && document.documentElement.dir === "ltr",
      undefined,
      { timeout: 5000 }
    );
    assert.equal(await bookingPage.locator("#ramLanguageSelect").inputValue(), "en",
      "the booking language picker should restore English after reload");
    await bookingPage.locator("#ramLanguageSelect").selectOption("ar");
    await bookingPage.waitForFunction(
      () => document.documentElement.lang === "ar" && document.documentElement.dir === "rtl",
      undefined,
      { timeout: 5000 }
    );
    assert.equal(await bookingPage.evaluate(() => localStorage.getItem("ram_clinics_language_guest_v1")), "ar",
      "Arabic selection should also be persisted");

    assert.match(await bookingPage.title(), /^RAM CLINICS\s*\|\s*حجز موعد$/i,
      "public booking page should have its own RAM CLINICS title");
    assert.equal(await bookingPage.locator("#ramLoginForm").count(), 0,
      "public patients should not need the staff login form");
    await bookingPage.locator("#bookingName").fill("مريم أحمد");
    await bookingPage.locator("#bookingPhone").fill("01012345678");
    await bookingPage.locator("#bookingBranch").selectOption("الفرع الرئيسي");
    await bookingPage.locator("#bookingVisitType").selectOption("كشف جديد");
    await bookingPage.locator("#bookingDate").fill(await bookingPage.locator("#bookingDate").getAttribute("min"));
    await bookingPage.locator("#bookingTime").selectOption("17:00");
    await bookingPage.locator("#bookingConsent").check();
    await bookingPage.locator("#bookingSubmit").click();
    await bookingPage.locator("#bookingResult").getByText("تم استلام طلبك", { exact: false }).waitFor({ state: "visible" });
    assert.equal(submittedPayload.name, "مريم أحمد");
    assert.equal(submittedPayload.phone, "01012345678");
    assert.equal(submittedPayload.consent, true);
    assert.equal(submittedPayload.diagnosis, undefined,
      "the public booking form must not submit diagnosis or clinical information");

    assert.equal(await bookingPage.locator('a[href="./patient.html"]').count(), 1,
      "patients should be able to navigate from public booking to the patient portal");

    const patientPage = await browser.newPage({ serviceWorkers: "block" });
    await patientPage.goto("http://127.0.0.1:" + address.port + "/patient.html", { waitUntil: "domcontentloaded" });
    assert.match(await patientPage.title(), /بوابة المريض.*RAM CLINICS/i,
      "patient portal should have its own page title");
    assert.equal(await patientPage.locator("#portal").isVisible(), false,
      "patient data must remain hidden until authenticated and linked");
    assert.equal(await patientPage.locator("#loginButton").isDisabled(), true,
      "local previews must not authenticate against the clinic Firebase project");
    assert.equal(await patientPage.locator("#registerButton").isDisabled(), true,
      "local previews must not create accounts in the clinic Firebase project");
    assert.match(await patientPage.locator("#authNotice").innerText(), /نسخة معاينة غير متصلة ببيانات العيادة/,
      "patient portal should block Firebase auth on preview hosts");
    assert.equal(await patientPage.locator('a[href="./booking.html"]').count(), 2,
      "the patient portal should offer booking both before login and from the linked patient dashboard");
    assert.equal(await patientPage.locator('a[href="./index.html"]').count(), 1,
      "the patient portal should link back to staff/clinic login");
    assert.equal(await patientPage.locator('a[href="./account-deletion.html"]').count(), 1,
      "the patient portal should provide a direct account deletion request link");

    const staffRequestPage = await browser.newPage({ serviceWorkers: "block" });
    await staffRequestPage.goto("http://127.0.0.1:" + address.port + "/staff-request.html", { waitUntil: "domcontentloaded" });
    assert.match(await staffRequestPage.title(), /طلب حساب موظف.*RAM CLINICS/i,
      "staff account request page should identify its purpose");
    assert.equal(await staffRequestPage.locator("#staffRegisterButton").isDisabled(), true,
      "unapproved preview hosts must not create staff authentication accounts");
    assert.match(await staffRequestPage.locator("#staffRequestNotice").innerText(), /نسخة معاينة غير متصلة بنظام الحسابات/,
      "staff registration should be blocked on local/preview hosts");
    assert.equal(await staffRequestPage.locator('a[href="./account-deletion.html"]').count(), 1,
      "staff account creation should also expose account deletion guidance");

    assert.ok(pageErrors.every(message => message.includes("Blocked Firebase production initialization on unapproved hostname: 127.0.0.1")),
      "the only staff-app browser module error should be the expected production-Firebase host guard");
    console.log("Public Pages browser smoke passed: staff login remains gated, public booking works without sign-in, patient portal is isolated, and preview hosts cannot touch Firebase.");
  } finally {
    try { await browser?.close(); } catch {}
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
