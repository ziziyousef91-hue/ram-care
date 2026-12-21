import { handleRamClinicsApiRequest } from "./ram-clinics-api.js";

/**
 * RAM CLINICS — production Cloudflare Pages Advanced Mode Worker.
 *
 * The /api/ram-clinics/* routes are delegated to ram-clinics-api.js, which
 * authenticates Firebase ID tokens and performs guarded Firebase Auth and
 * Firestore operations using secrets bound only in the Cloudflare runtime.
 * Never expose those bindings or bypass the project, role, or readiness guards.
 *
 * The separate /api/prototype/* routes below remain isolated diagnostics that
 * use synthetic-only data and are never a production clinic-data interface.
 */
const PROTOTYPE_PREFIX = "/api/prototype/";

const SYNTHETIC_APPOINTMENTS = Object.freeze([
  Object.freeze({ appointmentId: "SYNTH-APT-001", patientLabel: "Synthetic patient A", date: "2030-01-15", time: "09:00", status: "synthetic", dataSource: "synthetic-only" }),
  Object.freeze({ appointmentId: "SYNTH-APT-002", patientLabel: "Synthetic patient B", date: "2030-01-15", time: "10:30", status: "synthetic", dataSource: "synthetic-only" }),
]);

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}

function safeBranch(value) {
  return typeof value === "string" && /^[A-Za-z0-9._/-]{1,120}$/.test(value) ? value : null;
}

function safeCommitSha(value) {
  return typeof value === "string" && /^[a-f0-9]{40}$/i.test(value) ? value.toLowerCase() : null;
}

function safePagesUrl(value) {
  if (typeof value !== "string" || value.length > 512) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname.endsWith(".pages.dev")
      || url.username || url.password || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function tagById(source, tagName, id) {
  const opening = "<" + tagName;
  let cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf(opening, cursor);
    if (start < 0) return "";
    const end = source.indexOf(">", start);
    if (end < 0) return "";
    const tag = source.slice(start, end + 1);
    if (tag.includes('id="' + id + '"')) return tag;
    cursor = end + 1;
  }
  return "";
}

function hasAttr(tag, attribute) {
  return tag.includes(" " + attribute + ">")
    || tag.includes(" " + attribute + " ")
    || tag.includes(" " + attribute + "=");
}

function isHtmlResponse(response) {
  return response.ok && (response.headers.get("content-type") || "").toLowerCase().startsWith("text/html");
}

async function publishedAsset(request, env, path) {
  const assetUrl = new URL(path, request.url);
  return env.ASSETS.fetch(new Request(assetUrl.toString(), {
    method: "GET",
    headers: { accept: "text/html" },
  }));
}

