import { createBookingApi } from "./route-handler.mjs";
import { createD1BookingStore } from "./d1-booking-store.mjs";
import { verifyFirebaseIdToken } from "./firebase-id-token.mjs";

const FIREBASE_PROJECT_ID = "ram-clinics-f55dd";
const TURNSTILE_SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 5;
const REQUIRED_SCHEMA_OBJECTS = [
  "booking_requests",
  "booking_status_audit",
  "clinic_staff_roles",
  "public_booking_rate_limits",
  "validate_booking_initial_state",
  "validate_booking_status_transition",
  "audit_booking_status_transition",
  "booking_staff_actions",
  "validate_booking_staff_field_update",
  "audit_booking_arrival_update",
  "audit_booking_patient_link_update",
];

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  },
});
const unavailable = () => json(503, { error: "service_unavailable" });

function validHttpsOrigin(value) {
  if (typeof value !== "string" || value.length > 300) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== value || url.username || url.password
        || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function schemaReady(db) {
  if (!db || typeof db.prepare !== "function") return false;
  try {
    const placeholders = REQUIRED_SCHEMA_OBJECTS.map(() => "?").join(", ");
    const result = await db.prepare(
      "SELECT name FROM sqlite_master WHERE name IN (" + placeholders + ")"
    ).bind(...REQUIRED_SCHEMA_OBJECTS).all();
    const names = new Set((result && Array.isArray(result.results) ? result.results : []).map((row) => row.name));
    return REQUIRED_SCHEMA_OBJECTS.every((name) => names.has(name));
  } catch {
    return false;
  }
}

async function hmacHex(secret, value) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function consumeRateLimit(env, rawKey) {
  if (!env.DB || typeof env.RAM_CLINICS_RATE_LIMIT_HASH_SECRET !== "string"
      || env.RAM_CLINICS_RATE_LIMIT_HASH_SECRET.length < 32
      || typeof rawKey !== "string" || rawKey.length < 1 || rawKey.length > 300 || rawKey === "unknown") {
    throw new Error("Rate limiter is not configured");
  }
  const keyHash = await hmacHex(env.RAM_CLINICS_RATE_LIMIT_HASH_SECRET, rawKey);
  const now = Date.now();
  const windowStart = Math.floor(now / RATE_WINDOW_MS) * RATE_WINDOW_MS;
  const row = await env.DB.prepare(
    "INSERT INTO public_booking_rate_limits (key_hash, window_start_ms, request_count, updated_at) " +
    "VALUES (?, ?, 1, ?) " +
    "ON CONFLICT(key_hash, window_start_ms) DO UPDATE " +
    "SET request_count = request_count + 1, updated_at = excluded.updated_at " +
    "WHERE request_count < ? RETURNING request_count"
  ).bind(keyHash, windowStart, new Date(now).toISOString(), RATE_LIMIT_MAX).first();
  return Boolean(row);
}

async function verifyTurnstile(request, env) {
  const secret = env.RAM_CLINICS_TURNSTILE_SECRET_KEY;
  const token = request.headers.get("x-turnstile-token") || "";
  const expectedOrigin = validHttpsOrigin(env.RAM_CLINICS_PUBLIC_ORIGIN);
  if (!secret || !token || token.length > 4096 || !expectedOrigin) return false;

  const form = new URLSearchParams({ secret, response: token });
  const ip = request.headers.get("cf-connecting-ip");
  if (ip && ip.length <= 100) form.set("remoteip", ip);

  const response = await fetch(TURNSTILE_SITEVERIFY, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (!response.ok) throw new Error("Turnstile verification unavailable");
  const result = await response.json();
  return result?.success === true
    && result.hostname === new URL(expectedOrigin).hostname
    && result.action === "ram_clinics_public_booking";
}

async function fetchFirestoreDocument(token, documentPath) {
  const url = "https://firestore.googleapis.com/v1/projects/" + FIREBASE_PROJECT_ID
    + "/databases/(default)/documents/" + documentPath;
  const response = await fetch(url, {
    method: "GET",
    headers: { authorization: "Bearer " + token, accept: "application/json" },
  });
  if (response.status === 404) return { status: 404, document: null };
  if (!response.ok) return { status: response.status, document: null };
  return { status: response.status, document: await response.json() };
}

export async function resolveActivePatient(subject, token) {
  if (typeof subject !== "string" || !subject || typeof token !== "string" || !token) return null;
  const profile = await fetchFirestoreDocument(token, "ram_care_users/" + encodeURIComponent(subject));
  if (profile.status !== 200) return null;
  const fields = profile.document?.fields || {};
  const role = fields.role?.stringValue;
  const active = fields.active?.booleanValue;
  const patientId = fields.patientId?.stringValue;
  if (role !== "patient" || active !== true || typeof patientId !== "string"
      || patientId.length < 1 || patientId.length > 512 || patientId.includes("/")
      || patientId === "." || patientId === "..") return null;
  return { role, active: true, patientId };
}

export async function resolveActiveRole(env, subject, token, identity) {
  if (!env.DB || typeof subject !== "string" || !subject) throw new Error("Role registry unavailable");
  const row = await env.DB.prepare(
    "SELECT role, active FROM clinic_staff_roles WHERE subject_uid = ? LIMIT 1"
  ).bind(subject).first();
  // An explicit D1 role row, including an inactive row, is authoritative.
  if (row) return { role: row.role, active: Number(row.active) === 1 };
  if (typeof token !== "string" || !token) return null;

  // A live D1 manager record blocks fallback to a former Firebase manager.
  const activeManager = await env.DB.prepare(
    "SELECT subject_uid FROM clinic_staff_roles WHERE role = 'manager' AND active = 1 LIMIT 1"
  ).first();
  if (!activeManager && identity?.adminClaim === true) {
    // For current Firebase managers, ask Firestore itself to enforce its full
    // manager registry/access-marker rules using this same verified ID token.
    const registry = await fetchFirestoreDocument(token, "ram_care_security_config/managerRegistryV1");
    if (registry.status === 404) {
      const access = await fetchFirestoreDocument(token, "ram_care_admin_access/" + encodeURIComponent(subject));
      if (access.status === 404 || (access.status === 200 && access.document?.fields?.active?.booleanValue === true)) {
        return { role: "manager", active: true };
      }
    } else if (registry.status === 200) {
      const fields = registry.document?.fields || {};
      const initialized = fields.initialized?.booleanValue === true;
      const activeUids = fields.activeUids?.arrayValue?.values || [];
      const member = activeUids.some(value => value?.stringValue === subject);
      if (initialized && member) {
        const access = await fetchFirestoreDocument(token, "ram_care_admin_access/" + encodeURIComponent(subject));
        if (access.status === 200 && access.document?.fields?.active?.booleanValue === true) {
          return { role: "manager", active: true };
        }
      }
    }
  }

  // Existing reception accounts are already server-authorized through Firestore rules.
  // Read only the caller's own profile with that same verified Firebase ID token.
  const profile = await fetchFirestoreDocument(token, "ram_care_users/" + encodeURIComponent(subject));
  const role = profile.document?.fields?.role?.stringValue;
  const active = profile.document?.fields?.active?.booleanValue;
  if (profile.status === 200 && role === "reception" && active === true) return { role, active: true };
  return null;
}

function bearerToken(request) {
  const value = request.headers.get("authorization") || "";
  const match = /^Bearer ([^\s]+)$/.exec(value);
  return match?.[1] || null;
}

async function readLimitedText(request, maxBytes) {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isSafeInteger(length) || length < 0) return { error: "invalid" };
    if (length > maxBytes) return { error: "too_large" };
  }
  if (!request.body) return { text: "" };
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let byteLength = 0;
  let text = "";
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      byteLength += next.value.byteLength;
      if (byteLength > maxBytes) {
        await reader.cancel();
        return { error: "too_large" };
      }
      text += decoder.decode(next.value, { stream: true });
    }
    text += decoder.decode();
    return { text };
  } catch {
    return { error: "invalid" };
  }
}

