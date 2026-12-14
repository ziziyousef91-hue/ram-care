// RAM CLINICS D1-to-dashboard contract adapter (review prototype only).
// This maps public-intake rows for tests and contract review. It is NOT a live
// API client and must not replace the Firestore listener until protected
// staff endpoints, arrival workflow, patient linking, and E2E tests exist.

const STATUS_TO_DASHBOARD = Object.freeze({
  pending: "في انتظار تأكيد الريسبشن",
  confirmed: "مؤكد",
  cancelled: "ملغي",
});

const DASHBOARD_TO_STATUS = Object.freeze({
  "في انتظار تأكيد الريسبشن": "pending",
  "مؤكد": "confirmed",
  "ملغي": "cancelled",
});

const ALLOWED_TIMES = new Set([
  "16:00", "16:30", "17:00", "17:30", "18:00", "18:30",
  "19:00", "19:30", "20:00", "20:30", "21:00",
]);

const REQUIRED_TEXT = ["request_id", "patient_name", "phone", "branch", "visit_type",
  "preferred_date", "preferred_time", "status", "created_at", "updated_at"];

function requiredText(row, key) {
  const value = row?.[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`Invalid booking row: ${key} is required`);
  }
  return value.trim();
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(value))
    && new Date(value + "T00:00:00.000Z").toISOString().slice(0, 10) === value;
}

export function d1RowToDashboardBooking(row) {
  for (const key of REQUIRED_TEXT) requiredText(row, key);
  const status = requiredText(row, "status");
  if (!Object.hasOwn(STATUS_TO_DASHBOARD, status)) {
    throw new TypeError("Invalid booking row: unsupported status");
  }
  const date = requiredText(row, "preferred_date");
  if (!validDate(date)) throw new TypeError("Invalid booking row: invalid date");
  const time = requiredText(row, "preferred_time");
  if (!ALLOWED_TIMES.has(time)) throw new TypeError("Invalid booking row: unsupported time");

  // Explicitly model what the public-intake schema does not support yet.
  // These defaults are not a replacement for arrival/patient-link endpoints.
  return {
    id: requiredText(row, "request_id"),
    name: requiredText(row, "patient_name"),
    phone: requiredText(row, "phone"),
    branch: requiredText(row, "branch"),
    visitType: requiredText(row, "visit_type"),
    date,
    time,
    status: STATUS_TO_DASHBOARD[status],
    arrived: false,
    updatedAt: requiredText(row, "updated_at"),
    createdAt: requiredText(row, "created_at"),
    patientId: null,
    source: "d1-public-intake-review-only",
  };
}

export function dashboardStatusToD1Status(status) {
  if (typeof status !== "string" || !Object.hasOwn(DASHBOARD_TO_STATUS, status)) {
    throw new TypeError("Unsupported dashboard booking status");
  }
  return DASHBOARD_TO_STATUS[status];
}

// Keep the public intake payload intentionally narrow. Never forward a whole
// dashboard record: it may contain internal workflow or patient-link fields.
export function dashboardDraftToPublicIntake(draft, consent) {
  if (consent !== true) throw new TypeError("Explicit consent is required");
  const payload = {
    patientName: draft?.name,
    phone: draft?.phone,
    branch: draft?.branch,
    visitType: draft?.visitType,
    preferredDate: draft?.date,
    preferredTime: draft?.time,
    consent: true,
  };
  for (const [key, value] of Object.entries(payload)) {
    if (key === "consent") continue;
    if (typeof value !== "string" || value.trim() === "") {
      throw new TypeError(`Invalid booking draft: ${key} is required`);
    }
    payload[key] = value.trim();
  }
  // Validate public-input date/time here too; never rely on the UI alone.
  if (!validDate(payload.preferredDate)) {
    throw new TypeError("Invalid booking draft: invalid date");
  }
  if (!ALLOWED_TIMES.has(payload.preferredTime)) {
    throw new TypeError("Invalid booking draft: unsupported time");
  }
  return payload;
}
