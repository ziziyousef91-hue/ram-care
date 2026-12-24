import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { encryptBackup } from "../../backup-crypto.js";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDocFromServer, getDocs, setDoc, updateDoc, writeBatch } from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-security-roles-test";
const AUTH_EMULATOR = "http://127.0.0.1:9099";
const PRIVATE_DIAGNOSIS = "E2E_PRIVATE_DIAGNOSIS_MUST_NOT_APPEAR";
const PATIENT_ID = "e2e-patient-1";
const INJECTED_PATIENT_ID = 'e2e-quote"><img src=x data-e2e-injected="true';
const INJECTED_BOOKING_ID = 'e2e-booking-quote"><img src=x data-e2e-booking-injected="true';
const email = "reception-smoke@example.test";
const password = "E2e-Test-Password-123!";

function buildEmulatorHtml() {
  let html = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
  const replacements = [
    [/apiKey: "[^"]+"/, 'apiKey: "demo-key"'],
    [/authDomain: "[^"]+"/, 'authDomain: "' + PROJECT_ID + '.firebaseapp.com"'],
    [/projectId: "[^"]+"/, 'projectId: "' + PROJECT_ID + '"'],
    [
      /const approvedProductionFirebaseProjectId = "[^"]*";/,
      'const approvedProductionFirebaseProjectId = "' + PROJECT_ID + '";'
    ],
    [
      "getFirestore,",
      "getFirestore, connectFirestoreEmulator,"
    ],
    [
      "getAuth,",
      "getAuth, connectAuthEmulator,"
    ],
    [
      "const db = getFirestore(app);",
      'const db = getFirestore(app);\n    connectFirestoreEmulator(db, "127.0.0.1", 8080);'
    ],
    [
      "const auth = getAuth(app);",
      'const auth = getAuth(app);\n    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });'
    ],
    [
      'const approvedProductionHosts = new Set(["ram-clinics-ui.pages.dev"]);',
      'const approvedProductionHosts = new Set(["ram-clinics-ui.pages.dev", "127.0.0.1"]);'
    ],
  ];
  for (const [before, after] of replacements) {
    if (before instanceof RegExp) {
      if (!before.test(html)) throw new Error("Test-only public entrypoint injection point was not found: " + before);
      html = html.replace(before, after);
      continue;
    }
    if (!html.includes(before)) throw new Error("Test-only public entrypoint injection point was not found: " + before);
    html = html.replace(before, after);
  }
  return html;
}

function grantEmulatorAdminClaim(uid) {
  const helperPath = fileURLToPath(new URL("../../functions/test/set-emulator-admin-claim.mjs", import.meta.url));
  execFileSync(process.execPath, [helperPath, uid], {
    env: {
      ...process.env,
      FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
      GCLOUD_PROJECT: PROJECT_ID,
    },
    stdio: "inherit",
  });
}

function decodeFirestoreValue(value) {
  if (!value || typeof value !== "object") return value;
  if (Object.hasOwn(value, "stringValue")) return value.stringValue;
  if (Object.hasOwn(value, "booleanValue")) return value.booleanValue;
  if (Object.hasOwn(value, "integerValue")) return Number(value.integerValue);
  if (Object.hasOwn(value, "doubleValue")) return value.doubleValue;
  if (Object.hasOwn(value, "timestampValue")) return value.timestampValue;
  if (Object.hasOwn(value, "nullValue")) return null;
  if (value.mapValue?.fields) return decodeFirestoreFields(value.mapValue.fields);
  if (value.arrayValue?.values) return value.arrayValue.values.map(decodeFirestoreValue);
  if (value.arrayValue) return [];
  return value;
}

function decodeFirestoreFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeFirestoreValue(value)]));
}

async function fetchEmulatorDocument(collectionName, documentId) {
  const url = "http://127.0.0.1:8080/v1/projects/" + PROJECT_ID
    + "/databases/(default)/documents/" + encodeURIComponent(collectionName)
    + "/" + encodeURIComponent(documentId);
  const response = await fetch(url, { headers: { authorization: "Bearer owner" } });
  const body = await response.text();
  if (response.status === 404) return { status: 404, exists: false };
  if (!response.ok) return { status: response.status, body: body.slice(0, 1000) };
  const document = JSON.parse(body);
  return {
    status: response.status,
    exists: true,
    id: document.name?.split("/").pop() || null,
    data: decodeFirestoreFields(document.fields || {}),
    fields: Object.keys(document.fields || {}),
    name: document.fields?.name?.stringValue || null,
  };
}

async function waitForDocumentState(_testEnv, collectionName, documentId, shouldExist = true, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await fetchEmulatorDocument(collectionName, documentId);
    if (found.status !== 200 && found.status !== 404) {
      throw new Error("Firestore emulator document read failed: " + JSON.stringify(found));
    }
    if (found.exists === shouldExist) return found;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error("Timed out waiting for " + collectionName + "/" + documentId + " to "
    + (shouldExist ? "exist" : "be deleted") + " according to the Firestore emulator REST API");
}

async function waitForEmptyPendingQueue(page, uid, timeoutMs = 15000) {
  await page.waitForFunction(
    staffUid => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_pending_operations");
      if (!raw) return true;
      try {
        const parsed = JSON.parse(raw);
        return parsed && parsed.ownerUid === staffUid && Array.isArray(parsed.operations)
          && parsed.operations.length === 0;
      } catch {
        return false;
      }
    },
    uid,
    { timeout: timeoutMs }
  );
}

function startTestServer(html, adminImportHtml = html) {
  const assets = {
    "/": { type: "text/html; charset=utf-8", body: html },
    "/index.html": { type: "text/html; charset=utf-8", body: html },
    "/admin-import.html": { type: "text/html; charset=utf-8", body: adminImportHtml },
    "/offline-queue-security.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../public/offline-queue-security.js", import.meta.url), "utf8"),
    },
    "/backup-crypto.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../public/backup-crypto.js", import.meta.url), "utf8"),
    },
    "/patient-data-model.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../public/patient-data-model.js", import.meta.url), "utf8"),
    },
    "/patient-payment-browser.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../public/patient-payment-browser.js", import.meta.url), "utf8"),
    },
    "/payment-attempt.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../public/payment-attempt.js", import.meta.url), "utf8"),
    },
    "/patient-readiness-audit.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../public/patient-readiness-audit.js", import.meta.url), "utf8"),
    },
    "/ram-clinics-phone-utils.mjs": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../public/ram-clinics-phone-utils.mjs", import.meta.url), "utf8"),
    },
    "/manifest.json": {
      type: "application/manifest+json; charset=utf-8",
      body: readFileSync(new URL("../../public/manifest.json", import.meta.url), "utf8"),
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

async function createAuthUser(userEmail = email, userPassword = password) {
  const response = await fetch(
    AUTH_EMULATOR + "/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: userEmail, password: userPassword, returnSecureToken: true }),
    }
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.localId) {
    throw new Error("Auth emulator test-user creation failed: " + JSON.stringify(data));
  }

  // Role-access E2E fixtures model users who have completed email verification.
  // Separate rules tests explicitly exercise unverified identities and must remain denied.
  const helperPath = fileURLToPath(new URL("../../functions/test/verify-emulator-user.mjs", import.meta.url));
  execFileSync(process.execPath, [helperPath, data.localId], {
    env: {
      ...process.env,
      FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
      GCLOUD_PROJECT: PROJECT_ID,
    },
    stdio: "inherit",
  });
  return data.localId;
}