async function constantTimeSecretEquals(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || !left || !right) return false;
  const encoder = new TextEncoder();
  const leftDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(left)));
  const rightDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(right)));
  let difference = 0;
  for (let index = 0; index < leftDigest.length; index++) difference |= leftDigest[index] ^ rightDigest[index];
  return difference === 0;
}

async function activateFirstManager(request, env) {
  if (request.method !== "POST") return json(405, { error: "method_not_allowed" });
  const origin = validHttpsOrigin(env.RAM_CLINICS_PUBLIC_ORIGIN);
  const requestOrigin = new URL(request.url).origin;
  if (!origin || requestOrigin !== origin || request.headers.get("origin") !== origin) {
    return json(403, { error: "origin_not_allowed" });
  }
  if (env.RAM_CLINICS_MANAGER_BOOTSTRAP_ENABLED !== "true"
      || typeof env.RAM_CLINICS_OWNER_BOOTSTRAP_SECRET !== "string"
      || env.RAM_CLINICS_OWNER_BOOTSTRAP_SECRET.length < 32
      || !env.DB
      || !(await schemaReady(env.DB))) return unavailable();

  const token = bearerToken(request);
  if (!token) return json(401, { error: "unauthorized" });

  const ip = request.headers.get("cf-connecting-ip") || "";
  try {
    if (!(await consumeRateLimit(env, "manager-bootstrap:" + ip))) {
      return json(429, { error: "request_not_accepted" });
    }
  } catch {
    return unavailable();
  }

  const read = await readLimitedText(request, 1024);
  if (read.error) return json(read.error === "too_large" ? 413 : 400, { error: "invalid_request" });
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get("content-type") || "")) {
    return json(415, { error: "unsupported_media_type" });
  }
  let body;
  try { body = JSON.parse(read.text); } catch { return json(400, { error: "invalid_request" }); }
  if (!body || typeof body !== "object" || Array.isArray(body)
      || Object.keys(body).length !== 1 || typeof body.bootstrapToken !== "string"
      || body.bootstrapToken.length > 512) return json(400, { error: "invalid_request" });

  let identity;
  try { identity = await verifyFirebaseIdToken(token, FIREBASE_PROJECT_ID); }
  catch { return unavailable(); }
  if (!identity || !identity.emailVerified) return json(401, { error: "unauthorized" });
  if (!(await constantTimeSecretEquals(body.bootstrapToken, env.RAM_CLINICS_OWNER_BOOTSTRAP_SECRET))) {
    return json(403, { error: "request_not_accepted" });
  }

  const now = new Date().toISOString();
  try {
    const result = await env.DB.prepare(
      "INSERT INTO clinic_staff_roles (subject_uid, role, active, created_at, updated_at) " +
      "SELECT ?, 'manager', 1, ?, ? " +
      "WHERE NOT EXISTS (SELECT 1 FROM clinic_staff_roles WHERE role = 'manager' AND active = 1)"
    ).bind(identity.sub, now, now).run();
    if (Number(result?.meta?.changes) === 1) {
      return json(201, { activated: true, message: "تم تفعيل مالك العيادة بنجاح. أعيدي تسجيل الدخول لتحديث الصلاحيات." });
    }
    return json(409, { error: "owner_already_initialized" });
  } catch {
    // A concurrent first-owner request may hit the unique active-manager index.
    try {
      const active = await env.DB.prepare(
        "SELECT subject_uid FROM clinic_staff_roles WHERE role = 'manager' AND active = 1 LIMIT 1"
      ).first();
      if (active) return json(409, { error: "owner_already_initialized" });
    } catch {}
    return unavailable();
  }
}

