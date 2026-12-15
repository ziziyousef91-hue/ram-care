/* RAM CLINICS appearance selector. Preferences are local and scoped to the verified Firebase UID. */
(function () {
  "use strict";
  const ALLOWED_THEMES = new Set(["classic", "calm", "dark", "luxury", "pink"]);
  const DEFAULT_THEME = "classic";
  const THEME_KEY_PREFIX = "ram_clinics_theme_user_v1_";
  let currentUid = null;
  let currentTheme = DEFAULT_THEME;

  function normalizeTheme(value) {
    if (value === "light") return "classic"; // migrate the former two-state appearance preference
    return ALLOWED_THEMES.has(value) ? value : DEFAULT_THEME;
  }

  function applyTheme(value) {
    const next = normalizeTheme(value);
    currentTheme = next;
    document.documentElement.setAttribute("data-theme", next);
    if (document.body) document.body.setAttribute("data-theme", next);

    document.querySelectorAll("[data-theme-choice]").forEach((button) => {
      const selected = button.getAttribute("data-theme-choice") === next;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    });
    return next;
  }

  function showMessage(message, state) {
    const target = document.getElementById("themeSavedMessage");
    if (!target) return;
    target.textContent = message;
    if (state) target.setAttribute("data-state", state);
    else target.removeAttribute("data-state");
  }

  function loadThemeForUser(uid) {
    currentUid = typeof uid === "string" && uid.trim() ? uid : null;
    if (!currentUid) {
      applyTheme(DEFAULT_THEME);
      return;
    }

    let saved = null;
    try {
      saved = localStorage.getItem(THEME_KEY_PREFIX + currentUid);
    } catch (_) {
      // The theme is visual-only; storage restrictions must not interrupt sign-in.
    }
    applyTheme(saved ? normalizeTheme(saved) : DEFAULT_THEME);
    showMessage("اختيارك محفوظ لهذا الحساب على هذا الجهاز. يمكنك تغييره في أي وقت.", "");
  }

  function chooseTheme(value) {
    const next = normalizeTheme(value);
    applyTheme(next);
    if (!currentUid) {
      showMessage("سجّلي الدخول أولًا لحفظ اختيار مستقل لهذا الحساب.", "error");
      return;
    }
    try {
      localStorage.setItem(THEME_KEY_PREFIX + currentUid, next);
      showMessage("تم حفظ الثيم لهذا الحساب على هذا الجهاز.", "");
    } catch (_) {
      showMessage("تم تطبيق الثيم لهذه الجلسة، لكن تعذر حفظه على هذا الجهاز.", "error");
    }
  }

  document.addEventListener("click", function (event) {
    const button = event.target && event.target.closest
      ? event.target.closest("[data-theme-choice]")
      : null;
    if (!button || button.disabled) return;
    event.preventDefault();
    chooseTheme(button.getAttribute("data-theme-choice"));
  });

  function openProfile() {
    const profileButton = document.querySelector('.drawer-item[data-tab="tabProfile"]');
    if (profileButton && profileButton.style.display !== "none") {
      profileButton.click();
      return;
    }
    showMessage("افتحي الملف الشخصي من القائمة لتغيير المظهر.", "");
  }

  // The old header control used to toggle only light/dark. It now opens the optional profile picker.
  const headerThemeButton = document.getElementById("themeBtn");
  if (headerThemeButton) {
    headerThemeButton.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopImmediatePropagation();
      openProfile();
    }, true);
    headerThemeButton.textContent = "اختيار المظهر";
    headerThemeButton.setAttribute("aria-label", "اختيار المظهر من الملف الشخصي");
    headerThemeButton.title = "اختيار المظهر من الملف الشخصي";
  }

  const settingsThemeButton = document.getElementById("settingsThemeBtn");
  if (settingsThemeButton) settingsThemeButton.textContent = "اختيار الثيم من الملف الشخصي";

  window.addEventListener("ram-clinics:authenticated", function (event) {
    loadThemeForUser(event.detail && event.detail.uid);
  });
  window.addEventListener("ram-clinics:signed-out", function () {
    loadThemeForUser(null);
  });

  // No picker is opened automatically after authentication; only the theme is restored.
  applyTheme(DEFAULT_THEME);
  window.RAMClinicsAppearance = Object.freeze({
    allowedThemes: Object.freeze(Array.from(ALLOWED_THEMES)),
    getCurrentTheme: () => currentTheme
  });
})();