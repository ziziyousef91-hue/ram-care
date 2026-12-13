

const STAFF_ROLES = new Set(["reception", "doctor", "nursing", "intern", "session_doctor"]);
const ASSIGNABLE_ROLES = new Set([...STAFF_ROLES, "patient"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

function fail(HttpsError, code, message) {
  throw new HttpsError(code, message);
}

function requireSignedIn(request, HttpsError) {
  const uid = request?.auth?.uid;
  if (typeof uid !== "string" || !uid) fail(HttpsError, "unauthenticated", "Authentication is required.");
  return uid;
}

function requireAdmin(request, HttpsError) {
  const uid = requireSignedIn(request, HttpsError);
  if (request.auth.token?.admin !== true) {
    fail(HttpsError, "permission-denied", "Administrator access is required.");
  }
  return uid;
}


async function requireCurrentAdmin(request, db, auth, HttpsError) {
  const uid = requireAdmin(request, HttpsError);
  let user;
  try {
    user = await auth.getUser(uid);
  } catch {
    fail(HttpsError, "unauthenticated", "The administrator account could not be verified.");
  }
  if (user.disabled === true || user.customClaims?.admin !== true) {
    fail(HttpsError, "permission-denied", "Administrator access has been revoked or disabled.");
  }
  const marker = await db.doc("ram_care_admin_access/" + uid).get();
  if (marker.exists && marker.data()?.active !== true) {
    fail(HttpsError, "permission-denied", "This administrator account has been revoked.");
  }
  return uid;
}

function cleanEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isValidUid(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 128
    && !value.includes("/") && value !== "." && value !== ".." && !/^__.*__$/u.test(value);
}

function errorCode(error) {
  return typeof error?.code === "string" ? error.code : "";
}

export function createEnsurePatientProfileHandler({ db, auth, HttpsError }) {
  return async function ensurePatientProfile(request) {
    const uid = requireSignedIn(request, HttpsError);
    if (request.auth.token?.admin === true) {
      fail(HttpsError, "failed-precondition", "Administrator accounts do not use the patient portal.");
    }
    if (request.auth.token?.email_verified !== true) {
      fail(HttpsError, "failed-precondition", "Verify the email address before requesting patient access.");
    }

    let authUser;
    try {
      authUser = await auth.getUser(uid);
    } catch (error) {
      fail(HttpsError, "unauthenticated", "The account could not be verified.");
    }
    if (!authUser.email || authUser.emailVerified !== true || authUser.disabled === true) {
      fail(HttpsError, "failed-precondition", "A verified, active email account is required.");
    }

    const ref = db.collection("ram_care_users").doc(uid);
    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      if (snapshot.exists) {
        const profile = snapshot.data() || {};
        if (profile.role !== "patient") {
          fail(HttpsError, "failed-precondition", "This account already has a different role.");
        }
        if (profile.email !== authUser.email) {
          fail(HttpsError, "failed-precondition", "The account email changed; ask the clinic manager to review access.");
        }
        return {
          status: profile.active === true && typeof profile.patientId === "string" ? "linked" : "pending",
          active: profile.active === true && typeof profile.patientId === "string",
        };
      }

      transaction.set(ref, {
        role: "patient",
        active: false,
        patientId: null,
        email: authUser.email,
      });
      return { status: "pending", active: false };
    });
  };
}

