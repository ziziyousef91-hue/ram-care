import { validateBookingRequest } from "./booking-validation.mjs";

const MAX_PUBLIC_BODY_BYTES = 8 * 1024;
const MAX_STATUS_BODY_BYTES = 1024;
const STAFF_BOOKING_FIELDS = [
  "id", "patientName", "phone", "branch", "visitType",
  "preferredDate", "preferredTime", "status", "createdAt", "arrived", "patientId",
];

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

// Bound memory use even when Content-Length is missing or inaccurate.
async function readBoundedText(request, maxBytes) {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const parsed = Number(declaredLength);
    if (!Number.isSafeInteger(parsed) || parsed < 0) return { error: "invalid_length" };
    if (parsed > maxBytes) return { error: "too_large" };
  }
  if (!request.body) return { text: "" };
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return { error: "too_large" };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { text };
  } catch {
    return { error: "read_failed" };
  }
}

function projectStaffBooking(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const safe = {};
  for (const field of STAFF_BOOKING_FIELDS) {
    if (["string", "number", "boolean"].includes(typeof row[field])) safe[field] = row[field];
  }
  return safe;
}

/**
 * Isolated Pages-compatible handler with injected server dependencies.
 * No dependency, database binding, or booking capability is enabled here.
 *
 * Required deps:
 * bookingEnabled (defaults false), expectedOrigin, clinicTimeZone,
 * verifyFirebaseIdToken(token), resolveActiveRole(subject),
 * consumeRateLimit(key), verifyAbuseChallenge(request),
 * db.createBooking(record), db.listBookings({limit}), db.updateStatusWithAudit(input).
 * The DB adapter must atomically enforce allowedPreviousStatuses and write the audit row.
 */
