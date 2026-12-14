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

/**
 * Cloudflare Pages Functions routing prototype.
 * This endpoint is intentionally disconnected from Firebase and clinic data.
 */
export async function onRequest(context) {
  if (context.request.method !== "GET") {
    return json(
      { error: "method_not_allowed", allowedMethods: ["GET"], prototypeOnly: true },
      405,
      { allow: "GET" },
    );
  }

  return json({
    service: "RAM CLINICS",
    endpoint: "prototype-health",
    mode: "prototype-only",
    productionReady: false,
    clinicDataAccess: "disabled",
    firebaseAdminConfigured: false,
    note: "Routing check only; this response does not verify production readiness.",
  });
}