async function assertStaffNavigation(page, role) {
  const allowedByRole = {
    reception: new Set(["tabPatients", "tabBookings", "tabSettings", "tabProfile"]),
    doctor: new Set(["tabPatients", "tabBookings", "tabSettings", "tabProfile"]),
    nursing: new Set(["tabPatients", "tabBookings", "tabSettings", "tabProfile"]),
    intern: new Set(["tabSettings", "tabProfile"]),
  };
  const allowed = allowedByRole[role];
  assert.ok(allowed, "a known staff role is required for the navigation test");
  const allTabs = [
    "tabPatients", "tabBookings", "tabSessions", "tabSubscriptions",
    "tabInventory", "tabReports", "tabSettings", "tabProfile",
  ];
  const actual = await page.locator(".drawer-item[data-tab]").evaluateAll(buttons =>
    buttons.map(button => ({
      id: button.getAttribute("data-tab"),
      visible: getComputedStyle(button).display !== "none",
    }))
  );
  assert.deepEqual(actual.map(tab => tab.id).sort(), [...allTabs].sort(),
    role + " navigation should expose the expected set of tabs");
  for (const tab of allTabs) {
    assert.equal(actual.find(item => item.id === tab).visible, allowed.has(tab),
      role + " tab visibility must match the approved role allowlist: " + tab);
    if (!allowed.has(tab)) {
      assert.equal(
        await page.locator("#" + tab).evaluate(element => getComputedStyle(element).display),
        "none",
        role + " must not render a restricted section: " + tab
      );
    }
  }

  // A direct DOM click on a hidden tab must not bypass the delegated UI guard.
  const forbiddenTab = allTabs.find(tab => !allowed.has(tab));
  if (forbiddenTab) {
    const activeBefore = await page.locator(".tab-section.active").getAttribute("id");
    await page.locator('.drawer-item[data-tab="' + forbiddenTab + '"]').evaluate(button => button.click());
    assert.equal(await page.locator(".tab-section.active").getAttribute("id"), activeBefore,
      role + " must not navigate to a restricted section by triggering a hidden tab");
  }
}

