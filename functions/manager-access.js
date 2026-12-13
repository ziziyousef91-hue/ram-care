const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

function fail(HttpsError, code, message) {
  throw new HttpsError(code, message);
}

function validUid(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128
    && !value.includes("/") && value !== "." && value !== ".." && !/^__.*__$/u.test(value);
}

const MANAGER_REGISTRY_PATH = "ram_care_security_config/managerRegistryV1";
const TEST_ONLY_FIREBASE_PROJECT_ID = "ram-care-security-test";

function assertManagerProjectAllowed(HttpsError, projectId, approvedProjectId) {
  const runtimeProjectId = projectId
    || process.env.GCLOUD_PROJECT
    || process.env.GCP_PROJECT
    || process.env.GOOGLE_CLOUD_PROJECT
    || "";
  if (!runtimeProjectId) {
    fail(HttpsError, "failed-precondition", "Manager-access changes are disabled because the runtime Firebase project ID could not be resolved.");
  }
  if (runtimeProjectId === TEST_ONLY_FIREBASE_PROJECT_ID) {
    fail(HttpsError, "failed-precondition", "Manager-access changes are disabled in the test-only Firebase project.");
  }

  const configuredApprovedProjectId = approvedProjectId
    || process.env.RAM_CLINICS_MANAGER_PROJECT_ID
    || "";
  if (!configuredApprovedProjectId) {
    fail(HttpsError, "failed-precondition", "Manager-access changes are disabled because no clinic-approved Firebase project ID is configured.");
  }
  if (runtimeProjectId !== configuredApprovedProjectId) {
    fail(HttpsError, "failed-precondition", "Manager-access changes are disabled because the runtime Firebase project is not the explicitly approved clinic project.");
  }
}

function registryUids(data) {
  if (!data || data.initialized !== true || !Array.isArray(data.activeUids)
    || data.activeUids.some(uid => !validUid(uid))
    || new Set(data.activeUids).size !== data.activeUids.length) {
    throw Object.assign(new Error("Manager registry is not initialized or is malformed."), {
      code: "failed-precondition",
    });
  }
  return data.activeUids;
}

