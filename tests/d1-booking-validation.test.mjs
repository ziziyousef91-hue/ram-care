import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_BOOKING_BODY_BYTES,
  validateBookingRequest,
} from "../prototype/cloudflare-d1/booking-validation.mjs";

const now = new Date("2026-12-14T12:00:00.000Z");
const valid = {
  patientName: "Synthetic patient",
  phone: "01000000000",
  branch: "الفرع الرئيسي",
  visitType: "كشف جديد",
  preferredDate: "2030-01-15",
  preferredTime: "17:00",
  consent: true,
};

function request(overrides = {}, options = {}) {
  const body = Object.hasOwn(options, "rawBody") ? options.rawBody : JSON.stringify({ ...valid, ...overrides });
  return validateBookingRequest({
    method: "POST",
    contentType: "application/json",
    contentLength: new TextEncoder().encode(body).byteLength,
    origin: "https://ram-clinics-ui.pages.dev",
    expectedOrigin: "https://ram-clinics-ui.pages.dev",
    rawBody: body,
    now,
    ...options,
  });
}

test("validator accepts a valid synthetic booking request and returns normalized strings", () => {
  const result = request({ patientName: "  Synthetic patient  ", phone: " 01000000000 " });
  assert.equal(result.ok, true);
  assert.equal(result.value.patientName, "Synthetic patient");
  assert.equal(result.value.phone, "01000000000");
  assert.equal(result.value.consent, true);
});

test("validator rejects wrong methods, origins, and content types", () => {
  assert.equal(request({}, { method: "GET" }).status, 405);
  assert.equal(request({}, { origin: "https://evil.example" }).status, 403);
  assert.equal(request({}, { expectedOrigin: "http://ram-clinics-ui.pages.dev" }).error, "booking_not_configured");
  assert.equal(request({}, { expectedOrigin: "https://ram-clinics-ui.pages.dev/path" }).error, "booking_not_configured");
  assert.equal(request({}, { contentType: "text/plain" }).status, 415);
});

test("validator rejects oversized and malformed bodies before data is accepted", () => {
  assert.equal(request({}, { contentLength: MAX_BOOKING_BODY_BYTES + 1 }).status, 413);
  assert.equal(request({}, { contentLength: 1 }).status, 400);
  assert.equal(request({}, { rawBody: "{" }).status, 400);
  assert.equal(request({}, { rawBody: "x".repeat(MAX_BOOKING_BODY_BYTES + 1) }).status, 413);
  assert.equal(request({ unexpectedRole: "manager" }).status, 400);
});

test("validator rejects impossible/past dates and disallowed booking values", () => {
  for (const overrides of [
    { preferredDate: "2030-02-30" },
    { preferredDate: "2030-13-01" },
    { preferredDate: "2020-01-01" },
    { branch: "Unknown branch" },
    { visitType: "diagnosis" },
    { preferredTime: "03:00" },
    { patientName: " " },
    { phone: "" },
    { phone: "....... " },
  ]) {
    assert.equal(request(overrides).ok, false, JSON.stringify(overrides));
  }
});

test("validator accepts an empty browser honeypot but rejects attempts that fill it", () => {
  assert.equal(request({ website: "" }).ok, true);
  assert.equal(request({ website: "https://attacker.example" }).ok, false);
  assert.equal(request({ website: "x".repeat(201) }).ok, false);
});

test("validator requires explicit consent", () => {
  assert.equal(request({ consent: false }).error, "consent_required");
  assert.equal(request({ consent: "yes" }).error, "consent_required");
});


test("validator compares the requested date against the clinic-local calendar day", () => {
  const afterCairoMidnight = new Date("2026-12-14T22:30:00.000Z");
  assert.equal(request({ preferredDate: "2026-12-14" }, { now: afterCairoMidnight }).ok, false);
  assert.equal(request({ preferredDate: "2026-12-15" }, { now: afterCairoMidnight }).ok, true);
});

test("validator rejects same-day slots that have already started in Cairo time", () => {
  const beforeFirstSlot = new Date("2026-12-14T13:59:00.000Z"); // 15:59 Cairo
  const atFirstSlot = new Date("2026-12-14T14:00:00.000Z"); // 16:00 Cairo
  assert.equal(request(
    { preferredDate: "2026-12-14", preferredTime: "16:00" },
    { now: beforeFirstSlot },
  ).ok, true);
  assert.equal(request(
    { preferredDate: "2026-12-14", preferredTime: "16:00" },
    { now: atFirstSlot },
  ).ok, false);
  assert.equal(request(
    { preferredDate: "2026-12-14", preferredTime: "16:30" },
    { now: atFirstSlot },
  ).ok, true);
});

test("validator fails closed when the configured clinic timezone is invalid", () => {
  assert.equal(request({}, { clinicTimeZone: "Not/A_Timezone" }).error, "booking_not_configured");
});