export function createListAccountUsersHandler({ db, auth, HttpsError }) {
  return async function listAccountUsers(request) {
    await requireCurrentAdmin(request, db, auth, HttpsError);

    let listed;
    try {
      listed = await auth.listUsers(1000);
    } catch (error) {
      fail(HttpsError, "internal", "Could not load account directory.");
    }

    const users = listed.users || [];
    const profiles = new Map();
    const adminMarkers = new Map();
    for (let offset = 0; offset < users.length; offset += 100) {
      const chunk = users.slice(offset, offset + 100);
      const snaps = await Promise.all(chunk.map(user =>
        db.collection("ram_care_users").doc(user.uid).get()
      ));
      snaps.forEach((snapshot, index) => {
        if (snapshot.exists) profiles.set(chunk[index].uid, snapshot.data() || {});
      });
    }
    const adminUsers = users.filter(user => user.customClaims?.admin === true);
    for (let offset = 0; offset < adminUsers.length; offset += 100) {
      const chunk = adminUsers.slice(offset, offset + 100);
      const markers = await Promise.all(chunk.map(user =>
        db.doc("ram_care_admin_access/" + user.uid).get()
      ));
      markers.forEach((snapshot, index) => {
        if (snapshot.exists) adminMarkers.set(chunk[index].uid, snapshot.data() || {});
      });
    }

    const accounts = users.map(user => {
      const profile = profiles.get(user.uid) || {};
      const isAdmin = user.customClaims?.admin === true;
      return {
        uid: user.uid,
        email: user.email || "",
        emailVerified: user.emailVerified === true,
        disabled: user.disabled === true,
        isAdmin,
        role: isAdmin ? "admin" : (ASSIGNABLE_ROLES.has(profile.role) ? profile.role : "unassigned"),
        active: isAdmin
          ? user.disabled !== true && (!adminMarkers.has(user.uid) || adminMarkers.get(user.uid).active === true)
          : profile.active === true,
        patientId: typeof profile.patientId === "string" ? profile.patientId : null,
      };
    });

    let patientSnapshot;
    try {
      patientSnapshot = await db.collection("ram_care_patient_contacts").get();
    } catch (error) {
      fail(HttpsError, "internal", "Could not load patient choices.");
    }
    const patients = (patientSnapshot.docs || [])
      .map(snapshot => ({
        id: snapshot.id,
        name: typeof snapshot.data()?.name === "string" ? snapshot.data().name.slice(0, 150) : "ملف بدون اسم",
      }))
      .sort((left, right) => left.name.localeCompare(right.name, "ar"));

    return { accounts, patients };
  };
}

export function createTeamAccountHandler({ db, auth, HttpsError }) {
  return async function createTeamAccount(request) {
    await requireCurrentAdmin(request, db, auth, HttpsError);
    const email = cleanEmail(request.data?.email);
    const role = request.data?.role;
    if (!EMAIL_RE.test(email) || email.length > 254) {
      fail(HttpsError, "invalid-argument", "Enter a valid email address.");
    }
    if (!STAFF_ROLES.has(role)) {
      fail(HttpsError, "invalid-argument", "Only an approved staff role can be created here.");
    }

    let user;
    try {
      user = await auth.createUser({ email, emailVerified: false, disabled: false });
    } catch (error) {
      if (errorCode(error) === "auth/email-already-exists") {
        fail(HttpsError, "already-exists", "An account with this email already exists.");
      }
      fail(HttpsError, "internal", "Could not create the staff account.");
    }

    try {
      let active = true;
      if (role === "session_doctor") {
        const readiness = await db.doc("ram_care_security_config/sessionDoctorAccessV1").get();
        active = readiness.exists
          && readiness.data()?.sessionsReady === true
          && readiness.data()?.invalidCount === 0;
      }
      await db.collection("ram_care_users").doc(user.uid).set({ role, active });
      const passwordResetLink = await auth.generatePasswordResetLink(email);
      return { uid: user.uid, email, role, active, passwordResetLink };
    } catch (error) {
      try { await db.collection("ram_care_users").doc(user.uid).delete(); } catch {}
      try { await auth.deleteUser(user.uid); } catch {}
      fail(HttpsError, "internal", "The account was not completed. No login link was issued.");
    }
  };
}

