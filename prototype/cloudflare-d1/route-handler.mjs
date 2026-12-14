import { validateBookingRequest } from "./booking-validation.mjs";

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});
const unavailable = () => json(503, { error: "service_unavailable" });

function bearerToken(request) {
  const value = request.headers.get("authorization") || "";
  const match = /^Bearer ([^\s]+)$/.exec(value);
  return match?.[1] || null;
}

/**
 * Creates an isolated Pages-compatible handler with server dependencies injected.
 * This module does not create dependencies, bind a database, or enable booking.
 *
 * Required deps:
 * bookingEnabled (defaults false), expectedOrigin, clinicTimeZone,
 * verifyFirebaseIdToken(token), resolveActiveRole(subject),
 * consumeRateLimit(key), verifyAbuseChallenge(request),
 * db.createBooking(record), db.listBookings({limit}), db.updateStatusWithAudit(input).
 */
export function createBookingApi(deps = {}) {
  return async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/bookings") {
      if (request.method !== "POST") {
        return json(405, { error: "method_not_allowed" });
      }
      // Disabled by default; do not parse or persist patient input while disabled.
      if (deps.bookingEnabled !== true) return unavailable();

      if (!deps.expectedOrigin || !deps.consumeRateLimit || !deps.verifyAbuseChallenge
          || !deps.db?.createBooking) return unavailable();

      const origin = request.headers.get("origin");
      const rawBody = await request.text();
      const validation = validateBookingRequest({
        method: request.method,
        contentType: request.headers.get("content-type"),
        contentLength: request.headers.get("content-length"),
        origin,
        expectedOrigin: deps.expectedOrigin,
        rawBody,
        clinicTimeZone: deps.clinicTimeZone || "Africa/Cairo",
      });
      if (!validation.ok) return json(validation.status, { error: validation.error });

      // Fail closed if abuse controls throw, are absent, or explicitly deny.
      try {
        const rateKey = request.headers.get("cf-connecting-ip") || "unknown";
        if (await deps.consumeRateLimit(rateKey) !== true) {
          return json(429, { error: "request_not_accepted" });
        }
        if (await deps.verifyAbuseChallenge(request) !== true) {
          return json(403, { error: "request_not_accepted" });
        }
      } catch {
        return unavailable();
      }

      const now = new Date().toISOString();
      const record = {
        ...validation.value,
        status: "pending",
        createdAt: now,
        consentAt: now,
      };
      try {
        await deps.db.createBooking(record);
      } catch {
        return unavailable();
      }
      return json(202, { accepted: true, message: "تم استلام طلبك مبدئيًا، وستتواصل العيادة لتأكيد الموعد." });
    }

    if (path === "/api/staff/bookings" && request.method === "GET") {
      if (!deps.verifyFirebaseIdToken || !deps.resolveActiveRole || !deps.db?.listBookings) {
        return unavailable();
      }
      const token = bearerToken(request);
      if (!token) return json(401, { error: "unauthorized" });

      let identity;
      let role;
      let bookings;
      try {
        identity = await deps.verifyFirebaseIdToken(token);
        if (!identity || typeof identity.sub !== "string" || !identity.sub) {
          return json(401, { error: "unauthorized" });
        }
        role = await deps.resolveActiveRole(identity.sub);
        if (!role || role.active !== true || !["reception", "manager"].includes(role.role)) {
          return json(403, { error: "forbidden" });
        }
        bookings = await deps.db.listBookings({ limit: 100 });
      } catch {
        return unavailable();
      }
      return json(200, { bookings: Array.isArray(bookings) ? bookings : [] });
    }

    const statusMatch = /^\/api\/staff\/bookings\/([A-Za-z0-9_-]{1,100})\/status$/.exec(path);
    if (statusMatch && request.method === "PATCH") {
      if (!deps.verifyFirebaseIdToken || !deps.resolveActiveRole
          || !deps.db?.updateStatusWithAudit) return unavailable();
      const token = bearerToken(request);
      if (!token) return json(401, { error: "unauthorized" });

      let identity;
      let role;
      try {
        identity = await deps.verifyFirebaseIdToken(token);
        if (!identity || typeof identity.sub !== "string" || !identity.sub) {
          return json(401, { error: "unauthorized" });
        }
        role = await deps.resolveActiveRole(identity.sub);
      } catch {
        return unavailable();
      }
      if (!role || role.active !== true || !["reception", "manager"].includes(role.role)) {
        return json(403, { error: "forbidden" });
      }

      let body;
      try {
        const length = Number(request.headers.get("content-length") || "0");
        if (length > 1024) return json(413, { error: "invalid_request" });
        body = await request.json();
      } catch {
        return json(400, { error: "invalid_request" });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)
          || Object.keys(body).length !== 1 || !["pending", "confirmed", "cancelled"].includes(body.status)) {
        return json(400, { error: "invalid_request" });
      }

      try {
        // The adapter must implement this as one atomic conditional update + audit insert.
        const result = await deps.db.updateStatusWithAudit({
          bookingId: statusMatch[1],
          newStatus: body.status,
          changedBySubject: identity.sub,
        });
        if (result?.kind === "not_found") return json(404, { error: "not_found" });
        if (result?.kind === "conflict") return json(409, { error: "status_conflict" });
        if (result?.kind !== "updated") return unavailable();
        return json(200, { updated: true });
      } catch {
        return unavailable();
      }
    }

    if (path.startsWith("/api/")) return json(404, { error: "not_found" });
    return json(404, { error: "not_found" });
  };
}
