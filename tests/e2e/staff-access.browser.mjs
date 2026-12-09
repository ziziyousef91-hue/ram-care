import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, setDoc, updateDoc } from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-security-roles-test";
const AUTH_EMULATOR = "http://127.0.0.1:9099";
const PRIVATE_DIAGNOSIS = "E2E_PRIVATE_DIAGNOSIS_MUST_NOT_APPEAR";
const PATIENT_ID = "e2e-patient-1";
const email = "reception-smoke@example.test";
const password = "E2e-Test-Password-123!";

function buildEmulatorHtml() {
  let html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  const replacements = [
    ['apiKey: "AIzaSyDRxpc9fLbB0NfZ7xrOpyjCdcHbFSbWIrU"', 'apiKey: "demo-key"'],
    ['authDomain: "ram-care-clinic-7496f.firebaseapp.com"', 'authDomain: "' + PROJECT_ID + '.firebaseapp.com"'],
    ['projectId: "ram-care-clinic-7496f"', 'projectId: "' + PROJECT_ID + '"'],
    [
      "getFirestore, collection, doc, getDoc, setDoc, deleteDoc, onSnapshot",
      "getFirestore, collection, doc, getDoc, setDoc, deleteDoc, onSnapshot, connectFirestoreEmulator"
    ],
    [
      "getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut,",
      "getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, connectAuthEmulator,"
    ],
    [
      "const db = getFirestore(app);",
      'const db = getFirestore(app);\n    connectFirestoreEmulator(db, "127.0.0.1", 8080);'
    ],
    [
      "const auth = getAuth(app);",
      'const auth = getAuth(app);\n    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });'
    ],
  ];
  for (const [before, after] of replacements) {
    if (!html.includes(before)) throw new Error("Test-only emulator injection point was not found: " + before);
    html = html.replace(before, after);
  }
  return html;
}

