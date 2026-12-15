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

function includesTag(source, tag, id, requiredAttributes) {
  // tag and id are fixed internal constants, not request input.
  const pattern = new RegExp(
    "<" + tag + "\\b(?=[^>]*\\bid=\"" + id + "\")"
      + requiredAttributes.map((attribute) => "(?=[^>]*" + attribute + ")").join("")
      + "[^>]*>",
    "i",
  );
  return pattern.test(source);
}

/**
 * Read-only integration diagnostic. It asks Pages' next() pipeline for the
 * actual published /index.html and /booking.html assets and returns only
 * boolean checks, never either HTML document. No Firebase or clinic data is touched.
 */
export async function onRequest(context) {
  if (context.request.method !== "GET") {
    return json(
      { error: "method_not_allowed", allowedMethods: ["GET"], prototypeOnly: true },
      405,
      { allow: "GET" },
    );
  }

  let assetResponse;
  try {
    assetResponse = await context.next(new URL("/index.html", context.request.url).toString());
  } catch {
    return json({
      service: "RAM CLINICS",
      endpoint: "prototype-static-check",
      mode: "prototype-only",
      productionReady: false,
      clinicDataAccess: "disabled",
      verified: false,
      error: "asset_fetch_failed",
    }, 502);
  }

  const contentType = assetResponse.headers.get("content-type") || "";
  let html = "";
  try {
    html = await assetResponse.text();
  } catch {
    // A status/content-type result below makes the diagnostic fail closed.
  }

  let bookingResponse = null;
  let bookingHtml = "";
  let bookingContentType = "";
  try {
    bookingResponse = await context.next(new URL("/booking.html", context.request.url).toString());
    bookingContentType = bookingResponse.headers.get("content-type") || "";
    bookingHtml = await bookingResponse.text();
  } catch {
    // Booking checks fail closed if its published asset cannot be read.
  }

  let cleanBookingResponse = null;
  let cleanBookingHtml = "";
  let cleanBookingContentType = "";
  try {
    cleanBookingResponse = await context.next(new URL("/booking", context.request.url).toString());
    cleanBookingContentType = cleanBookingResponse.headers.get("content-type") || "";
    cleanBookingHtml = await cleanBookingResponse.text();
  } catch {
    // The extensionless route must be checked independently; failure stays closed.
  }

  const cleanBookingHasReviewedSafety = Boolean(cleanBookingResponse?.ok)
    && /^text\/html(?:\s*;|$)/i.test(cleanBookingContentType)
    && cleanBookingHtml.includes("<title>RAM CLINICS | حجز موعد</title>")
    && includesTag(cleanBookingHtml, "button", "bookingSubmit", [
      "\\btype=\"submit\"",
      "\\bdisabled(?:\\s|=|>)",
    ])
    && cleanBookingHtml.includes("button:disabled")
    && cleanBookingHtml.includes("cursor:not-allowed")
    && cleanBookingHtml.includes("background:#475569")
    && cleanBookingHtml.includes('form.addEventListener("submit", function (event) {')
    && cleanBookingHtml.includes("event.preventDefault();")
    && cleanBookingHtml.includes('const ENDPOINT = "/api/ram-clinics/public-booking"')
    && cleanBookingHtml.includes('const APPROVED_PUBLIC_BOOKING_PROJECT_ID = "ram-clinics-f55dd"')
    && cleanBookingHtml.includes('const readinessResponse = await fetch("/api/ram-clinics/health"')
    && cleanBookingHtml.includes("readinessBody.bookingReady !== true")
    && cleanBookingHtml.includes("if (!approvedHost || endpointIsTestOnly || !endpointMatchesApprovedProject)");

  const bookingFailSafeIndex = bookingHtml.indexOf(
    'form.addEventListener("submit", function (event) {',
  );
  const bookingGuardIndex = bookingHtml.indexOf(
    "if (!approvedHost || endpointIsTestOnly || !endpointMatchesApprovedProject)",
  );
  const bookingHandlerIndex = bookingHtml.indexOf(
    'form.addEventListener("submit", async function (event) {',
  );
  const bookingEnableAfterSetupIndex = bookingHtml.lastIndexOf("submitButton.disabled = false;");

  const checks = {
    assetIsHtml: assetResponse.ok && /^text\/html(?:\s*;|$)/i.test(contentType),
    pageTitle: /<title>RAM CLINICS\s*\|\s*إدارة العيادات<\/title>/i.test(html),
    loginDisabledByDefault: includesTag(html, "button", "ramLoginSubmit", [
      "\\btype=\"submit\"",
      "\\bdisabled(?:\\s|=|>)",
    ]),
    dashboardLockedByDefault: includesTag(html, "div", "ramAppShell", [
      "\\binert(?:\\s|=|>)",
      "\\baria-hidden=\"true\"",
    ]),
    drawerLockedByDefault: includesTag(html, "aside", "sideDrawer", [
      "\\binert(?:\\s|=|>)",
      "\\baria-hidden=\"true\"",
    ]),
    bookingAssetIsHtml: Boolean(bookingResponse?.ok) && /^text\/html(?:\s*;|$)/i.test(bookingContentType),
    cleanBookingRouteIsHtml: Boolean(cleanBookingResponse?.ok) && /^text\/html(?:\s*;|$)/i.test(cleanBookingContentType),
    cleanBookingRouteMatchesReviewedSafety: cleanBookingHasReviewedSafety,
    bookingDisabledByDefault: includesTag(bookingHtml, "button", "bookingSubmit", [
      "\\btype=\"submit\"",
      "\\bdisabled(?:\\s|=|>)",
    ]),
    bookingDisabledStylePresent: /button:disabled\s*\{[^}]*cursor:not-allowed[^}]*background:\s*#475569/i.test(bookingHtml),
    bookingUsesApprovedWorkerRoute: bookingHtml.includes('const ENDPOINT = "/api/ram-clinics/public-booking"')
      && bookingHtml.includes('const APPROVED_PUBLIC_BOOKING_PROJECT_ID = "ram-clinics-f55dd"'),
    bookingAvailabilityGatedByWorkerReadiness: bookingHtml.includes('const readinessResponse = await fetch("/api/ram-clinics/health"')
      && bookingHtml.includes("readinessBody.bookingReady !== true"),
    bookingFailSafeSubmitInterceptorPresent: bookingFailSafeIndex >= 0
      && bookingHtml.indexOf("event.preventDefault();", bookingFailSafeIndex) > bookingFailSafeIndex
      && bookingGuardIndex > bookingFailSafeIndex,
    bookingProjectAndHostGuardPresent: bookingGuardIndex >= 0,
    bookingEnableOccursOnlyAfterSafeHandlerSetup: bookingHandlerIndex > bookingGuardIndex
      && bookingEnableAfterSetupIndex > bookingHandlerIndex,
  };

  return json({
    service: "RAM CLINICS",
    endpoint: "prototype-static-check",
    mode: "prototype-only",
    productionReady: false,
    clinicDataAccess: "disabled",
    asset: {
      status: assetResponse.status,
      contentType,
    },
    bookingAsset: bookingResponse ? {
      status: bookingResponse.status,
      contentType: bookingContentType,
    } : null,
    cleanBookingAsset: cleanBookingResponse ? {
      status: cleanBookingResponse.status,
      contentType: cleanBookingContentType,
    } : null,
    checks,
    verified: Object.values(checks).every(Boolean),
    note: "Only boolean static-markup checks are returned; no HTML, credentials, or clinic data are exposed.",
  });
}
