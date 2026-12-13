const MAX_SESSIONS_PER_AUDIT = 5000;
const MARKER_PATH = "ram_care_security_config/sessionDoctorAccessV1";

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function hasOnlyKeys(data, allowed) {
  return plainObject(data) && Object.keys(data).every(key => allowed.includes(key));
}
function hasAllKeys(data, required) {
  return plainObject(data) && required.every(key => Object.hasOwn(data, key));
}
function validText(value, max) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}
function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function validTimestamp(value) {
  if (typeof value === "string") return value.length > 0 && value.length <= 100 && Number.isFinite(Date.parse(value));
  if (value && typeof value.toDate === "function") {
    try { return Number.isFinite(value.toDate().getTime()); } catch { return false; }
  }
  return false;
}

export function isSessionRecordSchemaValid(documentId, data) {
  const allowed = ["id", "patientName", "type", "price", "doctor", "doctorUid", "docPercent", "docShare", "date", "status", "updatedAt"];
  if (!hasOnlyKeys(data, allowed) || !hasAllKeys(data, allowed)) return false;
  if (data.id !== documentId || !validText(data.id, 160) || data.id.includes("/")
    || !validText(data.patientName, 150) || !validText(data.type, 160)
    || !validText(data.doctor, 200) || !validText(data.doctorUid, 128)
    || data.doctorUid.includes("/") || data.doctorUid === "." || data.doctorUid === ".."
    || !validDate(data.date) || !["لم تتم بعد", "تمت"].includes(data.status)
    || !validTimestamp(data.updatedAt)) return false;
  if (typeof data.price !== "number" || !Number.isFinite(data.price) || data.price < 0 || data.price > 100000000) return false;
  if (typeof data.docPercent !== "number" || !Number.isFinite(data.docPercent) || data.docPercent < 0 || data.docPercent > 100) return false;
  if (typeof data.docShare !== "number" || !Number.isFinite(data.docShare) || data.docShare < 0 || data.docShare > 100000000) return false;
  return data.docShare === Math.round(data.price * data.docPercent / 100);
}

export function createSessionReadinessHandler({ db, auth, HttpsError, maxSessions = MAX_SESSIONS_PER_AUDIT }) {
  return async function auditAndApproveSessionDoctors(request) {
    if (!request?.auth || request.auth.token?.admin !== true || typeof request.auth.uid !== "string") {
      throw new HttpsError("permission-denied", "Only the trusted clinic administrator may audit session-doctor access.");
    }
    if (!auth || typeof auth.getUser !== "function") {
      throw new HttpsError("internal", "Current administrator verification is unavailable; session access remains closed.");
    }

    let adminUser;
    try {
      adminUser = await auth.getUser(request.auth.uid);
    } catch {
      throw new HttpsError("unauthenticated", "The administrator account could not be verified.");
    }
    if (adminUser.disabled === true || adminUser.customClaims?.admin !== true) {
      throw new HttpsError("permission-denied", "Administrator access has been revoked or disabled.");
    }

    try {
      const marker = await db.doc("ram_care_admin_access/" + request.auth.uid).get();
      if (marker.exists && marker.data()?.active !== true) {
        throw new HttpsError("permission-denied", "This administrator account has been revoked.");
      }
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      throw new HttpsError("unavailable", "Current administrator access could not be rechecked.");
    }

    let snapshot;
    try {
      snapshot = await db.collection("ram_care_sessions").limit(maxSessions + 1).get();
    } catch {
      try { await db.doc(MARKER_PATH).set({ sessionsReady: false, invalidCount: 1, sessionsCount: 0 }); } catch {}
      throw new HttpsError("unavailable", "The session audit could not read records. Session-doctor access remains closed.");
    }

    let invalidCount = 0;
    if (snapshot.size > maxSessions) {
      invalidCount = snapshot.size - maxSessions;
    } else {
      for (const sessionDoc of snapshot.docs || []) {
        const data = sessionDoc.data() || {};
        if (!isSessionRecordSchemaValid(sessionDoc.id, data)) {
          invalidCount += 1;
          continue;
        }
        let profileSnapshot;
        let doctorAuthUser;
        try {
          profileSnapshot = await db.collection("ram_care_users").doc(data.doctorUid).get();
          doctorAuthUser = await auth.getUser(data.doctorUid);
        } catch {
          invalidCount += 1;
          continue;
        }
        const profile = profileSnapshot.exists ? profileSnapshot.data() || {} : {};
        if (profile.role !== "session_doctor" || profile.active !== true
          || doctorAuthUser.disabled === true || doctorAuthUser.emailVerified !== true
          || doctorAuthUser.customClaims?.admin === true) invalidCount += 1;
      }
    }

    const sessionsReady = snapshot.size <= maxSessions && invalidCount === 0;
    try {
      await db.doc(MARKER_PATH).set({
        sessionsReady,
        invalidCount,
        sessionsCount: snapshot.size,
      });
    } catch {
      throw new HttpsError("unavailable", "The audit finished but its marker could not be saved. Keep session-doctor access closed.");
    }

    return {
      approved: sessionsReady,
      sessionsCount: snapshot.size,
      invalidCount,
      message: sessionsReady
        ? "Session access is approved; records passed the structural and account-link check."
        : "Session access remains closed. Correct the invalid session records and run the audit again.",
    };
  };
}
