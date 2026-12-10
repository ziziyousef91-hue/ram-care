import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { initializeApp as initializeAdminApp } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { encryptBackup } from "../../backup-crypto.js";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, doc, getDocFromServer, getDocs, setDoc, updateDoc } from "firebase/firestore";

const PROJECT_ID = "demo-ram-care-security-roles-test";
const AUTH_EMULATOR = "http://127.0.0.1:9099";
const PRIVATE_DIAGNOSIS = "E2E_PRIVATE_DIAGNOSIS_MUST_NOT_APPEAR";
const PATIENT_ID = "e2e-patient-1";
const INJECTED_PATIENT_ID = 'e2e-quote"><img src=x data-e2e-injected="true';
const INJECTED_BOOKING_ID = 'e2e-booking-quote"><img src=x data-e2e-booking-injected="true';
const email = "reception-smoke@example.test";
const password = "E2e-Test-Password-123!";

function buildEmulatorHtml(adminUid = "1Z9LchbFtFhu26Xh452rG0419Ox1") {
  let html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  const productionHostGuard = `    // Safety boundary: branch previews and alternate hosts must never connect to production Firebase.\n    // Only the explicitly approved production hostname may initialize the live project.\n    const approvedProductionHosts = new Set(["ram-clinics-ui.pages.dev"]);\n    if (!approvedProductionHosts.has(location.hostname)) {\n      const notice = "نسخة معاينة غير متصلة ببيانات العيادة الحقيقية. لا تستخدمي بيانات دخول حقيقية هنا.";\n      const message = document.getElementById("ramLoginMessage");\n      if (message) message.textContent = notice;\n      const submit = document.getElementById("ramLoginSubmit");\n      if (submit) submit.disabled = true;\n      throw new Error("Blocked Firebase production initialization on unapproved hostname: " + location.hostname);\n    }\n`;
  if (!html.includes(productionHostGuard)) throw new Error("Production-host safety guard was not found in test fixture.");
  html = html.replace(productionHostGuard, "    // Test-only override: this page is explicitly wired to the local Firebase emulators.\n");
  const replacements = [
    ['apiKey: "AIzaSyDRxpc9fLbB0NfZ7xrOpyjCdcHbFSbWIrU"', 'apiKey: "demo-key"'],
    ['authDomain: "ram-care-clinic-7496f.firebaseapp.com"', 'authDomain: "' + PROJECT_ID + '.firebaseapp.com"'],
    ['projectId: "ram-care-clinic-7496f"', 'projectId: "' + PROJECT_ID + '"'],
    [
      "getFirestore, collection, doc, getDoc, getDocFromServer, setDoc, deleteDoc, onSnapshot",
      "getFirestore, collection, doc, getDoc, getDocFromServer, setDoc, deleteDoc, onSnapshot, connectFirestoreEmulator"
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
  const adminUidPattern = /^\s*const ADMIN_UID = "[^"]+";[^\n]*$/m;
  if (!adminUidPattern.test(html)) throw new Error("Test-only admin UID injection point was not found.");
  html = html.replace(adminUidPattern, '    const ADMIN_UID = "' + adminUid + '"; // isolated test admin UID');
  return html;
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

async function waitForDocumentFields(collectionName, documentId, expectedFields, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let latest = null;
  while (Date.now() < deadline) {
    latest = await fetchEmulatorDocument(collectionName, documentId);
    if (latest.status !== 200 && latest.status !== 404) {
      throw new Error("Firestore emulator document read failed: " + JSON.stringify(latest));
    }
    if (latest.exists && Object.entries(expectedFields).every(([key, value]) => latest.data?.[key] === value)) {
      return latest;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error("Timed out waiting for " + collectionName + "/" + documentId
    + " to contain expected fields " + JSON.stringify(expectedFields)
    + "; last state=" + JSON.stringify(latest));
}

async function waitForEmptyPendingQueue(page, uid, timeoutMs = 15000) {
  try {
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
  } catch (error) {
    const diagnostics = await page.evaluate(staffUid => {
      const key = "ram_care_v3_" + encodeURIComponent(staffUid) + "_pending_operations";
      const raw = localStorage.getItem(key);
      return {
        status: document.querySelector("#syncStatus")?.textContent || "",
        online: navigator.onLine,
        queue: raw ? JSON.parse(raw) : null,
        loginVisible: document.querySelector("#ramLoginGate")?.offsetParent !== null
      };
    }, uid);
    throw new Error("Pending queue did not empty: " + JSON.stringify(diagnostics)
      + "; cause=" + error.message);
  }
}

function startTestServer(html, adminImportHtml = html) {
  const assets = {
    "/": { type: "text/html; charset=utf-8", body: html },
    "/index.html": { type: "text/html; charset=utf-8", body: html },
    "/admin-import.html": { type: "text/html; charset=utf-8", body: adminImportHtml },
    "/offline-queue-security.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../offline-queue-security.js", import.meta.url), "utf8"),
    },
    "/backup-crypto.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../backup-crypto.js", import.meta.url), "utf8"),
    },
    "/patient-data-model.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../patient-data-model.js", import.meta.url), "utf8"),
    },
    "/patient-payment-ledger.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../patient-payment-ledger.js", import.meta.url), "utf8"),
    },
    "/patient-payment-browser.js": {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL("../../patient-payment-browser.js", import.meta.url), "utf8"),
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
  return data.localId;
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
    const backupAdminEmail = "backup-import-admin@example.test";
    const backupAdminPassword = "E2e-Import-Admin-Password-123!";
    const backupAdminUid = await createAuthUser(backupAdminEmail, backupAdminPassword);

    // Exercise the actual trusted-claim path in the Auth Emulator. Never loosen
    // Firestore rules to make a UID-only client look like an admin.
    if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      throw new Error("Auth emulator must be active before assigning synthetic admin claims.");
    }
    const authAdminApp = initializeAdminApp({ projectId: PROJECT_ID }, "ram-care-e2e-admin");
    const authAdmin = getAdminAuth(authAdminApp);
    await authAdmin.setCustomUserClaims(backupAdminUid, { admin: true });
    const syntheticAdminRecord = await authAdmin.getUser(backupAdminUid);
    assert.equal(syntheticAdminRecord.customClaims?.admin, true, "test admin must receive the trusted custom claim");

    const proposedRules = readFileSync(new URL("../../firestore.roles-proposed.rules", import.meta.url), "utf8");
    const adminClaimRule = 'request.auth.token.get("admin", false) == true';
    if (!proposedRules.includes(adminClaimRule)) {
      throw new Error("Trusted admin-claim condition was not found in proposed rules.");
    }
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: proposedRules },
    });
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const firestore = context.firestore();
      await setDoc(doc(firestore, "ram_care_users", uid), { role: "reception", active: true });
      await setDoc(doc(firestore, "ram_care_users", doctorUid), { role: "doctor", active: true });
      await setDoc(doc(firestore, "ram_care_users", nursingUid), { role: "nursing", active: true });
      await setDoc(doc(firestore, "ram_care_users", internUid), { role: "intern", active: true });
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

    server = startTestServer(buildEmulatorHtml(), buildEmulatorHtml(backupAdminUid));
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
    adminPage.on("pageerror", error => adminPageErrors.push(error.message));
    await adminPage.goto("http://127.0.0.1:" + address.port + "/admin-import.html", { waitUntil: "domcontentloaded" });
    await adminPage.locator("#ramLoginEmail").fill(backupAdminEmail);
    await adminPage.locator("#ramLoginPassword").fill(backupAdminPassword);
    await adminPage.locator("#ramLoginSubmit").click();
    try {
      await adminPage.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });
    } catch (error) {
      const loginMessage = await adminPage.locator("#ramLoginMessage").textContent().catch(() => "login message unavailable");
      throw new Error("Admin import test login did not complete. Message: " + loginMessage
        + "; page errors: " + JSON.stringify(adminPageErrors) + "; original: " + error.message);
    }
    const invalidBackupCases = [
      {
        name: "empty backup",
        backup: { patients: [], bookings: [], sessions: [], subs: [], inventory: [] },
      },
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
    // Existing document IDs are conflicts. Even if the backup contains a new
    // patient before that conflicting booking, the transaction must write nothing.
    const conflictPatientId = "e2e-create-only-conflict-patient";
    const conflictBookingId = "e2e-create-only-conflict-booking";
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), "ram_care_bookings", conflictBookingId), {
        name: "Original Synthetic Booking",
        phone: "01000000777",
        branch: "Test Branch",
        visitType: "exam",
        date: "2099-01-02",
        time: "11:00",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2026-12-09T00:00:00.000Z",
      });
    });
    const conflictBackup = {
      patients: [{
        id: conflictPatientId,
        name: "Synthetic Conflict Patient",
        phone: "01000000778",
        branch: "Test Branch",
        type: "Exam",
        examFee: 0,
        stage: "new",
        medsCost: 0,
        updatedAt: "2026-12-09T00:00:00.000Z",
      }],
      bookings: [{
        id: conflictBookingId,
        name: "Must Not Replace Original",
        phone: "01000000779",
        branch: "Test Branch",
        visitType: "exam",
        date: "2099-01-03",
        time: "12:00",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2026-12-09T00:00:00.000Z",
      }],
    };
    const conflictAlert = new Promise(resolve => {
      const onConflictDialog = async dialog => {
        const details = { type: dialog.type(), message: dialog.message() };
        await dialog.accept();
        if (dialog.type() === "alert") {
          adminPage.off("dialog", onConflictDialog);
          resolve(details);
        }
      };
      adminPage.on("dialog", onConflictDialog);
    });
    await adminPage.locator("#importJsonInput").setInputFiles({
      name: "synthetic-create-only-conflict.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(conflictBackup)),
    });
    const conflictDetails = await conflictAlert;
    assert.equal(conflictDetails.type, "alert");
    assert.ok(conflictDetails.message.includes("معرّفات السجلات موجودة بالفعل"),
      "a collision should explain that no data was changed");
    const conflictPatientDoc = await waitForDocumentState(
      testEnv, "ram_care_patient_contacts", conflictPatientId, false
    );
    assert.equal(conflictPatientDoc.exists, false,
      "a new patient earlier in the backup must not be partially written before a later collision");
    const originalConflictBooking = await waitForDocumentState(
      testEnv, "ram_care_bookings", conflictBookingId, true
    );
    assert.equal(originalConflictBooking.data.name, "Original Synthetic Booking",
      "the pre-existing booking must remain unchanged");
    const conflictQueue = await adminPage.evaluate(testUid =>
      localStorage.getItem("ram_care_v3_" + encodeURIComponent(testUid) + "_pending_operations"),
      backupAdminUid
    );
    assert.equal(conflictQueue, null, "conflicted restore must not mutate the offline queue");

    // An oversized but otherwise valid backup must be rejected before any
    // server write; this guards against partial restore at the 500-write limit.
    const oversizedBackup = {
      bookings: Array.from({ length: 501 }, (_, index) => ({
        id: "e2e-oversized-atomic-" + index,
        name: "Synthetic Oversized Booking " + index,
        phone: "01000000001",
        branch: "Test Branch",
        visitType: "follow-up",
        date: "2099-01-01",
        time: "10:00",
        status: "مؤكد",
        arrived: false,
        updatedAt: "2026-12-09T00:00:00.000Z",
      })),
    };
    const oversizedDialog = new Promise(resolve => {
      adminPage.once("dialog", async dialog => {
        const details = { type: dialog.type(), message: dialog.message() };
        await dialog.accept();
        resolve(details);
      });
    });
    await adminPage.locator("#importJsonInput").setInputFiles({
      name: "synthetic-oversized-backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(oversizedBackup)),
    });
    const oversizedDetails = await oversizedDialog;
    assert.equal(oversizedDetails.type, "alert", "oversized backup must be rejected visibly");
    const firstOversizedDocument = await waitForDocumentState(
      testEnv, "ram_care_bookings", "e2e-oversized-atomic-0", false
    );
    assert.equal(firstOversizedDocument.exists, false,
      "oversized imports must not leave the first booking written before rejection");
    const oversizedQueue = await adminPage.evaluate(testUid =>
      localStorage.getItem("ram_care_v3_" + encodeURIComponent(testUid) + "_pending_operations"),
      backupAdminUid
    );
    assert.equal(oversizedQueue, null, "oversized imports must not mutate the offline queue");

    // Exercise encrypted backup import end-to-end: password dialog, decryption,
    // strict preflight, atomic split writes, and emulator persistence.
    const encryptedImportId = "e2e-encrypted-backup-import";
    const backupTimestamp = new Date().toISOString();
    const encryptedFixture = await encryptBackup({
      patients: [{
        id: encryptedImportId,
        name: "E2E Encrypted Import Patient",
        phone: "01000000995",
        branch: "فرع تجريبي",
        type: "تغذية علاجية",
        examFee: 100,
        stage: "موجّه للطبيب للكشف",
        medsCost: 0,
        history: "Synthetic backup history",
        diagnosis: "Synthetic backup diagnosis",
        clinicalNotes: "Synthetic backup clinical note",
        medicationPlan: "Synthetic backup medication plan",
        treatment: "Synthetic backup treatment plan",
        sessionsPlan: "Synthetic backup session plan",
        receptionNotes: "Synthetic backup note",
        payments: [{
          id: "e2e-backup-payment-001",
          amount: 25.5,
          date: "2026-12-09",
          method: "cash",
          createdAt: backupTimestamp,
          createdBy: backupAdminUid,
        }],
        balance: 74.5,
        createdAt: backupTimestamp,
        createdBy: backupAdminUid,
        updatedAt: backupTimestamp,
        updatedBy: backupAdminUid,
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
    const passwordDialog = adminPage.locator('dialog[aria-label="فك تشفير نسخة RAM CLINICS الاحتياطية"]');
    await passwordDialog.waitFor({ state: "visible", timeout: 10000 });
    await passwordDialog.locator('input[type="password"]').fill("E2E-Encrypted-Backup-Passphrase-2026!");
    await passwordDialog.getByRole("button", { name: "متابعة" }).click();
    const encryptedDialogDetails = await encryptedImportDialog;
    assert.equal(encryptedDialogDetails.type, "alert", "encrypted import should show a completion notice");
    assert.ok(encryptedDialogDetails.message.includes("حفظ جميع السجلات في عملية ذرّية واحدة"),
      "encrypted import should confirm that patients were written to the split collections");
    const encryptedImportedRecord = await waitForDocumentState(
      testEnv, "ram_care_patient_contacts", encryptedImportId, true
    );
    assert.equal(encryptedImportedRecord.name, "E2E Encrypted Import Patient");
    assert.equal(encryptedImportedRecord.data.phone, "01000000995");
    assert.equal(encryptedImportedRecord.data.diagnosis, undefined,
      "encrypted synthetic import must not unexpectedly include clinical detail");
    const encryptedAdminRecord = await waitForDocumentState(
      testEnv, "ram_care_patient_admin", encryptedImportId, true
    );
    assert.equal(encryptedAdminRecord.data.branch, "فرع تجريبي");
    const encryptedFinanceRecord = await waitForDocumentState(
      testEnv, "ram_care_patient_finance", encryptedImportId, true
    );
    assert.equal(encryptedFinanceRecord.data.examFee, 100);
    assert.equal(encryptedFinanceRecord.data.balance, 74.5);
    assert.equal(encryptedFinanceRecord.data.payments.length, 1);
    assert.equal(encryptedFinanceRecord.data.payments[0].id, "e2e-backup-payment-001");
    assert.equal(encryptedFinanceRecord.data.payments[0].amount, 25.5);

    const encryptedMedicalRecord = await waitForDocumentState(
      testEnv, "ram_care_patient_medical", encryptedImportId, true
    );
    assert.equal(encryptedMedicalRecord.data.diagnosis, "Synthetic backup diagnosis");
    assert.equal(encryptedMedicalRecord.data.clinicalNotes, "Synthetic backup clinical note");
    const encryptedTreatmentRecord = await waitForDocumentState(
      testEnv, "ram_care_patient_treatment", encryptedImportId, true
    );
    assert.equal(encryptedTreatmentRecord.data.medicationPlan, "Synthetic backup medication plan");
    assert.equal(encryptedTreatmentRecord.data.treatmentPlan, "Synthetic backup treatment plan");
    assert.equal(encryptedTreatmentRecord.data.sessionsPlan, "Synthetic backup session plan");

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
      bookings: [{
        id: "e2e-valid-backup-booking",
        name: "E2E Backup Booking",
        phone: "01000000997",
        branch: "فرع تجريبي",
        visitType: "follow-up",
        date: "2099-01-01",
        time: "10:00",
        status: "مؤكد",
        arrived: false,
        updatedAt: new Date().toISOString(),
      }],
      sessions: [{
        id: "e2e-valid-backup-session",
        patientName: "E2E Valid Import Patient",
        type: "PT",
        price: 100,
        doctor: "Dr Test",
        docPercent: 50,
        docShare: 50,
        date: "2099-01-01",
        status: "لم تتم بعد",
        updatedAt: new Date().toISOString(),
      }],
      subs: [],
      inventory: [],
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
    assert.ok(validDialogDetails.message.includes("حفظ جميع السجلات في عملية ذرّية واحدة"),
      "valid import notice should confirm the split-model persistence path");
    const importedRecord = await waitForDocumentState(
      testEnv, "ram_care_patient_contacts", validImportId, true
    );
    assert.equal(importedRecord.name, "E2E Valid Import Patient",
      "valid backup import should persist the synthetic patient record to the Firestore emulator");
    assert.equal(importedRecord.data.phone, "01000000996");
    assert.equal(importedRecord.data.diagnosis, undefined,
      "the synthetic valid import fixture should not unexpectedly include clinical detail");
    const importedAdminRecord = await waitForDocumentState(
      testEnv, "ram_care_patient_admin", validImportId, true
    );
    assert.equal(importedAdminRecord.data.branch, "فرع تجريبي");
    const importedFinanceRecord = await waitForDocumentState(
      testEnv, "ram_care_patient_finance", validImportId, true
    );
    assert.equal(importedFinanceRecord.data.examFee, 0);
    const importedBooking = await waitForDocumentState(
      testEnv, "ram_care_bookings", "e2e-valid-backup-booking", true
    );
    assert.equal(importedBooking.data.name, "E2E Backup Booking");
    assert.equal(importedBooking.data.id, undefined,
      "booking document IDs must remain Firestore document IDs, not payload fields");
    const importedSession = await waitForDocumentState(
      testEnv, "ram_care_sessions", "e2e-valid-backup-session", true
    );
    assert.equal(importedSession.data.patientName, "E2E Valid Import Patient");
    assert.equal(importedSession.data.docShare, 50);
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

    // A rollback must refuse the whole transaction if any imported document has
    // changed since restore. No sibling record may be deleted on a failed undo.
    await testEnv.withSecurityRulesDisabled(async context => {
      await updateDoc(doc(context.firestore(), "ram_care_sessions", "e2e-valid-backup-session"), {
        status: "changed-after-import",
      });
    });
    await adminPage.locator("#openDrawerBtn").click();
    await adminPage.locator('[data-tab="tabReports"]').click();
    const rejectedRollback = new Promise(resolve => {
      const onRollbackDialog = async dialog => {
        const details = { type: dialog.type(), message: dialog.message() };
        await dialog.accept();
        if (dialog.type() === "alert") {
          adminPage.off("dialog", onRollbackDialog);
          resolve(details);
        }
      };
      adminPage.on("dialog", onRollbackDialog);
    });
    await adminPage.locator("#rollbackBackupImportBtn").click();
    const rejectedRollbackDetails = await rejectedRollback;
    assert.equal(rejectedRollbackDetails.type, "alert");
    assert.ok(rejectedRollbackDetails.message.includes("تغيّر سجل واحد على الأقل"),
      "rollback should explain why the full undo was refused");
    assert.equal((await waitForDocumentState(testEnv, "ram_care_patient_contacts", validImportId, true)).exists, true,
      "a changed session must prevent deletion of the related imported patient");
    assert.equal((await waitForDocumentState(testEnv, "ram_care_bookings", "e2e-valid-backup-booking", true)).exists, true,
      "a failed rollback must leave imported bookings intact");

    // Restore the synthetic session to its exact imported payload, then verify that
    // an unchanged import can be fully rolled back atomically.
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), "ram_care_sessions", "e2e-valid-backup-session"), validBackup.sessions[0]);
    });
    const successfulRollback = new Promise(resolve => {
      const onRollbackDialog = async dialog => {
        const details = { type: dialog.type(), message: dialog.message() };
        await dialog.accept();
        if (dialog.type() === "alert") {
          adminPage.off("dialog", onRollbackDialog);
          resolve(details);
        }
      };
      adminPage.on("dialog", onRollbackDialog);
    });
    await adminPage.locator("#rollbackBackupImportBtn").click();
    const successfulRollbackDetails = await successfulRollback;
    assert.equal(successfulRollbackDetails.type, "alert");
    assert.ok(successfulRollbackDetails.message.includes("تم التراجع بنجاح"),
      "unchanged imported records should be rolled back together");
    for (const [collectionName, id] of [
      ["ram_care_patient_contacts", validImportId],
      ["ram_care_patient_admin", validImportId],
      ["ram_care_patient_finance", validImportId],
      ["ram_care_patient_medical", validImportId],
      ["ram_care_patient_treatment", validImportId],
      ["ram_care_patient_reception_notes", validImportId],
      ["ram_care_bookings", "e2e-valid-backup-booking"],
      ["ram_care_sessions", "e2e-valid-backup-session"],
    ]) {
      assert.equal((await waitForDocumentState(testEnv, collectionName, id, false)).exists, false,
        "successful rollback should remove imported synthetic document " + collectionName + "/" + id);
    }
    assert.equal((await waitForDocumentState(testEnv, "ram_care_bookings", "e2e-create-only-conflict-booking", true)).data.name,
      "Original Synthetic Booking", "rollback must never remove or replace the pre-existing conflict record");
    assert.equal(await adminPage.locator("#rollbackBackupImportBtn").isVisible(), false,
      "rollback button should disappear when the session undo journal is consumed");

    // Return to the patient workflow for the subsequent isolated lifecycle test.
    await adminPage.locator("#openDrawerBtn").click();
    await adminPage.locator('[data-tab="tabPatients"]').click();

    // Exercise the primary split-model patient lifecycle using synthetic data only:
    // create, verify all six documents, reload, edit, verify again, and reload once more.
    const lifecycleName = "E2E Split Patient Lifecycle";
    await adminPage.locator("#patName").fill(lifecycleName);
    await adminPage.locator("#patPhone").fill("01000000771");
    await adminPage.locator("#patAddress").fill("عنوان اختبار قبل التعديل");
    await adminPage.locator("#patAge").fill("31");
    await adminPage.locator("#patJob").fill("اختبار آلي");
    await adminPage.locator("#patHistory").fill("تاريخ مرضي تجريبي");
    await adminPage.locator("#patDiagnosis").fill("تشخيص تجريبي");
    await adminPage.locator("#patMedsCost").fill("35");
    await adminPage.locator("#patTreatment").fill("خطة علاج تجريبية");
    await adminPage.locator("#patReceptionNotes").fill("ملاحظة استقبال تجريبية");
    await adminPage.locator("#patExamFee").fill("120");
    await adminPage.locator("#patientForm button[type='submit']").click();
    await adminPage.waitForFunction(
      name => document.querySelector("#patientsList")?.textContent?.includes(name),
      lifecycleName,
      { timeout: 15000 }
    );
    const lifecyclePatient = await adminPage.evaluate(name => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(
        JSON.parse(localStorage.getItem("firebase:authUser:demo-ram-care-security-roles-test:[DEFAULT]") || "null")?.uid || ""
      ) + "_patients");
      if (raw) {
        try { return JSON.parse(raw).find(patient => patient?.name === name) || null; } catch {}
      }
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key || !key.endsWith("_patients") || !key.startsWith("ram_care_v3_")) continue;
        try {
          const match = JSON.parse(localStorage.getItem(key) || "[]").find(patient => patient?.name === name);
          if (match) return match;
        } catch {}
      }
      return null;
    }, lifecycleName);
    assert.ok(lifecyclePatient?.id, "new primary patient should have a stable ID in the account cache");
    const lifecycleCollections = [
      ["ram_care_patient_contacts", { name: lifecycleName, phone: "01000000771" }],
      ["ram_care_patient_admin", { address: "عنوان اختبار قبل التعديل", age: "31", job: "اختبار آلي" }],
      ["ram_care_patient_medical", { history: "تاريخ مرضي تجريبي", diagnosis: "تشخيص تجريبي" }],
      ["ram_care_patient_treatment", { treatmentPlan: "خطة علاج تجريبية" }],
      ["ram_care_patient_finance", { examFee: 120, medsCost: 35 }],
      ["ram_care_patient_reception_notes", { notes: "ملاحظة استقبال تجريبية" }],
    ];
    for (const [collectionName, expectedFields] of lifecycleCollections) {
      const saved = await waitForDocumentState(testEnv, collectionName, lifecyclePatient.id, true);
      for (const [field, expected] of Object.entries(expectedFields)) {
        assert.equal(saved.data[field], expected, collectionName + " should store " + field);
      }
    }

    await adminPage.reload({ waitUntil: "domcontentloaded" });
    await adminPage.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });
    await adminPage.waitForFunction(
      name => document.querySelector("#patientsList")?.textContent?.includes(name),
      lifecycleName,
      { timeout: 20000 }
    );
    await adminPage.locator('[data-edit-pat="' + lifecyclePatient.id + '"]').click();
    await adminPage.locator("#patAddress").fill("عنوان اختبار بعد التعديل");
    await adminPage.locator("#patDiagnosis").fill("تشخيص محدّث تجريبي");
    await adminPage.locator("#patientForm button[type='submit']").click();
    await waitForDocumentFields("ram_care_patient_admin", lifecyclePatient.id, {
      address: "عنوان اختبار بعد التعديل"
    });
    await waitForDocumentFields("ram_care_patient_medical", lifecyclePatient.id, {
      diagnosis: "تشخيص محدّث تجريبي"
    });

    await adminPage.reload({ waitUntil: "domcontentloaded" });
    await adminPage.locator("#ramLoginGate").waitFor({ state: "hidden", timeout: 20000 });
    await adminPage.waitForFunction(
      ({ name, diagnosis }) => {
        const list = document.querySelector("#patientsList")?.textContent || "";
        return list.includes(name) && list.includes(diagnosis);
      },
      { name: lifecycleName, diagnosis: "تشخيص محدّث تجريبي" },
      { timeout: 20000 }
    );

    assert.deepEqual(adminPageErrors, [], "import UI should not raise uncaught browser errors");
    await adminContext.close();
    adminContext = null;

    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    const pageErrors = [];
    const browserConsole = [];
    const browserDialogs = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") browserConsole.push(message.text());
    });
    page.on("dialog", async dialog => {
      browserDialogs.push({ type: dialog.type(), message: dialog.message() });
      if (dialog.type() === "confirm") await dialog.accept();
      else await dialog.dismiss();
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

    // The booking's server document can appear before the async save handler
    // finishes persisting its queue removal. Wait for a settled queue before
    // taking the browser offline, so this scenario tests only the queued delete.
    await waitForEmptyPendingQueue(page, uid);
    await context.setOffline(true);
    const offlineDeleteButton = page.locator('[data-del-bk="' + createdBooking.id + '"]');
    await offlineDeleteButton.click();
    await page.waitForFunction(
      name => !document.querySelector("#bookingsList")?.textContent?.includes(name),
      bookingName,
      { timeout: 10000 }
    ).catch(async error => {
      const state = await page.evaluate(staffUid => {
        const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_pending_operations");
        return { role: document.querySelector("#roleSelect")?.value, status: document.querySelector("#syncStatus")?.textContent,
          queue: raw ? JSON.parse(raw) : null, online: navigator.onLine,
          list: document.querySelector("#bookingsList")?.innerText || "" };
      }, uid);
      throw new Error("Offline delete did not update UI: " + JSON.stringify(state) + "; " + error.message);
    });
    const deleteQueue = await page.evaluate(staffUid => {
      const raw = localStorage.getItem("ram_care_v3_" + encodeURIComponent(staffUid) + "_pending_operations");
      return raw ? JSON.parse(raw) : null;
    }, uid);
    assert.equal(deleteQueue?.ownerUid, uid, "delete operation must remain bound to the staff UID");
    assert.ok(deleteQueue?.operations?.some(operation =>
      operation.op === "delete" && operation.type === "bookings" && operation.id === createdBooking.id
    ), "offline booking delete must be queued");
    assert.ok(await waitForDocumentState(testEnv, "ram_care_bookings", createdBooking.id, true),
      "server record must not be deleted before reconnection");

    await context.setOffline(false);
    await page.waitForFunction(() => navigator.onLine, undefined, { timeout: 10000 });
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    try {
      await waitForDocumentState(testEnv, "ram_care_bookings", createdBooking.id, false);
    } catch (error) {
      const syncDiagnostics = await page.evaluate(staffUid => {
        const queueKey = "ram_care_v3_" + encodeURIComponent(staffUid) + "_pending_operations";
        const queueRaw = localStorage.getItem(queueKey);
        return {
          status: document.querySelector("#syncStatus")?.textContent || "",
          online: navigator.onLine,
          queue: queueRaw ? JSON.parse(queueRaw) : null,
          bookingStillRendered: document.querySelector("#bookingsList")?.innerText.includes("E2E Offline Delete Booking") || false,
        };
      }, uid);
      const serverState = await fetchEmulatorDocument("ram_care_bookings", createdBooking.id);
      throw new Error("Offline booking delete did not sync. diagnostics=" + JSON.stringify(syncDiagnostics)
        + " serverState=" + JSON.stringify(serverState)
        + " browserConsole=" + JSON.stringify(browserConsole)
        + " pageErrors=" + JSON.stringify(pageErrors)
        + " cause=" + error.message);
    }
    await waitForEmptyPendingQueue(page, uid);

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
    const afterReadinessWithdrawal = await secondPage.locator("#patientsList").innerText();
    assert.ok(!afterReadinessWithdrawal.includes("E2E Second Account Patient"),
      "the patient list must no longer render staff records if approved-data readiness is withdrawn; rendered list=" + afterReadinessWithdrawal);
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