async function run() {
  let testEnv;
  let browser;
  let server;
  let secondPage;
  let adminContext;
  const roleContexts = [];
  try {
    const uid = await createAuthUser();
    const doctorEmail = "doctor-journey@example.test";
    const doctorPassword = "E2e-Doctor-Password-123!";
    const doctorUid = await createAuthUser(doctorEmail, doctorPassword);
    const nursingEmail = "nursing-journey@example.test";
    const nursingPassword = "E2e-Nursing-Password-123!";
    const nursingUid = await createAuthUser(nursingEmail, nursingPassword);
    const internEmail = "intern-journey@example.test";
    const internPassword = "E2e-Intern-Password-123!";
    const internUid = await createAuthUser(internEmail, internPassword);
    const sessionDoctorEmail = "session-doctor-journey@example.test";
    const sessionDoctorPassword = "E2e-Session-Doctor-Password-123!";
    const sessionDoctorUid = await createAuthUser(sessionDoctorEmail, sessionDoctorPassword);
    const backupAdminEmail = "backup-import-admin@example.test";
    const backupAdminPassword = "E2e-Import-Admin-Password-123!";
    const backupAdminUid = await createAuthUser(backupAdminEmail, backupAdminPassword);
    grantEmulatorAdminClaim(backupAdminUid);
    const proposedRules = readFileSync(new URL("../../firestore.roles-proposed.rules", import.meta.url), "utf8");
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: proposedRules },
    });
    await testEnv.clearFirestore();
    // Seed the trusted manager registry and active server-owned marker in the isolated
    // emulator only. Missing registry/marker must deny admin access in every other case.
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const firestore = context.firestore();
      await setDoc(doc(firestore, "ram_care_security_config", "managerRegistryV1"), {
        initialized: true,
        activeUids: [backupAdminUid],
        updatedAt: new Date().toISOString(),
      });
      await setDoc(doc(firestore, "ram_care_admin_access", backupAdminUid), { active: true });
    });

    // Regression: the manager's six-part patient split writes an ISO updatedAt
    // string to the contacts document; the proposed rules must accept that exact schema.
    const rulesAdminDb = testEnv.authenticatedContext(backupAdminUid, {
      admin: true,
      email_verified: true,
    }).firestore();
    await assert.doesNotReject(() => setDoc(
      doc(rulesAdminDb, "ram_care_patient_contacts", "rules-contact-updated-at"),
      { name: "Schema Test", phone: "01000000000", updatedAt: new Date().toISOString() }
    ));
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const firestore = context.firestore();
      await setDoc(doc(firestore, "ram_care_users", uid), { role: "reception", active: true });
      await setDoc(doc(firestore, "ram_care_users", doctorUid), { role: "doctor", active: true });
      await setDoc(doc(firestore, "ram_care_users", nursingUid), { role: "nursing", active: true });
      await setDoc(doc(firestore, "ram_care_users", internUid), { role: "intern", active: true });
      await setDoc(doc(firestore, "ram_care_users", sessionDoctorUid), { role: "session_doctor", active: true });
      await setDoc(doc(firestore, "ram_care_patient_contacts", PATIENT_ID), {
        name: "E2E Reception Patient",
        phone: "01000000000",
      });
      await setDoc(doc(firestore, "ram_care_patient_contacts", INJECTED_PATIENT_ID), {
        name: "E2E Escaped ID Patient",
        phone: "01000000007",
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
      await setDoc(doc(firestore, "ram_care_bookings", INJECTED_BOOKING_ID), {
        name: "E2E Escaped ID Booking",
        phone: "01000000008",
        branch: "test",
        visitType: "exam",
        date: "2099-01-02",
        time: "11:00",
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

    // Run import UI preflight in a separate browser context so its synthetic admin
    // session cannot switch or log out the staff sessions used by the E2E suite.
    adminContext = await browser.newContext({ serviceWorkers: "block" });
    const adminPage = await adminContext.newPage();
    const adminPageErrors = [];
    const adminConsoleErrors = [];
    const adminFailedRequests = [];
    adminPage.on("pageerror", error => adminPageErrors.push(error.message));
    adminPage.on("console", message => {
      if (message.type() === "error") adminConsoleErrors.push(message.text().slice(0, 600));
    });
    adminPage.on("requestfailed", request => {
      const url = request.url();
      if (url.includes("127.0.0.1") || url.includes("gstatic.com") || url.includes("jsdelivr.net")) {
        adminFailedRequests.push({ url, error: request.failure()?.errorText || "request-failed" });
      }
    });
    // The local E2E server serves static assets only; production's trusted Worker is
    // intentionally not bundled into it. Model its read-only status check for this
    // one seeded synthetic admin, validating the emulator registry and marker first.
    await adminPage.route("**/api/ram-clinics/callable/getManagerRegistryStatus", async route => {
      const authorization = route.request().headers()["authorization"] || "";
      const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : null;
      let claims = null;
      try {
        const parts = typeof token === "string" ? token.split(".") : [];
        if (parts.length === 3) claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      } catch {
        claims = null;
      }
      if (!claims || claims.sub !== backupAdminUid || claims.admin !== true || claims.email_verified !== true) {
        await route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "permission-denied", message: "Synthetic manager fixture is not authorized." } }),
        });
        return;
      }
      const [registry, marker] = await Promise.all([
        fetchEmulatorDocument("ram_care_security_config", "managerRegistryV1"),
        fetchEmulatorDocument("ram_care_admin_access", backupAdminUid),
      ]);
      const registryReady = registry.status === 200 && registry.data?.initialized === true
        && Array.isArray(registry.data?.activeUids) && registry.data.activeUids.includes(backupAdminUid);
      const markerActive = marker.status === 200 && marker.data?.active === true;
      if (!registryReady || !markerActive) {
        await route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "permission-denied", message: "Synthetic manager registry is not ready." } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ data: { ready: true, registryExists: true, canInitialize: false } }),
      });
    });
    await adminPage.goto("http://127.0.0.1:" + address.port + "/admin-import.html", { waitUntil: "domcontentloaded" });
    await adminPage.locator("#ramLoginEmail").fill(backupAdminEmail);
    await adminPage.locator("#ramLoginPassword").fill(backupAdminPassword);
    try {
      await adminPage.waitForFunction(
        () => document.querySelector("#ramLoginSubmit")?.disabled === false,
        undefined,
        { timeout: 15000 }
      );
    } catch (error) {
      const diagnostics = await adminPage.evaluate(() => ({
        url: location.href,
        loginMessage: document.querySelector("#ramLoginMessage")?.textContent || "",
        buttonDisabled: document.querySelector("#ramLoginSubmit")?.disabled ?? null,
        scripts: [...document.scripts].map(script => ({ type: script.type || "classic", src: script.src || "inline" })),
      }));
      throw new Error("Staff E2E login did not initialize: " + JSON.stringify({
        diagnostics, adminPageErrors, adminConsoleErrors, adminFailedRequests,
      }) + "; wait error: " + error.message);
    }
    await adminPage.locator("#ramLoginSubmit").click();
    await adminPage.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });

    // Exercise the actual reviewed public entrypoint: manager save must atomically
    // write all six split patient documents to the isolated Firestore emulator.
    const splitPatientId = "e2e-public-split-patient";
    await adminPage.locator("#patId").evaluate((element, value) => { element.value = value; }, splitPatientId);
    await adminPage.locator("#patName").fill("E2E Public Split Patient");
    await adminPage.locator("#patPhone").fill("01000000990");
    await adminPage.locator("#patAddress").fill("Synthetic test address");
    await adminPage.locator("#patAge").fill("38");
    await adminPage.locator("#patJob").fill("Synthetic test job");
    await adminPage.locator("#patHistory").fill("E2E split medical history");
    await adminPage.locator("#patDiagnosis").fill("E2E split diagnosis");
    await adminPage.locator("#patTreatment").fill("E2E split treatment plan");
    await adminPage.locator("#patSessionsPlan").fill("E2E split sessions plan");
    await adminPage.locator("#patReceptionNotes").fill("E2E split reception note");
    await adminPage.locator("#patExamFee").fill("150");
    await adminPage.locator("#patMedsCost").fill("40");
    await adminPage.locator("#patientForm button[type='submit']").click();
    await adminPage.waitForFunction(
      () => document.querySelector("#patId")?.value === "",
      undefined,
      { timeout: 20000 }
    );

    const splitCollections = {
      contacts: "ram_care_patient_contacts",
      admin: "ram_care_patient_admin",
      medical: "ram_care_patient_medical",
      treatment: "ram_care_patient_treatment",
      finance: "ram_care_patient_finance",
      receptionNotes: "ram_care_patient_reception_notes",
    };
    const splitParts = {};
    for (const collectionName of Object.values(splitCollections)) {
      splitParts[collectionName] = await waitForDocumentState(testEnv, collectionName, splitPatientId, true);
    }
    assert.deepEqual(
      Object.keys(splitParts[splitCollections.contacts].data).sort(),
      ["name", "phone", "updatedAt"].sort(),
      "the public manager UI must keep clinical and finance data out of the contacts document"
    );
    assert.equal(splitParts[splitCollections.contacts].data.name, "E2E Public Split Patient");
    assert.equal(splitParts[splitCollections.admin].data.address, "Synthetic test address");
    assert.equal(splitParts[splitCollections.medical].data.history, "E2E split medical history");
    assert.equal(splitParts[splitCollections.medical].data.diagnosis, "E2E split diagnosis");
    assert.equal(splitParts[splitCollections.treatment].data.treatmentPlan, "E2E split treatment plan");
    assert.equal(splitParts[splitCollections.treatment].data.sessionsPlan, "E2E split sessions plan");
    assert.equal(splitParts[splitCollections.finance].data.examFee, 150);
    assert.equal(splitParts[splitCollections.finance].data.medsCost, 40);
    assert.equal(
      splitParts[splitCollections.receptionNotes].data.receptionNotes,
      "E2E split reception note"
    );
    const legacyCombinedRecord = await fetchEmulatorDocument("ram_care_patients", splitPatientId);
    assert.equal(legacyCombinedRecord.exists, false,
      "the reviewed public manager workflow must not create a combined legacy patient document");
    const invalidBackupCases = [
      {
        name: "unknown collection",
        backup: { patients: [], surpriseCollection: [] },
      },
      {
        name: "duplicate IDs",
        backup: { patients: [
          { id: "import-duplicate-1", name: "Synthetic A", phone: "01000000001", branch: "Main", type: "Exam", examFee: 0, stage: "new", medsCost: 0, updatedAt: "2026-12-09T00:00:00.000Z" },
          { id: "import-duplicate-1", name: "Synthetic B", phone: "01000000002", branch: "Main", type: "Exam", examFee: 0, stage: "new", medsCost: 0, updatedAt: "2026-12-09T00:00:00.000Z" },
        ] },
      },
      {
        name: "unsupported patient field",
        backup: { patients: [
          { id: "import-unknown-field", name: "Synthetic", phone: "01000000003", branch: "Main", type: "Exam", examFee: 0, stage: "new", medsCost: 0, updatedAt: "2026-12-09T00:00:00.000Z", privateUnknownField: "must not be dropped" },
        ] },
      },
    ];
    for (const invalidCase of invalidBackupCases) {
      const importDialog = new Promise(resolve => {
        adminPage.once("dialog", async dialog => {
          const details = { type: dialog.type(), message: dialog.message() };
          await dialog.dismiss();
          resolve(details);
        });
      });
      await adminPage.locator("#importJsonInput").setInputFiles({
        name: "synthetic-invalid-backup.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(invalidCase.backup)),
      });
      const dialogDetails = await importDialog;
      assert.equal(dialogDetails.type, "alert", "invalid backup should be rejected with a visible alert: " + invalidCase.name);
      assert.ok(dialogDetails.message.includes("لم يتم اعتماد النسخة الاحتياطية"),
        "invalid backup should explain that it was not accepted: " + invalidCase.name);
      const queueAfterReject = await adminPage.evaluate(testUid =>
        localStorage.getItem("ram_care_v3_" + encodeURIComponent(testUid) + "_pending_operations"),
        backupAdminUid
      );
      assert.equal(queueAfterReject, null, "rejected backup must not enqueue any operation: " + invalidCase.name);
    }
    // Exercise the actual encrypted-import UI (password dialog, decryption, preflight,
    // queueing, and emulator persistence) using synthetic data only.
    const encryptedImportId = "e2e-encrypted-backup-import";
    const encryptedFixture = await encryptBackup({
      patients: [{
        id: encryptedImportId,
        name: "E2E Encrypted Import Patient",
        phone: "01000000995",
        branch: "فرع تجريبي",
        type: "تغذية علاجية",
        examFee: 0,
        stage: "موجّه للطبيب للكشف",
        medsCost: 0,
        updatedAt: new Date().toISOString(),
      }],
    }, "E2E-Encrypted-Backup-Passphrase-2026!");
    const encryptedImportDialog = new Promise(resolve => {
      adminPage.once("dialog", async dialog => {
        const details = { type: dialog.type(), message: dialog.message() };
        await dialog.accept();
        resolve(details);
      });
    });
    await adminPage.locator("#importJsonInput").setInputFiles({
      name: "synthetic-encrypted-backup.rambackup",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(encryptedFixture)),
    });
    const passwordDialog = adminPage.locator('dialog[aria-label^="فك تشفير نسخة"]');
    await passwordDialog.waitFor({ state: "visible", timeout: 10000 });
    await passwordDialog.locator('input[type="password"]').fill("E2E-Encrypted-Backup-Passphrase-2026!");
    await passwordDialog.getByRole("button", { name: "متابعة" }).click();
    const encryptedDialogDetails = await encryptedImportDialog;
    assert.equal(encryptedDialogDetails.type, "alert", "encrypted import should show a completion notice");
    assert.ok(encryptedDialogDetails.message.includes("ملفات المرضى حُفظت في المجموعات الجديدة"),
      "encrypted import should pass through strict preflight and queue confirmation");
    const encryptedImportedRecord = await waitForDocumentState(
      testEnv, "ram_care_patient_contacts", encryptedImportId, true
    );
    assert.equal(encryptedImportedRecord.name, "E2E Encrypted Import Patient");
    assert.equal(encryptedImportedRecord.data.phone, "01000000995");
    assert.equal(encryptedImportedRecord.data.diagnosis, undefined,
      "encrypted synthetic import must not unexpectedly include clinical detail");

    const validImportId = "e2e-valid-backup-import";
    const validBackup = {
      patients: [{
        id: validImportId,
        name: "E2E Valid Import Patient",
        phone: "01000000996",
        branch: "فرع تجريبي",
        type: "تغذية علاجية",
        examFee: 0,
        stage: "موجّه للطبيب للكشف",
        medsCost: 0,
        updatedAt: new Date().toISOString(),
      }],
    };
    const validImportDialogs = [];
    const validImportDialog = new Promise(resolve => {
      const onDialog = async dialog => {
        const details = { type: dialog.type(), message: dialog.message() };
        validImportDialogs.push(details);
        await dialog.accept();
        if (dialog.type() === "alert") {
          adminPage.off("dialog", onDialog);
          resolve(details);
        }
      };
      adminPage.on("dialog", onDialog);
    });
    await adminPage.locator("#importJsonInput").setInputFiles({
      name: "synthetic-valid-backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(validBackup)),
    });
    const validDialogDetails = await validImportDialog;
    assert.equal(validDialogDetails.type, "alert", "valid import should show a completion notice");
    assert.ok(validImportDialogs.some(dialog => dialog.type === "confirm" && dialog.message.includes("غير مشفّرة")),
      "legacy plaintext backup should require an explicit warning confirmation");
    assert.ok(validDialogDetails.message.includes("ملفات المرضى حُفظت في المجموعات الجديدة"),
      "valid import notice should explain the queue/sync path");
    const importedRecord = await waitForDocumentState(
      testEnv, "ram_care_patient_contacts", validImportId, true
    );
    assert.equal(importedRecord.name, "E2E Valid Import Patient",
      "valid backup import should persist the synthetic contact document to the Firestore emulator");
    assert.equal(importedRecord.data.phone, "01000000996");
    assert.equal(importedRecord.data.diagnosis, undefined,
      "the synthetic valid import fixture should not unexpectedly include clinical detail");
    await adminPage.waitForFunction(
      testUid => {
        const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(testUid) + "_pending_operations");
        if (!raw) return true;
        try {
          const parsed = JSON.parse(raw);
          return parsed && parsed.ownerUid === testUid
            && Array.isArray(parsed.operations) && parsed.operations.length === 0;
        } catch {
          return false;
        }
      },
      backupAdminUid,
      { timeout: 15000 }
    );
    const importedLocalRecord = await adminPage.evaluate(({ testUid, id }) => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(testUid) + "_patients");
      if (!raw) return null;
      try {
        const records = JSON.parse(raw);
        return Array.isArray(records) ? records.find(item => item && item.id === id) || null : null;
      } catch {
        return null;
      }
    }, { testUid: backupAdminUid, id: validImportId });
    assert.equal(importedLocalRecord?.name, "E2E Valid Import Patient",
      "valid import should update the authorized admin's UID-scoped cache");

    // Exercise the manager's main business workflows against isolated Firebase emulators.
    // All fixtures below are synthetic and are never sent to the production project.
    const waitForRecordData = async (collectionName, documentId, predicate, timeoutMs = 15000) => {
      const deadline = Date.now() + timeoutMs;
      let last = null;
      while (Date.now() < deadline) {
        last = await fetchEmulatorDocument(collectionName, documentId);
        if (last.status !== 200 && last.status !== 404) {
          throw new Error("Unable to read isolated workflow fixture: " + JSON.stringify(last));
        }
        if (last.exists && predicate(last.data)) return last;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      throw new Error("Timed out waiting for " + collectionName + "/" + documentId
        + "; last result=" + JSON.stringify(last));
    };
    const openManagerTab = async tabId => {
      await adminPage.locator("#openDrawerBtn").click();
      await adminPage.locator('.drawer-item[data-tab="' + tabId + '"]').click();
    };

    const sessionPatientName = "E2E Workflow Session Patient";
    await openManagerTab("tabSessions");
    await adminPage.locator("#sesPatientName").fill(sessionPatientName);
    await adminPage.locator("#sesType").fill("E2E Synthetic Session");
    await adminPage.locator("#sesPrice").fill("250");
    await adminPage.locator("#sesDoctor").fill("E2E Test Doctor");
    await adminPage.locator("#sesDoctorUid").fill(sessionDoctorUid);
    await adminPage.locator("#sesDocPercent").fill("40");
    await adminPage.locator("#sesDate").fill("2099-03-01");
    await adminPage.locator("#sesStatus").selectOption({ label: "لم تتم بعد" });
    await adminPage.locator('#sessionForm button[type="submit"]').click();
    await adminPage.waitForFunction(({ ownerUid, patientName }) => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(ownerUid) + "_sessions");
      try { return raw && JSON.parse(raw).some(item => item.patientName === patientName && item.id); }
      catch { return false; }
    }, { ownerUid: backupAdminUid, patientName: sessionPatientName }, { timeout: 10000 });
    const savedSession = await adminPage.evaluate(({ ownerUid, patientName }) => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(ownerUid) + "_sessions");
      return JSON.parse(raw || "[]").find(item => item.patientName === patientName) || null;
    }, { ownerUid: backupAdminUid, patientName: sessionPatientName });
    assert.ok(savedSession?.id, "manager UI should assign a stable ID to a saved session");
    const persistedSession = await waitForRecordData("ram_care_sessions", savedSession.id, data => data.status === "لم تتم بعد");
    assert.equal(persistedSession.data.price, 250);
    assert.equal(persistedSession.data.docShare, 100);
    await adminPage.locator('[data-toggle-ses="' + savedSession.id + '"]').click();
    const completedSession = await waitForRecordData("ram_care_sessions", savedSession.id, data => data.status === "تمت");
    assert.equal(completedSession.data.status, "تمت", "session completion must persist to Firestore");

    const subscriptionPatientName = "E2E Workflow Subscription Patient";
    await openManagerTab("tabSubscriptions");
    await adminPage.locator("#subPatientName").fill(subscriptionPatientName);
    await adminPage.locator("#subType").fill("E2E Synthetic Package");
    await adminPage.locator("#subCount").fill("3");
    await adminPage.locator("#subTotal").fill("900");
    await adminPage.locator("#subPaid").fill("600");
    await adminPage.locator("#subStaff").fill("E2E Test Staff");
    await adminPage.locator("#subStaffPercent").fill("40");
    await adminPage.locator('#subForm button[type="submit"]').click();
    await adminPage.waitForFunction(({ ownerUid, patientName }) => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(ownerUid) + "_subs");
      try { return raw && JSON.parse(raw).some(item => item.patientName === patientName && item.id); }
      catch { return false; }
    }, { ownerUid: backupAdminUid, patientName: subscriptionPatientName }, { timeout: 10000 });
    const savedSubscription = await adminPage.evaluate(({ ownerUid, patientName }) => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(ownerUid) + "_subs");
      return JSON.parse(raw || "[]").find(item => item.patientName === patientName) || null;
    }, { ownerUid: backupAdminUid, patientName: subscriptionPatientName });
    assert.ok(savedSubscription?.id, "manager UI should assign a stable ID to a saved subscription");
    const persistedSubscription = await waitForRecordData(
      "ram_care_subscriptions",
      savedSubscription.id,
      data => Array.isArray(data.slots) && data.slots.length === 3
    );
    assert.equal(persistedSubscription.data.remaining, 300);
    assert.equal(persistedSubscription.data.staffShare, 360);
    await adminPage.locator('[data-toggle-slot="' + savedSubscription.id + '|0"]').click();
    const updatedSubscription = await waitForRecordData(
      "ram_care_subscriptions",
      savedSubscription.id,
      data => Array.isArray(data.slots) && data.slots[0]?.done === true
    );
    assert.equal(updatedSubscription.data.slots[0].date, new Date().toISOString().slice(0, 10),
      "completed subscription slot should persist its completion date");

    const inventoryName = "E2E Synthetic Inventory Item";
    await openManagerTab("tabInventory");
    await adminPage.locator("#invCategory").selectOption({ label: "مستهلكات طبية" });
    await adminPage.locator("#invName").fill(inventoryName);
    await adminPage.locator("#invPrice").fill("12");
    await adminPage.locator("#invQty").fill("4");
    await adminPage.locator('#invForm button[type="submit"]').click();
    try {
      await adminPage.waitForFunction(({ ownerUid, name }) => {
        const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(ownerUid) + "_inventory");
        try { return raw && JSON.parse(raw).some(item => item.name === name && item.id); }
        catch { return false; }
      }, { ownerUid: backupAdminUid, name: inventoryName }, { timeout: 10000 });
    } catch (error) {
      const diagnostics = await adminPage.evaluate(({ ownerUid, name }) => {
        const key = "ram_care_v3_" + encodeURIComponent(ownerUid) + "_inventory";
        const raw = localStorage.getItem(key);
        let parsed = null;
        try { parsed = raw ? JSON.parse(raw) : null; } catch {}
        const field = id => {
          const element = document.getElementById(id);
          return element ? {
            value: element.value,
            disabled: element.disabled,
            visible: Boolean(element.getClientRects().length),
            validity: element.checkValidity?.(),
            validationMessage: element.validationMessage || ""
          } : null;
        };
        return {
          expectedUid: ownerUid,
          firebaseUser: window.firebase?.auth?.currentUser?.uid || null,
          inventoryKey: key,
          inventoryRaw: raw,
          matchingItem: Array.isArray(parsed) ? parsed.find(item => item.name === name) || null : null,
          inventoryCount: Array.isArray(parsed) ? parsed.length : null,
          syncStatus: document.querySelector("#syncStatus")?.textContent || "",
          role: document.querySelector("#roleSelect")?.value || "",
          formValid: document.querySelector("#invForm")?.checkValidity(),
          sectionDisplay: getComputedStyle(document.querySelector("#tabInventory")).display,
          fields: Object.fromEntries(["invCategory", "invName", "invPrice", "invQty"].map(id => [id, field(id)])),
          pendingQueue: localStorage.getItem("ram_care_v3_" + encodeURIComponent(ownerUid) + "_pending_operations")
        };
      }, { ownerUid: backupAdminUid, name: inventoryName });
      throw new Error("Synthetic inventory save did not appear in the manager cache. Diagnostics="
        + JSON.stringify(diagnostics) + "; cause=" + error.message);
    }
    const savedInventory = await adminPage.evaluate(({ ownerUid, name }) => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(ownerUid) + "_inventory");
      return JSON.parse(raw || "[]").find(item => item.name === name) || null;
    }, { ownerUid: backupAdminUid, name: inventoryName });
    assert.ok(savedInventory?.id, "manager UI should assign a stable ID to a saved inventory item");
    const persistedInventory = await waitForRecordData(
      "ram_care_inventory",
      savedInventory.id,
      data => data.name === inventoryName
    );
    assert.equal(persistedInventory.data.price, 12);
    assert.equal(persistedInventory.data.qty, 4);

    // Payment recording is a separate transaction against the patient's finance document.
    await openManagerTab("tabPatients");
    await adminPage.waitForFunction(patientId => {
      const select = document.querySelector("#paymentPatientId");
      return select && Array.from(select.options).some(option => option.value === patientId);
    }, splitPatientId, { timeout: 15000 });
    await adminPage.locator("#paymentPatientId").selectOption({ value: splitPatientId });
    await adminPage.locator("#paymentAmount").fill("75.50");
    await adminPage.locator("#paymentDate").fill("2099-03-03");
    await adminPage.locator("#paymentMethod").selectOption("نقدي");
    await adminPage.locator("#paymentReference").fill("E2E-SYNTHETIC-REF");
    await adminPage.locator("#paymentNote").fill("Synthetic payment workflow test");
    await adminPage.locator('#patientPaymentForm button[type="submit"]').click();
    const paymentFinance = await waitForRecordData(
      "ram_care_patient_finance",
      splitPatientId,
      data => Array.isArray(data.payments) && data.payments.some(payment =>
        payment.amount === 75.5 && payment.reference === "E2E-SYNTHETIC-REF"
      )
    );
    const syntheticPayment = paymentFinance.data.payments.find(payment => payment.reference === "E2E-SYNTHETIC-REF");
    assert.equal(syntheticPayment.method, "نقدي");
    assert.equal(syntheticPayment.note, "Synthetic payment workflow test");
    assert.equal(syntheticPayment.date, "2099-03-03");

    console.log("Manager workflow E2E passed: session create/complete, subscription create/slot completion, inventory create, and payment recording against isolated Firebase emulators.");

    assert.deepEqual(adminPageErrors, [], "import UI should not raise uncaught browser errors");
    await adminContext.close();
    adminContext = null;

    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    const pageErrors = [];
    const browserConsole = [];
    const browserDialogs = [];
    const workerBookingCalls = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") browserConsole.push(message.text());
    });
    page.on("dialog", async dialog => {
      browserDialogs.push({ type: dialog.type(), message: dialog.message() });
      if (dialog.type() === "confirm") await dialog.accept();
      else await dialog.dismiss();
    });
    // The browser E2E server intentionally serves static pages only. Provide an
    // isolated Worker endpoint adapter that applies status + slot-lock writes
    // to the Firestore emulator, without touching production accounts or data.
    await page.route("**/api/ram-clinics/callable/updateBookingStatus", async route => {
      const requestBody = route.request().postDataJSON() || {};
      const data = requestBody.data || requestBody;
      workerBookingCalls.push({ bookingId: data.bookingId, action: data.action });
      try {
        let responseData;
        await testEnv.withSecurityRulesDisabled(async contextWithoutRules => {
          const db = contextWithoutRules.firestore();
          const bookingRef = doc(db, "ram_care_bookings", data.bookingId);
          const bookingSnapshot = await getDocFromServer(bookingRef);
          if (!bookingSnapshot.exists()) throw new Error("booking-not-found");
          const booking = bookingSnapshot.data();
          const lockRef = doc(
            db,
            "ram_care_booking_slot_locks", booking.branch,
            "dates", booking.date, "times", booking.time,
          );
          const lockSnapshot = await getDocFromServer(lockRef);
          const lock = lockSnapshot.exists() ? lockSnapshot.data() : null;
          if (lock && lock.bookingId !== data.bookingId) throw new Error("slot-already-owned");
          const now = new Date().toISOString();
          const batch = writeBatch(db);
          if (data.action === "confirm") {
            batch.set(lockRef, {
              bookingId: data.bookingId,
              branch: booking.branch,
              date: booking.date,
              time: booking.time,
              active: true,
              updatedAt: now,
            });
            batch.update(bookingRef, {
              status: "مؤكد",
              arrived: false,
              updatedAt: now,
            });
            responseData = { success: true, bookingId: data.bookingId, status: "مؤكد", arrived: false };
          } else if (data.action === "cancel") {
            if (booking.arrived === true || booking.status === "تم الدخول للطبيب") {
              throw new Error("booking-already-arrived");
            }
            if (lock) batch.delete(lockRef);
            batch.update(bookingRef, {
              status: "ملغي",
              arrived: false,
              updatedAt: now,
            });
            responseData = { success: true, bookingId: data.bookingId, status: "ملغي", arrived: false };
          } else {
            throw new Error("unsupported-booking-action");
          }
          await batch.commit();
        });
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ data: responseData }),
        });
      } catch (error) {
        await route.fulfill({
          status: error.message === "slot-already-owned" ? 409 : 400,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "failed-precondition", message: error.message } }),
        });
      }
    });

    await page.goto("http://127.0.0.1:" + address.port + "/", { waitUntil: "networkidle" });
    await page.locator("#ramLoginEmail").fill(email);
    await page.locator("#ramLoginPassword").fill(password);
    await page.locator("#ramLoginSubmit").click();
    await page.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });
    await assertStaffNavigation(page, "reception");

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
    assert.ok(visibleText.includes("E2E Escaped ID Patient"), "synthetic document with a hostile-looking ID should still render as data");
    await page.waitForFunction(
      () => document.querySelector("#bookingsList")?.textContent?.includes("E2E Escaped ID Booking"),
      undefined,
      { timeout: 10000 }
    );
    assert.equal(await page.locator('#patientsList img[data-e2e-injected="true"]').count(), 0,
      "Firestore patient document IDs must not be parsed as injected HTML");
    assert.equal(await page.locator('#bookingsList img[data-e2e-booking-injected="true"]').count(), 0,
      "Firestore booking document IDs must not be parsed as injected HTML");

    await page.waitForFunction(
      staffUid => localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_contacts") !== null,
      uid,
      { timeout: 10000 }
    );

    // Offline contact create must be visible immediately, remain UID-scoped,
    // then sync to Firestore after reconnection.
    const offlineContactName = "E2E Offline Contact";
    await context.setOffline(true);
    await page.locator("#patName").fill(offlineContactName);
    await page.locator("#patPhone").fill("01000000991");
    await page.locator("#patientForm button[type='submit']").click();
    await page.waitForFunction(
      name => document.querySelector("#patientsList")?.textContent?.includes(name),
      offlineContactName,
      { timeout: 10000 }
    );
    const offlineQueue = await page.evaluate(staffUid => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_pending_operations");
      const contactsRaw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_contacts");
      return {
        queue: raw ? JSON.parse(raw) : null,
        contacts: contactsRaw ? JSON.parse(contactsRaw) : [],
        online: navigator.onLine,
      };
    }, uid);
    assert.equal(offlineQueue.online, false, "browser should be offline during the local-save phase");
    assert.equal(offlineQueue.queue?.ownerUid, uid, "offline queue must remain bound to the staff UID");
    assert.ok(offlineQueue.queue?.operations?.some(operation =>
      operation.type === "contacts" && operation.item?.name === offlineContactName
    ), "offline create must stay in the pending queue");
    assert.ok(offlineQueue.contacts.some(item => item.name === offlineContactName),
      "offline contact must be preserved in the account-scoped cache");

    await context.setOffline(false);
    // Explicitly trigger the same app-level online hook after Chromium reports online.
    await page.waitForFunction(() => navigator.onLine, undefined, { timeout: 10000 });
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const cachedOfflineContact = offlineQueue.contacts.find(item => item.name === offlineContactName);
    const queuedContactCreate = offlineQueue.queue?.operations?.find(operation =>
      operation.op === "upsert" && operation.type === "contacts" && operation.item?.name === offlineContactName
    );
    assert.ok(cachedOfflineContact?.id, "locally saved contact should have a stable document ID");
    assert.ok(queuedContactCreate?.id, "offline create must preserve its target document ID");
    assert.equal(queuedContactCreate.id, cachedOfflineContact.id,
      "offline queue target ID must match the cached contact ID");
    let syncedContact;
    try {
      syncedContact = await waitForDocumentState(
        testEnv, "ram_care_patient_contacts", queuedContactCreate.id, true
      );
    } catch (error) {
      const diagnostics = await page.evaluate(staffUid => {
        const key = "ram_care_v3_" + encodeURIComponent(staffUid) + "_pending_operations";
        const raw = localStorage.getItem(key);
        return {
          online: navigator.onLine,
          status: document.querySelector("#syncStatus")?.textContent || "",
          queue: raw ? JSON.parse(raw) : null,
          contactCache: JSON.parse(localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_contacts") || "[]"),
        };
      }, uid);
      const restDiagnostics = await fetchEmulatorDocument(
        "ram_care_patient_contacts", queuedContactCreate.id
      );
      throw new Error("Offline contact failed to sync after reconnect. Diagnostics="
        + JSON.stringify(diagnostics) + " queuedCreate=" + JSON.stringify(queuedContactCreate)
        + " emulatorRest=" + JSON.stringify(restDiagnostics)
        + " browserConsole=" + JSON.stringify(browserConsole) + " cause=" + error.message);
    }
    assert.equal(syncedContact?.data?.name, offlineContactName,
      "offline-created contact must reach the expected Firestore document after reconnect");
    await waitForEmptyPendingQueue(page, uid);
    await page.waitForFunction(
      name => document.querySelector("#syncStatus")?.textContent?.includes("تمت مزامنة التعديلات")
        || document.querySelector("#syncStatus")?.textContent?.includes("تم تحميل السجلات"),
      offlineContactName,
      { timeout: 10000 }
    ).catch(() => {});

    // Create a synthetic booking, queue its deletion while offline, then verify
    // both local disappearance and server deletion after reconnect.
    await page.locator("#openDrawerBtn").click();
    await page.locator('.drawer-item[data-tab="tabBookings"]').click();
    const bookingName = "E2E Offline Delete Booking";
    await page.locator("#bkName").fill(bookingName);
    await page.locator("#bkPhone").fill("01000000992");
    await page.locator("#bkDate").fill("2099-02-10");
    await page.locator("#bkTime").selectOption({ label: "07:00 م" });
    await page.locator("#bookingForm button[type='submit']").click();
    await page.waitForFunction(
      ({ staffUid, name }) => {
        try {
          const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_bookings");
          return raw && JSON.parse(raw).some(item => item.name === name && item.id);
        } catch { return false; }
      },
      { staffUid: uid, name: bookingName },
      { timeout: 10000 }
    );
    const createdBooking = await page.evaluate(({ staffUid, name }) => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_bookings");
      return JSON.parse(raw || "[]").find(item => item.name === name) || null;
    }, { staffUid: uid, name: bookingName });
    assert.ok(createdBooking?.id, "synthetic booking should have a stable document ID in the account cache");
    try {
      await waitForDocumentState(testEnv, "ram_care_bookings", createdBooking.id, true);
    } catch (error) {
      const diagnostics = await page.evaluate(staffUid => ({
        status: document.querySelector("#syncStatus")?.textContent || "",
        bookingList: document.querySelector("#bookingsList")?.innerText || "",
        formValid: document.querySelector("#bookingForm")?.checkValidity(),
        values: Object.fromEntries(["bkName", "bkPhone", "bkBranch", "bkVisitType", "bkDate", "bkTime"]
          .map(id => [id, document.getElementById(id)?.value || ""])),
      }), uid);
      const queued = await page.evaluate(staffUid => {
        const key = "ram_care_v3_" + encodeURIComponent(staffUid) + "_pending_operations";
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
      }, uid);
      const rest = await fetchEmulatorDocument("ram_care_bookings", createdBooking.id);
      throw new Error("Synthetic booking did not reach Firestore. DOM="
        + JSON.stringify(diagnostics) + " queue=" + JSON.stringify(queued)
        + " emulatorRest=" + JSON.stringify(rest)
        + " dialogs=" + JSON.stringify(browserDialogs)
        + " browserConsole=" + JSON.stringify(browserConsole)
        + " pageErrors=" + JSON.stringify(pageErrors) + " cause=" + error.message);
    }
    // Wait for Firestore acknowledgement to remove the booking-create queue item.
    // This keeps the offline phase focused on the cancellation attempt alone.
    await waitForEmptyPendingQueue(page, uid, 20000);

    await context.setOffline(true);
    await page.locator('[data-del-bk="' + createdBooking.id + '"]').click();
    await page.waitForFunction(
      name => document.querySelector("#bookingsList")?.textContent?.includes(name),
      bookingName,
      { timeout: 10000 }
    );
    const offlineCancelState = await page.evaluate(staffUid => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_pending_operations");
      return raw ? JSON.parse(raw) : null;
    }, uid);
    assert.ok(!offlineCancelState?.operations?.some(operation =>
      operation.type === "bookings" && operation.id === createdBooking.id
    ), "offline cancellation must not create a local delete or update queue item");
    assert.ok(await waitForDocumentState(testEnv, "ram_care_bookings", createdBooking.id, true),
      "offline cancellation must leave the server booking untouched");
    const lockPath = [
      "ram_care_booking_slot_locks", createdBooking.branch, "dates",
      createdBooking.date, "times", createdBooking.time,
    ];
    let activeLockExists = false;
    await testEnv.withSecurityRulesDisabled(async contextWithoutRules => {
      const activeLock = await getDocFromServer(doc(contextWithoutRules.firestore(), ...lockPath));
      activeLockExists = activeLock.exists();
    });
    assert.equal(activeLockExists, true, "confirmed slot must remain locked while cancellation is offline");
    assert.ok(browserDialogs.some(dialog => dialog.type === "alert" && dialog.message.includes("إلغاء الموعد يحتاج اتصالًا بالخادم")),
      "offline cancellation should clearly tell the user that server connectivity is required");
    assert.deepEqual(workerBookingCalls.map(call => call.action), ["confirm"],
      "offline cancellation must not call the Worker");

    await context.setOffline(false);
    await page.waitForFunction(() => navigator.onLine, undefined, { timeout: 10000 });
    await page.locator('[data-del-bk="' + createdBooking.id + '"]').click();
    await page.waitForFunction(
      name => {
        const row = [...document.querySelectorAll("#bookingsList tr, #bookingsList .booking-card")]
          .find(item => item.textContent?.includes(name));
        return row?.textContent?.includes("ملغي")
          || document.querySelector("#bookingsList")?.textContent?.includes("ملغي");
      },
      bookingName,
      { timeout: 10000 }
    );
    assert.deepEqual(workerBookingCalls.map(call => call.action), ["confirm", "cancel"],
      "online cancellation must be delegated to the trusted Worker");
    const cancelledBooking = await waitForDocumentState(testEnv, "ram_care_bookings", createdBooking.id, true);
    assert.equal(cancelledBooking.data?.status, "ملغي", "online cancellation must persist the cancelled state");
    let releasedLockExists = true;
    await testEnv.withSecurityRulesDisabled(async contextWithoutRules => {
      const releasedLock = await getDocFromServer(doc(contextWithoutRules.firestore(), ...lockPath));
      releasedLockExists = releasedLock.exists();
    });
    assert.equal(releasedLockExists, false, "online cancellation must atomically release the slot lock");
    const cancelButtonCount = await page.locator('[data-del-bk="' + createdBooking.id + '"]').count();
    assert.equal(cancelButtonCount, 0, "cancelled booking must no longer offer a second cancellation action");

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

    // Role journeys use separate browser contexts and synthetic accounts so their
    // auth/localStorage state cannot cross-contaminate the reception/offline tests.
    const doctorContext = await browser.newContext({ serviceWorkers: "block" });
    roleContexts.push(doctorContext);
    const doctorPage = await doctorContext.newPage();
    const doctorPageErrors = [];
    doctorPage.on("pageerror", error => doctorPageErrors.push(error.message));
    await doctorPage.goto("http://127.0.0.1:" + address.port + "/", { waitUntil: "domcontentloaded" });
    await doctorPage.locator("#ramLoginEmail").fill(doctorEmail);
    await doctorPage.locator("#ramLoginPassword").fill(doctorPassword);
    await doctorPage.locator("#ramLoginSubmit").click();
    await doctorPage.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });
    await assertStaffNavigation(doctorPage, "doctor");
    await doctorPage.waitForFunction(
      marker => document.querySelector("#patientsList")?.textContent?.includes(marker),
      PRIVATE_DIAGNOSIS,
      { timeout: 20000 }
    );
    const doctorText = await doctorPage.locator("body").innerText();
    assert.ok(doctorText.includes("E2E_PRIVATE_TREATMENT_PLAN"),
      "doctor should see the synthetic treatment plan");
    assert.notEqual(
      await doctorPage.locator("#patDiagnosis").evaluate(element => getComputedStyle(element.closest(".field")).display),
      "none",
      "doctor should be able to access the diagnosis editor"
    );
    assert.equal(await doctorPage.locator("#patName").isDisabled(), true,
      "doctor should not edit contact identity fields");
    assert.equal(await doctorPage.locator("#patPhone").isDisabled(), true,
      "doctor should not edit contact identity fields");
    assert.equal(
      await doctorPage.locator("#patReceptionNotes").evaluate(element => getComputedStyle(element.closest(".field")).display),
      "none",
      "doctor should not see free-text reception notes"
    );
    assert.deepEqual(doctorPageErrors, [], "doctor browser journey should not raise uncaught JavaScript errors");
    await doctorContext.close();
    roleContexts.splice(roleContexts.indexOf(doctorContext), 1);

    const nursingContext = await browser.newContext({ serviceWorkers: "block" });
    roleContexts.push(nursingContext);
    const nursingPage = await nursingContext.newPage();
    const nursingPageErrors = [];
    nursingPage.on("pageerror", error => nursingPageErrors.push(error.message));
    await nursingPage.goto("http://127.0.0.1:" + address.port + "/", { waitUntil: "domcontentloaded" });
    await nursingPage.locator("#ramLoginEmail").fill(nursingEmail);
    await nursingPage.locator("#ramLoginPassword").fill(nursingPassword);
    await nursingPage.locator("#ramLoginSubmit").click();
    await nursingPage.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });
    await assertStaffNavigation(nursingPage, "nursing");
    await nursingPage.waitForFunction(
      marker => document.querySelector("#patientsList")?.textContent?.includes(marker),
      "E2E_PRIVATE_TREATMENT_PLAN",
      { timeout: 20000 }
    );
    const nursingText = await nursingPage.locator("body").innerText();
    assert.ok(nursingText.includes("E2E_PRIVATE_TREATMENT_PLAN"),
      "nursing should see only the synthetic treatment plan needed for care");
    assert.ok(!nursingText.includes(PRIVATE_DIAGNOSIS),
      "nursing must not see the doctor's private diagnosis");
    assert.ok(!nursingText.includes("E2E_PRIVATE_HISTORY_MUST_NOT_APPEAR"),
      "nursing must not see the patient's private medical history");
    assert.equal(await nursingPage.locator("#patientFormPanel").evaluate(element => getComputedStyle(element).display),
      "none", "nursing should not get the doctor/reception patient-edit form");
    assert.deepEqual(nursingPageErrors, [], "nursing browser journey should not raise uncaught JavaScript errors");
    await nursingContext.close();
    roleContexts.splice(roleContexts.indexOf(nursingContext), 1);

    const internContext = await browser.newContext({ serviceWorkers: "block" });
    roleContexts.push(internContext);
    const internPage = await internContext.newPage();
    const internPageErrors = [];
    internPage.on("pageerror", error => internPageErrors.push(error.message));
    await internPage.goto("http://127.0.0.1:" + address.port + "/", { waitUntil: "domcontentloaded" });
    await internPage.locator("#ramLoginEmail").fill(internEmail);
    await internPage.locator("#ramLoginPassword").fill(internPassword);
    await internPage.locator("#ramLoginSubmit").click();
    await internPage.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });
    await assertStaffNavigation(internPage, "intern");
    const internText = await internPage.locator("body").innerText();
    assert.ok(!internText.includes("E2E Reception Patient"),
      "intern must not see patient contact records while their access policy is still unapproved");
    assert.ok(!internText.includes(PRIVATE_DIAGNOSIS),
      "intern must not see diagnosis before an explicit read-only access policy is approved");
    assert.ok(!internText.includes("E2E_PRIVATE_TREATMENT_PLAN"),
      "intern must not see treatment data before policy approval");
    assert.equal(await internPage.locator("#patientFormPanel").evaluate(element => getComputedStyle(element).display),
      "none", "intern should not get a patient edit form");
    assert.deepEqual(internPageErrors, [], "intern browser journey should not raise uncaught JavaScript errors");
    await internContext.close();
    roleContexts.splice(roleContexts.indexOf(internContext), 1);

    // Prepare a second synthetic staff account and open the same app in a second tab.
    const secondEmail = "reception-switch@example.test";
    const secondPassword = "E2e-Second-Test-Password-123!";
    const secondUid = await createAuthUser(secondEmail, secondPassword);
    await testEnv.withSecurityRulesDisabled(async (contextWithoutRules) => {
      const firestore = contextWithoutRules.firestore();
      await setDoc(doc(firestore, "ram_care_users", secondUid), { role: "reception", active: true });
      await setDoc(doc(firestore, "ram_care_patient_contacts", "e2e-second-account-contact"), {
        name: "E2E Second Account Patient",
        phone: "01000000993",
      });
    });

    secondPage = await context.newPage();
    const secondPageErrors = [];
    secondPage.on("pageerror", error => secondPageErrors.push(error.message));
    secondPage.on("dialog", async dialog => {
      if (dialog.type() === "confirm") await dialog.accept();
      else await dialog.dismiss();
    });
    await secondPage.goto("http://127.0.0.1:" + address.port + "/", { waitUntil: "domcontentloaded" });
    await secondPage.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });
    await secondPage.waitForFunction(
      () => document.querySelector("#patientsList")?.textContent?.includes("E2E Reception Patient"),
      undefined,
      { timeout: 20000 }
    );

    // Logging out in one tab must also gate the other tab and clear visible patient data.
    await secondPage.locator("#ramLogoutBtn").click();
    await page.locator("#ramLoginGate").waitFor({ state: "visible", timeout: 15000 });
    await secondPage.locator("#ramLoginGate").waitFor({ state: "visible", timeout: 15000 });
    assert.ok(!(await page.locator("body").innerText()).includes("E2E Reception Patient"),
      "cross-tab sign-out must clear previously visible staff patient data");

    // Seed a valid UID-1 queue after sign-out. UID-2 must not replay or even adopt it.
    const crossAccountQueue = JSON.stringify({
      schemaVersion: 1,
      ownerUid: uid,
      operations: [{
        schemaVersion: 1,
        uid,
        op: "upsert",
        type: "contacts",
        id: "e2e-cross-account-queue",
        item: {
          id: "e2e-cross-account-queue",
          name: "E2E Must Not Replay Across Accounts",
          phone: "01000000994",
        },
        queuedAt: new Date().toISOString(),
      }],
    });
    await page.evaluate(({ ownerUid, raw }) => {
      localStorage.setItem(
        "ram_care_v3_" + encodeURIComponent(ownerUid) + "_pending_operations",
        raw
      );
    }, { ownerUid: uid, raw: crossAccountQueue });

    await secondPage.locator("#ramLoginEmail").fill(secondEmail);
    await secondPage.locator("#ramLoginPassword").fill(secondPassword);
    await secondPage.locator("#ramLoginSubmit").click();
    await secondPage.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });
    // A different tab must not silently inherit the newly signed-in identity after
    // the previous UID was explicitly signed out; it stays gated until its own login.
    await page.locator("#ramLoginGate").waitFor({ state: "visible", timeout: 15000 });
    assert.ok(!(await page.locator("body").innerText()).includes("E2E Reception Patient"),
      "the former tab must remain gated and must not render the previous account's records");
    await secondPage.waitForFunction(
      () => document.querySelector("#patientsList")?.textContent?.includes("E2E Second Account Patient"),
      undefined,
      { timeout: 20000 }
    );
    const retainedOldAccountQueue = await page.evaluate(
      ownerUid => localStorage.getItem("ram_care_v3_" + encodeURIComponent(ownerUid) + "_pending_operations"),
      uid
    );
    assert.equal(retainedOldAccountQueue, crossAccountQueue,
      "switching to a different UID must not overwrite the former account's pending queue");
    const crossAccountWrite = await fetchEmulatorDocument("ram_care_patient_contacts", "e2e-cross-account-queue");
    assert.equal(crossAccountWrite.exists, false,
      "a queued operation owned by another UID must not replay under the new account");
    assert.ok(!(await secondPage.locator("#patientsList").innerText()).includes("E2E Must Not Replay Across Accounts"),
      "the new account must not render a queued item from the previous account");

    // A tampered operation is rejected, retained for review, and never sent to Firestore.
    await secondPage.locator("#ramLogoutBtn").click();
    await page.locator("#ramLoginGate").waitFor({ state: "visible", timeout: 15000 });
    await secondPage.locator("#ramLoginGate").waitFor({ state: "visible", timeout: 15000 });
    const tamperedQueue = JSON.stringify({
      schemaVersion: 1,
      ownerUid: secondUid,
      operations: [{
        schemaVersion: 1,
        uid: secondUid,
        op: "upsert",
        type: "contacts",
        id: "e2e-tampered-queue",
        item: {
          id: "e2e-tampered-queue",
          name: "E2E Tampered Queue Must Never Sync",
          phone: "01000000995",
          secretUnexpectedField: "reject-me",
        },
        queuedAt: new Date().toISOString(),
      }],
    });
    await page.evaluate(({ ownerUid, raw }) => {
      localStorage.setItem(
        "ram_care_v3_" + encodeURIComponent(ownerUid) + "_pending_operations",
        raw
      );
    }, { ownerUid: secondUid, raw: tamperedQueue });

    await secondPage.locator("#ramLoginEmail").fill(secondEmail);
    await secondPage.locator("#ramLoginPassword").fill(secondPassword);
    await secondPage.locator("#ramLoginSubmit").click();
    await secondPage.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });
    await secondPage.waitForFunction(
      () => document.querySelector("#syncStatus")?.textContent?.includes("المزامنة متوقفة لحماية قائمة تعديلات محلية غير معتمدة"),
      undefined,
      { timeout: 15000 }
    );
    const retainedTamperedQueue = await page.evaluate(
      ownerUid => localStorage.getItem("ram_care_v3_" + encodeURIComponent(ownerUid) + "_pending_operations"),
      secondUid
    );
    assert.equal(retainedTamperedQueue, tamperedQueue,
      "tampered queue bytes must remain intact for manual recovery rather than being silently erased");
    const tamperedWrite = await fetchEmulatorDocument("ram_care_patient_contacts", "e2e-tampered-queue");
    assert.equal(tamperedWrite.exists, false, "tampered queue operation must never be sent to Firestore");
    assert.ok(!(await secondPage.locator("body").innerText()).includes("E2E Tampered Queue Must Never Sync"),
      "tampered queue record must not appear in the authorized UI");
    assert.deepEqual(secondPageErrors, [], "second browser tab should not raise uncaught JavaScript errors");

    await testEnv.withSecurityRulesDisabled(async (contextWithoutRules) => {
      await updateDoc(
        doc(contextWithoutRules.firestore(), "ram_care_security_config", "staffCollectionsV1"),
        { contactsReady: false }
      );
    });
    await secondPage.locator("#ramLoginGate").waitFor({ state: "visible", timeout: 15000 });
    await secondPage.waitForFunction(
      () => document.querySelector("#ramLoginMessage")?.textContent?.includes("اعتماد مراجعة بيانات"),
      undefined,
      { timeout: 10000 }
    );
    const afterReadinessWithdrawal = await secondPage.locator("body").innerText();
    assert.ok(!afterReadinessWithdrawal.includes("E2E Second Account Patient"),
      "the currently signed-in staff tab must lose rendered records if approved-data readiness is withdrawn");
    const cacheAfterReadinessWithdrawal = await secondPage.evaluate(
      staffUid => localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_contacts"),
      secondUid
    );
    assert.equal(cacheAfterReadinessWithdrawal, null,
      "withdrawing data readiness must remove the active account's sensitive record cache");
    assert.deepEqual(pageErrors, [], "first browser tab should not raise uncaught JavaScript errors");
    assert.deepEqual(secondPageErrors, [], "second browser tab should not raise uncaught JavaScript errors");

    console.log("Browser E2E passed: synthetic encrypted and legacy backup import/sync, reception offline create/delete, doctor clinical access, nursing treatment-only access, intern access denial pending policy, profile/readiness revocation, cross-tab sign-out, account-switch queue isolation, and tampered-queue rejection.");
  } finally {
    try { await secondPage?.close(); } catch (error) {}
    for (const roleContext of roleContexts) { try { await roleContext.close(); } catch (error) {} }
    try { await adminContext?.close(); } catch (error) {}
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