export async function publicBookingConfig(request, env) {
  if (request.method !== "GET") return json(405, { error: "method_not_allowed" });
  const expectedOrigin = validHttpsOrigin(env.RAM_CLINICS_PUBLIC_ORIGIN);
  const requestOrigin = new URL(request.url).origin;
  const enabledFlags = env.RAM_CLINICS_PUBLIC_BOOKING_ENABLED === "true"
    && env.RAM_CLINICS_RECEPTION_D1_READY === "true";
  let ready = false;
  if (enabledFlags && expectedOrigin && requestOrigin === expectedOrigin
      && env.RAM_CLINICS_TURNSTILE_SITE_KEY && env.RAM_CLINICS_TURNSTILE_SECRET_KEY
      && typeof env.RAM_CLINICS_RATE_LIMIT_HASH_SECRET === "string"
      && env.RAM_CLINICS_RATE_LIMIT_HASH_SECRET.length >= 32 && env.DB) {
    ready = await schemaReady(env.DB);
  }
  const enabled = Boolean(ready && env.RAM_CLINICS_TURNSTILE_SITE_KEY);
  return json(200, enabled
    ? { enabled: true, siteKey: env.RAM_CLINICS_TURNSTILE_SITE_KEY }
    : { enabled: false, message: "الحجز غير متاح مؤقتًا. لم يتم إرسال أي طلب." });
}

