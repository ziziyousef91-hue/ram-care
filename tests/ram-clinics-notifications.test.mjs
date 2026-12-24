import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  validateApprovedAndroidFirebaseConfig,
  hasEnabledFirebaseInstallationIds,
} from "../mobile/scripts/android-fcm-config-validation.mjs";
import { buildNotificationEventId, handleRamClinicsApiRequest } from "../public/ram-clinics-api.js";

const APPROVED_ORIGIN = "https://ram-clinics-ui.pages.dev";

test("notification event IDs are deterministic for retries and scoped to the recipient", async () => {
  const first = await buildNotificationEventId("new-booking", "synthetic-booking-id", "synthetic-user-a");
  const retry = await buildNotificationEventId("new-booking", "synthetic-booking-id", "synthetic-user-a");
  const otherRecipient = await buildNotificationEventId("new-booking", "synthetic-booking-id", "synthetic-user-b");
  assert.equal(first, retry);
  assert.notEqual(first, otherRecipient);
  assert.match(first, /^evt_[a-f0-9]{64}$/u);
  assert.notEqual(first, await buildNotificationEventId("booking-status", "synthetic-booking-id", "synthetic-user-a"));
});

test("notification backend stays closed unless the owner enables the Worker backend", async () => {
  const request = new Request(APPROVED_ORIGIN + "/api/ram-clinics/health", { method: "GET" });
  const response = await handleRamClinicsApiRequest(request, {
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "false",
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.projectId, "ram-clinics-f55dd");
  assert.equal(result.ready, false);
  assert.equal(result.bookingReady, false);
  assert.equal(result.readinessScope, "configuration-only");
});

test("session notification callable returns unavailable without touching Firebase while backend is disabled", async () => {
  const request = new Request(APPROVED_ORIGIN + "/api/ram-clinics/callable/notifySessionAssigned", {
    method: "POST",
    headers: {
      origin: APPROVED_ORIGIN,
      authorization: "Bearer synthetic-token-not-used-while-disabled",
      "content-type": "application/json",
    },
    body: JSON.stringify({ data: { sessionId: "ses_synthetic" } }),
  });
  const response = await handleRamClinicsApiRequest(request, {
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "false",
  });
  assert.equal(response.status, 503);
  const result = await response.json();
  assert.equal(result.error?.code, "unavailable");
});

test("phone notification copy and FCM payload stay generic and non-clinical", async () => {
  const source = await readFile(new URL("../public/ram-clinics-api.js", import.meta.url), "utf8");
  const copyStart = source.indexOf("const PUSH_NOTIFICATION_COPY");
  const copyEnd = source.indexOf("async function sendFcmNotification", copyStart);
  assert.ok(copyStart >= 0 && copyEnd > copyStart, "server-authored notification copy must exist");
  const copy = source.slice(copyStart, copyEnd);
  assert.match(copy, /sessionAssigned/);
  assert.match(copy, /bookingUpdated/);
  assert.doesNotMatch(copy, /patientName|diagnosis|clinicalNotes|treatmentPlan/);

  const senderStart = source.indexOf("async function sendFcmNotification");
  const senderEnd = source.indexOf("async function createAndDeliverUserNotification", senderStart);
  const sender = source.slice(senderStart, senderEnd);
  assert.match(sender, /notification:\s*\{\s*title:\s*copy\.title,\s*body:\s*copy\.body/);
  assert.doesNotMatch(sender, /patientName|diagnosis|clinicalNotes|treatmentPlan/);
});

test("session assignment notification is a trusted-admin callable, not a client notification write", async () => {
  const source = await readFile(new URL("../public/ram-clinics-api.js", import.meta.url), "utf8");
  assert.match(source, /case "notifySessionAssigned": return notifySessionAssigned\(env, tokenClaims, data\)/);
  const start = source.indexOf("async function notifySessionAssigned");
  const next = source.indexOf("async function safelyNotifyLinkedPatientOfBookingStatus", start);
  assert.ok(start >= 0 && next > start, "trusted session notification handler must exist");
  assert.match(source.slice(start, next), /await requireCurrentAdmin\(env, claims\)/);
  assert.match(source.slice(start, next), /validSessionRecord\(data\.sessionId, session\.data\)/);
});


test("native push setup uses the documented Capacitor Firebase Messaging support API", async () => {
  const source = await readFile(new URL("../public/ram-clinics-notifications.js", import.meta.url), "utf8");
  assert.match(source, /messaging\.isSupported\(\)/);
  assert.match(source, /support\?\.isSupported/);
  assert.doesNotMatch(source, /messaging\.isAvailable\(\)/);
});

test("Android native messaging configuration passes the existing release safety gate", async () => {
  // Run the release-config checker from CI so push changes cannot silently break
  // the guarded Android build configuration.
  await import("../mobile/scripts/check-native-release.mjs");
});


test("test-push callable never accepts a client-supplied FCM token or another UID", async () => {
  const source = await readFile(new URL("../public/ram-clinics-api.js", import.meta.url), "utf8");
  const start = source.indexOf("async function sendTestPushToMyDevice");
  const end = source.indexOf("async function safelyNotifyStaffOfNewBooking", start);
  assert.ok(start >= 0 && end > start, "the safe test-push handler must exist");
  const handler = source.slice(start, end);
  assert.match(handler, /await requireCurrentAdmin\(env, claims\)/);
  assert.ok(handler.includes('"ram_care_push_tokens/" + actor.uid + "/devices/" + data.deviceId'));
  assert.match(handler, /onlyKeys\(data, \["deviceId"\]\)/);
  assert.doesNotMatch(handler, /data\.uid|data\.recipientUid/);
  assert.match(source, /case "sendTestPushToMyDevice": return sendTestPushToMyDevice\(env, tokenClaims, data\)/);
});

test("push test UI sends only the saved device ID after checking verified admin claims", async () => {
  const source = await readFile(new URL("../public/ram-clinics-notifications.js", import.meta.url), "utf8");
  const start = source.indexOf("async function sendTestPush()");
  const end = source.indexOf("async function loadNativeMessaging()", start);
  assert.ok(start >= 0 && end > start, "the user-triggered test push action must exist");
  const handler = source.slice(start, end);
  assert.match(handler, /tokenResult\.claims\?\.admin !== true/);
  assert.match(handler, /tokenResult\.claims\?\.email_verified !== true/);
  assert.match(handler, /JSON\.stringify\(\{ data: \{ deviceId: device\.deviceId \} \}\)/);
  assert.doesNotMatch(handler, /token:\s*device|recipientUid|patientName|diagnosis/);
});

test("notification module selects the native plugin version compatible with each shell", async () => {
  const source = await readFile(new URL("../public/ram-clinics-notifications.js", import.meta.url), "utf8");
  const mobile = JSON.parse(await readFile(new URL("../mobile/package.json", import.meta.url), "utf8"));
  const ios = JSON.parse(await readFile(new URL("../mobile/ios-shell/package.json", import.meta.url), "utf8"));
  assert.equal(mobile.dependencies?.["@capacitor-firebase/messaging"], "9.0.0");
  assert.equal(ios.dependencies?.["@capacitor-firebase/messaging"], "8.7.0");
  assert.ok(source.includes('const pluginVersion = platform === "ios" ? "8.7.0" : "9.0.0";'));
  assert.ok(source.includes("messaging.isSupported()"));
  assert.ok(source.includes("messaging.getToken()"));
});


test("test push endpoint stays disabled with the Worker backend flag off", async () => {
  const request = new Request(APPROVED_ORIGIN + "/api/ram-clinics/callable/sendTestPushToMyDevice", {
    method: "POST",
    headers: {
      origin: APPROVED_ORIGIN,
      authorization: "Bearer synthetic-token-never-validated-while-disabled",
      "content-type": "application/json",
    },
    body: JSON.stringify({ data: { deviceId: "synthetic-device-id" } }),
  });
  const response = await handleRamClinicsApiRequest(request, {
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "false",
  });
  assert.equal(response.status, 503);
  const result = await response.json();
  assert.equal(result.error?.code, "unavailable");
});

test("FCM send uses a dedicated credential with only the messaging OAuth scope", async () => {
  const source = await readFile(new URL("../public/ram-clinics-api.js", import.meta.url), "utf8");
  const parserStart = source.indexOf("function parseFcmServiceAccount(env)");
  const tokenStart = source.indexOf("async function googleFcmAccessToken(env)");
  const senderStart = source.indexOf("async function sendFcmNotification(env, token, copy)");
  const senderEnd = source.indexOf("async function createAndDeliverUserNotification", senderStart);
  assert.ok(parserStart >= 0 && tokenStart > parserStart && senderStart > tokenStart && senderEnd > senderStart);
  const parser = source.slice(parserStart, tokenStart);
  const token = source.slice(tokenStart, senderStart);
  const sender = source.slice(senderStart, senderEnd);
  assert.match(parser, /RAM_CLINICS_FCM_SERVICE_ACCOUNT_JSON/);
  assert.match(parser, /account\.project_id !== APPROVED_PROJECT_ID/);
  assert.match(token, /https:\/\/www\.googleapis\.com\/auth\/firebase\.messaging/);
  assert.doesNotMatch(token, /https:\/\/www\.googleapis\.com\/auth\/datastore/);
  assert.match(sender, /await googleFcmAccessToken\(env\)/);
  assert.doesNotMatch(sender, /await googleAccessToken\(env\)/);
});


test("Android setup keeps FCM token API compatible until a coordinated FID migration", async () => {
  const source = await readFile(new URL("../public/ram-clinics-notifications.js", import.meta.url), "utf8");
  const manifestGate = await readFile(new URL("../mobile/scripts/check-android-generated-config.mjs", import.meta.url), "utf8");
  const manifestValidation = await readFile(new URL("../mobile/scripts/android-fcm-config-validation.mjs", import.meta.url), "utf8");
  const guide = await readFile(new URL("../NOTIFICATIONS-SETUP.md", import.meta.url), "utf8");
  assert.ok(source.includes("messaging.getToken()"));
  assert.ok(source.includes("messaging.deleteToken()"));
  assert.ok(source.includes('messaging.addListener("tokenReceived"'));
  assert.ok(manifestGate.includes("hasEnabledFirebaseInstallationIds(manifest)"));
  assert.ok(manifestGate.includes("Firebase Installation IDs must stay disabled"));
  assert.ok(manifestValidation.includes("firebase_messaging_installation_id_enabled"));
  assert.match(guide, /do not enable Firebase Installation IDs/i);
  assert.ok(guide.includes("message.token"));
});


test("Capacitor config enables explicit foreground notification presentation", async () => {
  const capacitor = JSON.parse(await readFile(new URL("../mobile/capacitor.config.json", import.meta.url), "utf8"));
  assert.deepEqual(capacitor.plugins?.FirebaseMessaging?.presentationOptions, ["alert", "badge", "sound"]);
});

test("tapping a push notification opens the inbox panel", async () => {
  const source = await readFile(new URL("../public/ram-clinics-notifications.js", import.meta.url), "utf8");
  const start = source.indexOf('messaging.addListener("notificationActionPerformed"');
  const end = source.indexOf("}", start);
  assert.ok(start >= 0 && end > start);
  assert.match(source.slice(start, start + 450), /ensurePanel\(\)/);
  assert.match(source.slice(start, start + 450), /target\.hidden = false/);
});


test("approved Firebase Android configuration rejects wrong project, project number, or package ID", () => {
  const valid = {
    project_info: {
      project_id: "ram-clinics-f55dd",
      project_number: "571061190162",
    },
    client: [{
      client_info: {
        android_client_info: {
          package_name: "com.ramclinics.app",
        },
      },
    }],
  };
  assert.equal(validateApprovedAndroidFirebaseConfig(valid), true);
  assert.throws(() => validateApprovedAndroidFirebaseConfig({
    ...valid,
    project_info: { ...valid.project_info, project_id: "wrong-project" },
  }), /approved production project/);
  assert.throws(() => validateApprovedAndroidFirebaseConfig({
    ...valid,
    project_info: { ...valid.project_info, project_number: "000000000000" },
  }), /approved project number/);
  assert.throws(() => validateApprovedAndroidFirebaseConfig({
    ...valid,
    client: [{ client_info: { android_client_info: { package_name: "com.example.app" } } }],
  }), /approved Android package ID/);
});

test("Android manifest guard detects enabled Firebase Installation IDs regardless of attribute order", () => {
  const metadataNameFirst = '<meta-data android:name="firebase_messaging_installation_id_enabled" android:value="true" />';
  const metadataValueFirst = '<meta-data android:value="true" android:name="firebase_messaging_installation_id_enabled" />';
  const disabled = '<meta-data android:name="firebase_messaging_installation_id_enabled" android:value="false" />';
  assert.equal(hasEnabledFirebaseInstallationIds(metadataNameFirst), true);
  assert.equal(hasEnabledFirebaseInstallationIds(metadataValueFirst), true);
  assert.equal(hasEnabledFirebaseInstallationIds(disabled), false);
  assert.equal(hasEnabledFirebaseInstallationIds('<manifest />'), false);
});

test("signed store release refuses to run until the owner explicitly approves the package ID", () => {
  const checker = fileURLToPath(new URL("../mobile/scripts/check-native-release.mjs", import.meta.url));
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  const baseEnv = {
    ...process.env,
    REQUIRE_NATIVE_RELEASE_APPROVAL: "true",
  };
  const rejected = spawnSync(process.execPath, [checker], {
    cwd,
    encoding: "utf8",
    env: { ...baseEnv, ANDROID_PACKAGE_ID_OWNER_APPROVED: "" },
  });
  assert.notEqual(rejected.status, 0, "release checker should fail without explicit owner approval");
  assert.match(rejected.stderr + rejected.stdout, /owner-approved GitHub Actions variable/);

  const approved = spawnSync(process.execPath, [checker], {
    cwd,
    encoding: "utf8",
    env: { ...baseEnv, ANDROID_PACKAGE_ID_OWNER_APPROVED: "com.ramclinics.app" },
  });
  assert.equal(approved.status, 0, approved.stderr + approved.stdout);
});


test("native cold start installs the notification action listener before waiting for Auth", async () => {
  const source = await readFile(new URL("../public/ram-clinics-notifications.js", import.meta.url), "utf8");
  const nativeStart = source.indexOf("// Register the tap handler on native launch");
  const authStart = source.indexOf("onAuthStateChanged(auth, user =>", nativeStart);
  assert.ok(nativeStart >= 0 && authStart > nativeStart);
  const boot = source.slice(nativeStart, authStart);
  assert.match(boot, /window\.Capacitor\?\.isNativePlatform\?\.\(\)/);
  assert.match(boot, /loadNativeMessaging\(\)\.then\(async messaging =>/);
  assert.match(boot, /ensureNativePushListeners\(messaging\)/);
  assert.match(source, /registeredDevice\?\.uid === activeUid/);
});


test("notification inbox and push setup copy is covered by the app-level bilingual language dictionary", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const moduleSource = await readFile(new URL("../public/ram-clinics-notifications.js", import.meta.url), "utf8");
  const requiredTranslations = [
  [
    "الإشعارات / Notifications",
    "Notifications"
  ],
  [
    "مركز الإشعارات",
    "Notification center"
  ],
  [
    "يرجى تسجيل الدخول لعرض إشعارات الحساب.",
    "Sign in to view your account notifications."
  ],
  [
    "إشعارات شاشة القفل اختيارية وتعمل بعد تفعيلها على التطبيق المثبت.",
    "Lock-screen notifications are optional and work after enabling them in the installed app."
  ],
  [
    "تفعيل إشعارات شاشة الموبايل",
    "Enable phone notifications"
  ],
  [
    "جارٍ تفعيل الإشعارات…",
    "Enabling notifications…"
  ],
  [
    "إرسال إشعار اختبار",
    "Send test notification"
  ],
  [
    "تعذر تحميل الإشعارات. يرجى التأكد من اعتماد قواعد الإشعارات ثم إعادة المحاولة.",
    "Could not load notifications. Confirm the notification rules are approved, then try again."
  ],
  [
    "لا توجد إشعارات جديدة حاليًا.",
    "There are no new notifications right now."
  ],
  [
    "تحديث جديد",
    "New update"
  ],
  [
    "لديك تحديث جديد.",
    "You have a new update."
  ],
  [
    "تحديد كمقروء",
    "Mark as read"
  ],
  [
    "مقروء",
    "Read"
  ],
  [
    "يرجى تفعيل إشعارات الهاتف لهذا الحساب أولًا.",
    "Enable phone notifications for this account first."
  ],
  [
    "جارٍ إرسال إشعار اختبار إلى جهازك…",
    "Sending a test notification to your device…"
  ],
  [
    "تم إرسال إشعار الاختبار. يرجى التحقق من شاشة الهاتف؛ وقد يتأخر وصوله قليلًا.",
    "Test notification sent. Check your phone; delivery may take a moment."
  ],
  [
    "تعذر تأكيد إرسال إشعار الاختبار. يرجى التأكد من تفعيل خدمة الخادم وصلاحية إرسال FCM.",
    "Could not confirm the test notification. Check that the server service and FCM sending permission are enabled."
  ],
  [
    "إشعارات شاشة القفل تحتاج تطبيق RAM CLINICS المثبت؛ نسخة المتصفح تحتاج إعداد Web Push منفصلًا.",
    "Lock-screen notifications require the installed RAM CLINICS app; the browser version needs separate Web Push setup."
  ],
  [
    "جارٍ التحقق من دعم الجهاز والإذن…",
    "Checking device support and permission…"
  ],
  [
    "لم يتم منح إذن الإشعارات. يمكنك تفعيله لاحقًا من إعدادات الموبايل.",
    "Notification permission was not granted. You can enable it later in your phone settings."
  ],
  [
    "تم حفظ الجهاز لهذا الحساب. ستصل فقط الإشعارات العامة المسموح بها.",
    "This device is registered for this account. Only permitted general notifications will be delivered."
  ],
  [
    "تعذر تفعيل إشعارات الهاتف. يلزم إعداد Firebase لتطبيق Android/ iOS ثم إعادة بناء التطبيق.",
    "Could not enable phone notifications. Firebase must be configured for Android/iOS, then the app rebuilt."
  ],
  [
    "تعذر تحديث تسجيل جهاز الإشعارات. يرجى فتح مركز الإشعارات وإعادة المحاولة.",
    "Could not refresh this device's notification registration. Open the notification center and try again."
  ]
];
  for (const [arabic, english] of requiredTranslations) {
    assert.ok(
      html.includes(JSON.stringify([arabic, english])),
      `Missing notification translation: ${arabic}`,
    );
  }
  assert.match(moduleSource, /setAttribute\("aria-label", "مركز الإشعارات"\)/);
  assert.match(html, /new MutationObserver\(mutations =>/);
  assert.match(html, /ramTranslateElement\(node\)/);
});
