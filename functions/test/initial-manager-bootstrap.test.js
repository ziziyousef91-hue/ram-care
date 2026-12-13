import test from "node:test";
import assert from "node:assert/strict";
import { bootstrapFirstClinicManager } from "../scripts/bootstrap-first-manager.mjs";

const PROJECT = "clinic-owned-prod-123";
const OWNER_EMAIL = "owner@clinic.example";

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function fixture({
  users,
  docs = {},
  failClaimWrite = false,
  addLegacyAdminOnClaimFailure = false,
  mutateClaimThenFail = false,
  mutateRegistryAfterClaim = false,
  disableDocumentEnumeration = false,
} = {}) {
  const authUsers = new Map((users || [{
    uid: "clinic-owner-uid",
    email: OWNER_EMAIL,
    emailVerified: true,
    disabled: false,
    customClaims: { locale: "ar" },
  }]).map(user => [user.uid, clone(user)]));
  const documents = new Map(Object.entries(docs).map(([path, value]) => [path, clone(value)]));
  const auth = {
    async listUsers() {
      return { users: [...authUsers.values()].map(clone), pageToken: undefined };
    },
    async getUserByEmail(email) {
      const user = [...authUsers.values()].find(item => item.email.toLowerCase() === email.toLowerCase());
      if (!user) throw Object.assign(new Error("user not found"), { code: "auth/user-not-found" });
      return clone(user);
    },
    async getUser(uid) {
      if (!authUsers.has(uid)) throw new Error("user not found");
      return clone(authUsers.get(uid));
    },
    async setCustomUserClaims(uid, claims) {
      const user = authUsers.get(uid);
      if (mutateClaimThenFail) {
        authUsers.set(uid, { ...user, emailVerified: false, customClaims: clone(claims) });
        throw new Error("simulated lost response after claim commit and owner verification change");
      }
      if (failClaimWrite) {
        if (addLegacyAdminOnClaimFailure) {
          authUsers.set("late-legacy-admin", {
            uid: "late-legacy-admin",
            email: "legacy-admin@clinic.example",
            emailVerified: true,
            disabled: false,
            customClaims: { admin: true },
          });
        }
        throw new Error("simulated auth claim failure");
      }
      authUsers.set(uid, { ...user, customClaims: clone(claims) });
      if (mutateRegistryAfterClaim) {
        const registryPath = "ram_care_security_config/managerRegistryV1";
        const registry = documents.get(registryPath) || {};
        documents.set(registryPath, { ...registry, activeUids: [] });
      }
    },
  };
  const ref = path => ({
    path,
    async get() {
      const value = documents.get(path);
      return { exists: value !== undefined, data: () => clone(value) };
    },
  });
  const db = {
    doc: ref,
    async listCollections() {
      const collectionIds = [...new Set([...documents.keys()].map(path => path.split("/")[0]))];
      return collectionIds.map(id => {
        const collection = { id };
        if (!disableDocumentEnumeration) {
          collection.listDocuments = async () => {
            // Firestore can return a missing document reference when that parent
            // has a nested subcollection. Model that behavior for the empty-project
            // preflight regression test.
            const prefix = id + "/";
            const childIds = new Set();
            for (const path of documents.keys()) {
              if (!path.startsWith(prefix)) continue;
              const remainder = path.slice(prefix.length);
              const childId = remainder.split("/")[0];
              if (childId) childIds.add(childId);
            }
            return [...childIds].map(childId => ({ id: childId, path: prefix + childId }));
          };
        }
        return collection;
      });
    },
    async runTransaction(callback) {
      const writes = [];
      const transaction = {
        async get(documentRef) {
          const value = documents.get(documentRef.path);
          return { exists: value !== undefined, data: () => clone(value) };
        },
        set(documentRef, value) {
          writes.push({ op: "set", path: documentRef.path, value: clone(value) });
        },
        delete(documentRef) {
          writes.push({ op: "delete", path: documentRef.path });
        },
      };
      const result = await callback(transaction);
      for (const write of writes) {
        if (write.op === "delete") documents.delete(write.path);
        else documents.set(write.path, write.value);
      }
      return result;
    },
  };
  return { auth, db, authUsers, documents };
}

function args(env, overrides = {}) {
  return {
    db: env.db,
    auth: env.auth,
    projectId: PROJECT,
    approvedProjectId: PROJECT,
    ownerEmail: OWNER_EMAIL,
    ...overrides,
  };
}

test("default mode is a read-only preflight for a verified dedicated owner", async () => {
  const env = fixture();
  const result = await bootstrapFirstClinicManager(args(env));
  assert.equal(result.dryRun, true);
  assert.equal(result.ready, true);
  assert.equal(result.writesPerformed, false);
  assert.equal(env.authUsers.get("clinic-owner-uid").customClaims.admin, undefined);
  assert.equal(env.documents.size, 0);
});