export async function handleD1ApiRequest(request, env) {
  const path = new URL(request.url).pathname;
  if (path === "/api/manager/bootstrap") {
    return activateFirstManager(request, env || {});
  }
  const isPublicBooking = path === "/api/bookings";
  const isPatientBooking = path === "/api/patient/bookings";
  const isStaffBooking = path === "/api/staff/bookings"
    || /^\/api\/staff\/bookings\/[A-Za-z0-9_-]{1,100}\/status$/.test(path);
  if (!isPublicBooking && !isPatientBooking && !isStaffBooking) return json(404, { error: "not_found" });

  const origin = validHttpsOrigin(env?.RAM_CLINICS_PUBLIC_ORIGIN);
  const urlOrigin = new URL(request.url).origin;
  const originAllowed = origin !== null && urlOrigin === origin;
  const publicControlsReady = env?.RAM_CLINICS_PUBLIC_BOOKING_ENABLED === "true"
    && env?.RAM_CLINICS_RECEPTION_D1_READY === "true"
    && originAllowed
    && Boolean(env?.RAM_CLINICS_TURNSTILE_SITE_KEY)
    && Boolean(env?.RAM_CLINICS_TURNSTILE_SECRET_KEY)
    && typeof env?.RAM_CLINICS_RATE_LIMIT_HASH_SECRET === "string"
    && env.RAM_CLINICS_RATE_LIMIT_HASH_SECRET.length >= 32;
  const staffControlsReady = env?.RAM_CLINICS_D1_STAFF_API_ENABLED === "true"
    && env?.RAM_CLINICS_RECEPTION_D1_READY === "true"
    && originAllowed;
  const patientControlsReady = env?.RAM_CLINICS_D1_PATIENT_API_ENABLED === "true"
    && env?.RAM_CLINICS_RECEPTION_D1_READY === "true"
    && originAllowed;
  // With feature gates off, fail before even querying D1 metadata.
  if (isPublicBooking && !publicControlsReady) return unavailable();
  if (isStaffBooking && !staffControlsReady) return unavailable();
  if (isPatientBooking && !patientControlsReady) return unavailable();

  const hasSchema = await schemaReady(env?.DB);
  if (!hasSchema) return unavailable();

  const db = createD1BookingStore(env.DB);
  const api = createBookingApi({
    bookingEnabled: publicControlsReady,
    patientBookingsEnabled: patientControlsReady,
    expectedOrigin: env.RAM_CLINICS_PUBLIC_ORIGIN || "",
    clinicTimeZone: "Africa/Cairo",
    db,
    consumeRateLimit: (key) => consumeRateLimit(env, key),
    verifyAbuseChallenge: (req) => verifyTurnstile(req, env),
    verifyFirebaseIdToken: (token) => verifyFirebaseIdToken(token, FIREBASE_PROJECT_ID),
    resolveActiveRole: (subject, token, identity) => resolveActiveRole(env, subject, token, identity),
    resolveActivePatient: (subject, token) => resolveActivePatient(subject, token),
  });
  return api(request);
}
