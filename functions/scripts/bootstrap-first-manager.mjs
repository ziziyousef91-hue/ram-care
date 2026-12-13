import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getFirebaseProjectApprovalFailure } from "../project-guard.js";

const TEST_ONLY_FIREBASE_PROJECT_ID = "ram-care-security-test";
const REGISTRY_PATH = "ram_care_security_config/managerRegistryV1";
const MANAGER_MARKER_PREFIX = "ram_care_admin_access/";
const PROFILE_PREFIX = "ram_care_users/";
const CANDIDATE_PREFIX = "ram_care_manager_candidates/";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

function refuse(message) {
  throw new Error("Refusing first-manager bootstrap: " + message);
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function sameOwner(user, email) {
  return Boolean(user)
    && user.disabled !== true
    && user.emailVerified === true
    && typeof user.email === "string"
    && normalizeEmail(user.email) === email;
}

export async function listAllAuthUsers(auth) {
  const users = [];
  let pageToken;
  let pagesRead = 0;
  do {
    if (pagesRead >= 100) {
      refuse("stopped after 100 Auth pages; review the account directory before continuing.");
    }
    const page = await auth.listUsers(1000, pageToken);
    users.push(...page.users);
    pageToken = page.pageToken;
    pagesRead += 1;
  } while (pageToken);
  return users;
}

async function assertFirestoreEmpty(db) {
  if (typeof db.listCollections !== "function") {
    refuse("could not verify that Firestore is empty; use a supported Admin SDK and try again.");
  }
  let collections;
  try {
    collections = await db.listCollections();
  } catch {
    refuse("Firestore collection inventory failed; no changes were made.");
  }
  if (!Array.isArray(collections)) {
    refuse("Firestore collection inventory returned an unexpected result; no changes were made.");
  }
  for (const collection of collections) {
    // CollectionReference.listDocuments() also returns references for missing
    // parent documents that have subcollections. A limit(1).get() query misses
    // those orphaned nested subcollections and can falsely call the database empty.
    if (typeof collection?.listDocuments !== "function") {
      refuse("could not enumerate document references, including missing parents with subcollections; no changes were made.");
    }
    let documentRefs;
    try {
      documentRefs = await collection.listDocuments();
    } catch {
      refuse("could not verify direct and nested Firestore content; no changes were made.");
    }
    if (!Array.isArray(documentRefs)) {
      refuse("Firestore document enumeration returned an unexpected result; no changes were made.");
    }
    if (documentRefs.length > 0) {
      refuse("Firestore already contains documents or nested subcollections, including possibly missing parent documents. First-owner bootstrap is for a fresh, empty clinic project only; use a new project or a separately reviewed migration.");
    }
  }
}

async function readPreflight({ db, auth, projectId, approvedProjectId, ownerEmail }) {
  if (projectId === TEST_ONLY_FIREBASE_PROJECT_ID) {
    refuse("the RAM CLINICS test-only Firebase project can never be used.");
  }
  const approvalFailure = getFirebaseProjectApprovalFailure(projectId, approvedProjectId);
  if (approvalFailure) refuse(approvalFailure);
  if (!db || typeof db.doc !== "function" || typeof db.runTransaction !== "function") {
    throw new TypeError("A Firestore-compatible db instance is required.");
  }
  if (!auth || typeof auth.getUserByEmail !== "function" || typeof auth.listUsers !== "function") {
    throw new TypeError("A Firebase Auth-compatible instance is required.");
  }

  const email = normalizeEmail(ownerEmail);
  if (!EMAIL_RE.test(email) || email.length > 254) {
    refuse("supply a valid, explicit email for the clinic-controlled owner account.");
  }

  const registryRef = db.doc(REGISTRY_PATH);
  const registrySnapshot = await registryRef.get();
  if (registrySnapshot.exists) {
    refuse("the trusted manager registry already exists; this operation is only for a new, empty manager setup.");
  }

  const users = await listAllAuthUsers(auth);
  const admins = users.filter(user => user?.customClaims?.admin === true);
  if (admins.length > 0) {
    refuse("one or more accounts already have admin: true. Use the reviewed existing-manager handoff flow instead; do not overwrite or omit existing managers.");
  }

  let owner;
  try {
    owner = await auth.getUserByEmail(email);
  } catch {
    refuse("the owner account must already exist in Firebase Authentication. Create it through the owner signup page first.");
  }
  if (!sameOwner(owner, email)) {
    refuse("the owner account must be enabled, email-verified, and match the confirmed email exactly.");
  }
  if (owner.customClaims?.admin === true) {
    refuse("the owner account already has an admin claim; review existing manager access manually.");
  }

  const profileRef = db.doc(PROFILE_PREFIX + owner.uid);
  const markerRef = db.doc(MANAGER_MARKER_PREFIX + owner.uid);
  const candidateRef = db.doc(CANDIDATE_PREFIX + owner.uid);
  const [profileSnapshot, markerSnapshot, candidateSnapshot] = await Promise.all([
    profileRef.get(),
    markerRef.get(),
    candidateRef.get(),
  ]);
  if (profileSnapshot.exists) {
    refuse("the owner account already has a staff or patient profile. Use a dedicated manager-only account.");
  }
  if (markerSnapshot.exists) {
    refuse("a manager access marker already exists for this UID; review prior access instead of overwriting it.");
  }
  if (candidateSnapshot.exists) {
    refuse("a manager-candidate record already exists for this UID; review it before bootstrapping.");
  }
  await assertFirestoreEmpty(db);

  return { email, owner, registryRef, profileRef, markerRef, candidateRef };
}

async function registryAuthorizesOwner(db, ownerUid) {
  const [registrySnapshot, markerSnapshot] = await Promise.all([
    db.doc(REGISTRY_PATH).get(),
    db.doc(MANAGER_MARKER_PREFIX + ownerUid).get(),
  ]);
  const registry = registrySnapshot.exists ? registrySnapshot.data() || {} : {};
  return registry.initialized === true
    && Array.isArray(registry.activeUids)
    && registry.activeUids.includes(ownerUid)
    && markerSnapshot.exists
    && markerSnapshot.data()?.active === true;
}

async function closeRegistryAfterUncertainClaim(db, ownerUid) {
  await db.runTransaction(async transaction => {
    const registryRef = db.doc(REGISTRY_PATH);
    const markerRef = db.doc(MANAGER_MARKER_PREFIX + ownerUid);
    const [registrySnapshot, markerSnapshot] = await Promise.all([
      transaction.get(registryRef),
      transaction.get(markerRef),
    ]);
    const registry = registrySnapshot.exists ? registrySnapshot.data() || {} : {};
    const currentUids = Array.isArray(registry.activeUids) ? registry.activeUids : [];
    transaction.set(registryRef, {
      ...registry,
      initialized: true,
      activeUids: currentUids.filter(uid => uid !== ownerUid),
      updatedAt: new Date().toISOString(),
    });
    transaction.set(markerRef, {
      active: false,
    });
  });
}

async function rollbackBeforeClaim(db, ownerUid) {
  await db.runTransaction(async transaction => {
    const registryRef = db.doc(REGISTRY_PATH);
    const markerRef = db.doc(MANAGER_MARKER_PREFIX + ownerUid);
    const [registrySnapshot, markerSnapshot] = await Promise.all([
      transaction.get(registryRef),
      transaction.get(markerRef),
    ]);
    const registry = registrySnapshot.exists ? registrySnapshot.data() || {} : null;
    if (!registry || registry.initialized !== true
      || !Array.isArray(registry.activeUids)
      || registry.activeUids.length !== 1
      || registry.activeUids[0] !== ownerUid
      || !markerSnapshot.exists
      || markerSnapshot.data()?.active !== true) {
      return;
    }
    // Keep the registry present but empty. Deleting it would reactivate the
    // staged legacy-admin path in Firestore Rules if another admin claim appeared
    // between the initial inventory and this recovery transaction.
    transaction.set(registryRef, {
      ...registry,
      initialized: true,
      activeUids: [],
      updatedAt: new Date().toISOString(),
    });
    transaction.set(markerRef, { active: false });
  });
}

/**
 * Provision the first manager in a fresh, clinic-owned Firebase project.
 * Default mode is read-only. The claim is assigned only after a verified, dedicated
 * owner account passes all preflight checks. Never use for legacy/test projects.
 */
export async function bootstrapFirstClinicManager({
  db,
  auth,
  projectId,
  approvedProjectId,
  ownerEmail,
  apply = false,
  confirmedProjectId,
  confirmedOwnerEmail,
}) {
  if (apply) {
    if (confirmedProjectId !== projectId) {
      refuse("write mode requires --confirm-project to exactly match --project.");
    }
    if (normalizeEmail(confirmedOwnerEmail) !== normalizeEmail(ownerEmail)) {
      refuse("write mode requires --confirm-owner-email to match --owner-email.");
    }
  } else if (confirmedProjectId || confirmedOwnerEmail) {
    refuse("confirmation arguments are accepted only with --apply.");
  }

  const preflight = await readPreflight({ db, auth, projectId, approvedProjectId, ownerEmail });
  if (!apply) {
    return {
      dryRun: true,
      ready: true,
      projectId,
      ownerUid: preflight.owner.uid,
      ownerEmail: preflight.email,
      plannedActiveManagerCount: 1,
      writesPerformed: false,
    };
  }

  // Recheck Auth immediately before writing; the project owner must not run this
  // simultaneously with another admin/role provisioning process.
  let currentOwner;
  try {
    currentOwner = await auth.getUser(preflight.owner.uid);
  } catch {
    refuse("the owner account could not be rechecked before the write.");
  }
  if (!sameOwner(currentOwner, preflight.email) || currentOwner.customClaims?.admin === true) {
    refuse("the owner account changed after preflight; no manager changes were made.");
  }
  await assertFirestoreEmpty(db);

  await db.runTransaction(async transaction => {
    const [registrySnapshot, profileSnapshot, markerSnapshot, candidateSnapshot] = await Promise.all([
      transaction.get(preflight.registryRef),
      transaction.get(preflight.profileRef),
      transaction.get(preflight.markerRef),
      transaction.get(preflight.candidateRef),
    ]);
    if (registrySnapshot.exists || profileSnapshot.exists || markerSnapshot.exists || candidateSnapshot.exists) {
      refuse("a manager registry, profile, marker, or candidate record appeared during preflight; no claim was granted.");
    }
    transaction.set(preflight.registryRef, {
      initialized: true,
      activeUids: [preflight.owner.uid],
      updatedAt: new Date().toISOString(),
    });
    transaction.set(preflight.markerRef, { active: true });
  });

  try {
    await auth.setCustomUserClaims(preflight.owner.uid, {
      ...(currentOwner.customClaims || {}),
      admin: true,
    });
  } catch {
    // A network error can occur after the Auth write has committed. Inspect the
    // server state before either rolling back or claiming failure.
    let afterFailedWrite;
    try {
      afterFailedWrite = await auth.getUser(preflight.owner.uid);
    } catch {
      try { await closeRegistryAfterUncertainClaim(db, preflight.owner.uid); } catch {}
      refuse("the Auth result is uncertain. The registry was closed if possible; inspect Auth claims and the manager registry with privileged read-only tooling before retrying.");
    }
    if (afterFailedWrite.customClaims?.admin === true) {
      if (sameOwner(afterFailedWrite, preflight.email)) {
        let registryReady = false;
        try { registryReady = await registryAuthorizesOwner(db, preflight.owner.uid); } catch {}
        if (registryReady) {
          return {
            success: true,
            recoveredAuthWrite: true,
            projectId,
            ownerUid: preflight.owner.uid,
            ownerEmail: preflight.email,
            role: "admin",
            registryInitialized: true,
          };
        }
        try { await closeRegistryAfterUncertainClaim(db, preflight.owner.uid); } catch {}
        refuse("the Auth claim was written, but the owner is not active in the trusted registry. Access was closed if possible; inspect the registry before retrying.");
      }
      // The claim exists but the account no longer satisfies the owner checks.
      // Never delete the registry here: absent-registry legacy rules could reopen access.
      try { await closeRegistryAfterUncertainClaim(db, preflight.owner.uid); } catch {}
      refuse("the Auth admin claim exists but owner verification changed. The registry was closed if possible; inspect the account and registry before retrying.");
    }
    try {
      await rollbackBeforeClaim(db, preflight.owner.uid);
    } catch {
      try { await closeRegistryAfterUncertainClaim(db, preflight.owner.uid); } catch {}
    }
    refuse("the Auth admin claim was not confirmed. No successful handoff is reported; verify the registry before retrying.");
  }

  let verifiedOwner;
  try {
    verifiedOwner = await auth.getUser(preflight.owner.uid);
  } catch {
    try { await closeRegistryAfterUncertainClaim(db, preflight.owner.uid); } catch {}
    refuse("the claim write returned but the account could not be verified afterward. Access was closed if possible; inspect the account and registry before retrying.");
  }
  if (!sameOwner(verifiedOwner, preflight.email) || verifiedOwner.customClaims?.admin !== true) {
    try { await closeRegistryAfterUncertainClaim(db, preflight.owner.uid); } catch {}
    refuse("post-write Auth verification failed. The registry was closed if possible; inspect the account and registry before retrying.");
  }
  let registryReady = false;
  try { registryReady = await registryAuthorizesOwner(db, preflight.owner.uid); } catch {}
  if (!registryReady) {
    try { await closeRegistryAfterUncertainClaim(db, preflight.owner.uid); } catch {}
    refuse("post-write registry verification failed. Access was closed if possible; inspect the registry before retrying.");
  }

  return {
    success: true,
    projectId,
    ownerUid: verifiedOwner.uid,
    ownerEmail: preflight.email,
    role: "admin",
    registryInitialized: true,
    activeManagerCount: 1,
  };
}

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
function hasArg(name) {
  return process.argv.includes(name);
}

async function main() {
  const projectId = argValue("--project");
  const ownerEmail = argValue("--owner-email");
  const apply = hasArg("--apply");
  const confirmedProjectId = argValue("--confirm-project");
  const confirmedOwnerEmail = argValue("--confirm-owner-email");
  if (!projectId || !ownerEmail) {
    refuse("usage: npm run managers:bootstrap -- --project <clinic-project-id> --owner-email <verified-owner-email> [--apply --confirm-project <same-project-id> --confirm-owner-email <same-owner-email>].");
  }

  const configuredRuntimeProject = process.env.GCLOUD_PROJECT
    || process.env.GCP_PROJECT
    || process.env.GOOGLE_CLOUD_PROJECT
    || "";
  if (configuredRuntimeProject && configuredRuntimeProject !== projectId) {
    refuse("the configured Google Cloud project does not match --project.");
  }
  const approvedProjectId = process.env.RAM_CLINICS_APPROVED_PROJECT_ID || "";
  if (approvedProjectId !== projectId) {
    refuse("RAM_CLINICS_APPROVED_PROJECT_ID must exactly match --project; set it only after the clinic-owned project has been independently confirmed.");
  }
  if (apply && (!hasArg("--confirm-project") || !hasArg("--confirm-owner-email"))) {
    refuse("write mode requires both --confirm-project and --confirm-owner-email.");
  }

  const app = initializeApp({
    credential: applicationDefault(),
    projectId,
  }, "ram-clinics-first-owner-bootstrap");
  const db = getFirestore(app);
  const auth = getAuth(app);
  const result = await bootstrapFirstClinicManager({
    db,
    auth,
    projectId,
    approvedProjectId,
    ownerEmail,
    apply,
    confirmedProjectId,
    confirmedOwnerEmail,
  });
  process.stdout.write(JSON.stringify({
    ...result,
    note: result.dryRun
      ? "Read-only preflight only. No Auth claim or Firestore data was changed."
      : "Initial manager provisioned for a verified owner account. The app must be reloaded or the owner must sign in again to refresh the admin claim.",
  }, null, 2) + "\n");
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main().catch(error => {
    console.error("First-manager bootstrap stopped: " + (error?.message || "unknown error"));
    process.exitCode = 1;
  });
}
