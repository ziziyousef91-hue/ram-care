function fail(HttpsError, code, message) {
  throw new HttpsError(code, message);
}

const STAFF_ROLES = new Set(["reception", "doctor", "nursing", "intern", "session_doctor"]);

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function createStaffAccountLinkHandler({ db, auth, HttpsError }) {
  if (!db || typeof db.doc !== "function" || !auth || typeof auth.getUserByEmail !== "function") {
    throw new TypeError("Firestore and Firebase Admin Auth clients are required.");
  }

  return async function linkStaffAccountToRole(request) {
    if (!request?.auth?.uid || request.auth.token?.admin !== true) {
      return fail(HttpsError, "permission-denied", "Only the trusted clinic administrator can assign staff roles.");
    }

    const email = normalizeEmail(request.data?.email);
    const role = request.data?.role;

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return fail(HttpsError, "invalid-argument", "Enter a valid staff email address.");
    }
    if (typeof role !== "string" || !STAFF_ROLES.has(role)) {
      return fail(HttpsError, "invalid-argument", "Choose a supported staff role.");
    }

    // Session-doctor access is fail-closed until a trusted server audit approves
    // every assigned session record in the collection.
    if (role === "session_doctor") {
      let readiness;
      try {
        const readinessSnapshot = await db.doc("ram_care_security_config/sessionDoctorAccessV1").get();
        readiness = readinessSnapshot.exists ? readinessSnapshot.data() || {} : null;
      } catch {
        return fail(HttpsError, "unavailable", "Session access readiness could not be checked.");
      }
      if (!readiness
        || readiness.sessionsReady !== true
        || readiness.invalidCount !== 0
        || !Number.isInteger(readiness.sessionsCount)
        || readiness.sessionsCount < 0) {
        return fail(HttpsError, "failed-precondition", "Run and pass the session-record readiness audit before assigning this role.");
      }
    }

    let user;
    try {
      user = await auth.getUserByEmail(email);
    } catch (error) {
      if (error?.code === "auth/user-not-found") {
        return fail(HttpsError, "not-found", "No account exists for this email yet. Ask the staff member to register first.");
      }
      return fail(HttpsError, "unavailable", "The staff account could not be checked.");
    }

    if (user.disabled === true) {
      return fail(HttpsError, "failed-precondition", "This email account is disabled.");
    }
    if (user.customClaims?.admin === true) {
      return fail(HttpsError, "failed-precondition", "An administrator account cannot be assigned a staff role.");
    }
    if (user.emailVerified !== true) {
      return fail(HttpsError, "failed-precondition", "The staff member must verify their email before the clinic assigns a role.");
    }
    if (user.uid === request.auth.uid) {
      return fail(HttpsError, "failed-precondition", "The current administrator cannot assign a staff role to their own account.");
    }

    const profileRef = db.doc(`ram_care_users/${user.uid}`);
    let existing;
    try {
      const snapshot = await profileRef.get();
      existing = snapshot.exists ? snapshot.data() || {} : null;
    } catch {
      return fail(HttpsError, "unavailable", "The existing account role could not be checked.");
    }

    if (existing) {
      const keys = Object.keys(existing).sort().join(",");
      if (keys !== "active,role" || !STAFF_ROLES.has(existing.role) || typeof existing.active !== "boolean") {
        return fail(HttpsError, "failed-precondition", "This account has an incompatible or malformed profile; no role was changed.");
      }
      if (existing.role !== role) {
        return fail(HttpsError, "already-exists", "This account already has a different role. Review it explicitly before any role change.");
      }
      if (existing.active !== true) {
        return fail(HttpsError, "failed-precondition", "This staff profile is disabled. It must be reviewed before reactivation.");
      }
      return { assigned: true, alreadyAssigned: true, role, uid: user.uid };
    }

    try {
      await profileRef.set({ role, active: true });
    } catch {
      return fail(HttpsError, "unavailable", "The staff role could not be saved. No change was confirmed.");
    }

    return { assigned: true, alreadyAssigned: false, role, uid: user.uid };
  };
}
