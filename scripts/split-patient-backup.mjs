import { readFile, mkdir, writeFile, chmod } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const LEGACY_FIELDS = new Set([
  "id", "name", "phone", "address", "age", "job", "branch", "type",
  "doctor", "examFee", "stage", "history", "diagnosis", "medsCost",
  "sessionsPlan", "treatment", "receptionNotes", "updatedAt",
]);

const ADMIN_REVIEW_FIELDS = [
  "address", "age", "job", "branch", "type", "doctor", "stage",
];

const BOOKING_FIELDS = new Set([
  "id", "name", "phone", "branch", "visitType", "date", "time",
  "status", "arrived", "updatedAt",
]);

function asText(value) {
  return value == null ? "" : String(value).trim();
}

function hasValue(value) {
  return value != null && String(value).trim() !== "";
}

function normalizeBookingTime(value) {
  const input = asText(value);
  if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input)) return input;
  const match = /^(\d{1,2}):([0-5]\d)\s*(ص|م|AM|PM)$/iu.exec(input);
  if (!match) return input;
  let hour = Number(match[1]);
  if (hour < 1 || hour > 12) return input;
  const suffix = match[3].toUpperCase();
  if (suffix === "م" || suffix === "PM") {
    if (hour < 12) hour += 12;
  } else if (hour === 12) {
    hour = 0;
  }
  return String(hour).padStart(2, "0") + ":" + match[2];
}

function validDocumentId(value) {
  return typeof value === "string"
    && value.length > 0
    && value.trim() === value
    && Buffer.byteLength(value, "utf8") <= 1500
    && !value.includes("/")
    && value !== "."
    && value !== ".."
    && !/^__.*__$/.test(value);
}

const PATIENT_STRING_LIMITS = {
  name: 150,
  phone: 30,
  address: 500,
  job: 150,
  branch: 120,
  type: 120,
  doctor: 150,
  stage: 200,
  history: 10000,
  diagnosis: 10000,
  sessionsPlan: 5000,
  treatment: 10000,
  receptionNotes: 10000,
  updatedAt: 100,
};

function invalidLegacyPatientFields(patient) {
  const invalid = [];
  for (const [key, maxLength] of Object.entries(PATIENT_STRING_LIMITS)) {
    if (!Object.hasOwn(patient, key) || patient[key] == null) continue;
    if (typeof patient[key] !== "string" || patient[key].length > maxLength) {
      invalid.push(key);
    }
  }

  if (Object.hasOwn(patient, "age") && patient.age != null && patient.age !== "") {
    if (typeof patient.age === "number") {
      if (!Number.isInteger(patient.age) || patient.age < 1 || patient.age > 120) invalid.push("age");
    } else if (typeof patient.age === "string") {
      const age = patient.age.trim();
      if (!/^\d{1,3}$/.test(age) || Number(age) < 1 || Number(age) > 120) invalid.push("age");
    } else {
      invalid.push("age");
    }
  }

  if (typeof patient.updatedAt === "string" && patient.updatedAt.trim()
      && !Number.isFinite(Date.parse(patient.updatedAt))) {
    invalid.push("updatedAt");
  }

  return [...new Set(invalid)];
}

function validNonNegativeAmount(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0;
  if (typeof value !== "string") return false;
  const text = value.trim();
  if (!/^\d+(?:\.\d+)?$/.test(text)) return false;
  const amount = Number(text);
  return Number.isFinite(amount) && amount >= 0;
}

const BOOKING_STRING_LIMITS = {
  name: 150,
  phone: 30,
  branch: 120,
  visitType: 80,
  date: 30,
  time: 30,
  status: 80,
  updatedAt: 100,
};

function invalidLegacyBookingFields(booking) {
  const invalid = [];
  for (const [key, maxLength] of Object.entries(BOOKING_STRING_LIMITS)) {
    if (!Object.hasOwn(booking, key) || booking[key] == null) continue;
    if (typeof booking[key] !== "string" || booking[key].length > maxLength) invalid.push(key);
  }
  if (Object.hasOwn(booking, "arrived") && booking.arrived != null
      && typeof booking.arrived !== "boolean") invalid.push("arrived");
  return [...new Set(invalid)];
}

function normalizedPhoneForReview(value) {
  let digits = asText(value).replace(/\D/g, "");
  if (digits.startsWith("20") && digits.length === 12) digits = "0" + digits.slice(2);
  else if (digits.length === 10 && digits.startsWith("1")) digits = "0" + digits;
  return digits;
}

function copyKnownFields(source, fieldNames) {
  const data = {};
  for (const key of fieldNames) {
    if (Object.hasOwn(source, key) && source[key] !== undefined) data[key] = source[key];
  }
  return data;
}

