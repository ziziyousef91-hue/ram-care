// Cloudflare D1 adapter prototype. Never bind to production until separately reviewed.
const STATUS_TRANSITIONS = Object.freeze({
  confirmed: ["pending"],
  cancelled: ["pending", "confirmed"],
});
const isoNow = () => new Date().toISOString();

function requiredD1(db) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("D1 binding required");
  return db;
}

export function createD1BookingStore(db, options = {}) {
  requiredD1(db);
  const now = options.now || isoNow;
  const makeId = options.makeId || (() => crypto.randomUUID());

  return {
    async createBooking(record) {
      if (!record || record.status !== "pending" || record.consent !== true) {
        throw new TypeError("validated pending booking required");
      }
      const id = makeId();
      const createdAt = record.createdAt || now();
      const consentAt = record.consentAt || createdAt;
      const statement = db.prepare(`
        INSERT INTO booking_requests (
          request_id, patient_name, phone, branch, visit_type, preferred_date,
          preferred_time, consent_at, status, created_at, updated_at, status_updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL)
      `).bind(
        id, record.patientName, record.phone, record.branch, record.visitType,
        record.preferredDate, record.preferredTime, consentAt, createdAt, createdAt,
      );
      await statement.run();
      return { id, status: "pending", createdAt };
    },

    async listBookings({ limit = 100 } = {}) {
      const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(limit, 100)) : 100;
      const result = await db.prepare(`
        SELECT request_id AS id, patient_name AS patientName, phone, branch,
               visit_type AS visitType, preferred_date AS preferredDate,
               preferred_time AS preferredTime, status, created_at AS createdAt,
               arrived, linked_patient_id AS patientId
        FROM booking_requests
        ORDER BY created_at DESC
        LIMIT ?
      `).bind(safeLimit).all();
      return Array.isArray(result?.results) ? result.results : [];
    },

    async updateStatusWithAudit({ bookingId, newStatus, allowedPreviousStatuses, changedBySubject }) {
      const permitted = STATUS_TRANSITIONS[newStatus];
      if (!permitted || !Array.isArray(allowedPreviousStatuses)
          || allowedPreviousStatuses.length !== permitted.length
          || !permitted.every((status) => allowedPreviousStatuses.includes(status))
          || typeof changedBySubject !== "string" || !changedBySubject.trim()) {
        return { kind: "invalid_transition" };
      }

      const updatedAt = now();
      const result = await db.prepare(`
        UPDATE booking_requests
        SET status = ?, status_updated_by = ?, updated_at = ?
        WHERE request_id = ? AND status IN (${permitted.map(() => "?").join(", ")})
      `).bind(newStatus, changedBySubject, updatedAt, bookingId, ...permitted).run();

      if (Number(result?.meta?.changes) === 1) return { kind: "updated" };
      const existing = await db.prepare(
        "SELECT request_id FROM booking_requests WHERE request_id = ? LIMIT 1"
      ).bind(bookingId).first();
      return existing ? { kind: "conflict" } : { kind: "not_found" };
    },

    async listPatientBookings(patientId) {
      if (typeof patientId !== "string" || patientId.length < 1 || patientId.length > 512
          || patientId.includes("/") || patientId === "." || patientId === "..") {
        throw new TypeError("validated linked patient ID required");
      }
      const result = await db.prepare(`
        SELECT request_id AS id, branch, visit_type AS visitType,
               preferred_date AS preferredDate, preferred_time AS preferredTime,
               status, created_at AS createdAt
        FROM booking_requests
        WHERE linked_patient_id = ?
        ORDER BY preferred_date ASC, preferred_time ASC, created_at DESC
        LIMIT 100
      `).bind(patientId).all();
      return Array.isArray(result?.results) ? result.results : [];
    },

    async updateArrivalWithAudit({ bookingId, arrived, changedBySubject }) {
      if (typeof arrived !== "boolean" || typeof changedBySubject !== "string"
          || !changedBySubject.trim() || changedBySubject.length > 128) {
        return { kind: "invalid_transition" };
      }
      const updatedAt = now();
      const result = await db.prepare(`
        UPDATE booking_requests
        SET arrived = ?, status_updated_by = ?, updated_at = ?
        WHERE request_id = ?
      `).bind(arrived ? 1 : 0, changedBySubject, updatedAt, bookingId).run();
      if (Number(result?.meta?.changes) === 1) return { kind: "updated" };
      const existing = await db.prepare(
        "SELECT request_id FROM booking_requests WHERE request_id = ? LIMIT 1"
      ).bind(bookingId).first();
      return existing ? { kind: "updated" } : { kind: "not_found" };
    },

    async updatePatientLinkWithAudit({ bookingId, patientId, changedBySubject }) {
      const validPatientId = patientId === null || (
        typeof patientId === "string" && patientId.length >= 1 && patientId.length <= 512
        && !patientId.includes("/") && patientId !== "." && patientId !== ".."
      );
      if (!validPatientId || typeof changedBySubject !== "string"
          || !changedBySubject.trim() || changedBySubject.length > 128) {
        return { kind: "invalid_transition" };
      }
      const updatedAt = now();
      const result = await db.prepare(`
        UPDATE booking_requests
        SET linked_patient_id = ?, status_updated_by = ?, updated_at = ?
        WHERE request_id = ?
      `).bind(patientId, changedBySubject, updatedAt, bookingId).run();
      if (Number(result?.meta?.changes) === 1) return { kind: "updated" };
      const existing = await db.prepare(
        "SELECT request_id FROM booking_requests WHERE request_id = ? LIMIT 1"
      ).bind(bookingId).first();
      return existing ? { kind: "updated" } : { kind: "not_found" };
    },
  };
}
