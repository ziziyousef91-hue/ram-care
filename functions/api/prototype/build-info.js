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
  return typeof value === "string" && /^[A-Za-z0-9._/-]{1,120}$/.test(value)
    ? value
    : null;
}

function safeCommitSha(value) {
  return typeof value === "string" && /^[a-f0-9]{40}$/i.test(value)
    ? value.toLowerCase()
    : null;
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

/**
 * Public, read-only deployment diagnostics. Only explicitly allowlisted
 * Cloudflare Pages metadata is returned; this endpoint never serializes env.
 */
export async function onRequest(context) {
  if (context.request.method !== "GET") {
    return json(
      { error: "method_not_allowed", allowedMethods: ["GET"], prototypeOnly: true },
      405,
      { allow: "GET" },
    );
  }

  const env = context.env || {};
  return json({
    service: "RAM CLINICS",
    endpoint: "prototype-build-info",
    mode: "prototype-only",
    productionReady: false,
    clinicDataAccess: "disabled",
    deployment: {
      branch: safeBranch(env.CF_PAGES_BRANCH),
      commitSha: safeCommitSha(env.CF_PAGES_COMMIT_SHA),
      pagesUrl: safePagesUrl(env.CF_PAGES_URL),
    },
    note: "Read-only deployment metadata only; this response does not verify production readiness.",
  });
}
