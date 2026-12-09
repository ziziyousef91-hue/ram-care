import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseURL = process.env.RAM_CLINICS_PREVIEW_URL || "http://127.0.0.1:8787";

test("local Cloudflare static preview is UI-only and cannot reach clinic Firebase", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const firebaseDataRequests = [];
    const productionConfigRequests = [];

    page.on("request", request => {
      const url = request.url();
      let host = "";
      try { host = new URL(url).hostname; } catch {}
      if (
        host === "firestore.googleapis.com" ||
        host === "identitytoolkit.googleapis.com" ||
        host === "securetoken.googleapis.com" ||
        host === "firebasestorage.googleapis.com" ||
        host.endsWith(".firebaseio.com")
      ) firebaseDataRequests.push(url);
      if (url.includes("ram-care-clinic-7496f")) productionConfigRequests.push(url);
    });

    await page.goto(baseURL, { waitUntil: "networkidle", timeout: 45000 });
    await page.locator("#previewShowUiBtn").waitFor({ state: "visible", timeout: 30000 });
    assert.match(await page.title(), /RAM Clinics/);
    assert.equal(await page.locator("#ramLoginGate").isVisible(), true);

    // Use obviously fake values. The preview guard must block sign-in before Firebase is called.
    await page.locator("#ramLoginEmail").fill("preview-test@example.invalid");
    await page.locator("#ramLoginPassword").fill("not-a-real-password");
    await page.locator("#ramLoginSubmit").click();
    const loginMessage = await page.locator("#ramLoginMessage").innerText();
    assert.match(loginMessage, /لا يتم الاتصال بقاعدة بيانات العيادة/, "the preview guard must give the blocked-login message");

    assert.deepEqual(firebaseDataRequests, [], "the login guard must prevent Firebase auth/data requests");
    assert.deepEqual(productionConfigRequests, [], "the preview must never request the production Firebase project");

    await page.locator("#previewShowUiBtn").click();
    await page.locator("#ramLoginGate").waitFor({ state: "hidden" });
    assert.match(await page.locator("#syncStatus").innerText(), /معاينة شكلية فقط/);

    const enabledFormControls = await page.locator("input, select, textarea").evaluateAll(nodes =>
      nodes.filter(node => !node.disabled).map(node => node.id || node.name || node.tagName)
    );
    assert.deepEqual(enabledFormControls, [], "all data-entry fields must be disabled in UI-only preview");

    const unsafeEnabledButtons = await page.locator("button:not(:disabled)").evaluateAll(nodes => {
      const allowedIds = new Set(["openDrawerBtn", "closeDrawerBtn", "themeBtn"]);
      return nodes
        .filter(node => !allowedIds.has(node.id) && !node.classList.contains("drawer-item"))
        .map(node => node.id || node.textContent.trim());
    });
    assert.deepEqual(unsafeEnabledButtons, [], "save, delete, login, and other action buttons must be disabled");

    const originalTheme = await page.locator("html").getAttribute("data-theme");
    await page.locator("#themeBtn").click();
    const nextTheme = await page.locator("html").getAttribute("data-theme");
    assert.notEqual(nextTheme, originalTheme, "the preview should still allow harmless theme switching");

    const expectedSections = [
      { id: "tabPatients", label: "1. المرضى والكشوفات" },
      { id: "tabBookings", label: "2. الحجز أونلاين والمواعيد" },
      { id: "tabSessions", label: "3. الجلسات" },
      { id: "tabSubscriptions", label: "4. الاشتراكات" },
      { id: "tabInventory", label: "5. الصيدلية والأجهزة والتسعير" },
      { id: "tabReports", label: "6. التقارير والإحصائيات" },
    ];

    for (const section of expectedSections) {
      await page.locator("#openDrawerBtn").click();
      await page.locator(`.drawer-item[data-tab="${section.id}"]`).click();

      assert.match(
        await page.locator("#currentSectionLabel").innerText(),
        new RegExp(section.label.replace(/[.*+?^${}()|[\]\\]/g, "\\    assert.notEqual(nextTheme, originalTheme, "the preview should still allow harmless theme switching");

    assert.deepEqual(firebaseDataRequests, [], "preview UI interaction must not access Firebase data");
")),
        "navigation must update the selected section label: " + section.label
      );
      assert.equal(await page.locator(`#${section.id}`).isVisible(), true, "section must be visible: " + section.id);
      assert.equal(await page.locator(`#${section.id} h2`).first().isVisible(), true, "section heading must be visible: " + section.id);

      const enabledControlsInSection = await page.locator(`#${section.id} input, #${section.id} select, #${section.id} textarea`).evaluateAll(nodes =>
        nodes.filter(node => !node.disabled).map(node => node.id || node.name || node.tagName)
      );
      assert.deepEqual(enabledControlsInSection, [], "section inputs must remain disabled: " + section.id);

      const unsafeEnabledButtons = await page.locator("button:not(:disabled)").evaluateAll(nodes => {
        const allowedIds = new Set(["openDrawerBtn", "closeDrawerBtn", "themeBtn"]);
        return nodes
          .filter(node => !allowedIds.has(node.id) && !node.classList.contains("drawer-item"))
          .map(node => node.id || node.textContent.trim());
      });
      assert.deepEqual(unsafeEnabledButtons, [], "save/delete/data-action buttons must remain disabled in section: " + section.id);

      assert.match(
        await page.locator("#syncStatus").innerText(),
        /معاينة شكلية فقط — لا اتصال ببيانات العيادة/,
        "preview status must remain visible in section: " + section.id
      );
    }

    assert.deepEqual(firebaseDataRequests, [], "preview navigation must not access Firebase data");
    assert.deepEqual(productionConfigRequests, [], "preview UI interaction must not contact production");
    await context.close();
  } finally {
    await browser.close();
  }
});
