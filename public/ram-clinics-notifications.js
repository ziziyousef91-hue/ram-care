import { getApps } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, getIdTokenResult
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import {
  getFirestore, collection, query, where, limit, onSnapshot,
  updateDoc, doc, serverTimestamp, setDoc, deleteDoc
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

const button = document.getElementById("ramNotificationsButton");
const unreadBadge = document.getElementById("ramNotificationsUnread");
if (button && getApps().length) {
  const app = getApps()[0];
  const auth = getAuth(app);
  const db = getFirestore(app);
  let unsubscribe = null;
  let activeUid = null;
  let records = [];
  let panel = null;
  let lastError = "";
  let nativeMessaging = null;
  let tokenListener = null;
  let actionListener = null;
  let pushOptInUid = null;
  let registeredDevice = null;
  let pushSetupBusy = false;
  let isVerifiedAdmin = false;
  let authGeneration = 0;
  let pushSetupMessage = "إشعارات شاشة القفل اختيارية وتعمل بعد تفعيلها على التطبيق المثبت.";

  const escapeText = value => String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);

  function ensurePanel() {
    if (panel) return panel;
    panel = document.createElement("section");
    panel.id = "ramNotificationsPanel";
    panel.hidden = true;
    panel.setAttribute("aria-label", "مركز الإشعارات");
    panel.style.cssText = "position:fixed;z-index:1001;top:90px;inset-inline-end:12px;width:min(420px,calc(100vw - 24px));max-height:70vh;overflow:auto;padding:16px;border:1px solid var(--border);border-radius:16px;background:var(--card);color:var(--text);box-shadow:0 16px 48px #0007";
    document.body.appendChild(panel);
    return panel;
  }

  function render() {
    unreadBadge.textContent = String(records.filter(item => !item.readAt).length);
    const target = ensurePanel();
    if (!activeUid) {
      target.innerHTML = "<p>يرجى تسجيل الدخول لعرض إشعارات الحساب.</p>";
      return;
    }

    const pushSetup = '<section style="padding:10px 0;border-bottom:1px solid var(--border)">' +
      '<button id="ramEnablePushButton" type="button"' + (pushSetupBusy ? " disabled" : "") + '>' +
      (pushSetupBusy ? "جارٍ تفعيل الإشعارات…" : "تفعيل إشعارات شاشة الموبايل") +
      '</button>' +
      (isVerifiedAdmin && registeredDevice?.uid === activeUid
        ? '<button id="ramTestPushButton" type="button" style="margin-inline-start:6px"' + (pushSetupBusy ? " disabled" : "") + '>إرسال إشعار اختبار</button>'
        : '') +
      '<p id="ramPushStatus" role="status" aria-live="polite" style="margin:6px 0;overflow-wrap:anywhere">' +
      escapeText(pushSetupMessage) + '</p></section>';

    let listMarkup = "";
    if (lastError) {
      listMarkup = "<p>تعذر تحميل الإشعارات. يرجى التأكد من اعتماد قواعد الإشعارات ثم إعادة المحاولة.</p>";
    } else if (!records.length) {
      listMarkup = "<p>لا توجد إشعارات جديدة حاليًا.</p>";
    } else {
      listMarkup = records.map(item => {
        const title = escapeText(item.title || "تحديث جديد");
        const body = escapeText(item.body || "لديك تحديث جديد.");
        const date = item.createdAt?.toDate ? escapeText(item.createdAt.toDate().toLocaleString()) : "";
        const unread = !item.readAt;
        return '<article style="padding:10px 0;border-bottom:1px solid var(--border)"><strong>' + title + '</strong><p style="margin:4px 0;overflow-wrap:anywhere">' + body + '</p><small>' + date + '</small>' +
          (unread ? ' <button type="button" data-read-id="' + escapeText(item.id) + '">تحديد كمقروء</button>' : ' <span>مقروء</span>') + '</article>';
      }).join("");
    }

    target.innerHTML = "<h3>الإشعارات / Notifications</h3>" + pushSetup + listMarkup;
    const pushButton = target.querySelector("#ramEnablePushButton");
    if (pushButton) pushButton.addEventListener("click", enableNativePush);
    const testPushButton = target.querySelector("#ramTestPushButton");
    if (testPushButton) testPushButton.addEventListener("click", sendTestPush);
    target.querySelectorAll("[data-read-id]").forEach(control => control.addEventListener("click", async () => {
      const id = control.getAttribute("data-read-id");
      if (!activeUid || !id || !records.some(item => item.id === id && !item.readAt)) return;
      control.disabled = true;
      try {
        await updateDoc(doc(db, "ram_care_notifications", id), { readAt: serverTimestamp() });
      } catch (error) {
        console.warn("RAM CLINICS notification read update failed:", error);
        control.disabled = false;
      }
    }));
  }

  async function sendTestPush() {
    const user = auth.currentUser;
    const device = registeredDevice;
    if (!user || !activeUid || user.uid !== activeUid || !device || device.uid !== user.uid || pushSetupBusy) {
      pushSetupMessage = "يرجى تفعيل إشعارات الهاتف لهذا الحساب أولًا.";
      render();
      return;
    }
    pushSetupBusy = true;
    pushSetupMessage = "جارٍ إرسال إشعار اختبار إلى جهازك…";
    render();
    const generation = authGeneration;
    try {
      const tokenResult = await getIdTokenResult(user, true);
      if (generation !== authGeneration || auth.currentUser?.uid !== user.uid
        || tokenResult.claims?.admin !== true || tokenResult.claims?.email_verified !== true) {
        throw new Error("admin_verification_required");
      }
      const response = await fetch("/api/ram-clinics/callable/sendTestPushToMyDevice", {
        method: "POST",
        headers: {
          authorization: "Bearer " + await user.getIdToken(),
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ data: { deviceId: device.deviceId } }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.data?.success !== true) {
        throw new Error(payload?.error?.message || "push_test_failed");
      }
      pushSetupMessage = "تم إرسال إشعار الاختبار. يرجى التحقق من شاشة الهاتف؛ وقد يتأخر وصوله قليلًا.";
    } catch (error) {
      console.warn("RAM CLINICS push test failed:", error);
      pushSetupMessage = error?.message && !["push_test_failed", "admin_verification_required"].includes(error.message)
        ? String(error.message).slice(0, 220)
        : "تعذر تأكيد إرسال إشعار الاختبار. يرجى التأكد من تفعيل خدمة الخادم وصلاحية إرسال FCM.";
    } finally {
      if (generation === authGeneration && auth.currentUser?.uid === user.uid) {
        pushSetupBusy = false;
        render();
      }
    }
  }

  async function loadNativeMessaging() {
    if (nativeMessaging) return nativeMessaging;
    // Keep the native bridge optional in the browser/PWA; the source app remains
    // usable when push setup or Google Play services are unavailable.
    const platform = window.Capacitor?.getPlatform?.();
    if (!["android", "ios"].includes(platform)) {
      throw new Error("native_platform_not_supported");
    }
    // Android's release shell uses Capacitor 9; the isolated iOS preview shell uses
    // Capacitor 8 so it can compile on the standard macOS 26/Xcode 26 runner.
    const pluginVersion = platform === "ios" ? "8.7.0" : "9.0.0";
    const moduleUrl = "https://cdn.jsdelivr.net/npm/@capacitor-firebase/messaging@" + pluginVersion + "/+esm";
    const loaded = await import(moduleUrl);
    if (!loaded?.FirebaseMessaging) throw new Error("messaging_plugin_unavailable");
    nativeMessaging = loaded.FirebaseMessaging;
    return nativeMessaging;
  }

  async function ensureNativePushListeners(messaging) {
    if (!tokenListener) {
      tokenListener = await messaging.addListener("tokenReceived", event => {
        if (event?.token && activeUid && pushOptInUid === activeUid) {
          void saveNativeToken(activeUid, event.token).catch(error => {
            console.warn("RAM CLINICS push token refresh failed:", error);
            pushSetupMessage = "تعذر تحديث تسجيل جهاز الإشعارات. يرجى فتح مركز الإشعارات وإعادة المحاولة.";
            render();
          });
        }
      });
    }
    if (!actionListener) {
      actionListener = await messaging.addListener("notificationActionPerformed", () => {
        const target = ensurePanel();
        target.hidden = false;
        button.setAttribute("aria-expanded", "true");
        render();
      });
    }
  }

  async function saveNativeToken(uid, token) {
    if (!uid || uid !== activeUid || uid !== pushOptInUid || typeof token !== "string" || !token.trim()) return;
    const platform = window.Capacitor?.getPlatform?.();
    if (!["android", "ios"].includes(platform)) return;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const deviceId = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    await setDoc(doc(db, "ram_care_push_tokens", uid, "devices", deviceId), {
      ownerUid: uid,
      token,
      platform,
      updatedAt: serverTimestamp(),
    }, { merge: true });
    registeredDevice = { uid, deviceId };
    try { localStorage.setItem("ram_clinics_push_device_" + uid, deviceId); } catch {}
    pushSetupMessage = "تم حفظ الجهاز لهذا الحساب. ستصل فقط الإشعارات العامة المسموح بها.";
    render();
  }

  async function enableNativePush() {
    const uid = activeUid;
    if (!uid || pushSetupBusy) return;
    if (!window.Capacitor?.isNativePlatform?.()) {
      pushSetupMessage = "إشعارات شاشة القفل تحتاج تطبيق RAM CLINICS المثبت؛ نسخة المتصفح تحتاج إعداد Web Push منفصلًا.";
      render();
      return;
    }
    pushSetupBusy = true;
    pushSetupMessage = "جارٍ التحقق من دعم الجهاز والإذن…";
    render();
    try {
      const messaging = await loadNativeMessaging();
      const support = await messaging.isSupported();
      if (!support?.isSupported) throw new Error("push_service_unavailable");
      const currentPermission = await messaging.checkPermissions();
      const permission = currentPermission?.receive === "granted"
        ? currentPermission
        : await messaging.requestPermissions();
      if (permission?.receive !== "granted") {
        pushSetupMessage = "لم يتم منح إذن الإشعارات. يمكنك تفعيله لاحقًا من إعدادات الموبايل.";
        return;
      }
      pushOptInUid = uid;
      await ensureNativePushListeners(messaging);
      const result = await messaging.getToken();
      await saveNativeToken(uid, result?.token);
    } catch (error) {
      console.warn("RAM CLINICS native push setup failed:", error);
      pushSetupMessage = "تعذر تفعيل إشعارات الهاتف. يلزم إعداد Firebase لتطبيق Android/ iOS ثم إعادة بناء التطبيق.";
    } finally {
      pushSetupBusy = false;
      render();
    }
  }

  // Called before Firebase Auth signs out so the token can be removed while the
  // user is still authenticated. This avoids delivering private account alerts
  // to a device after the user intentionally signs out.
  window.RAM_CLINICS_PUSH_CLEANUP = async uid => {
    if (!uid) {
      pushOptInUid = null;
      return;
    }
    let device = registeredDevice?.uid === uid ? registeredDevice : null;
    if (!device) {
      try {
        const savedDeviceId = localStorage.getItem("ram_clinics_push_device_" + uid);
        if (savedDeviceId && /^[a-f0-9]{64}$/u.test(savedDeviceId)) device = { uid, deviceId: savedDeviceId };
      } catch {}
    }
    if (device) {
      try {
        await deleteDoc(doc(db, "ram_care_push_tokens", uid, "devices", device.deviceId));
      } catch (error) {
        console.warn("RAM CLINICS could not remove the signed-out device registration:", error);
      }
    }
    if (window.Capacitor?.isNativePlatform?.()) {
      try {
        const messaging = nativeMessaging || await loadNativeMessaging();
        await messaging.deleteToken();
      } catch (error) {
        console.warn("RAM CLINICS could not delete the device FCM token:", error);
      }
    }
    try { localStorage.removeItem("ram_clinics_push_device_" + uid); } catch {}
    if (registeredDevice?.uid === uid) registeredDevice = null;
    pushOptInUid = null;
  };

  button.addEventListener("click", () => {
    const target = ensurePanel();
    target.hidden = !target.hidden;
    button.setAttribute("aria-expanded", String(!target.hidden));
    if (!target.hidden) render();
  });

  document.addEventListener("click", event => {
    if (!panel || panel.hidden || panel.contains(event.target) || button.contains(event.target)) return;
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
  });

  // Register the tap handler on native launch, before waiting for Auth, so a
  // push tapped while the app was closed can open the inbox after cold start.
  if (window.Capacitor?.isNativePlatform?.()) {
    void loadNativeMessaging().then(async messaging => {
      await ensureNativePushListeners(messaging);
    }).catch(error => {
      console.warn("RAM CLINICS native notification listener setup failed:", error);
    });
  }

  onAuthStateChanged(auth, user => {
    authGeneration += 1;
    const generation = authGeneration;
    if (unsubscribe) unsubscribe();
    unsubscribe = null;
    isVerifiedAdmin = false;
    const nextUid = user?.uid || null;
    const previousUid = activeUid;
    if (previousUid && previousUid !== nextUid) {
      // The explicit sign-out path deletes the registration before Auth changes.
      // If Auth changes externally or expires, invalidate the local FCM token so
      // this device does not keep displaying the previous account's alerts.
      if (registeredDevice?.uid === previousUid || pushOptInUid === previousUid) {
        void window.RAM_CLINICS_PUSH_CLEANUP?.(previousUid);
      }
      pushOptInUid = null;
    }
    activeUid = nextUid;
    records = [];
    lastError = "";
    pushSetupBusy = false;
    pushSetupMessage = "إشعارات شاشة القفل اختيارية وتعمل بعد تفعيلها على التطبيق المثبت.";
    if (activeUid) {
      try {
        const savedDeviceId = localStorage.getItem("ram_clinics_push_device_" + activeUid);
        registeredDevice = savedDeviceId && /^[a-f0-9]{64}$/u.test(savedDeviceId)
          ? { uid: activeUid, deviceId: savedDeviceId }
          : null;
      } catch { registeredDevice = null; }
    } else {
      registeredDevice = null;
    }
    if (!activeUid) {
      if (panel) panel.hidden = true;
      button.hidden = true;
      button.setAttribute("aria-expanded", "false");
      render();
      return;
    }
    if (registeredDevice?.uid === activeUid && window.Capacitor?.isNativePlatform?.()) {
      pushOptInUid = activeUid;
      void loadNativeMessaging().then(async messaging => {
        if (generation !== authGeneration || auth.currentUser?.uid !== activeUid) return;
        await ensureNativePushListeners(messaging);
      }).catch(error => {
        console.warn("RAM CLINICS could not restore native notification listeners:", error);
      });
    }
    button.hidden = false;
    render();
    void getIdTokenResult(user).then(tokenResult => {
      if (generation !== authGeneration || auth.currentUser?.uid !== user.uid) return;
      isVerifiedAdmin = tokenResult.claims?.admin === true && tokenResult.claims?.email_verified === true;
      render();
    }).catch(error => {
      console.warn("RAM CLINICS admin claim check for push testing failed:", error);
      if (generation === authGeneration) {
        isVerifiedAdmin = false;
        render();
      }
    });
    const notificationQuery = query(
      collection(db, "ram_care_notifications"),
      where("recipientUid", "==", activeUid),
      limit(50)
    );
    unsubscribe = onSnapshot(notificationQuery, snapshot => {
      if (auth.currentUser?.uid !== activeUid) return;
      records = snapshot.docs.map(item => ({ id: item.id, ...item.data() }))
        .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
      lastError = "";
      render();
    }, error => {
      console.warn("RAM CLINICS notifications unavailable:", error);
      records = [];
      lastError = error?.code || "unavailable";
      render();
    });
  });
}
