function fail(HttpsError, code, message) {
  throw new HttpsError(code, message);
}

function validId(value) {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 512
    && value === value.trim()
    && !value.includes("/")
    && value !== "."
    && value !== ".."
    && !/^__.*__$/.test(value);
}

function validIsoDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= monthDays[month - 1];
}

function validBooking(data, patientId) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const allowed = new Set([
    "name", "phone", "branch", "visitType", "date", "time",
    "status", "arrived", "updatedAt", "patientId"
  ]);
  if (Object.keys(data).some(key => !allowed.has(key))) return false;
  if (data.patientId !== patientId) return false;
  if (typeof data.name !== "string" || !data.name.trim() || data.name.length > 150) return false;
  if (typeof data.phone !== "string" || !data.phone.trim() || data.phone.length > 30) return false;
  if (typeof data.branch !== "string" || !data.branch.trim() || data.branch.length > 120) return false;
  if (typeof data.visitType !== "string" || !data.visitType.trim() || data.visitType.length > 80) return false;
  if (typeof data.date !== "string" || !validIsoDate(data.date)) return false;
  if (typeof data.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(data.time)) return false;
  if (typeof data.status !== "string" || data.status.length > 80) return false;
  if (Object.prototype.hasOwnProperty.call(data, "arrived") && typeof data.arrived !== "boolean") return false;
  if (Object.prototype.hasOwnProperty.call(data, "updatedAt")) {
    const updated = data.updatedAt;
    if (!(typeof updated === "string" && updated.length <= 100)
      && !(updated && typeof updated.toDate === "function")) return false;
  }
  return true;
}

export function createPatientBookingsHandler({ db, HttpsError }) {
  if (!db || typeof db.doc !== "function" || typeof db.collection !== "function") {
    throw new TypeError("Firestore Admin client is required.");
  }

  return async function listMyPatientBookings(request) {
    const uid = request?.auth?.uid;
    if (!uid) return fail(HttpsError, "unauthenticated", "Sign in to the patient portal first.");
    if (request.auth.token?.email_verified !== true) {
      return fail(HttpsError, "failed-precondition", "Verify the email before reading patient appointments.");
    }

    let profile;
    try {
      const snapshot = await db.doc(`ram_care_users/${uid}`).get();
      if (!snapshot.exists) return fail(HttpsError, "permission-denied", "This account is not linked to a patient record.");
      profile = snapshot.data() || {};
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      return fail(HttpsError, "unavailable", "The patient profile could not be checked.");
    }

    if (Object.keys(profile).sort().join(",") !== "active,patientId,role"
      || profile.role !== "patient" || profile.active !== true || !validId(profile.patientId)) {
      return fail(HttpsError, "permission-denied", "This account does not have an active linked patient profile.");
    }

    let snapshots;
    try {
      snapshots = await db.collection("ram_care_bookings")
        .where("patientId", "==", profile.patientId)
        .limit(100)
        .get();
    } catch {
      return fail(HttpsError, "unavailable", "Patient appointments are temporarily unavailable.");
    }

    const bookings = [];
    for (const snapshot of snapshots.docs || []) {
      const data = snapshot.data() || {};
      if (!validBooking(data, profile.patientId)) continue;
      bookings.push({
        id: snapshot.id,
        branch: data.branch,
        visitType: data.visitType,
        date: data.date,
        time: data.time,
        status: data.status,
      });
    }
    bookings.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    return { bookings, count: bookings.length, limited: (snapshots.size || 0) >= 100 };
  };
}