export function createSetAccountAccessHandler({ db, auth, HttpsError }) {
  return async function setAccountAccess(request) {
    await requireCurrentAdmin(request, db, auth, HttpsError);
    const uid = request.data?.uid;
    const role = request.data?.role;
    const active = request.data?.active;
    const patientId = request.data?.patientId;

    if (!isValidUid(uid) || !ASSIGNABLE_ROLES.has(role) || typeof active !== "boolean") {
      fail(HttpsError, "invalid-argument", "Account, role, or active status is invalid.");
    }

    let target;
    try {
      target = await auth.getUser(uid);
    } catch (error) {
      fail(HttpsError, "not-found", "The account does not exist.");
    }
    if (target.customClaims?.admin === true) {
      fail(HttpsError, "failed-precondition", "A trusted administrator account cannot be modified here.");
    }
    if (target.disabled === true && active === true) {
      fail(HttpsError, "failed-precondition", "The Firebase Authentication account is disabled.");
    }

    const ref = db.collection("ram_care_users").doc(uid);
    if (role === "session_doctor" && active) {
      const readiness = await db.doc("ram_care_security_config/sessionDoctorAccessV1").get();
      if (!readiness.exists || readiness.data()?.sessionsReady !== true || readiness.data()?.invalidCount !== 0) {
        fail(HttpsError, "failed-precondition", "Run and pass the session-record readiness audit before activating session doctors.");
      }
    }
    if (role === "patient") {
      if (!target.email || target.emailVerified !== true) {
        fail(HttpsError, "failed-precondition", "The patient must verify their email first.");
      }
      if (active) {
        if (typeof patientId !== "string" || !isValidUid(patientId)) {
          fail(HttpsError, "invalid-argument", "Choose a valid patient record.");
        }
        const patientSnapshot = await db.collection("ram_care_patient_contacts").doc(patientId).get();
        if (!patientSnapshot.exists) fail(HttpsError, "not-found", "The patient record does not exist.");

        const allProfiles = await db.collection("ram_care_users").get();
        const alreadyLinked = (allProfiles.docs || []).some(snapshot => {
          if (snapshot.id === uid) return false;
          const profile = snapshot.data() || {};
          return profile.role === "patient" && profile.active === true && profile.patientId === patientId;
        });
        if (alreadyLinked) {
          fail(HttpsError, "already-exists", "This patient record is already linked to another active account.");
        }
      }
      await ref.set({
        role: "patient",
        active,
        patientId: active ? patientId : null,
        email: target.email,
      });
      return { success: true, uid, role, active, patientId: active ? patientId : null };
    }

    await ref.set({ role, active });
    return { success: true, uid, role, active, patientId: null };
  };
}


export function createManagerCandidateHandler({ db, auth, HttpsError }) {
  return async function createManagerCandidate(request) {
    await requireCurrentAdmin(request, db, auth, HttpsError);
    const email = cleanEmail(request.data?.email);
    if (!EMAIL_RE.test(email) || email.length > 254) {
      fail(HttpsError, "invalid-argument", "Enter a valid email address.");
    }

    let user;
    try {
      user = await auth.createUser({ email, emailVerified: false, disabled: false });
    } catch (error) {
      if (errorCode(error) === "auth/email-already-exists") {
        fail(HttpsError, "already-exists", "An account with this email already exists. Refresh the account list instead.");
      }
      fail(HttpsError, "internal", "Could not create the manager candidate account.");
    }

    try {
      const emailVerificationLink = await auth.generateEmailVerificationLink(email);
      const passwordResetLink = await auth.generatePasswordResetLink(email);
      return {
        uid: user.uid,
        email,
        emailVerificationLink,
        passwordResetLink,
        activated: false,
      };
    } catch {
      try { await auth.deleteUser(user.uid); } catch {}
      fail(HttpsError, "internal", "Could not generate both account setup links; the candidate account was removed.");
    }
  };
}

