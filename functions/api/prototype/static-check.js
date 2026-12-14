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
    "<" + tag + "\\b(?=[^>]*\\bid=[\\"']" + id + "[\\"'])"
      + requiredAttributes.map((attribute) => "(?=[^>]*" + attribute + ")").join("")
      + "[^>]*>",
    "i",
  );
  return pattern.test(source);
}

/**
 * Read-only integration diagnostic. It asks Pages' next() pipeline for the
 * actual published /index.html asset and returns only boolean checks, never
 * the HTML itself. No Firebase or clinic data is touched.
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
    const assetUrl = new URL("/index.html", context.request.url);
    assetResponse = await context.next(assetUrl.toString());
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

  const checks = {
    assetIsHtml: assetResponse.ok && /^text\/html(?:\\s*;|$)/i.test(contentType),
    pageTitle: /<title>RAM CLINICS\\s*\\|\\s*إدارة العيادات<\\/title>/i.test(html),
    loginDisabledByDefault: includesTag(html, "button", "ramLoginSubmit", [
      "\\btype=[\\"']submit[\\"']",
      "\\bdisabled(?:\\s|=|>)",
    ]),
    dashboardLockedByDefault: includesTag(html, "div", "ramAppShell", [
      "\\binert(?:\\s|=|>)",
      "\\baria-hidden=[\\"']true[\\"']",
    ]),
    drawerLockedByDefault: includesTag(html, "aside", "sideDrawer", [
      "\\binert(?:\\s|=|>)",
      "\\baria-hidden=[\\"']true[\\"']",
    ]),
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
    checks,
    verified: Object.values(checks).every(Boolean),
    note: "Only static markup checks are returned; no HTML, credentials, or clinic data are exposed.",
  });
}
