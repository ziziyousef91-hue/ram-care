import { isSessionRecordSchemaValid } from "./session-readiness.js";

const READINESS_PATH = "ram_care_security_config/sessionDoctorAccessV1";
const MAX_ASSIGNED_SESSIONS = 1000;

function fail(HttpsError, code, message) {
  throw new HttpsError(code, message);
}

function projectSession(id, data) {
  // Financial fields and the assigned UID are intentionally never returned to the client.
  return {
    id,
    patientName: data.patientName,
    type: data.type,
    date: data.date,
    status: data.status,
  };
}

async function requireSessionDoctor(request, { db, auth, HttpsError }) {
  const uid = request?.auth?.uid;
  if (typeof uid !== "string" || !uid || request.auth.token?.admin === true) {
    fail(HttpsError, "permission-denied", "An active session-doctor account is required.");
  }
  let user;
  try {
    user = await auth.getUser(uid);
  } catch {
    fail(HttpsError, "unauthenticated", "The account could not be verified.");
  }
  if (user.disabled === true || user.emailVerified !== true || user.customClaims?.admin === true) {
    fail(HttpsError, "permission-denied", "The account is not eligible for session-doctor access.");
  }

  let profileSnapshot;
  let readinessSnapshot;
  try {
    [profileSnapshot, readinessSnapshot] = await Promise.all([
      db.collection("ram_care_users").doc(uid).get(),
      db.doc(READINESS_PATH).get(),
    ]);
  } catch {
    fail(HttpsError, "unavailable", "Session-doctor permissions could not be checked.");
  }
  const profile = profileSnapshot.exists ? profileSnapshot.data() || {} : {};
  const profileKeys = Object.keys(profile).sort().join(",");
  if (profileKeys !== "active,role" || profile.role !== "session_doctor" || profile.active !== true) {
    fail(HttpsError, "permission-denied", "This account has no active session-doctor role.");
  }
  const readiness = readinessSnapshot.exists ? readinessSnapshot.data() || {} : null;
  if (!readiness || readiness.sessionsReady !== true || readiness.invalidCount !== 0
    || !Number.isInteger(readiness.sessionsCount) || readiness.sessionsCount < 0) {
    fail(HttpsError, "failed-precondition", "Session access is closed until the clinic's readiness audit passes.");
  }
  return uid;
}

export function createListMyAssignedSessionsHandler({ db, auth, HttpsError, maxSessions = MAX_ASSIGNED_SESSIONS }) {
  return async function listMyAssignedSessions(request) {
    const uid = await requireSessionDoctor(request, { db, auth, HttpsError });
    let snapshot;
    try {
      snapshot = await db.collection("ram_care_sessions")
        .where("doctorUid", "==", uid)
        .limit(maxSessions + 1)
        .get();
    } catch {
      fail(HttpsError, "unavailable", "Assigned sessions could not be loaded.");
    }
    if (snapshot.size > maxSessions) {
      fail(HttpsError, "resource-exhausted", "Too many assigned sessions to load in one request. Ask the administrator to enable pagination.");
    }
    const sessions = [];
    for (const document of snapshot.docs || []) {
      const data = document.data() || {};
      if (data.doctorUid !== uid || !isSessionRecordSchemaValid(document.id, data)) {
        fail(HttpsError, "failed-precondition", "An assigned session has an invalid structure. Session-doctor access remains closed.");
      }
      sessions.push(projectSession(document.id, data));
    }
    sessions.sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id));
    return { sessions };
  };
}

export function createUpdateMyAssignedSessionStatusHandler({ db, auth, HttpsError }) {
  return async function updateMyAssignedSessionStatus(request) {
    const uid = await requireSessionDoctor(request, { db, auth, HttpsError });
    const payload = request?.data;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)
      || Object.keys(payload).some(key => !["sessionId", "status"].includes(key))
      || typeof payload.sessionId !== "string" || !payload.sessionId.trim()
      || payload.sessionId.length > 160 || payload.sessionId.includes("/")
      || payload.sessionId === "." || payload.sessionId === ".."
      || /^__.*__$/u.test(payload.sessionId)
      || !["تمت", "لم تتم بعد"].includes(payload.status)) {
      fail(HttpsError, "invalid-argument", "Session ID or status is invalid.");
    }

    const ref = db.collection("ram_care_sessions").doc(payload.sessionId);
    try {
      // A transaction makes assignment verification and status update atomic if the manager reassigns the session concurrently.
      return await db.runTransaction(async transaction => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) fail(HttpsError, "not-found", "The session does not exist.");
        const current = snapshot.data() || {};
        if (current.doctorUid !== uid) fail(HttpsError, "permission-denied", "This session is not assigned to your account.");
        if (!isSessionRecordSchemaValid(snapshot.id, current)) {
          fail(HttpsError, "failed-precondition", "The session record is invalid; ask the administrator to review it.");
        }

        const updatedAt = new Date().toISOString();
        transaction.update(ref, { status: payload.status, updatedAt });
        return {
          session: {
            id: snapshot.id,
            patientName: current.patientName,
            type: current.type,
            date: current.date,
            status: payload.status,
          },
        };
      });
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      fail(HttpsError, "unavailable", "The session status could not be saved. Verify the current assignment and retry.");
    }
  };
}
