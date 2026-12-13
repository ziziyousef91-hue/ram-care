function fail(HttpsError, code, message) {
  throw new HttpsError(code, message);
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validDocumentId(value) {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 512
    && value === value.trim()
    && !value.includes("/")
    && value !== "."
    && value !== ".."
    && !/^__.*__$/.test(value);
}

export function createPatientPortalLinkHandler({ db, auth, HttpsError }) {
  if (!db || typeof db.doc !== "function" || !auth || typeof auth.getUserByEmail !== "function") {
    throw new TypeError("Firestore and Firebase Admin Auth clients are required.");
  }

  return async function linkPatientAccountToRecord(request) {
    if (!request?.auth?.uid || request.auth.token?.admin !== true) {
      return fail(HttpsError, "permission-denied", "Only the trusted clinic administrator can link patient accounts.");
    }

    const email = normalizeEmail(request.data?.email);
    const patientId = request.data?.patientId;

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return fail(HttpsError, "invalid-argument", "Enter a valid patient email address.");
    }
    if (!validDocumentId(patientId)) {
      return fail(HttpsError, "invalid-argument", "A valid patient record ID is required.");
    }

    let patientContact;
    try {
      const contactSnapshot = await db.doc(`ram_care_patient_contacts/${patientId}`).get();
      if (!contactSnapshot.exists) {
        return fail(HttpsError, "not-found", "The selected patient record does not exist.");
      }
      patientContact = contactSnapshot.data() || {};
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      return fail(HttpsError, "unavailable", "The patient record could not be checked. No account was linked.");
    }

    if (typeof patientContact.name !== "string" || !patientContact.name.trim()
      || typeof patientContact.phone !== "string" || !patientContact.phone.trim()) {
      return fail(HttpsError, "failed-precondition", "The patient contact record is incomplete. Complete it before linking an account.");
    }

    let user;
    try {
      user = await auth.getUserByEmail(email);
    } catch (error) {
      if (error?.code === "auth/user-not-found") {
        return fail(HttpsError, "not-found", "No account exists for this email yet. Ask the patient to create an account first.");
      }
      return fail(HttpsError, "unavailable", "The patient account could not be checked.");
    }

    if (user.disabled === true) {
      return fail(HttpsError, "failed-precondition", "This email account is disabled.");
    }
    if (user.customClaims?.admin === true) {
      return fail(HttpsError, "failed-precondition", "An administrator account cannot be linked as a patient.");
    }
    if (user.emailVerified !== true) {
      return fail(HttpsError, "failed-precondition", "The patient must verify their email address before the clinic links it to a record.");
    }
    if (user.uid === request.auth.uid) {
      return fail(HttpsError, "failed-precondition", "The administrator account cannot be linked as a patient.");
    }

    const profileRef = db.doc(`ram_care_users/${user.uid}`);
    let existing;
    try {
      const profileSnapshot = await profileRef.get();
      existing = profileSnapshot.exists ? profileSnapshot.data() || {} : null;
    } catch {
      return fail(HttpsError, "unavailable", "The existing account role could not be checked.");
    }

    if (existing) {
      if (existing.role !== "patient") {
        return fail(HttpsError, "already-exists", "This account already has a staff role and cannot be changed into a patient account here.");
      }
      const profileKeys = Object.keys(existing).sort().join(",");
      if (profileKeys !== "active,patientId,role") {
        return fail(HttpsError, "failed-precondition", "The existing profile has unexpected fields and needs an administrator security review.");
      }
      if (existing.patientId !== patientId) {
        return fail(HttpsError, "already-exists", "This account is already linked to a different patient record.");
      }
      if (existing.active !== true) {
        return fail(HttpsError, "failed-precondition", "This patient portal account is disabled. Review it before reactivating.");
      }
      return { linked: true, alreadyLinked: true, patientId };
    }

    try {
      await profileRef.set({
        role: "patient",
        active: true,
        patientId,
      });
    } catch {
      return fail(HttpsError, "unavailable", "The patient account could not be linked. No change was confirmed.");
    }

    return { linked: true, alreadyLinked: false, patientId };
  };
}
