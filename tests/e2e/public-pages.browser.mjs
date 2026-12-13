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

function startPublicServer() {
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
    response.end(readFileSync(filePath));
  });
  return server;
}

async function run() {
  const server = startPublicServer();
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
    assert.equal(await page.locator("#ramLoginSubmit").isDisabled(), true,
      "an unapproved Pages preview host must not allow production sign-in");
    assert.match(await page.locator("#ramLoginMessage").innerText(),
      /لا تستخدمي بيانات دخول حقيقية هنا/,
      "preview should explicitly warn against entering real credentials");

    assert.equal(await page.locator(".hamburger-btn").count() > 0, true,
      "Pages entrypoint should include the main navigation control");
    assert.equal(await page.locator("#tabSettings").count(), 1,
      "settings navigation must exist in the reviewed Pages entrypoint");
    assert.match(await page.locator("#tabSettings").textContent(), /إعدادات|الإعدادات|اعدادات|Settings/i,
      "settings navigation should have a recognizable label");

    assert.equal(await page.locator('a[href="./patient.html"]').count(), 1,
      "the staff login screen should expose a separate patient portal entry");
    assert.equal(await page.locator('a[href="./booking.html"]').count(), 1,
      "the staff login screen should link to the separate public booking page");

    const patientPortalResponse = await page.request.get("http://127.0.0.1:" + address.port + "/patient.html");
    assert.equal(patientPortalResponse.status(), 200, "the patient portal should be served from the Pages public directory");
    const patientPortalHtml = await patientPortalResponse.text();
    assert.match(patientPortalHtml, /sendEmailVerification/, "new patient accounts must verify their email");
    assert.match(patientPortalHtml, /ensurePatientProfile/, "the portal must request a server-controlled patient profile");
    assert.match(patientPortalHtml, /ram_care_patient_contacts/, "the portal should request its linked patient record by ID");
    assert.match(patientPortalHtml, /deletePatientAccount/, "the patient portal should provide account deletion");
    assert.match(patientPortalHtml, /ram_care_users/, "the portal should validate the account role before showing records");

    const accountAccessResponse = await page.request.get("http://127.0.0.1:" + address.port + "/account-access.html");
    assert.equal(accountAccessResponse.status(), 200, "the manager-only account page should be served");
    const accountAccessHtml = await accountAccessResponse.text();
    assert.match(accountAccessHtml, /getIdTokenResult\(user, true\)/, "account administration should verify a fresh manager claim");
    assert.match(accountAccessHtml, /auditAndApproveSessionDoctors/, "session-doctor activation must be gated by the server audit");
    assert.match(accountAccessHtml, /passwordResetLink/, "new staff accounts must receive a password reset link without password sharing");
    assert.match(accountAccessHtml, /createManagerCandidate/, "the manager must be able to prepare a separate owner account");
    assert.match(accountAccessHtml, /grantManagerRole/, "only a verified candidate should be promoted to manager");
    assert.match(accountAccessHtml, /revokeManagerRole/, "a new manager can revoke the previous manager after handoff");
    assert.match(accountAccessHtml, /المدير الجديد/, "the UI should explain manager handoff in Arabic");

    const privacyResponse = await page.request.get("http://127.0.0.1:" + address.port + "/privacy.html");
    assert.equal(privacyResponse.status(), 200, "the privacy policy must be available as a web page");
    assert.match(await privacyResponse.text(), /تاريخ المراجعة/, "the privacy policy should show a review date");

    const bookingPage = await browser.newPage({ serviceWorkers: "block" });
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

    assert.ok(pageErrors.every(message => message.includes("Blocked Firebase production initialization on unapproved hostname: 127.0.0.1")),
      "the only staff-app browser module error should be the expected production-Firebase host guard");
    console.log("Public Pages browser smoke passed: staff login remains gated, patient booking opens without login, and a synthetic request submits only contact/scheduling fields.");
  } finally {
    try { await browser?.close(); } catch {}
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