export function createBookingApi(deps = {}) {
  return async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/bookings") {
      if (request.method !== "POST") return json(405, { error: "method_not_allowed" });
      if (deps.bookingEnabled !== true) return unavailable();
      if (!deps.expectedOrigin || !deps.consumeRateLimit || !deps.verifyAbuseChallenge
          || !deps.db?.createBooking) return unavailable();

      const origin = request.headers.get("origin");
      // Check the cheap origin boundary before reading any user-supplied body.
      if (!origin || origin !== deps.expectedOrigin) {
        return json(403, { error: "origin_not_allowed" });
      }
      const read = await readBoundedText(request, MAX_PUBLIC_BODY_BYTES);
      if (read.error === "too_large") return json(413, { error: "invalid_request" });
      if (read.error) return json(400, { error: "invalid_request" });

      const validation = validateBookingRequest({
        method: request.method,
        contentType: request.headers.get("content-type"),
        contentLength: request.headers.get("content-length"),
        origin,
        expectedOrigin: deps.expectedOrigin,
        rawBody: read.text,
        clinicTimeZone: deps.clinicTimeZone || "Africa/Cairo",
      });
      if (!validation.ok) return json(validation.status, { error: validation.error });

      // Abuse controls must be implemented server-side and fail closed.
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
      const record = { ...validation.value, status: "pending", createdAt: now, consentAt: now };
      try {
        await deps.db.createBooking(record);
      } catch {
        return unavailable();
      }
      return json(202, {
        accepted: true,
        message: "تم استلام طلبك مبدئيًا، وستتواصل العيادة لتأكيد الموعد.",
      });
    }

    if (path === "/api/patient/bookings") {
      if (request.method !== "GET") return json(405, { error: "method_not_allowed" });
      if (deps.patientBookingsEnabled !== true || !deps.expectedOrigin
          || !deps.verifyFirebaseIdToken || !deps.resolveActivePatient
          || !deps.db?.listPatientBookings) return unavailable();
      if (url.origin !== deps.expectedOrigin) return json(403, { error: "origin_not_allowed" });

      const token = bearerToken(request);
      if (!token) return json(401, { error: "unauthorized" });
      try {
        const identity = await deps.verifyFirebaseIdToken(token);
        if (!identity || typeof identity.sub !== "string" || !identity.sub) {
          return json(401, { error: "unauthorized" });
        }
        const profile = await deps.resolveActivePatient(identity.sub, token, identity);
        if (!profile || profile.active !== true || profile.role !== "patient"
            || typeof profile.patientId !== "string" || !profile.patientId
            || profile.patientId.length > 512 || profile.patientId.includes("/")
            || profile.patientId === "." || profile.patientId === "..") {
          return json(403, { error: "forbidden" });
        }
        const rows = await deps.db.listPatientBookings(profile.patientId);
        const bookings = Array.isArray(rows) ? rows.filter(row => row && typeof row === "object" && !Array.isArray(row)
          && typeof row.branch === "string" && typeof row.visitType === "string"
          && typeof row.preferredDate === "string" && typeof row.preferredTime === "string"
          && ["pending", "confirmed", "cancelled"].includes(row.status))
          .map(row => ({
            branch: row.branch,
            visitType: row.visitType,
            date: row.preferredDate,
            time: row.preferredTime,
            status: row.status,
            createdAt: typeof row.createdAt === "string" ? row.createdAt : ""
          })) : [];
        return json(200, { bookings });
      } catch {
        return unavailable();
      }
    }

    if (path === "/api/staff/bookings") {
      if (request.method !== "GET") return json(405, { error: "method_not_allowed" });
      if (!deps.verifyFirebaseIdToken || !deps.resolveActiveRole || !deps.db?.listBookings) {
        return unavailable();
      }
      const token = bearerToken(request);
      if (!token) return json(401, { error: "unauthorized" });

      let bookings;
      try {
        const identity = await deps.verifyFirebaseIdToken(token);
        if (!identity || typeof identity.sub !== "string" || !identity.sub) {
          return json(401, { error: "unauthorized" });
        }
        const role = await deps.resolveActiveRole(identity.sub, token, identity);
        if (!role || role.active !== true || !["reception", "manager"].includes(role.role)) {
          return json(403, { error: "forbidden" });
        }
        bookings = await deps.db.listBookings({ limit: 100 });
      } catch {
        return unavailable();
      }
      // Do not trust the adapter to avoid leaking internal fields or audit metadata.
      const safeBookings = Array.isArray(bookings)
        ? bookings.map(projectStaffBooking).filter(Boolean)
        : [];
      return json(200, { bookings: safeBookings });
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
        role = await deps.resolveActiveRole(identity.sub, token, identity);
      } catch {
        return unavailable();
      }
      if (!role || role.active !== true || !["reception", "manager"].includes(role.role)) {
        return json(403, { error: "forbidden" });
      }

      const contentType = request.headers.get("content-type") || "";
      if (!/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
        return json(415, { error: "unsupported_media_type" });
      }
      const read = await readBoundedText(request, MAX_STATUS_BODY_BYTES);
      if (read.error === "too_large") return json(413, { error: "invalid_request" });
      if (read.error) return json(400, { error: "invalid_request" });
      let body;
      try {
        body = JSON.parse(read.text);
      } catch {
        return json(400, { error: "invalid_request" });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)
          || Object.keys(body).length !== 1) {
        return json(400, { error: "invalid_request" });
      }

      const key = Object.keys(body)[0];
      try {
        let result;
        if (key === "status" && ["confirmed", "cancelled"].includes(body.status)) {
          const allowedPreviousStatuses = body.status === "confirmed" ? ["pending"] : ["pending", "confirmed"];
          result = await deps.db.updateStatusWithAudit({
            bookingId: statusMatch[1],
            newStatus: body.status,
            allowedPreviousStatuses,
            changedBySubject: identity.sub,
          });
        } else if (key === "arrived" && typeof body.arrived === "boolean"
            && deps.db.updateArrivalWithAudit) {
          result = await deps.db.updateArrivalWithAudit({
            bookingId: statusMatch[1], arrived: body.arrived, changedBySubject: identity.sub,
          });
        } else if (key === "patientId"
            && (body.patientId === null || (typeof body.patientId === "string"
              && body.patientId.length >= 1 && body.patientId.length <= 512
              && !body.patientId.includes("/") && body.patientId !== "." && body.patientId !== ".."))
            && deps.db.updatePatientLinkWithAudit) {
          result = await deps.db.updatePatientLinkWithAudit({
            bookingId: statusMatch[1], patientId: body.patientId, changedBySubject: identity.sub,
          });
        } else {
          return json(400, { error: "invalid_request" });
        }
        if (result?.kind === "not_found") return json(404, { error: "not_found" });
        if (result?.kind === "conflict") return json(409, { error: "status_conflict" });
        if (result?.kind !== "updated") return unavailable();
        return json(200, { updated: true });
      } catch {
        return unavailable();
      }
    }

    return json(404, { error: "not_found" });
  };
}
