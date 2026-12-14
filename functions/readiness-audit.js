// Read-only structural audit for staff-data readiness. Never writes to Firestore or flips readiness flags.
const PATIENT_GROUPS = Object.freeze(["contacts", "admin", "medical", "treatment", "finance", "receptionNotes"]);

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function hasOnlyKeys(data, keys) {
  return plainObject(data) && Object.keys(data).every(key => keys.includes(key));
}
function hasRequiredKeys(data, keys) {
  return plainObject(data) && keys.every(key => Object.prototype.hasOwnProperty.call(data, key));
}
function stringField(data, key, max, { required = false, nonEmpty = false } = {}) {
  if (!Object.prototype.hasOwnProperty.call(data, key)) return !required;
  const value = data[key];
  return typeof value === "string" && value.length <= max && (!nonEmpty || value.trim().length > 0);
}
function validTimestamp(value) {
  if (typeof value === "string") {
    return value.length > 0 && value.length <= 100 && Number.isFinite(Date.parse(value));
  }
  if (value && typeof value === "object" && typeof value.toDate === "function") {
    try { return Number.isFinite(value.toDate().getTime()); } catch { return false; }
  }
  return false;
}
function timestampField(data, key, required = false) {
  if (!Object.prototype.hasOwnProperty.call(data, key)) return !required;
  return validTimestamp(data[key]);
}
function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function validTime(value) {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}
function validContact(data) {
  return hasOnlyKeys(data, ["name", "phone", "updatedAt"])
    && hasRequiredKeys(data, ["name", "phone"])
    && stringField(data, "name", 150, { required: true, nonEmpty: true })
    && stringField(data, "phone", 30, { required: true, nonEmpty: true })
    && timestampField(data, "updatedAt");
}
function validBooking(data) {
  return hasOnlyKeys(data, ["name", "phone", "branch", "visitType", "date", "time", "status", "arrived", "updatedAt", "patientId"])
    && hasRequiredKeys(data, ["name", "phone", "branch", "visitType", "date", "time", "status"])
    && stringField(data, "name", 150, { required: true, nonEmpty: true })
    && stringField(data, "phone", 30, { required: true, nonEmpty: true })
    && stringField(data, "branch", 120, { required: true, nonEmpty: true })
    && stringField(data, "visitType", 80, { required: true, nonEmpty: true })
    && validDate(data.date)
    && validTime(data.time)
    && stringField(data, "status", 80, { required: true, nonEmpty: true })
    && (!Object.prototype.hasOwnProperty.call(data, "arrived") || typeof data.arrived === "boolean")
    && (!Object.prototype.hasOwnProperty.call(data, "patientId")
      || (stringField(data, "patientId", 512, { required: true, nonEmpty: true })
        && !data.patientId.includes("/")))
    && timestampField(data, "updatedAt");
}
function validMedical(data) {
  return hasOnlyKeys(data, ["history", "diagnosis", "clinicalNotes", "updatedAt", "updatedBy"])
    && stringField(data, "history", 10000)
    && stringField(data, "diagnosis", 10000)
    && stringField(data, "clinicalNotes", 10000)
    && timestampField(data, "updatedAt")
    && stringField(data, "updatedBy", 200);
}
function validTreatment(data) {
  return hasOnlyKeys(data, ["medicationPlan", "treatmentPlan", "sessionsPlan", "updatedAt", "updatedBy"])
    && stringField(data, "medicationPlan", 10000)
    && stringField(data, "treatmentPlan", 10000)
    && stringField(data, "sessionsPlan", 5000)
    && timestampField(data, "updatedAt")
    && stringField(data, "updatedBy", 200);
}
function validAdmin(data) {
  return hasOnlyKeys(data, ["address", "age", "job", "branch", "type", "doctor", "stage", "updatedAt"])
    && hasRequiredKeys(data, ["address", "age", "job", "branch", "type", "doctor", "stage", "updatedAt"])
    && stringField(data, "address", 500, { required: true })
    && stringField(data, "age", 20, { required: true })
    && stringField(data, "job", 200, { required: true })
    && stringField(data, "branch", 160, { required: true })
    && stringField(data, "type", 160, { required: true })
    && stringField(data, "doctor", 200, { required: true })
    && stringField(data, "stage", 160, { required: true })
    && timestampField(data, "updatedAt", true);
}
function validPayment(payment) {
  if (!hasOnlyKeys(payment, ["id", "amount", "date", "method", "reference", "note", "createdAt", "createdBy"])
      || !hasRequiredKeys(payment, ["id", "amount", "date", "method"])) return false;
  if (!stringField(payment, "id", 160, { required: true, nonEmpty: true })
      || payment.id.includes("/")
      || typeof payment.amount !== "number" || !Number.isFinite(payment.amount) || payment.amount <= 0
      || payment.amount > 100000000 || !validDate(payment.date)
      || !stringField(payment, "method", 80, { required: true, nonEmpty: true })
      || !stringField(payment, "reference", 160)
      || !stringField(payment, "note", 500)
      || !stringField(payment, "createdBy", 160)) return false;
  if (Object.prototype.hasOwnProperty.call(payment, "createdAt")
      && payment.createdAt !== "" && !validTimestamp(payment.createdAt)) return false;
  return true;
}
function validFinance(data) {
  if (!hasOnlyKeys(data, ["examFee", "medsCost", "payments", "updatedAt"])
      || !hasRequiredKeys(data, ["examFee", "medsCost", "payments", "updatedAt"])) return false;
  if (typeof data.examFee !== "number" || !Number.isFinite(data.examFee) || data.examFee < 0
      || typeof data.medsCost !== "number" || !Number.isFinite(data.medsCost) || data.medsCost < 0
      || !Array.isArray(data.payments) || !timestampField(data, "updatedAt", true)) return false;
  const seen = new Set();
  for (const payment of data.payments) {
    if (!validPayment(payment) || seen.has(payment.id)) return false;
    seen.add(payment.id);
  }
  return true;
}
function validReceptionNotes(data) {
  return hasOnlyKeys(data, ["receptionNotes", "updatedAt"])
    && hasRequiredKeys(data, ["receptionNotes", "updatedAt"])
    && stringField(data, "receptionNotes", 5000, { required: true })
    && timestampField(data, "updatedAt", true);
}
const validators = Object.freeze({
  contacts: validContact,
  admin: validAdmin,
  medical: validMedical,
  treatment: validTreatment,
  finance: validFinance,
  receptionNotes: validReceptionNotes,
  bookings: validBooking
});

