import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const schema = readFileSync(new URL("../migrations/0001_d1_booking.sql", import.meta.url), "utf8");

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  return db;
}

function insertBooking(db, overrides = {}) {
  const booking = {
    request_id: "SYNTH-REQ-001",
    patient_name: "Synthetic patient",
    phone: "01000000000",
    branch: "الفرع الرئيسي",
    visit_type: "كشف جديد",
    preferred_date: "2030-01-15",
    preferred_time: "17:00",
    consent_at: "2030-01-01T10:00:00.000Z",
    status: "pending",
    created_at: "2030-01-01T10:00:00.000Z",
    updated_at: "2030-01-01T10:00:00.000Z",
    status_updated_by: null,
    ...overrides,
  };
  db.prepare(`
    INSERT INTO booking_requests (
      request_id, patient_name, phone, branch, visit_type, preferred_date,
      preferred_time, consent_at, status, created_at, updated_at, status_updated_by
    ) VALUES (
      $request_id, $patient_name, $phone, $branch, $visit_type, $preferred_date,
      $preferred_time, $consent_at, $status, $created_at, $updated_at, $status_updated_by
    )
  `).run(booking);
}

test("D1 schema creates tables and accepts a synthetic pending request", () => {
  const db = setup();
  try {
    insertBooking(db);
    const row = db.prepare("SELECT status, branch, visit_type FROM booking_requests WHERE request_id = ?")
      .get("SYNTH-REQ-001");
    assert.deepEqual({ ...row }, {
      status: "pending",
      branch: "الفرع الرئيسي",
      visit_type: "كشف جديد",
    });
  } finally {
    db.close();
  }
});

test("D1 schema rejects unsupported fields and impossible calendar dates", () => {
  const cases = [
    { branch: "غير معروف" },
    { visit_type: "تشخيص طبي" },
    { preferred_time: "03:00" },
    { preferred_date: "2030/01/15" },
    { preferred_date: "2030-13-15" },
    { preferred_date: "2030-02-30" },
    { patient_name: " " },
    { patient_name: "<script>alert(1)</script>" },
    { patient_name: "Synthetic\npatient" },
    { phone: "" },
    { phone: "....... " },
    { phone: "010ABC00000" },
    { phone: "010/000-000" },
    { status: "approved" },
    { status: "confirmed" },
    { status: "cancelled" },
    { status_updated_by: "forged-staff-subject" },
  ];
  for (const [index, override] of cases.entries()) {
    const db = setup();
    try {
      assert.throws(() => insertBooking(db, {
        request_id: `SYNTH-REQ-${index + 2}`,
        ...override,
      }), /constraint failed|new_booking_must_start_pending/i, `Expected constraint rejection for ${JSON.stringify(override)}`);
    } finally {
      db.close();
    }
  }
});

test("status audit requires an existing request and a real status transition", () => {
  const db = setup();
  try {
    assert.throws(() => db.prepare(`
      INSERT INTO booking_status_audit
        (audit_id, request_id, previous_status, new_status, changed_by_subject, changed_at)
      VALUES ('AUDIT-1', 'MISSING', 'pending', 'confirmed', 'staff-test-subject', '2030-01-01T10:00:00.000Z')
    `).run(), /FOREIGN KEY constraint failed/i);

    insertBooking(db);
    assert.throws(() => db.prepare(`
      INSERT INTO booking_status_audit
        (audit_id, request_id, previous_status, new_status, changed_by_subject, changed_at)
      VALUES ('AUDIT-2', 'SYNTH-REQ-001', 'pending', 'pending', 'staff-test-subject', '2030-01-01T10:00:00.000Z')
    `).run(), /constraint failed/i);

    db.prepare(`
      INSERT INTO booking_status_audit
        (audit_id, request_id, previous_status, new_status, changed_by_subject, changed_at)
      VALUES ('AUDIT-3', 'SYNTH-REQ-001', 'pending', 'confirmed', 'staff-test-subject', '2030-01-01T10:01:00.000Z')
    `).run();
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM booking_status_audit").get().count, 1);
  } finally {
    db.close();
  }
});


test("status transitions are constrained and audit is written atomically by trigger", () => {
  const db = setup();
  try {
    insertBooking(db);
    const result = db.prepare(`
      UPDATE booking_requests
      SET status = 'confirmed', status_updated_by = 'staff-test-subject',
          updated_at = '2030-01-01T10:01:00.000Z'
      WHERE request_id = 'SYNTH-REQ-001' AND status = 'pending'
    `).run();
    assert.equal(result.changes, 1);
    assert.deepEqual({ ...db.prepare(`
      SELECT previous_status, new_status, changed_by_subject, changed_at
      FROM booking_status_audit WHERE request_id = 'SYNTH-REQ-001'
    `).get() }, {
      previous_status: "pending",
      new_status: "confirmed",
      changed_by_subject: "staff-test-subject",
      changed_at: "2030-01-01T10:01:00.000Z",
    });

    assert.throws(() => db.prepare(`
      UPDATE booking_requests SET status = 'pending', status_updated_by = 'staff-test-subject',
        updated_at = '2030-01-01T10:02:00.000Z'
      WHERE request_id = 'SYNTH-REQ-001'
    `).run(), /invalid_status_transition/i);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM booking_status_audit").get().count, 1);
  } finally {
    db.close();
  }
});