export async function requireCurrentAdmin(request, { db, auth, HttpsError }) {
  const uid = request?.auth?.uid;
  if (typeof uid !== "string" || !uid || request.auth.token?.admin !== true) {
    fail(HttpsError, "permission-denied", "Only a trusted manager may manage manager accounts.");
  }
  let user;
  try {
    user = await auth.getUser(uid);
  } catch {
    fail(HttpsError, "unauthenticated", "The current manager account could not be verified.");
  }
  if (user.disabled === true || user.customClaims?.admin !== true) {
    fail(HttpsError, "permission-denied", "Manager access has been revoked or disabled.");
  }
  let marker;
  try {
    marker = await db.doc("ram_care_admin_access/" + uid).get();
  } catch {
    fail(HttpsError, "unavailable", "Current manager access could not be rechecked.");
  }
  if (marker.exists && marker.data()?.active !== true) {
    fail(HttpsError, "permission-denied", "This manager account has been revoked.");
  }
  try {
    const registrySnapshot = await db.doc(MANAGER_REGISTRY_PATH).get();
    if (registrySnapshot.exists) {
      const activeUids = registryUids(registrySnapshot.data());
      if (!activeUids.includes(uid)) {
        fail(HttpsError, "permission-denied", "This account is not active in the trusted manager registry.");
      }
      if (!marker.exists || marker.data()?.active !== true) {
        fail(HttpsError, "permission-denied", "This manager has no active server-owned access marker.");
      }
    }
  } catch (error) {
    if (error?.code === "permission-denied" || error?.code === "failed-precondition") throw error;
    fail(HttpsError, "unavailable", "The trusted manager registry could not be checked.");
  }
  return uid;
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

async function requireInitializedManagerRegistry(actorUid, { db, HttpsError }) {
  let activeUids;
  try {
    const snapshot = await db.doc(MANAGER_REGISTRY_PATH).get();
    activeUids = registryUids(snapshot.exists ? snapshot.data() : null);
  } catch (error) {
    if (error?.code === "failed-precondition") {
      fail(HttpsError, "failed-precondition", "Initialize the trusted manager registry before nomination or grant.");
    }
    fail(HttpsError, "unavailable", "The trusted manager registry could not be checked.");
  }
  if (!activeUids.includes(actorUid)) {
    fail(HttpsError, "permission-denied", "Only an active manager in the trusted registry may nominate or grant manager access.");
  }
  let marker;
  try {
    marker = await db.doc("ram_care_admin_access/" + actorUid).get();
  } catch {
    fail(HttpsError, "unavailable", "Current manager access could not be rechecked.");
  }
  if (!marker.exists || marker.data()?.active !== true) {
    fail(HttpsError, "permission-denied", "The manager does not have an active server-owned access marker.");
  }
}

export function createInitializeManagerRegistryHandler({ db, auth, HttpsError, projectId, approvedProjectId }) {
  return async function initializeManagerRegistry(request) {
    assertManagerProjectAllowed(HttpsError, projectId, approvedProjectId);
    const actorUid = await requireCurrentAdmin(request, { db, auth, HttpsError });
    const requested = request.data?.managerUids;
    if (!Array.isArray(requested) || requested.length < 1 || requested.length > 20
      || requested.some(uid => !validUid(uid))
      || new Set(requested).size !== requested.length
      || !requested.includes(actorUid)) {
      fail(HttpsError, "invalid-argument", "Provide a unique list of 1–20 existing manager UIDs that includes your own account.");
    }

    const verifiedManagers = [];
    try {
      for (const uid of requested) {
        const user = await auth.getUser(uid);
        if (user.disabled === true || user.customClaims?.admin !== true || user.emailVerified !== true) {
          fail(HttpsError, "failed-precondition", "Every listed account must already be an enabled manager with a verified email. No new manager claims are granted by initialization.");
        }
        verifiedManagers.push(uid);
      }
    } catch (error) {
      if (error?.code === "failed-precondition") throw error;
      fail(HttpsError, "failed-precondition", "Every listed manager account must exist and be verifiable.");
    }

    try {
      await db.runTransaction(async transaction => {
        const registryRef = db.doc(MANAGER_REGISTRY_PATH);
        const snapshot = await transaction.get(registryRef);
        if (snapshot.exists) {
          fail(HttpsError, "already-exists", "The manager registry already exists; initialization is one-time only.");
        }
        const markerSnapshots = [];
        for (const uid of verifiedManagers) {
          markerSnapshots.push({
            uid,
            snapshot: await transaction.get(db.doc("ram_care_admin_access/" + uid)),
          });
        }
        if (markerSnapshots.some(item => item.snapshot.exists && item.snapshot.data()?.active !== true)) {
          fail(HttpsError, "failed-precondition", "A listed account has a closed access marker and cannot be reactivated by registry initialization.");
        }
        transaction.set(registryRef, {
          initialized: true,
          activeUids: verifiedManagers,
          updatedAt: new Date().toISOString(),
        });
        for (const { uid } of markerSnapshots) {
          transaction.set(db.doc("ram_care_admin_access/" + uid), { active: true });
        }
      });
    } catch (error) {
      if (error?.code === "already-exists" || error?.code === "failed-precondition") throw error;
      fail(HttpsError, "unavailable", "The manager registry could not be initialized safely.");
    }
    return { success: true, initialized: true, managerCount: verifiedManagers.length };
  };
}

export function createManagerCandidateHandler({ db, auth, HttpsError, projectId, approvedProjectId }) {
  return async function createManagerCandidate(request) {
    assertManagerProjectAllowed(HttpsError, projectId, approvedProjectId);
    const actorUid = await requireCurrentAdmin(request, { db, auth, HttpsError });
    await requireInitializedManagerRegistry(actorUid, { db, HttpsError });
    const email = normalizeEmail(request.data?.email);
    if (!EMAIL_RE.test(email) || email.length > 254) {
      fail(HttpsError, "invalid-argument", "Enter a valid email address.");
    }

    // The buyer must create and control their own account before the seller can nominate it.
    // Never create a passwordless account or return verification/reset links to the seller.
    let user;
    try {
      user = await auth.getUserByEmail(email);
    } catch (error) {
      if (error?.code === "auth/user-not-found") {
        fail(HttpsError, "failed-precondition", "The clinic owner must create their own account and verify this email before being nominated.");
      }
      fail(HttpsError, "unavailable", "The clinic owner's account could not be checked.");
    }
    if (user.disabled === true || user.emailVerified !== true || !user.email
      || normalizeEmail(user.email) !== email || user.customClaims?.admin === true) {
      fail(HttpsError, "failed-precondition", "Use an enabled, email-verified account controlled by the clinic owner, not an existing manager account.");
    }

    let profile;
    try {
      const snapshot = await db.collection("ram_care_users").doc(user.uid).get();
      profile = snapshot.exists ? snapshot.data() || {} : null;
    } catch {
      fail(HttpsError, "unavailable", "The account's existing role could not be checked.");
    }
    if (profile) {
      fail(HttpsError, "failed-precondition", "This account already has a staff or patient profile. Use a separate manager-only account.");
    }

    const candidateRef = db.doc("ram_care_manager_candidates/" + user.uid);
    try {
      const existing = await candidateRef.get();
      if (existing.exists) {
        fail(HttpsError, "already-exists", "This account already has a manager nomination; review its current status.");
      }
      // create() is atomic: two concurrent nominations cannot overwrite who nominated this UID.
      await candidateRef.create({
        email,
        createdBy: actorUid,
        status: "pending",
      });
    } catch (error) {
      if (error?.code === "already-exists" || error?.code === 6 || error?.code === "6") {
        fail(HttpsError, "already-exists", "This account already has a manager nomination; review its current status.");
      }
      fail(HttpsError, "unavailable", "The manager nomination could not be saved.");
    }

    return {
      uid: user.uid,
      email,
      activated: false,
      awaitingManagerApproval: true,
    };
  };
}

export function createGrantManagerRoleHandler({ db, auth, HttpsError, projectId, approvedProjectId }) {
  return async function grantManagerRole(request) {
    assertManagerProjectAllowed(HttpsError, projectId, approvedProjectId);
    const actorUid = await requireCurrentAdmin(request, { db, auth, HttpsError });
    await requireInitializedManagerRegistry(actorUid, { db, HttpsError });
    const uid = request.data?.uid;
    if (!validUid(uid) || uid === actorUid) {
      fail(HttpsError, "invalid-argument", "Choose a different, valid manager candidate.");
    }
    let target;
    try {
      target = await auth.getUser(uid);
    } catch {
      fail(HttpsError, "not-found", "The manager candidate account does not exist.");
    }
    if (!target.email || target.disabled === true || target.emailVerified !== true) {
      fail(HttpsError, "failed-precondition", "Verify the candidate email and make sure the account is enabled first.");
    }
    if (target.customClaims?.admin === true) {
      fail(HttpsError, "already-exists", "This account already has manager access.");
    }
    const candidateRef = db.doc("ram_care_manager_candidates/" + uid);
    let candidateSnapshot;
    try {
      candidateSnapshot = await candidateRef.get();
    } catch {
      fail(HttpsError, "unavailable", "The manager candidate approval record could not be checked.");
    }
    const candidate = candidateSnapshot.exists ? candidateSnapshot.data() || {} : null;
    if (!candidate
      || candidate.status !== "pending"
      || typeof candidate.createdBy !== "string"
      || candidate.email !== normalizeEmail(target.email)) {
      fail(HttpsError, "failed-precondition", "Grant access only to a manager candidate created through the secure handoff flow and verified with the matching email.");
    }
    let profile;
    try {
      profile = await db.collection("ram_care_users").doc(uid).get();
    } catch {
      fail(HttpsError, "unavailable", "The account's current role could not be checked.");
    }
    if (profile.exists) {
      fail(HttpsError, "failed-precondition", "This account already has a staff or patient profile. Use a separate manager-only account.");
    }

    let activeUidsBeforeGrant;
    try {
      const registrySnapshot = await db.doc(MANAGER_REGISTRY_PATH).get();
      activeUidsBeforeGrant = registryUids(registrySnapshot.exists ? registrySnapshot.data() : null);
    } catch (error) {
      if (error?.code === "failed-precondition") throw error;
      fail(HttpsError, "unavailable", "The trusted manager registry could not be checked before granting access.");
    }
    if (activeUidsBeforeGrant.includes(uid)) {
      fail(HttpsError, "already-exists", "The candidate is already listed as a trusted manager.");
    }
    if (!activeUidsBeforeGrant.includes(candidate.createdBy)) {
      fail(HttpsError, "failed-precondition", "The manager who nominated this account is no longer active; create a fresh nomination.");
    }

    try {
      // Commit registry membership and candidate status atomically to prevent partial grants.
      await db.doc("ram_care_admin_access/" + uid).set({ active: true });
      await auth.setCustomUserClaims(uid, { ...(target.customClaims || {}), admin: true });
      await db.runTransaction(async transaction => {
        const registryRef = db.doc(MANAGER_REGISTRY_PATH);
        const [registrySnapshot, currentCandidateSnapshot] = await Promise.all([
          transaction.get(registryRef),
          transaction.get(candidateRef),
        ]);
        const activeUids = registryUids(registrySnapshot.exists ? registrySnapshot.data() : null);
        if (!activeUids.includes(actorUid)) {
          throw Object.assign(new Error("Current manager is missing from the registry."), { code: "failed-precondition" });
        }
        const currentCandidate = currentCandidateSnapshot.exists ? currentCandidateSnapshot.data() || {} : null;
        if (!currentCandidate
          || currentCandidate.status !== "pending"
          || currentCandidate.email !== normalizeEmail(target.email)
          || typeof currentCandidate.createdBy !== "string") {
          throw Object.assign(new Error("Manager candidate is no longer pending."), { code: "failed-precondition" });
        }
        if (!activeUids.includes(currentCandidate.createdBy)) {
          throw Object.assign(new Error("The nominating manager is no longer active."), { code: "failed-precondition" });
        }
        if (activeUids.includes(uid)) {
          throw Object.assign(new Error("Candidate is already in the manager registry."), { code: "already-exists" });
        }
        transaction.set(registryRef, {
          initialized: true,
          activeUids: [...activeUids, uid],
          updatedAt: new Date().toISOString(),
        });
        transaction.set(candidateRef, { ...currentCandidate, status: "granted" });
      });
    } catch {
      // Another concurrent request may have committed this exact grant. Preserve it.
      let committed = false;
      try {
        const [registrySnapshot, currentCandidateSnapshot] = await Promise.all([
          db.doc(MANAGER_REGISTRY_PATH).get(),
          candidateRef.get(),
        ]);
        const activeUids = registryUids(registrySnapshot.exists ? registrySnapshot.data() : null);
        const currentCandidate = currentCandidateSnapshot.exists ? currentCandidateSnapshot.data() || {} : null;
        committed = activeUids.includes(uid)
          && currentCandidate?.status === "granted"
          && currentCandidate?.email === normalizeEmail(target.email);
      } catch {}
      if (committed) return { success: true, uid, email: target.email, role: "admin" };
      try { await db.doc("ram_care_admin_access/" + uid).set({ active: false }); } catch {}
      try {
        const claims = { ...(target.customClaims || {}) };
        delete claims.admin;
        await auth.setCustomUserClaims(uid, claims);
      } catch {}
      fail(HttpsError, "internal", "Manager access could not be completed; the access marker was closed.");
    }
    return { success: true, uid, email: target.email, role: "admin" };
  };
}

export function createRevokeManagerRoleHandler({ db, auth, HttpsError, projectId, approvedProjectId }) {
  return async function revokeManagerRole(request) {
    assertManagerProjectAllowed(HttpsError, projectId, approvedProjectId);
    const actorUid = await requireCurrentAdmin(request, { db, auth, HttpsError });
    const uid = request.data?.uid;
    if (!validUid(uid) || uid === actorUid) {
      fail(HttpsError, "failed-precondition", "You cannot revoke your own manager access from this screen.");
    }
    let target;
    try {
      target = await auth.getUser(uid);
    } catch {
      fail(HttpsError, "not-found", "The selected manager account does not exist.");
    }
    // Idempotent recovery for a prior revoke whose Firestore transaction succeeded
    // but whose Auth claim update failed (or whose successful response was lost).
    // Only treat this as a revoked account when both server-owned controls agree.
    try {
      const [registrySnapshot, markerSnapshot] = await Promise.all([
        db.doc(MANAGER_REGISTRY_PATH).get(),
        db.doc("ram_care_admin_access/" + uid).get(),
      ]);
      const activeUids = registryUids(registrySnapshot.exists ? registrySnapshot.data() : null);
      if (!activeUids.includes(uid) && markerSnapshot.exists && markerSnapshot.data()?.active === false) {
        if (target.customClaims?.admin === true) {
          const claims = { ...(target.customClaims || {}) };
          delete claims.admin;
          try {
            await auth.setCustomUserClaims(uid, claims);
            if (typeof auth.revokeRefreshTokens === "function") {
              try { await auth.revokeRefreshTokens(uid); } catch {}
            }
          } catch {
            fail(HttpsError, "internal", "Firestore access is blocked, but Auth cleanup is still pending. Retry this revocation.");
          }
        }
        return { success: true, uid, email: target.email || "", role: "unassigned", alreadyRevoked: true };
      }
    } catch (error) {
      if (error?.code === "internal") throw error;
      if (error?.code === "failed-precondition" || error?.code === "permission-denied") throw error;
      fail(HttpsError, "unavailable", "The manager registry could not be checked before revocation recovery.");
    }
    if (target.customClaims?.admin !== true) {
      fail(HttpsError, "failed-precondition", "The selected account is not a manager.");
    }
    // Registry transaction serializes concurrent revocations and prevents removing the last manager.
    try {
      await db.runTransaction(async transaction => {
        const registryRef = db.doc(MANAGER_REGISTRY_PATH);
        const markerRef = db.doc("ram_care_admin_access/" + uid);
        const [registrySnapshot, markerSnapshot] = await Promise.all([
          transaction.get(registryRef),
          transaction.get(markerRef),
        ]);
        const activeUids = registryUids(registrySnapshot.exists ? registrySnapshot.data() : null);
        if (!activeUids.includes(actorUid)) {
          fail(HttpsError, "permission-denied", "The acting account is not active in the trusted manager registry.");
        }
        if (!activeUids.includes(uid)) {
          fail(HttpsError, "failed-precondition", "The selected manager is not active in the trusted registry.");
        }
        if (markerSnapshot.exists && markerSnapshot.data()?.active !== true) {
          fail(HttpsError, "failed-precondition", "This manager's Firestore access is already revoked.");
        }
        const remaining = activeUids.filter(activeUid => activeUid !== uid);
        if (remaining.length < 1) {
          fail(HttpsError, "failed-precondition", "At least one other active manager must remain.");
        }
        transaction.set(markerRef, { active: false });
        transaction.set(registryRef, {
          initialized: true,
          activeUids: remaining,
          updatedAt: new Date().toISOString(),
        });
      });
    } catch (error) {
      if (error?.code === "failed-precondition") throw error;
      fail(HttpsError, "unavailable", "Manager registry could not be updated safely. No role change was confirmed.");
    }
    const claims = { ...(target.customClaims || {}) };
    delete claims.admin;
    try {
      await auth.setCustomUserClaims(uid, claims);
      if (typeof auth.revokeRefreshTokens === "function") {
        try { await auth.revokeRefreshTokens(uid); } catch {}
      }
    } catch {
      fail(HttpsError, "internal", "Firestore access was blocked, but the admin claim could not be removed. Retry the revocation.");
    }
    return { success: true, uid, email: target.email || "", role: "unassigned" };
  };
}
