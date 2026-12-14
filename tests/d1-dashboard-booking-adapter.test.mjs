import test from "node:test";
import assert from "node:assert/strict";
import {
  d1RowToDashboardBooking,
  dashboardStatusToD1Status,
  dashboardDraftToPublicIntake,
} from "../prototype/cloudflare-d1/dashboard-booking-adapter.mjs";

const row = {
  request_id: "synthetic-001",
  patient_name: "مريض تجريبي",
  phone: "+201000000000",
  branch: "الفرع الرئيسي",
  visit_type: "كشف جديد",
  preferred_date: "2030-01-15",
  preferred_time: "16:30",
  status: "pending",
  created_at: "2030-01-01T10:00:00.000Z",
  updated_at: "2030-01-01T10:00:00.000Z",
  consent_at: "2030-01-01T10:00:00.000Z",
};

test("maps a synthetic D1 row to the existing dashboard field names", () => {
  const booking = d1RowToDashboardBooking(row);
  assert.equal(booking.id, "synthetic-001");
  assert.equal(booking.name, "مريض تجريبي");
  assert.equal(booking.date, "2030-01-15");
  assert.equal(booking.time, "16:30");
  assert.equal(booking.status, "في انتظار تأكيد الريسبشن");
  assert.equal(booking.arrived, false);
  assert.equal(booking.patientId, null);
  assert.equal(booking.source, "d1-public-intake-review-only");
  assert.equal("consent_at" in booking, false);
});

test("maps only the supported status vocabulary", () => {
  assert.equal(dashboardStatusToD1Status("في انتظار تأكيد الريسبشن"), "pending");
  assert.equal(dashboardStatusToD1Status("مؤكد"), "confirmed");
  assert.equal(dashboardStatusToD1Status("ملغي"), "cancelled");
  assert.throws(() => dashboardStatusToD1Status("تم الدخول للطبيب"), /Unsupported/);
});

test("rejects missing fields, invalid dates, and unknown status values", () => {
  assert.throws(() => d1RowToDashboardBooking({ ...row, phone: "" }), /phone is required/);
  assert.throws(() => d1RowToDashboardBooking({ ...row, preferred_date: "2030-02-30" }), /invalid date/);
  assert.throws(() => d1RowToDashboardBooking({ ...row, preferred_time: "25:90" }), /unsupported time/);
  assert.throws(() => d1RowToDashboardBooking({ ...row, preferred_time: "15:00" }), /unsupported time/);
  assert.throws(() => d1RowToDashboardBooking({ ...row, status: "arrived" }), /unsupported status/);
});

test("builds a narrow public payload without internal dashboard fields", () => {
  const payload = dashboardDraftToPublicIntake({
    name: " مريض تجريبي ",
    phone: " 01000000000 ",
    branch: "الفرع الرئيسي",
    visitType: "كشف جديد",
    date: "2030-01-15",
    time: "16:30",
    status: "مؤكد",
    arrived: true,
    patientId: "internal-patient-id",
    id: "internal-dashboard-id",
  }, true);
  assert.deepEqual(payload, {
    patientName: "مريض تجريبي",
    phone: "01000000000",
    branch: "الفرع الرئيسي",
    visitType: "كشف جديد",
    preferredDate: "2030-01-15",
    preferredTime: "16:30",
    consent: true,
  });
  assert.throws(() => dashboardDraftToPublicIntake({ name: "x" }, false), /consent/);
  assert.throws(() => dashboardDraftToPublicIntake({
    name: "مريض", phone: "01000000000", branch: "الفرع الرئيسي",
    visitType: "كشف جديد", date: "2030-02-30", time: "16:30",
  }, true), /invalid date/);
  assert.throws(() => dashboardDraftToPublicIntake({
    name: "مريض", phone: "01000000000", branch: "الفرع الرئيسي",
    visitType: "كشف جديد", date: "2030-01-15", time: "15:00",
  }, true), /unsupported time/);
});