test("status change without verified staff subject is rejected and creates no audit", () => {
  const db = setup();
  try {
    insertBooking(db);
    assert.throws(() => db.prepare(`
      UPDATE booking_requests SET status = 'confirmed', status_updated_by = NULL,
        updated_at = '2030-01-01T10:02:00.000Z'
      WHERE request_id = 'SYNTH-REQ-001'
    `).run(), /status_change_requires_staff_subject/i);
    assert.equal(db.prepare("SELECT status FROM booking_requests").get().status, "pending");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM booking_status_audit").get().count, 0);
  } finally {
    db.close();
  }
});


test("arrival and patient-link changes require a verified actor and are audited without patient details", () => {
  const db = setup();
  try {
    insertBooking(db);
    assert.throws(() => db.prepare(`
      UPDATE booking_requests SET arrived = 1, updated_at = '2030-01-01T10:01:00.000Z'
      WHERE request_id = 'SYNTH-REQ-001'
    `).run(), /staff_field_change_requires_staff_subject/i);

    db.prepare(`
      UPDATE booking_requests
      SET arrived = 1, status_updated_by = 'staff-test-subject',
          updated_at = '2030-01-01T10:01:00.000Z'
      WHERE request_id = 'SYNTH-REQ-001'
    `).run();
    db.prepare(`
      UPDATE booking_requests
      SET linked_patient_id = 'synthetic-patient-1', status_updated_by = 'staff-test-subject',
          updated_at = '2030-01-01T10:02:00.000Z'
      WHERE request_id = 'SYNTH-REQ-001'
    `).run();

    assert.deepEqual({ ...db.prepare(`
      SELECT arrived, linked_patient_id FROM booking_requests WHERE request_id = 'SYNTH-REQ-001'
    `).get() }, { arrived: 1, linked_patient_id: "synthetic-patient-1" });
    assert.deepEqual(db.prepare(`
      SELECT action, actor_subject FROM booking_staff_actions
      ORDER BY changed_at, action
    `).all().map(row => ({ ...row })), [
      { action: "arrival", actor_subject: "staff-test-subject" },
      { action: "patient_link", actor_subject: "staff-test-subject" }
    ]);
    assert.equal(db.prepare("PRAGMA table_info(booking_staff_actions)").all().some(row => row.name === "patient_name"), false);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM booking_staff_actions").get().count, 2);
  } finally {
    db.close();
  }
});

test("migration enforces one active manager per clinic database", () => {
  const db = setup();
  try {
    db.prepare("INSERT INTO clinic_staff_roles (subject_uid, role, active, created_at, updated_at) VALUES (?, 'manager', 1, ?, ?)")
      .run("synthetic-owner-1", "2030-01-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z");
    assert.throws(() => db.prepare(
      "INSERT INTO clinic_staff_roles (subject_uid, role, active, created_at, updated_at) VALUES (?, 'manager', 1, ?, ?)"
    ).run("synthetic-owner-2", "2030-01-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z"), /unique constraint failed/i);
    db.prepare("UPDATE clinic_staff_roles SET active = 0 WHERE subject_uid = ?").run("synthetic-owner-1");
    db.prepare("INSERT INTO clinic_staff_roles (subject_uid, role, active, created_at, updated_at) VALUES (?, 'manager', 1, ?, ?)")
      .run("synthetic-owner-2", "2030-01-01T00:00:00.000Z", "2030-01-01T00:00:00.000Z");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM clinic_staff_roles WHERE role = 'manager' AND active = 1").get().count, 1);
  } finally {
    db.close();
  }
});

test("rate limit records accept only HMAC-shaped keys and a bounded count", () => {
  const db = setup();
  try {
    db.prepare("INSERT INTO public_booking_rate_limits (key_hash, window_start_ms, request_count, updated_at) VALUES (?, ?, ?, ?)")
      .run("a".repeat(64), 1900000000000, 1, "2030-01-01T00:00:00.000Z");
    assert.throws(() => db.prepare(
      "INSERT INTO public_booking_rate_limits (key_hash, window_start_ms, request_count, updated_at) VALUES (?, ?, ?, ?)"
    ).run("raw-ip-address", 1900000000000, 1, "2030-01-01T00:00:00.000Z"), /constraint failed/i);
    assert.throws(() => db.prepare(
      "INSERT INTO public_booking_rate_limits (key_hash, window_start_ms, request_count, updated_at) VALUES (?, ?, ?, ?)"
    ).run("b".repeat(64), 1900000000000, 6, "2030-01-01T00:00:00.000Z"), /constraint failed/i);
  } finally {
    db.close();
  }
});