test("apply requires exact project and owner-email confirmations", async () => {
  const env = fixture();
  await assert.rejects(
    bootstrapFirstClinicManager(args(env, {
      apply: true,
      confirmedProjectId: "wrong-project",
      confirmedOwnerEmail: OWNER_EMAIL,
    })),
    /--confirm-project to exactly match/,
  );
  assert.equal(env.documents.size, 0);
  assert.equal(env.authUsers.get("clinic-owner-uid").customClaims.admin, undefined);
});

test("test-only Firebase project is always rejected even when explicitly named as approved", async () => {
  const env = fixture();
  await assert.rejects(
    bootstrapFirstClinicManager(args(env, {
      projectId: "ram-care-security-test",
      approvedProjectId: "ram-care-security-test",
    })),
    /test-only Firebase project can never be used/,
  );
  assert.equal(env.documents.size, 0);
});

test("missing or mismatched project approval fails closed", async () => {
  const env = fixture();
  await assert.rejects(
    bootstrapFirstClinicManager(args(env, { approvedProjectId: "" })),
    /no clinic-approved Firebase project ID is configured/,
  );
  await assert.rejects(
    bootstrapFirstClinicManager(args(env, { approvedProjectId: "different-project" })),
    /not the explicitly approved clinic project/,
  );
  assert.equal(env.documents.size, 0);
});

test("owner must be enabled and email-verified", async () => {
  for (const owner of [
    { uid: "clinic-owner-uid", email: OWNER_EMAIL, emailVerified: false, disabled: false, customClaims: {} },
    { uid: "clinic-owner-uid", email: OWNER_EMAIL, emailVerified: true, disabled: true, customClaims: {} },
  ]) {
    const env = fixture({ users: [owner] });
    await assert.rejects(bootstrapFirstClinicManager(args(env)), /enabled, email-verified/);
    assert.equal(env.documents.size, 0);
  }
});

test("pre-existing admin claims, registry, markers, profiles, or nominations stop bootstrap", async () => {
  const admin = {
    uid: "old-admin", email: "old@clinic.example", emailVerified: true, disabled: false, customClaims: { admin: true },
  };
  const envWithAdmin = fixture({ users: [admin] });
  await assert.rejects(bootstrapFirstClinicManager(args(envWithAdmin)), /already have admin: true/);

  const blockedDocs = [
    { "ram_care_security_config/managerRegistryV1": { initialized: true, activeUids: ["clinic-owner-uid"] } },
    { "ram_care_users/clinic-owner-uid": { role: "doctor", active: true } },
    { "ram_care_admin_access/clinic-owner-uid": { active: false } },
    { "ram_care_manager_candidates/clinic-owner-uid": { status: "pending" } },
  ];
  for (const docs of blockedDocs) {
    const env = fixture({ docs });
    await assert.rejects(bootstrapFirstClinicManager(args(env)));
    assert.equal(env.authUsers.get("clinic-owner-uid").customClaims.admin, undefined);
  }
});

test("confirmed apply grants one manager, preserves other custom claims, and initializes the registry", async () => {
  const env = fixture();
  const result = await bootstrapFirstClinicManager(args(env, {
    apply: true,
    confirmedProjectId: PROJECT,
    confirmedOwnerEmail: OWNER_EMAIL,
  }));
  assert.equal(result.success, true);
  assert.equal(result.registryInitialized, true);
  assert.equal(result.activeManagerCount, 1);
  assert.deepEqual(env.documents.get("ram_care_security_config/managerRegistryV1").activeUids, ["clinic-owner-uid"]);
  assert.deepEqual(env.documents.get("ram_care_admin_access/clinic-owner-uid"), { active: true });
  assert.deepEqual(env.authUsers.get("clinic-owner-uid").customClaims, { locale: "ar", admin: true });
});

test("if the Auth claim write fails, the registry remains initialized but empty and its marker closes", async () => {
  const env = fixture({ failClaimWrite: true });
  await assert.rejects(
    bootstrapFirstClinicManager(args(env, {
      apply: true,
      confirmedProjectId: PROJECT,
      confirmedOwnerEmail: OWNER_EMAIL,
    })),
    /Auth admin claim was not confirmed/,
  );
  assert.deepEqual(env.documents.get("ram_care_security_config/managerRegistryV1"), {
    initialized: true,
    activeUids: [],
    updatedAt: env.documents.get("ram_care_security_config/managerRegistryV1").updatedAt,
  });
  assert.deepEqual(env.documents.get("ram_care_admin_access/clinic-owner-uid"), { active: false });
  assert.equal(env.authUsers.get("clinic-owner-uid").customClaims.admin, undefined);
});

