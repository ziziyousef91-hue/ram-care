import { getApps } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import {
  getFirestore, collection, query, where, limit, onSnapshot, updateDoc, doc, serverTimestamp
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
      target.innerHTML = "<p>سجّلي الدخول لعرض إشعارات حسابك.</p>";
      return;
    }
    if (lastError) {
      target.innerHTML = "<h3>الإشعارات</h3><p>تعذر تحميل الإشعارات. تأكدي من اعتماد قواعد الإشعارات ثم أعيدي المحاولة.</p>";
      return;
    }
    if (!records.length) {
      target.innerHTML = "<h3>الإشعارات</h3><p>لا توجد إشعارات جديدة حاليًا.</p>";
      return;
    }
    target.innerHTML = "<h3>الإشعارات</h3>" + records.map(item => {
      const title = escapeText(item.title || "تحديث جديد");
      const body = escapeText(item.body || "لديك تحديث جديد.");
      const date = item.createdAt?.toDate ? escapeText(item.createdAt.toDate().toLocaleString()) : "";
      const unread = !item.readAt;
      return '<article style="padding:10px 0;border-bottom:1px solid var(--border)"><strong>' + title + '</strong><p style="margin:4px 0;overflow-wrap:anywhere">' + body + '</p><small>' + date + '</small>' +
        (unread ? ' <button type="button" data-read-id="' + escapeText(item.id) + '">تحديد كمقروء</button>' : ' <span>مقروء</span>') + '</article>';
    }).join("");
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

  onAuthStateChanged(auth, user => {
    if (unsubscribe) unsubscribe();
    unsubscribe = null;
    activeUid = user?.uid || null;
    records = [];
    lastError = "";
    if (!activeUid) {
      if (panel) panel.hidden = true;
      button.hidden = true;
      button.setAttribute("aria-expanded", "false");
      render();
      return;
    }
    button.hidden = false;
    render();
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
