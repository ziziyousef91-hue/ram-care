-- RAM CLINICS Cloudflare D1 booking prototype — schema only.
-- Synthetic/test use only. This file is NOT connected to production.
-- Do not store diagnoses, clinical notes, national IDs, or payment details here.
-- The public API must never expose these rows or return the internal request ID.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS booking_requests (
  request_id TEXT PRIMARY KEY NOT NULL,
  patient_name TEXT NOT NULL CHECK (
    length(trim(patient_name)) BETWEEN 2 AND 120
    AND instr(patient_name, '<') = 0
    AND instr(patient_name, '>') = 0
    AND instr(patient_name, char(9)) = 0
    AND instr(patient_name, char(10)) = 0
    AND instr(patient_name, char(13)) = 0
  ),
  phone TEXT NOT NULL CHECK (
    length(trim(phone)) BETWEEN 7 AND 30
    AND phone GLOB '*[0-9]*'
    AND phone NOT GLOB '*[^0-9+(). -]*'
  ),
  branch TEXT NOT NULL CHECK (branch IN (
    'الفرع الرئيسي',
    'فرع التغذية العلاجية',
    'فرع العلاج الطبيعي'
  )),
  visit_type TEXT NOT NULL CHECK (visit_type IN (
    'كشف جديد',
    'متابعة',
    'جلسة علاج طبيعي'
  )),
  preferred_date TEXT NOT NULL CHECK (
    length(preferred_date) = 10
    AND preferred_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND date(preferred_date) IS NOT NULL
    AND date(preferred_date, '+0 days') = preferred_date
  ),
  preferred_time TEXT NOT NULL CHECK (
    preferred_time IN (
      '16:00','16:30','17:00','17:30','18:00','18:30',
      '19:00','19:30','20:00','20:30','21:00'
    )
  ),
  consent_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','confirmed','cancelled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status_updated_by TEXT,
  arrived INTEGER NOT NULL DEFAULT 0 CHECK (arrived IN (0,1)),
  linked_patient_id TEXT CHECK (
    linked_patient_id IS NULL OR (
      length(trim(linked_patient_id)) BETWEEN 1 AND 512
      AND instr(linked_patient_id, '/') = 0
      AND linked_patient_id NOT IN ('.','..')
    )
  ),
  CHECK (length(trim(consent_at)) > 0),
  CHECK (length(trim(created_at)) > 0),
  CHECK (length(trim(updated_at)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_booking_requests_status_created
  ON booking_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_booking_requests_date_time
  ON booking_requests(preferred_date, preferred_time);

-- Minimal audit trail for staff status changes. Do not copy patient name/phone
-- into the audit log; reference the request ID and verified staff subject only.
CREATE TABLE IF NOT EXISTS booking_status_audit (
  audit_id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT NOT NULL,
  previous_status TEXT NOT NULL
    CHECK (previous_status IN ('pending','confirmed','cancelled')),
  new_status TEXT NOT NULL
    CHECK (new_status IN ('pending','confirmed','cancelled')),
  changed_by_subject TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  FOREIGN KEY (request_id) REFERENCES booking_requests(request_id)
    ON DELETE RESTRICT,
  CHECK (previous_status <> new_status),
  CHECK (length(trim(changed_by_subject)) > 0),
  CHECK (length(trim(changed_at)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_booking_status_audit_request_changed
  ON booking_status_audit(request_id, changed_at DESC);

-- Audit workflow actions by actor and timestamp only; never copy patient details.
CREATE TABLE IF NOT EXISTS booking_staff_actions (
  action_id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('arrival','patient_link')),
  actor_subject TEXT NOT NULL CHECK (length(trim(actor_subject)) BETWEEN 1 AND 128),
  changed_at TEXT NOT NULL CHECK (length(trim(changed_at)) > 0),
  FOREIGN KEY (request_id) REFERENCES booking_requests(request_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_booking_staff_actions_request_changed
  ON booking_staff_actions(request_id, changed_at DESC);


-- New requests must start pending; direct SQL inserts cannot bypass the
-- status transition/audit path by inserting an already-confirmed request.
CREATE TRIGGER IF NOT EXISTS validate_booking_initial_state
BEFORE INSERT ON booking_requests
WHEN NEW.status <> 'pending' OR NEW.status_updated_by IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'new_booking_must_start_pending');
END;

-- Enforce the transition graph and create the audit record inside the same
-- SQLite statement/transaction as the status change.
CREATE TRIGGER IF NOT EXISTS validate_booking_status_transition
BEFORE UPDATE OF status ON booking_requests
WHEN OLD.status <> NEW.status
BEGIN
  SELECT CASE
    WHEN NEW.status_updated_by IS NULL OR length(trim(NEW.status_updated_by)) = 0
      THEN RAISE(ABORT, 'status_change_requires_staff_subject')
    WHEN OLD.status = 'pending' AND NEW.status = 'confirmed' THEN NULL
    WHEN OLD.status IN ('pending', 'confirmed') AND NEW.status = 'cancelled' THEN NULL
    ELSE RAISE(ABORT, 'invalid_status_transition')
  END;
END;

CREATE TRIGGER IF NOT EXISTS audit_booking_status_transition
AFTER UPDATE OF status ON booking_requests
WHEN OLD.status <> NEW.status
BEGIN
  INSERT INTO booking_status_audit (
    audit_id, request_id, previous_status, new_status, changed_by_subject, changed_at
  ) VALUES (
    lower(hex(randomblob(16))),
    OLD.request_id,
    OLD.status,
    NEW.status,
    NEW.status_updated_by,
    NEW.updated_at
  );
END;

CREATE TRIGGER IF NOT EXISTS validate_booking_staff_field_update
BEFORE UPDATE OF arrived, linked_patient_id ON booking_requests
WHEN OLD.arrived <> NEW.arrived
  OR COALESCE(OLD.linked_patient_id, '') <> COALESCE(NEW.linked_patient_id, '')
BEGIN
  SELECT CASE
    WHEN NEW.status_updated_by IS NULL OR length(trim(NEW.status_updated_by)) = 0
      THEN RAISE(ABORT, 'staff_field_change_requires_staff_subject')
    ELSE NULL
  END;
END;

CREATE TRIGGER IF NOT EXISTS audit_booking_arrival_update
AFTER UPDATE OF arrived ON booking_requests
WHEN OLD.arrived <> NEW.arrived
BEGIN
  INSERT INTO booking_staff_actions (action_id, request_id, action, actor_subject, changed_at)
  VALUES (lower(hex(randomblob(16))), NEW.request_id, 'arrival', NEW.status_updated_by, NEW.updated_at);
END;

CREATE TRIGGER IF NOT EXISTS audit_booking_patient_link_update
AFTER UPDATE OF linked_patient_id ON booking_requests
WHEN COALESCE(OLD.linked_patient_id, '') <> COALESCE(NEW.linked_patient_id, '')
BEGIN
  INSERT INTO booking_staff_actions (action_id, request_id, action, actor_subject, changed_at)
  VALUES (lower(hex(randomblob(16))), NEW.request_id, 'patient_link', NEW.status_updated_by, NEW.updated_at);
END;

-- Clinic-specific staff roles. This database is isolated to one clinic.
-- Role values are server-owned; never accept them directly from the browser.
CREATE TABLE IF NOT EXISTS clinic_staff_roles (
  subject_uid TEXT PRIMARY KEY NOT NULL CHECK (length(trim(subject_uid)) BETWEEN 1 AND 128),
  role TEXT NOT NULL CHECK (role IN ('manager','reception','doctor','nursing','session_doctor','intern')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL CHECK (length(trim(created_at)) > 0),
  updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0)
);

-- Only one active manager may own this isolated clinic database at a time.
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_clinic_manager
  ON clinic_staff_roles(role)
  WHERE role = 'manager' AND active = 1;

-- Store only a keyed hash of the requester key, never the raw client IP.
-- Old windows can be pruned by a scheduled maintenance task in a later release.
CREATE TABLE IF NOT EXISTS public_booking_rate_limits (
  key_hash TEXT NOT NULL CHECK (
    length(key_hash) = 64 AND key_hash NOT GLOB '*[^0-9a-f]*'
  ),
  window_start_ms INTEGER NOT NULL CHECK (window_start_ms >= 0),
  request_count INTEGER NOT NULL CHECK (request_count BETWEEN 1 AND 5),
  updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
  PRIMARY KEY (key_hash, window_start_ms)
);