/**
 * Split a RAM Clinics JSON backup into proposed collection payloads.
 * This function is pure: it does not connect to Firebase or write any data.
 * Documents are returned as { id, data } so the document ID is not copied into
 * the Firestore document body (important for strict field allowlists).
 */
export function splitPatientBackup(backup) {
  if (!backup || typeof backup !== "object" || Array.isArray(backup)) {
    throw new TypeError("Backup must be a JSON object.");
  }
  if (!Array.isArray(backup.patients)) {
    throw new TypeError("Backup must contain a patients array.");
  }

  const patients = backup.patients;
  const bookings = Array.isArray(backup.bookings) ? backup.bookings : [];
  const countsById = new Map();
  for (const item of patients) {
    const id = item && typeof item === "object" && !Array.isArray(item)
      && typeof item.id === "string"
      ? item.id
      : "";
    if (id) countsById.set(id, (countsById.get(id) || 0) + 1);
  }
  const duplicateIds = [...countsById.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id);

  const phoneGroups = new Map();
  patients.forEach(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return;
    const id = typeof item.id === "string" ? item.id : "";
    const phone = normalizedPhoneForReview(item.phone);
    if (!validDocumentId(id) || (countsById.get(id) || 0) !== 1 || !phone) return;
    const ids = phoneGroups.get(phone) || [];
    ids.push(id);
    phoneGroups.set(phone, ids);
  });
  const duplicatePhoneGroups = [...phoneGroups.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([phone, ids]) => ({ lastFourDigits: phone.slice(-4), recordIds: ids }));

  const bookingIdCounts = new Map();
  for (const item of bookings) {
    const id = item && typeof item === "object" && !Array.isArray(item)
      && typeof item.id === "string"
      ? item.id : "";
    if (id) bookingIdCounts.set(id, (bookingIdCounts.get(id) || 0) + 1);
  }
  const duplicateBookingIds = [...bookingIdCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id);

  const result = {
    contacts: [],
    bookings: [],
    medical: [],
    treatment: [],
    finance: [],
    receptionNotesForReview: [],
    adminFieldsForReview: [],
    report: {
      inputPatientCount: patients.length,
      acceptedPatientCount: 0,
      inputBookingCount: bookings.length,
      acceptedBookingCount: 0,
      bookingCount: 0,
      duplicateBookingIds,
      invalidBookingIds: [],
      blockedBookingRecords: [],
      invalidBookings: [],
      invalidBookingFields: [],
      unknownBookingFields: [],
      contactCount: 0,
      medicalCount: 0,
      treatmentCount: 0,
      financeCount: 0,
      receptionNotesForReviewCount: 0,
      adminFieldsForReviewCount: 0,
      duplicateIds,
      duplicatePhoneGroups,
      invalidDocumentIds: [],
      invalidPatientFields: [],
      blockedRecords: [],
      invalidContactRecords: [],
      invalidFinanceRecords: [],
      unknownFields: [],
      inputCollectionCounts: {
        bookings: bookings.length,
        sessions: Array.isArray(backup.sessions) ? backup.sessions.length : 0,
        subs: Array.isArray(backup.subs) ? backup.subs.length : 0,
        inventory: Array.isArray(backup.inventory) ? backup.inventory.length : 0,
      },
      notes: [
        "Preview only. No Firebase connection or database writes are performed.",
        "All duplicate-ID records are blocked; do not merge records automatically.",
        "Repeated phone numbers are reported for manual review only; the tool never merges patients by phone.",
        "Invalid Firestore document IDs are blocked before a target document can be produced.",
        "Address, age, job, branch, specialty, doctor, and stage require manual role review.",
        "Reception notes are isolated for manual review; do not import them blindly.",
        "Financial, session, subscription, and inventory data are not migrated by this tool.",
        "Booking preview strips the legacy id field from the document body; IDs remain the Firestore document IDs.",
        "Malformed or duplicate bookings are blocked for manual review; no production writes are performed.",
      ],
    },
  };

  bookings.forEach((booking, index) => {
    const recordIndex = index + 1;
    if (!booking || typeof booking !== "object" || Array.isArray(booking)) {
      result.report.blockedBookingRecords.push({ recordIndex, reason: "record-not-object" });
      return;
    }

    const rawId = booking.id;
    if (rawId == null || rawId === "") {
      result.report.blockedBookingRecords.push({ recordIndex, reason: "missing-id" });
      return;
    }
    if (!validDocumentId(rawId)) {
      const idForReport = typeof rawId === "string" ? rawId : String(rawId).slice(0, 200);
      result.report.invalidBookingIds.push({ recordIndex, id: idForReport, reason: "invalid-firestore-document-id" });
      result.report.blockedBookingRecords.push({ recordIndex, id: idForReport, reason: "invalid-document-id" });
      return;
    }
    const id = rawId;
    if ((bookingIdCounts.get(id) || 0) > 1) {
      result.report.blockedBookingRecords.push({ recordIndex, id, reason: "duplicate-id" });
      return;
    }

    const unexpected = Object.keys(booking).filter(key => !BOOKING_FIELDS.has(key));
    if (unexpected.length) {
      result.report.unknownBookingFields.push({ recordIndex, id, fields: unexpected });
      result.report.blockedBookingRecords.push({ recordIndex, id, reason: "unknown-fields-require-review" });
      return;
    }

    const invalidFieldTypes = invalidLegacyBookingFields(booking);
    if (invalidFieldTypes.length) {
      result.report.invalidBookingFields.push({ recordIndex, id, fields: invalidFieldTypes });
      result.report.blockedBookingRecords.push({ recordIndex, id, reason: "invalid-known-field-values" });
      return;
    }

    const name = asText(booking.name);
    const phone = asText(booking.phone);
    const branch = asText(booking.branch);
    const visitType = asText(booking.visitType);
    const date = asText(booking.date);
    const time = normalizeBookingTime(booking.time);
    const status = asText(booking.status);
    const arrived = booking.arrived;
    const updatedAt = asText(booking.updatedAt);
    const missing = [
      ...(!name ? ["name"] : []),
      ...(!phone ? ["phone"] : []),
      ...(!branch ? ["branch"] : []),
      ...(!visitType ? ["visitType"] : []),
      ...(!date ? ["date"] : []),
      ...(!time ? ["time"] : []),
      ...(!status ? ["status"] : []),
      ...(typeof arrived !== "boolean" ? ["arrived"] : []),
      ...(!updatedAt || !Number.isFinite(Date.parse(updatedAt)) ? ["updatedAt"] : []),
    ];
    const invalid = [];
    if (name.length > 150) invalid.push("name");
    if (phone.length > 30) invalid.push("phone");
    if (branch.length > 120) invalid.push("branch");
    if (visitType.length > 80) invalid.push("visitType");
    if (status.length > 80) invalid.push("status");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
        || !Number.isFinite(new Date(date + "T00:00:00.000Z").getTime())
        || new Date(date + "T00:00:00.000Z").toISOString().slice(0, 10) !== date) invalid.push("date");
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) invalid.push("time");
    if (updatedAt.length > 100) invalid.push("updatedAt");

    if (missing.length || invalid.length) {
      result.report.invalidBookings.push({
        recordIndex, id, missing, invalid: [...new Set(invalid)],
      });
      result.report.blockedBookingRecords.push({ recordIndex, id, reason: "invalid-booking-fields" });
      return;
    }

    result.bookings.push({
      id,
      data: { name, phone, branch, visitType, date, time, status, arrived, updatedAt },
    });
    result.report.acceptedBookingCount += 1;
    result.report.bookingCount += 1;
  });

  patients.forEach((patient, index) => {
    const recordIndex = index + 1;
    if (!patient || typeof patient !== "object" || Array.isArray(patient)) {
      result.report.blockedRecords.push({ recordIndex, reason: "record-not-object" });
      return;
    }

    const rawId = patient.id;
    if (rawId == null || rawId === "") {
      result.report.blockedRecords.push({ recordIndex, reason: "missing-id" });
      return;
    }
    if (!validDocumentId(rawId)) {
      const idForReport = typeof rawId === "string" ? rawId : String(rawId).slice(0, 200);
      result.report.invalidDocumentIds.push({ recordIndex, id: idForReport, reason: "invalid-firestore-document-id" });
      result.report.blockedRecords.push({ recordIndex, id: idForReport, reason: "invalid-document-id" });
      return;
    }
    const id = rawId;
    if ((countsById.get(id) || 0) > 1) {
      result.report.blockedRecords.push({ recordIndex, id, reason: "duplicate-id" });
      return;
    }

    const unexpected = Object.keys(patient).filter(key => !LEGACY_FIELDS.has(key));
    if (unexpected.length) {
      result.report.unknownFields.push({ recordIndex, id, fields: unexpected });
      result.report.blockedRecords.push({ recordIndex, id, reason: "unknown-fields-require-review" });
      return;
    }

    const invalidFields = invalidLegacyPatientFields(patient);
    if (invalidFields.length) {
      result.report.invalidPatientFields.push({ recordIndex, id, fields: invalidFields });
      result.report.blockedRecords.push({ recordIndex, id, reason: "invalid-known-field-values" });
      return;
    }

    result.report.acceptedPatientCount += 1;

    const name = asText(patient.name);
    const phone = asText(patient.phone);
    if (!name || !phone) {
      result.report.invalidContactRecords.push({
        recordIndex, id,
        missing: [...(!name ? ["name"] : []), ...(!phone ? ["phone"] : [])],
      });
    } else {
      result.contacts.push({ id, data: { name, phone } });
      result.report.contactCount += 1;
    }

    const medical = copyKnownFields(patient, ["history", "diagnosis"]);
    for (const key of Object.keys(medical)) medical[key] = asText(medical[key]);
    if (Object.values(medical).some(hasValue)) {
      result.medical.push({ id, data: medical });
      result.report.medicalCount += 1;
    }

    const treatment = {};
    if (hasValue(patient.treatment)) treatment.treatmentPlan = asText(patient.treatment);
    if (hasValue(patient.sessionsPlan)) treatment.sessionsPlan = asText(patient.sessionsPlan);
    if (Object.keys(treatment).length) {
      result.treatment.push({ id, data: treatment });
      result.report.treatmentCount += 1;
    }

    const financeKeys = ["examFee", "medsCost"].filter(key => Object.hasOwn(patient, key));
    if (financeKeys.length) {
      const finance = {};
      let valid = true;
      for (const key of financeKeys) {
        if (!validNonNegativeAmount(patient[key])) {
          valid = false;
        } else {
          finance[key] = Number(patient[key]);
        }
      }
      if (valid) {
        result.finance.push({ id, data: finance });
        result.report.financeCount += 1;
      } else {
        result.report.invalidFinanceRecords.push({ recordIndex, id, fields: financeKeys });
      }
    }

    if (hasValue(patient.receptionNotes)) {
      result.receptionNotesForReview.push({
        id,
        data: { notes: asText(patient.receptionNotes) },
      });
      result.report.receptionNotesForReviewCount += 1;
    }

    const adminFields = copyKnownFields(patient, ADMIN_REVIEW_FIELDS);
    for (const [key, value] of Object.entries(adminFields)) {
      if (value == null) adminFields[key] = "";
      else if (typeof value === "string") adminFields[key] = value.trim();
    }
    if (Object.values(adminFields).some(hasValue)) {
      result.adminFieldsForReview.push({ id, data: adminFields });
      result.report.adminFieldsForReviewCount += 1;
    }
  });

  return result;
}