test("failed first-owner claim cannot reopen legacy admin access if an old claim appears during recovery", async () => {
  const env = fixture({ failClaimWrite: true, addLegacyAdminOnClaimFailure: true });
  await assert.rejects(
    bootstrapFirstClinicManager(args(env, {
      apply: true,
      confirmedProjectId: PROJECT,
      confirmedOwnerEmail: OWNER_EMAIL,
    })),
    /Auth admin claim was not confirmed/,
  );
  const registry = env.documents.get("ram_care_security_config/managerRegistryV1");
  assert.equal(registry.initialized, true);
  assert.deepEqual(registry.activeUids, []);
  assert.equal(env.authUsers.get("late-legacy-admin").customClaims.admin, true);
  assert.deepEqual(env.documents.get("ram_care_admin_access/clinic-owner-uid"), { active: false });
});

test("refuses first-owner bootstrap when any Firestore collection already contains documents", async () => {
  const env = fixture({ docs: { "ram_care_bookings/booking-1": { status: "طلب أونلاين جديد" } } });
  await assert.rejects(
    bootstrapFirstClinicManager(args(env)),
    /Firestore already contains documents/,
  );
  assert.equal(env.authUsers.get("clinic-owner-uid").customClaims.admin, undefined);
  assert.equal(env.documents.has("ram_care_admin_access/clinic-owner-uid"), false);
});


test("refuses nested Firestore data under a missing parent document", async () => {
  const env = fixture({
    docs: {
      "ram_care_nested_archive/missing-parent/records/record-1": { payload: "orphaned subcollection" },
    },
  });
  await assert.rejects(
    bootstrapFirstClinicManager(args(env)),
    /documents or nested subcollections/,
  );
  assert.equal(env.authUsers.get("clinic-owner-uid").customClaims.admin, undefined);
  assert.equal(env.documents.has("ram_care_security_config/managerRegistryV1"), false);
});

test("fails closed when Firestore document references cannot be enumerated", async () => {
  const env = fixture({
    docs: { "ram_care_archive/missing-parent/records/record-1": { payload: true } },
    disableDocumentEnumeration: true,
  });
  await assert.rejects(
    bootstrapFirstClinicManager(args(env)),
    /could not enumerate document references/,
  );
  assert.equal(env.authUsers.get("clinic-owner-uid").customClaims.admin, undefined);
  assert.equal(env.documents.has("ram_care_security_config/managerRegistryV1"), false);
});

test("uncertain claim write with changed owner verification keeps a closed registry instead of deleting it", async () => {
  const env = fixture({ mutateClaimThenFail: true });
  await assert.rejects(
    bootstrapFirstClinicManager(args(env, {
      apply: true,
      confirmedProjectId: PROJECT,
      confirmedOwnerEmail: OWNER_EMAIL,
    })),
    /owner verification changed/,
  );
  const registry = env.documents.get("ram_care_security_config/managerRegistryV1");
  assert.equal(registry.initialized, true);
  assert.deepEqual(registry.activeUids, []);
  assert.deepEqual(env.documents.get("ram_care_admin_access/clinic-owner-uid"), { active: false });
  assert.equal(env.authUsers.get("clinic-owner-uid").customClaims.admin, true);
});

test("post-write verification closes access when registry membership no longer matches", async () => {
  const env = fixture({ mutateRegistryAfterClaim: true });
  await assert.rejects(
    bootstrapFirstClinicManager(args(env, {
      apply: true,
      confirmedProjectId: PROJECT,
      confirmedOwnerEmail: OWNER_EMAIL,
    })),
    /post-write registry verification failed/,
  );
  assert.deepEqual(env.documents.get("ram_care_security_config/managerRegistryV1").activeUids, []);
  assert.deepEqual(env.documents.get("ram_care_admin_access/clinic-owner-uid"), { active: false });
  assert.equal(env.authUsers.get("clinic-owner-uid").customClaims.admin, true);
});

test("writes are not attempted for a profile-bound owner account", async () => {
  const env = fixture({ docs: { "ram_care_users/clinic-owner-uid": { role: "patient", active: true, patientId: "p1" } } });
  await assert.rejects(
    bootstrapFirstClinicManager(args(env, {
      apply: true,
      confirmedProjectId: PROJECT,
      confirmedOwnerEmail: OWNER_EMAIL,
    })),
    /staff or patient profile/,
  );
  assert.equal(env.documents.has("ram_care_security_config/managerRegistryV1"), false);
  assert.equal(env.authUsers.get("clinic-owner-uid").customClaims.admin, undefined);
});