function startTestServer(html) {
  const assets = {
    "/": { type: "text/html; charset=utf-8", body: html },
    "/index.html": { type: "text/html; charset=utf-8", body: html },
    "/offline-queue-security.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../offline-queue-security.js", import.meta.url), "utf8"),
    },
    "/manifest.json": {
      type: "application/manifest+json; charset=utf-8",
      body: readFileSync(new URL("../../manifest.json", import.meta.url), "utf8"),
    },
  };
  const server = createServer((request, response) => {
    const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
    const asset = assets[pathname];
    if (!asset) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    response.writeHead(200, {
      "content-type": asset.type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(asset.body);
  });
  return server;
}

async function createAuthUser() {
  const response = await fetch(
    AUTH_EMULATOR + "/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    }
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.localId) {
    throw new Error("Auth emulator test-user creation failed: " + JSON.stringify(data));
  }
  return data.localId;
}

async function run() {
  let testEnv;
  let browser;
  let server;
  try {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules: readFileSync(new URL("../../firestore.roles-proposed.rules", import.meta.url), "utf8"),
      },
    });
    await testEnv.clearFirestore();

    const uid = await createAuthUser();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const firestore = context.firestore();
      await setDoc(doc(firestore, "ram_care_users", uid), { role: "reception", active: true });
      await setDoc(doc(firestore, "ram_care_patient_contacts", PATIENT_ID), {
        name: "E2E Reception Patient",
        phone: "01000000000",
      });
      await setDoc(doc(firestore, "ram_care_bookings", "e2e-booking-1"), {
        name: "E2E Reception Patient",
        phone: "01000000000",
        branch: "test",
        visitType: "exam",
        date: "2099-01-01",
        time: "10:00",
        status: "مؤكد",
        arrived: false,
      });
      await setDoc(doc(firestore, "ram_care_patient_medical", PATIENT_ID), {
        diagnosis: PRIVATE_DIAGNOSIS,
        history: "E2E_PRIVATE_HISTORY_MUST_NOT_APPEAR",
      });
      await setDoc(doc(firestore, "ram_care_patient_treatment", PATIENT_ID), {
        treatmentPlan: "E2E_PRIVATE_TREATMENT_PLAN",
        medicationPlan: "E2E_PRIVATE_MEDICATION_PLAN",
      });
      // The synthetic fixture is clean and reviewed for this isolated E2E run.
      // Production must not set this marker until a real migration audit is approved.
      await setDoc(doc(firestore, "ram_care_security_config", "staffCollectionsV1"), {
        contactsReady: true,
        bookingsReady: true,
        medicalReady: true,
        treatmentReady: true,
      });
    });

    server = startTestServer(buildEmulatorHtml());
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address === "object" && address.port);

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    const pageErrors = [];
    const browserConsole = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") browserConsole.push(message.text());
    });

    await page.goto("http://127.0.0.1:" + address.port + "/", { waitUntil: "networkidle" });
    await page.locator("#ramLoginEmail").fill(email);
    await page.locator("#ramLoginPassword").fill(password);
    await page.locator("#ramLoginSubmit").click();
    await page.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });

    try {
      await page.waitForFunction(
        () => document.querySelector("#patientsList")?.textContent?.includes("E2E Reception Patient"),
        undefined,
        { timeout: 20000 }
      );
    } catch (error) {
      const diagnostics = await page.evaluate(() => ({
        status: document.querySelector("#syncStatus")?.textContent || "",
        message: document.querySelector("#ramLoginMessage")?.textContent || "",
        patients: document.querySelector("#patientsList")?.innerText || "",
        body: document.body.innerText.slice(0, 1600),
      }));
      throw new Error("Reception patient fixture did not render. DOM=" + JSON.stringify(diagnostics)
        + " browserConsole=" + JSON.stringify(browserConsole)
        + " pageErrors=" + JSON.stringify(pageErrors)
        + " cause=" + error.message);
    }

    const diagnosisFieldDisplay = await page.locator("#patDiagnosis").evaluate(
      element => getComputedStyle(element.closest(".field")).display
    );
    assert.equal(diagnosisFieldDisplay, "none", "reception should not see the diagnosis editor");

    const visibleText = await page.locator("body").innerText();
    assert.ok(!visibleText.includes(PRIVATE_DIAGNOSIS), "reception UI must not render the synthetic diagnosis");
    assert.ok(visibleText.includes("E2E Reception Patient"), "synthetic contact should be visible to reception");

    await page.waitForFunction(
      staffUid => localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_contacts") !== null,
      uid,
      { timeout: 10000 }
    );

    await testEnv.withSecurityRulesDisabled(async (contextWithoutRules) => {
      await updateDoc(
        doc(contextWithoutRules.firestore(), "ram_care_users", uid),
        { active: false }
      );
    });

    await page.locator("#ramLoginGate").waitFor({ state: "visible", timeout: 15000 });
    await page.waitForFunction(
      () => document.querySelector("#ramLoginMessage")?.textContent?.includes("تم تعطيل الحساب"),
      undefined,
      { timeout: 10000 }
    );

    const afterRevocationText = await page.locator("body").innerText();
    assert.ok(!afterRevocationText.includes("E2E Reception Patient"), "revoked staff must lose the rendered patient record");
    const contactCache = await page.evaluate(
      staffUid => localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_contacts"),
      uid
    );
    assert.equal(contactCache, null, "revocation must remove the staff record cache");

    // Restore the synthetic user and verify that withdrawing the global
    // migration-readiness marker also clears the live staff session.
    await testEnv.withSecurityRulesDisabled(async (contextWithoutRules) => {
      await updateDoc(doc(contextWithoutRules.firestore(), "ram_care_users", uid), { active: true });
    });
    await page.locator("#ramLoginEmail").fill(email);
    await page.locator("#ramLoginPassword").fill(password);
    await page.locator("#ramLoginSubmit").click();
    await page.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });
    await page.waitForFunction(
      () => document.querySelector("#patientsList")?.textContent?.includes("E2E Reception Patient"),
      undefined,
      { timeout: 20000 }
    );
    await page.waitForFunction(
      staffUid => localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_contacts") !== null,
      uid,
      { timeout: 10000 }
    );

    await testEnv.withSecurityRulesDisabled(async (contextWithoutRules) => {
      await updateDoc(
        doc(contextWithoutRules.firestore(), "ram_care_security_config", "staffCollectionsV1"),
        { contactsReady: false }
      );
    });
    await page.locator("#ramLoginGate").waitFor({ state: "visible", timeout: 15000 });
    await page.waitForFunction(
      () => document.querySelector("#ramLoginMessage")?.textContent?.includes("اعتماد مراجعة بيانات"),
      undefined,
      { timeout: 10000 }
    );
    const afterReadinessWithdrawal = await page.locator("body").innerText();
    assert.ok(!afterReadinessWithdrawal.includes("E2E Reception Patient"),
      "staff must lose rendered records if the approved-data marker is withdrawn");
    const cacheAfterReadinessWithdrawal = await page.evaluate(
      staffUid => localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_contacts"),
      uid
    );
    assert.equal(cacheAfterReadinessWithdrawal, null,
      "withdrawing data readiness must remove the account's sensitive record cache");
    assert.deepEqual(pageErrors, [], "browser should not raise uncaught JavaScript errors");

    console.log("Browser E2E passed: reception login, clinical-data concealment, profile revocation, readiness-gate withdrawal, cache clearing, and sign-out.");
  } finally {
    try { await browser?.close(); } catch (error) {}
    try { await testEnv?.cleanup(); } catch (error) {}
    if (server?.listening) {
      await new Promise(resolve => server.close(resolve));
    }
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