async function main() {
  const [, , inputArg, outputArg] = process.argv;
  if (!inputArg || !outputArg) {
    throw new Error(
      "Usage: node scripts/split-patient-backup.mjs <local-backup.json> <local-output-directory>",
    );
  }

  const inputPath = path.resolve(inputArg);
  const outputDir = path.resolve(outputArg);
  if (inputPath === outputDir || outputDir.startsWith(inputPath + path.sep)) {
    throw new Error("Output directory must not be inside the input file path.");
  }
  if (outputDir === path.dirname(inputPath)) {
    throw new Error("Choose a separate output folder so the input backup stays untouched.");
  }

  const backup = JSON.parse(await readFile(inputPath, "utf8"));
  const split = splitPatientBackup(backup);
  // Require a fresh dedicated directory: do not overwrite existing exports or unrelated files.
  try {
    await mkdir(outputDir, { mode: 0o700 });
  } catch (error) {
    if (error && error.code === "EEXIST") {
      throw new Error("Output directory already exists. Choose a new, dedicated output folder so existing files are not overwritten.");
    }
    throw error;
  }
  try {
    await chmod(outputDir, 0o700);
  } catch (error) {
    console.warn("Could not restrict output directory permissions on this platform:", error);
  }

  const outputs = [
    ["contacts.preview.json", split.contacts],
    ["bookings.preview.json", split.bookings],
    ["medical.preview.json", split.medical],
    ["treatment.preview.json", split.treatment],
    ["finance.admin-only.preview.json", split.finance],
    ["reception-notes.MANUAL-REVIEW.json", split.receptionNotesForReview],
    ["admin-fields.MANUAL-REVIEW.json", split.adminFieldsForReview],
    ["migration-report.json", split.report],
  ];

  for (const [filename, value] of outputs) {
    const outputPath = path.join(outputDir, filename);
    await writeFile(
      outputPath,
      JSON.stringify(value, null, 2) + "\n",
      { encoding: "utf8", flag: "wx", mode: 0o600 },
    );
    try {
      await chmod(outputPath, 0o600);
    } catch (error) {
      console.warn("Could not restrict output file permissions on this platform:", filename, error);
    }
  }

  console.log(JSON.stringify({
    previewOnly: true,
    outputDirectory: outputDir,
    report: split.report,
    warning: "Do not upload generated files or use them to write to production. Review and test the output first.",
  }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