export function createGrantManagerRoleHandler({ db, auth, HttpsError }) {
  return async function grantManagerRole(request) {
    const actorUid = await requireCurrentAdmin(request, db, auth, HttpsError);
    const uid = request.data?.uid;
    if (!isValidUid(uid) || uid === actorUid) {
      fail(HttpsError, "invalid-argument", "Choose a different, valid manager candidate account.");
    }

    let target;
    try {
      target = await auth.getUser(uid);
    } catch {
      fail(HttpsError, "not-found", "The manager candidate account does not exist.");
    }
    if (!target.email || target.disabled === true || target.emailVerified !== true) {
      fail(HttpsError, "failed-precondition", "The candidate must verify their email and have an enabled account first.");
    }
    if (target.customClaims?.admin === true) {
      fail(HttpsError, "already-exists", "This account is already a manager.");
    }
    const profile = await db.collection("ram_care_users").doc(uid).get();
    if (profile.exists) {
      fail(HttpsError, "failed-precondition", "This account already has a staff or patient role. Use a new manager-only account.");
    }

    await db.doc("ram_care_admin_access/" + uid).set({ active: true });
    const claims = { ...(target.customClaims || {}), admin: true };
    try {
      await auth.setCustomUserClaims(uid, claims);
    } catch {
      await db.doc("ram_care_admin_access/" + uid).set({ active: false });
      fail(HttpsError, "internal", "Could not grant manager access.");
    }
    return { success: true, uid, email: target.email, role: "admin" };
  };
}

export function createRevokeManagerRoleHandler({ db, auth, HttpsError }) {
  return async function revokeManagerRole(request) {
    const actorUid = await requireCurrentAdmin(request, db, auth, HttpsError);
    const uid = request.data?.uid;
    if (!isValidUid(uid) || uid === actorUid) {
      fail(HttpsError, "failed-precondition", "You cannot revoke your own manager access from this page.");
    }

    let target;
    try {
      target = await auth.getUser(uid);
    } catch {
      fail(HttpsError, "not-found", "The manager account does not exist.");
    }
    if (target.customClaims?.admin !== true) {
      fail(HttpsError, "failed-precondition", "The selected account is not a manager.");
    }

    let otherAdminCount = 0;
    let pageToken;
    do {
      const page = await auth.listUsers(1000, pageToken);
      const candidates = (page.users || []).filter(user =>
        user.uid !== uid && user.disabled !== true && user.customClaims?.admin === true
      );
      const eligible = await Promise.all(candidates.map(async user => {
        const marker = await db.doc("ram_care_admin_access/" + user.uid).get();
        return !marker.exists || marker.data()?.active === true;
      }));
      otherAdminCount += eligible.filter(Boolean).length;
      pageToken = page.pageToken;
    } while (pageToken);

    if (otherAdminCount < 1) {
      fail(HttpsError, "failed-precondition", "At least one other enabled manager must remain.");
    }

    // Disable Firestore access before changing claims so an old ID token cannot continue as manager.
    await db.doc("ram_care_admin_access/" + uid).set({ active: false });
    const claims = { ...(target.customClaims || {}) };
    delete claims.admin;
    try {
      await auth.setCustomUserClaims(uid, claims);
      if (typeof auth.revokeRefreshTokens === "function") {
        try { await auth.revokeRefreshTokens(uid); } catch {}
      }
    } catch {
      fail(HttpsError, "internal", "Firestore access was blocked, but the authentication claim could not be removed. Retry the revocation.");
    }
    return { success: true, uid, email: target.email || "", role: "unassigned" };
  };
}

export function createDeletePatientAccountHandler({ db, auth, HttpsError }) {
  return async function deletePatientAccount(request) {
    const uid = requireSignedIn(request, HttpsError);
    const ref = db.collection("ram_care_users").doc(uid);
    const snapshot = await ref.get();
    const profile = snapshot.exists ? snapshot.data() || {} : {};
    if (profile.role !== "patient") {
      fail(HttpsError, "failed-precondition", "Only a patient account can be deleted here.");
    }

    // Revoke record access first. Clinical records remain owned by the clinic and are not deleted.
    await ref.set({ role: "patient", active: false, patientId: null, email: profile.email || "" });
    try {
      await auth.deleteUser(uid);
    } catch (error) {
      fail(HttpsError, "internal", "Access was disabled, but account deletion did not finish. Contact the clinic.");
    }
    await ref.delete();
    return { success: true };
  };
}