export function isPatientAuditRecordValid(group, data) {
  return typeof validators[group] === "function" && validators[group](data);
}

// Input rows are { id, data }. Only counts leave this function; no record values or IDs are returned.
export function auditPatientReadiness(input = {}) {
  const auditGroups = [...PATIENT_GROUPS, "bookings"];
  const hasEveryCollectionSnapshot = auditGroups.every(key => Array.isArray(input[key]));
  const hasLegacySnapshot = Number.isSafeInteger(input.legacyPatientRecords) && input.legacyPatientRecords >= 0;
  const auditComplete = hasEveryCollectionSnapshot && hasLegacySnapshot;

  const rows = {};
  for (const key of auditGroups) {
    rows[key] = Array.isArray(input[key]) ? input[key].filter(row => row && typeof row.id === "string") : [];
  }

  const counts = Object.fromEntries(auditGroups.map(key => [key, rows[key].length]));
  const legacyValue = hasLegacySnapshot ? input.legacyPatientRecords : 0;
  counts.legacyPatientRecords = Number.isSafeInteger(legacyValue) && legacyValue > 0 ? legacyValue : 0;

  const invalid = Object.fromEntries(auditGroups.map(key => [
    key,
    rows[key].reduce((sum, row) => sum + (isPatientAuditRecordValid(key, row.data) ? 0 : 1), 0)
  ]));

  const idsByGroup = Object.fromEntries(PATIENT_GROUPS.map(key => [
    key, new Set(rows[key].map(row => row.id))
  ]));
  const allPatientIds = new Set(PATIENT_GROUPS.flatMap(key => [...idsByGroup[key]]));
  const incompletePatientSplits = [...allPatientIds].filter(id =>
    PATIENT_GROUPS.some(key => !idsByGroup[key].has(id))
  ).length;
  const noPatientRecords = PATIENT_GROUPS.every(key => counts[key] === 0) && counts.legacyPatientRecords === 0;
  const schemasValid = Object.values(invalid).every(value => value === 0);
  // An explicitly verified, empty first-launch database is valid: no migration is
  // needed when there are no records. Missing collection results never count as proof.
  const cleanLaunchReady = auditComplete
    && noPatientRecords
    && counts.bookings === 0
    && schemasValid
    && incompletePatientSplits === 0;
  const populatedStoreReady = auditComplete
    && counts.contacts > 0
    && schemasValid
    && incompletePatientSplits === 0
    && counts.legacyPatientRecords === 0;
  const ready = cleanLaunchReady || populatedStoreReady;

  return { ready, cleanLaunchReady, auditComplete, noPatientRecords, counts, invalid, incompletePatientSplits };
}