async function staticCheck(request, env) {
  let homeResponse;
  let bookingResponse;
  let cleanBookingResponse;
  try {
    [homeResponse, bookingResponse, cleanBookingResponse] = await Promise.all([
      publishedAsset(request, env, "/"),
      publishedAsset(request, env, "/booking.html"),
      publishedAsset(request, env, "/booking"),
    ]);
  } catch {
    return json({
      service: "RAM CLINICS", endpoint: "prototype-static-check",
      mode: "prototype-only", productionReady: false, clinicDataAccess: "disabled",
      verified: false, error: "asset_fetch_failed",
    }, 502);
  }

  const homeType = homeResponse.headers.get("content-type") || "";
  const bookingType = bookingResponse.headers.get("content-type") || "";
  const cleanBookingType = cleanBookingResponse.headers.get("content-type") || "";
  const [homeHtml, bookingHtml, cleanBookingHtml] = await Promise.all([
    homeResponse.text(), bookingResponse.text(), cleanBookingResponse.text(),
  ]);

  const loginTag = tagById(homeHtml, "button", "ramLoginSubmit");
  const appShellTag = tagById(homeHtml, "div", "ramAppShell");
  const drawerTag = tagById(homeHtml, "aside", "sideDrawer");
  const bookingTag = tagById(bookingHtml, "button", "bookingSubmit");
  const cleanBookingTag = tagById(cleanBookingHtml, "button", "bookingSubmit");
  const failSafeIndex = bookingHtml.indexOf('form.addEventListener("submit", function (event) {');
  const guardIndex = bookingHtml.indexOf("if (!approvedHost || endpointIsTestOnly || !endpointMatchesApprovedProject)");
  const handlerIndex = bookingHtml.indexOf('form.addEventListener("submit", async function (event) {');
  const finalEnableIndex = bookingHtml.lastIndexOf("submitButton.disabled = false;");
  const cleanBookingSafe = isHtmlResponse(cleanBookingResponse)
    && cleanBookingHtml.includes("<title>RAM CLINICS | حجز موعد</title>")
    && cleanBookingTag.includes('type="submit"')
    && hasAttr(cleanBookingTag, "disabled")
    && cleanBookingHtml.includes('const ENDPOINT = "/api/ram-clinics/public-booking"')
    && cleanBookingHtml.includes('const APPROVED_PUBLIC_BOOKING_PROJECT_ID = "ram-clinics-f55dd"')
    && cleanBookingHtml.includes('form.addEventListener("submit", function (event) {')
    && cleanBookingHtml.includes("if (!approvedHost || endpointIsTestOnly || !endpointMatchesApprovedProject)");

  const checks = {
    homeAssetIsHtml: isHtmlResponse(homeResponse),
    homeTitle: homeHtml.includes("<title>RAM CLINICS | إدارة العيادات</title>"),
    loginDisabledByDefault: loginTag.includes('type="submit"') && hasAttr(loginTag, "disabled"),
    dashboardLockedByDefault: hasAttr(appShellTag, "inert") && appShellTag.includes('aria-hidden="true"'),
    drawerLockedByDefault: hasAttr(drawerTag, "inert") && drawerTag.includes('aria-hidden="true"'),
    bookingAssetIsHtml: isHtmlResponse(bookingResponse),
    cleanBookingRouteIsHtml: isHtmlResponse(cleanBookingResponse),
    bookingDisabledByDefault: bookingTag.includes('type="submit"') && hasAttr(bookingTag, "disabled"),
    bookingDisabledStylePresent: bookingHtml.includes("button:disabled")
      && bookingHtml.includes("cursor:not-allowed") && bookingHtml.includes("background:#475569"),
    bookingUsesApprovedWorkerRoute: bookingHtml.includes('const ENDPOINT = "/api/ram-clinics/public-booking"')
      && bookingHtml.includes('const APPROVED_PUBLIC_BOOKING_PROJECT_ID = "ram-clinics-f55dd"'),
    bookingFailSafeSubmitInterceptorPresent: failSafeIndex >= 0
      && bookingHtml.indexOf("event.preventDefault();", failSafeIndex) > failSafeIndex
      && guardIndex > failSafeIndex,
    bookingProjectAndHostGuardPresent: guardIndex >= 0 && handlerIndex > guardIndex,
    bookingEnableOccursOnlyAfterSafeHandlerSetup: handlerIndex >= 0 && finalEnableIndex > handlerIndex,
    cleanBookingRouteMatchesReviewedSafety: cleanBookingSafe,
  };

  return json({
    service: "RAM CLINICS",
    endpoint: "prototype-static-check",
    mode: "prototype-only",
    productionReady: false,
    clinicDataAccess: "disabled",
    assets: {
      homeStatus: homeResponse.status,
      homeContentType: homeType,
      bookingStatus: bookingResponse.status,
      bookingContentType: bookingType,
      cleanBookingStatus: cleanBookingResponse.status,
      cleanBookingContentType: cleanBookingType,
    },
    checks,
    verified: Object.values(checks).every(Boolean),
    note: "Only status, content type and boolean markup checks are returned; no HTML or clinic data is exposed.",
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // This module is imported by the Pages Worker at build time, not a public asset.
    // Keep the implementation source out of the static asset surface.
    if (url.pathname === "/ram-clinics-api.js" || url.pathname === "/ram-clinics-api.js.map") {
      return new Response("Not found", {
        status: 404,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }
    if (url.pathname.startsWith("/api/ram-clinics/")) {
      return handleRamClinicsApiRequest(request, env, url);
    }
    if (!url.pathname.startsWith(PROTOTYPE_PREFIX)) {
      if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== "function") {
        return new Response("Static assets unavailable.", {
          status: 503,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        });
      }
      return env.ASSETS.fetch(request);
    }

    const routes = [
      "/api/prototype/health",
      "/api/prototype/synthetic-appointments",
      "/api/prototype/build-info",
      "/api/prototype/static-check",
    ];
    if (!routes.includes(url.pathname)) {
      return json({ error: "not_found", mode: "prototype-only", productionReady: false, clinicDataAccess: "disabled" }, 404);
    }
    if (request.method !== "GET") {
      return json({ error: "method_not_allowed", allowedMethods: ["GET"], prototypeOnly: true }, 405, { allow: "GET" });
    }

    if (url.pathname === "/api/prototype/health") {
      return json({
        service: "RAM CLINICS",
        endpoint: "prototype-health",
        mode: "prototype-only",
        productionReady: false,
        clinicDataAccess: "disabled",
        firebaseAdminConfigured: false,
        note: "Routing check only; this is not a production backend.",
      });
    }

    if (url.pathname === "/api/prototype/synthetic-appointments") {
      return json({
        mode: "prototype-only",
        productionReady: false,
        dataSource: "synthetic-only",
        appointments: SYNTHETIC_APPOINTMENTS,
      });
    }

    if (url.pathname === "/api/prototype/build-info") {
      return json({
        service: "RAM CLINICS",
        endpoint: "prototype-build-info",
        mode: "prototype-only",
        productionReady: false,
        clinicDataAccess: "disabled",
        deployment: {
          branch: safeBranch(env && env.CF_PAGES_BRANCH),
          commitSha: safeCommitSha(env && env.CF_PAGES_COMMIT_SHA),
          pagesUrl: safePagesUrl(env && env.CF_PAGES_URL),
        },
        note: "Allowlisted public deployment metadata only; environment variables are never serialized.",
      });
    }

    if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== "function") {
      return json({
        endpoint: "prototype-static-check",
        mode: "prototype-only",
        productionReady: false,
        clinicDataAccess: "disabled",
        verified: false,
        error: "assets_binding_unavailable",
      }, 503);
    }
    return staticCheck(request, env);
  },
};
