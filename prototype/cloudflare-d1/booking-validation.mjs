// RAM CLINICS D1 booking prototype: pure request validation only.
// Not wired to a Pages route. All checks must also be enforced server-side
// by the eventual route; database constraints are a second line of defense.

export const MAX_BOOKING_BODY_BYTES = 8 * 1024;

export const ALLOWED_BRANCHES = Object.freeze([
  "الفرع الرئيسي",
  "فرع التغذية العلاجية",
  "فرع العلاج الطبيعي",
]);

export const ALLOWED_VISIT_TYPES = Object.freeze([
  "كشف جديد",
  "متابعة",
  "جلسة علاج طبيعي",
]);

export const ALLOWED_TIMES = Object.freeze([
  "16:00", "16:30", "17:00", "17:30", "18:00", "18:30",
  "19:00", "19:30", "20:00", "20:30", "21:00",
]);

const VALID_KEYS = new Set([
  "patientName", "phone", "branch", "visitType",
  "preferredDate", "preferredTime", "consent", "website",
]);

function isRealCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

function normalizedString(value, maxLength) {
  return typeof value === "string" && value.length <= maxLength
    ? value.trim()
    : "";
}

function dateTimeInTimeZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

export function validateBookingRequest({
  method, contentType, contentLength, origin, expectedOrigin, rawBody,
  now = new Date(), clinicTimeZone = "Africa/Cairo",
}) {
  if (method !== "POST") return { ok: false, status: 405, error: "method_not_allowed" };
  // expectedOrigin must come from trusted server configuration, never from the request.
  let configuredOrigin;
  try {
    const parsed = new URL(expectedOrigin);
    if (parsed.protocol !== "https:" || parsed.origin !== expectedOrigin
        || parsed.username || parsed.password || parsed.pathname !== "/"
        || parsed.search || parsed.hash) {
      return { ok: false, status: 503, error: "booking_not_configured" };
    }
    configuredOrigin = parsed.origin;
  } catch {
    return { ok: false, status: 503, error: "booking_not_configured" };
  }
  if (typeof origin !== "string" || origin !== configuredOrigin) {
    return { ok: false, status: 403, error: "origin_not_allowed" };
  }
  if (typeof contentType !== "string" || !/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
    return { ok: false, status: 415, error: "unsupported_media_type" };
  }
  const declaredLength = contentLength === null || contentLength === undefined ? null : Number(contentLength);
  if (declaredLength !== null && (!Number.isSafeInteger(declaredLength) || declaredLength < 0 || declaredLength > MAX_BOOKING_BODY_BYTES)) {
    return { ok: false, status: 413, error: "request_too_large" };
  }
  if (typeof rawBody !== "string") {
    return { ok: false, status: 400, error: "invalid_request" };
  }
  const actualLength = new TextEncoder().encode(rawBody).byteLength;
  if (actualLength > MAX_BOOKING_BODY_BYTES) {
    return { ok: false, status: 413, error: "request_too_large" };
  }
  if (declaredLength !== null && declaredLength !== actualLength) {
    return { ok: false, status: 400, error: "invalid_request" };
  }

  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, error: "invalid_request" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "invalid_request" };
  }
  if (Object.keys(body).some((key) => !VALID_KEYS.has(key))) {
    return { ok: false, status: 400, error: "invalid_request" };
  }

  // The browser honeypot is optional, must remain empty, and is never persisted.
  if (body.website !== undefined && (typeof body.website !== "string" || body.website.length > 200 || body.website.trim() !== "")) {
    return { ok: false, status: 400, error: "invalid_request" };
  }

  const patientName = normalizedString(body.patientName, 120);
  const phone = normalizedString(body.phone, 30);
  const branch = body.branch;
  const visitType = body.visitType;
  const preferredDate = body.preferredDate;
  const preferredTime = body.preferredTime;

  if (patientName.length < 2 || /[<>\u0000-\u001f]/.test(patientName)) {
    return { ok: false, status: 400, error: "invalid_request" };
  }
  if (phone.length < 7 || !/^[+()\d\s.-]{7,30}$/.test(phone) || !/\d/.test(phone)) {
    return { ok: false, status: 400, error: "invalid_request" };
  }
  if (!ALLOWED_BRANCHES.includes(branch) || !ALLOWED_VISIT_TYPES.includes(visitType)
      || !ALLOWED_TIMES.includes(preferredTime) || !isRealCalendarDate(preferredDate)) {
    return { ok: false, status: 400, error: "invalid_request" };
  }
  if (body.consent !== true) {
    return { ok: false, status: 400, error: "consent_required" };
  }

  let clinicNow;
  try {
    if (typeof clinicTimeZone !== "string" || clinicTimeZone.length > 100) throw new Error("invalid timezone");
    clinicNow = dateTimeInTimeZone(now, clinicTimeZone);
  } catch {
    return { ok: false, status: 503, error: "booking_not_configured" };
  }
  if (preferredDate < clinicNow.date) {
    return { ok: false, status: 400, error: "invalid_request" };
  }
  // A same-day request must target a future slot in the clinic's local time.
  if (preferredDate === clinicNow.date) {
    const [hour, minute] = preferredTime.split(":").map(Number);
    if (hour * 60 + minute <= clinicNow.minutes) {
      return { ok: false, status: 400, error: "invalid_request" };
    }
  }

  return {
    ok: true,
    value: Object.freeze({
      patientName,
      phone,
      branch,
      visitType,
      preferredDate,
      preferredTime,
      consent: true,
    }),
  };
}
