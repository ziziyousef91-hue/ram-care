import { createHash } from "node:crypto";

const ALLOWED_BRANCHES = new Set([
  "الفرع الرئيسي",
  "فرع التغذية العلاجية",
  "فرع العلاج الطبيعي",
]);
const ALLOWED_VISIT_TYPES = new Set(["كشف جديد", "متابعة", "جلسة علاج طبيعي"]);
const ALLOWED_TIMES = new Set([
  "16:00", "16:30", "17:00", "17:30", "18:00", "18:30",
  "19:00", "19:30", "20:00", "20:30", "21:00",
]);
const ALLOWED_FIELDS = new Set([
  "name", "phone", "branch", "visitType", "date", "time", "consent", "website",
]);
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX = 5;
const MAX_BODY_BYTES = 8 * 1024;

class BookingRateLimitError extends Error {
  constructor() {
    super("Public booking rate limit exceeded");
    this.name = "BookingRateLimitError";
  }
}

function cairoDateString(value) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const part = (type) => parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function addDays(isoDate, days) {
  const value = new Date(`${isoDate}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function cairoLocalDateTimeString(value) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(value);
  const part = (type) => parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

export function validatePublicBookingInput(input, now = new Date()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, reason: "invalid_payload" };
  }

  if (Object.keys(input).some((key) => !ALLOWED_FIELDS.has(key))) {
    return { ok: false, reason: "unknown_field" };
  }

  if (input.website !== undefined && typeof input.website !== "string") {
    return { ok: false, reason: "invalid_payload" };
  }
  // Honeypot: return the same success shape to bots, but never write a booking.
  if (typeof input.website === "string" && input.website.trim() !== "") {
    return { ok: true, spam: true };
  }

  if (input.consent !== true) return { ok: false, reason: "consent_required" };

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 2 || name.length > 120 || /[\u0000-\u001F\u007F]/u.test(name)) {
    return { ok: false, reason: "invalid_name" };
  }

  const phone = typeof input.phone === "string" ? input.phone.trim() : "";
  const digitCount = (phone.match(/\d/g) || []).length;
  if (
    phone.length < 7 ||
    phone.length > 30 ||
    !/^[0-9+().\s-]+$/u.test(phone) ||
    digitCount < 7 ||
    digitCount > 15
  ) {
    return { ok: false, reason: "invalid_phone" };
  }

  if (!ALLOWED_BRANCHES.has(input.branch)) return { ok: false, reason: "invalid_branch" };
  if (!ALLOWED_VISIT_TYPES.has(input.visitType)) return { ok: false, reason: "invalid_visit_type" };
  if (!isIsoDate(input.date)) return { ok: false, reason: "invalid_date" };

  const today = cairoDateString(now);
  if (input.date < today || input.date > addDays(today, 90)) {
    return { ok: false, reason: "date_out_of_range" };
  }

  if (!ALLOWED_TIMES.has(input.time)) return { ok: false, reason: "invalid_time" };
  if (`${input.date}T${input.time}` <= cairoLocalDateTimeString(now)) {
    return { ok: false, reason: "time_in_past" };
  }

  return {
    ok: true,
    spam: false,
    data: {
      name,
      phone,
      branch: input.branch,
      visitType: input.visitType,
      date: input.date,
      time: input.time,
    },
  };
}

const DEFAULT_PUBLIC_BOOKING_ORIGIN = "https://ram-clinics-ui.pages.dev";
const TEST_ONLY_FIREBASE_PROJECT_ID = "ram-care-security-test";

function isValidPublicBookingOrigin(origin) {
  if (typeof origin !== "string" || !origin) return false;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "https:" && parsed.origin === origin && !parsed.port;
  } catch {
    return false;
  }
}

// Extra origins must be explicitly configured for isolated test deployments.
// CORS origin checks are browser controls, not a replacement for server-side validation.
export function isAllowedPublicBookingOrigin(origin, extraOrigins = []) {
  if (!isValidPublicBookingOrigin(origin)) return false;
  if (origin === DEFAULT_PUBLIC_BOOKING_ORIGIN) return true;
  return Array.isArray(extraOrigins)
    && extraOrigins.some((extra) => extra === origin && isValidPublicBookingOrigin(extra));
}

function setHeader(response, name, value) {
  if (typeof response.set === "function") response.set(name, value);
  else if (typeof response.setHeader === "function") response.setHeader(name, value);
}

function sendJson(response, statusCode, body) {
  return response.status(statusCode).json(body);
}

function readHeader(request, name) {
  if (typeof request.get === "function") return request.get(name);
  const headers = request.headers || {};
  return headers[name.toLowerCase()] || headers[name] || "";
}

async function consumeRateLimit(db, ip, nowMs) {
  const key = createHash("sha256").update(ip || "unknown").digest("hex");
  const ref = db.collection("ram_care_public_booking_limits").doc(key);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const previous = snapshot.exists ? snapshot.data() || {} : {};
    const windowStartMs = Number(previous.windowStartMs);
    const count = Number(previous.count);
    const inWindow = Number.isFinite(windowStartMs)
      && nowMs >= windowStartMs
      && nowMs - windowStartMs < RATE_WINDOW_MS;

    if (inWindow && Number.isFinite(count) && count >= RATE_LIMIT_MAX) {
      throw new BookingRateLimitError();
    }

    transaction.set(ref, {
      windowStartMs: inWindow ? windowStartMs : nowMs,
      count: inWindow && Number.isFinite(count) ? count + 1 : 1,
      updatedAt: new Date(nowMs),
    }, { merge: true });
  });
}

function publicError(reason) {
  const messages = {
    invalid_payload: "البيانات المرسلة غير مكتملة أو غير صحيحة.",
    unknown_field: "تعذر قبول الطلب بسبب وجود بيانات غير مسموح بها.",
    consent_required: "يرجى الموافقة على استخدام بيانات التواصل لإرسال طلب الحجز.",
    invalid_name: "اكتبي الاسم بشكل صحيح.",
    invalid_phone: "راجعي رقم الهاتف أو واتساب.",
    invalid_branch: "اختاري فرعًا من القائمة.",
    invalid_visit_type: "اختاري نوع الزيارة من القائمة.",
    invalid_date: "اختاري تاريخًا صحيحًا.",
    date_out_of_range: "اختاري تاريخًا من اليوم وحتى 90 يومًا قادمًا.",
    invalid_time: "اختاري وقتًا من القائمة.",
    time_in_past: "اختاري وقتًا لاحقًا؛ الموعد المحدد مرّ بالفعل.",
  };
  return messages[reason] || "راجعي البيانات ثم حاولي مرة أخرى.";
}

export function createPublicBookingHandler({
  db,
  now = () => new Date(),
  allowedOrigins = [],
  projectId,
  approvedProjectId,
}) {
  if (!db || typeof db.collection !== "function" || typeof db.runTransaction !== "function") {
    throw new TypeError("A Firestore-compatible db instance is required.");
  }

  return async function submitPublicBooking(request, response) {
    const runtimeProjectId = projectId
      || process.env.GCLOUD_PROJECT
      || process.env.GCP_PROJECT
      || process.env.GOOGLE_CLOUD_PROJECT
      || "";
    const explicitlyApprovedProjectId = approvedProjectId
      || process.env.RAM_CLINICS_BOOKING_PROJECT_ID
      || "";
    if (!runtimeProjectId
      || runtimeProjectId === TEST_ONLY_FIREBASE_PROJECT_ID
      || !explicitlyApprovedProjectId
      || runtimeProjectId !== explicitlyApprovedProjectId) {
      setHeader(response, "Cache-Control", "no-store");
      setHeader(response, "X-Content-Type-Options", "nosniff");
      return sendJson(response, 503, {
        success: false,
        message: "خدمة الحجز متوقفة حتى يتم اعتماد مشروع Firebase الخاص بالعيادة.",
      });
    }

    const origin = readHeader(request, "origin");
    if (!isAllowedPublicBookingOrigin(origin, allowedOrigins)) {
      return sendJson(response, 403, { success: false, message: "هذا الرابط غير معتمد لإرسال الحجوزات." });
    }

    setHeader(response, "Access-Control-Allow-Origin", origin);
    setHeader(response, "Vary", "Origin");
    setHeader(response, "Access-Control-Allow-Methods", "POST, OPTIONS");
    setHeader(response, "Access-Control-Allow-Headers", "Content-Type");
    setHeader(response, "Cache-Control", "no-store");
    setHeader(response, "X-Content-Type-Options", "nosniff");

    if (request.method === "OPTIONS") {
      if (typeof response.status === "function") return response.status(204).send("");
      response.statusCode = 204;
      return response.end("");
    }
    if (request.method !== "POST") {
      setHeader(response, "Allow", "POST, OPTIONS");
      return sendJson(response, 405, { success: false, message: "طريقة الطلب غير مدعومة." });
    }

    let bodySize = 0;
    try {
      bodySize = Buffer.byteLength(JSON.stringify(request.body ?? null), "utf8");
    } catch {
      return sendJson(response, 400, { success: false, message: "تعذر قراءة بيانات الحجز." });
    }
    if (bodySize > MAX_BODY_BYTES) {
      return sendJson(response, 413, { success: false, message: "حجم الطلب أكبر من المسموح." });
    }

    const timestamp = now();
    const validation = validatePublicBookingInput(request.body, timestamp);
    if (!validation.ok) {
      return sendJson(response, 400, { success: false, message: publicError(validation.reason) });
    }
    if (validation.spam) {
      return sendJson(response, 201, {
        success: true,
        message: "تم استلام طلبك. سيتواصل معك الاستقبال لتأكيد الموعد.",
      });
    }

    try {
      await consumeRateLimit(db, typeof request.ip === "string" ? request.ip : "unknown", timestamp.getTime());

      // Reject a time that is already confirmed, but allow multiple pending requests;
      // reception performs the final conflict check before confirming any request.
      const sameDateSnapshot = await db.collection("ram_care_bookings")
        .where("date", "==", validation.data.date)
        .get();
      const slotAlreadyConfirmed = sameDateSnapshot.docs.some((snapshot) => {
        const existing = snapshot.data() || {};
        return existing.branch === validation.data.branch
          && existing.time === validation.data.time
          && existing.status !== "ملغي"
          && (existing.arrived === true
            || existing.status === "مؤكد"
            || existing.status === "تم الدخول للطبيب");
      });
      if (slotAlreadyConfirmed) {
        return sendJson(response, 409, {
          success: false,
          message: "هذا الوقت مؤكد بالفعل في الفرع المختار. اختاري وقتًا آخر.",
        });
      }

      const bookingRef = db.collection("ram_care_bookings").doc();
      await bookingRef.set({
        ...validation.data,
        status: "طلب أونلاين جديد",
        updatedAt: timestamp.toISOString(),
      });

      // Do not return the document ID or allow the public caller to read booking records.
      return sendJson(response, 201, {
        success: true,
        message: "تم استلام طلبك. الحجز غير نهائي حتى يتواصل معك الاستقبال لتأكيد الموعد.",
      });
    } catch (error) {
      if (error instanceof BookingRateLimitError) {
        return sendJson(response, 429, {
          success: false,
          message: "تم إرسال طلبات كثيرة من هذا الاتصال. يرجى المحاولة بعد 15 دقيقة.",
        });
      }
      return sendJson(response, 500, {
        success: false,
        message: "تعذر إرسال الطلب حاليًا. جرّبي مرة أخرى بعد قليل.",
      });
    }
  };
}
