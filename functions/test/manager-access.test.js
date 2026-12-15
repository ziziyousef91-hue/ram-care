import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createInitializeManagerRegistryHandler,
  createManagerCandidateHandler,
  createGrantManagerRoleHandler,
  createRevokeManagerRoleHandler,
  requireCurrentAdmin,
} from "../manager-access.js";

const functionsRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("Cloud Functions inject the runtime Firebase project into all manager-access guards", () => {
  const source = readFileSync(resolve(functionsRoot, "index.js"), "utf8");

  assert.match(source, /const adminApp = initializeApp\(\);/);
  assert.match(source, /const db = getFirestore\(adminApp\);/);
  assert.match(
    source,
    /const runtimeProjectId = process\.env\.GCLOUD_PROJECT[\s\S]*\|\| adminApp\.options\.projectId/,
  );

  assert.match(source, /const APPROVED_CLINIC_FIREBASE_PROJECT_ID = "ram-clinics-f55dd"/);
  assert.match(source, /const configuredApproval = process\.env\.RAM_CLINICS_APPROVED_PROJECT_ID \|\| ""/);
  assert.match(source, /const approvedProjectId = !configuredApproval \|\| configuredApproval === APPROVED_CLINIC_FIREBASE_PROJECT_ID/);
  assert.match(source, /\? APPROVED_CLINIC_FIREBASE_PROJECT_ID\s*:\s*""/);

  for (const handlerName of [
    "createInitializeManagerRegistryHandler",
    "createManagerCandidateHandler",
    "createGrantManagerRoleHandler",
    "createRevokeManagerRoleHandler",
  ]) {
    assert.ok(
      source.includes(`${handlerName}({ db, auth: getAuth(), HttpsError, projectId: runtimeProjectId, approvedProjectId })`),
      `${handlerName} must receive the resolved runtime project ID`,
    );
  }
});

class FakeHttpsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function environment({
  users = null,
  profiles = {},
  markers = {},
  managerCandidates = {
    candidate: { email: "candidate@example.test", createdBy: "manager-a", status: "pending" },
  },
  failClaimWrite = false,
  failLink = false,
  registryInitialized = true,
} = {}) {
  const authUsers = new Map();
  if (users) {
    for (const item of users) authUsers.set(item.uid, structuredClone(item));
  } else {
    authUsers.set("manager-a", {
      uid: "manager-a", email: "manager-a@example.test", emailVerified: true,
      disabled: false, customClaims: { admin: true },
    });
    authUsers.set("manager-b", {
      uid: "manager-b", email: "manager-b@example.test", emailVerified: true,
      disabled: false, customClaims: { admin: true },
    });
    authUsers.set("candidate", {
      uid: "candidate", email: "candidate@example.test", emailVerified: true,
      disabled: false, customClaims: {},
    });
  }
  const docs = new Map();
  for (const [uid, profile] of Object.entries(profiles)) docs.set("ram_care_users/" + uid, structuredClone(profile));
  for (const [uid, marker] of Object.entries(markers)) docs.set("ram_care_admin_access/" + uid, structuredClone(marker));
  if (registryInitialized) {
    const activeUids = [...authUsers.values()]
      .filter(user => user.disabled !== true && user.customClaims?.admin === true)
      .map(user => user.uid);
    docs.set("ram_care_security_config/managerRegistryV1", {
      initialized: true,
      activeUids,
    });
    // Registry members must also have server-owned active markers. Respect
    // explicitly supplied markers so revoked-marker tests remain meaningful.
    for (const uid of activeUids) {
      const markerPath = "ram_care_admin_access/" + uid;
      if (!docs.has(markerPath)) docs.set(markerPath, { active: true });
    }
  }
  for (const [uid, candidate] of Object.entries(managerCandidates)) {
    docs.set("ram_care_manager_candidates/" + uid, structuredClone(candidate));
  }
  let nextUid = 0;
  let failClaimWriteNow = failClaimWrite;
  let transactionQueue = Promise.resolve();
  const db = {
    doc(path) {
      return {
        path,
        async get() {
          const value = docs.get(path);
          return { exists: value !== undefined, data: () => value === undefined ? undefined : structuredClone(value) };
        },
        async set(value) { docs.set(path, structuredClone(value)); },
        async create(value) {
          if (docs.has(path)) throw Object.assign(new Error("already exists"), { code: 6 });
          docs.set(path, structuredClone(value));
        },
      };
    },
    collection(name) {
      return {
        doc(uid) {
          const path = name + "/" + uid;
          return {
            path,
            async get() {
              const value = docs.get(path);
              return { exists: value !== undefined, data: () => value === undefined ? undefined : structuredClone(value) };
            },
            async set(value) { docs.set(path, structuredClone(value)); },
          };
        },
      };
    },
    async runTransaction(callback) {
      // Commit each fake transaction atomically in queue order, like Firestore retries.
      const execute = async () => {
        const writes = new Map();
        const tx = {
          async get(ref) {
            const value = docs.get(ref.path);
            return { exists: value !== undefined, data: () => value === undefined ? undefined : structuredClone(value) };
          },
          set(ref, value) { writes.set(ref.path, structuredClone(value)); },
        };
        const result = await callback(tx);
        for (const [path, value] of writes) docs.set(path, value);
        return result;
      };
      const run = transactionQueue.then(execute);
      transactionQueue = run.catch(() => {});
      return run;
    },
    inspect(path) {
      const value = docs.get(path);
      return value === undefined ? undefined : structuredClone(value);
    },
  };
  const auth = {
    async getUser(uid) {
      const value = authUsers.get(uid);
      if (!value) throw Object.assign(new Error("not found"), { code: "auth/user-not-found" });
      return structuredClone(value);
    },
    async getUserByEmail(email) {
      const value = [...authUsers.values()].find(user => user.email?.toLowerCase() === email.toLowerCase());
      if (!value) throw Object.assign(new Error("not found"), { code: "auth/user-not-found" });
      return structuredClone(value);
    },
    async createUser(input) {
      if ([...authUsers.values()].some(user => user.email?.toLowerCase() === input.email.toLowerCase())) {
        throw Object.assign(new Error("exists"), { code: "auth/email-already-exists" });
      }
      const user = {
        uid: "candidate-created-" + (++nextUid), email: input.email,
        emailVerified: input.emailVerified === true, disabled: input.disabled === true,
        customClaims: {},
      };
      authUsers.set(user.uid, structuredClone(user));
      return structuredClone(user);
    },
    async generateEmailVerificationLink(email) {
      if (failLink) throw new Error("link failure");
      return "https://example.test/verify?email=" + encodeURIComponent(email);
    },
    async generatePasswordResetLink(email) {
      if (failLink) throw new Error("link failure");
      return "https://example.test/reset?email=" + encodeURIComponent(email);
    },
    async deleteUser(uid) { authUsers.delete(uid); },
    async setCustomUserClaims(uid, claims) {
      if (failClaimWriteNow) throw new Error("claim write failed");
      const user = authUsers.get(uid);
      if (!user) throw new Error("not found");
      authUsers.set(uid, { ...user, customClaims: structuredClone(claims) });
    },
    async revokeRefreshTokens() {},
    async listUsers(limit, pageToken) {
      if (pageToken) return { users: [] };
      return { users: [...authUsers.values()].map(user => structuredClone(user)), pageToken: undefined };
    },
  };
  const adminRequest = { auth: { uid: "manager-a", token: { admin: true } } };
  return { auth, db, docs, adminRequest, authUsers, setClaimWriteFailure(value) { failClaimWriteNow = value; } };
}
function handler(env, factory, options = {}) {
  return factory({
    db: env.db,
    auth: env.auth,
    HttpsError: FakeHttpsError,
    projectId: "ram-care-manager-access-unit-test",
    approvedProjectId: "ram-care-manager-access-unit-test",
    ...options,
  });
}

test("general admin guard fails closed when manager registry is absent", async () => {
  const env = environment({ registryInitialized: false });
  await assert.rejects(
    requireCurrentAdmin(env.adminRequest, {
      db: env.db,
      auth: env.auth,
      HttpsError: FakeHttpsError,
    }),
    error => error.code === "failed-precondition",
  );
  assert.equal(env.db.inspect("ram_care_security_config/managerRegistryV1"), undefined);
});

test("general admin guard rejects an unverified manager account", async () => {
  const env = environment({
    users: [
      { uid: "manager-a", email: "manager-a@example.test", emailVerified: false, disabled: false, customClaims: { admin: true } },
      { uid: "manager-b", email: "manager-b@example.test", emailVerified: true, disabled: false, customClaims: { admin: true } },
      { uid: "candidate", email: "candidate@example.test", emailVerified: true, disabled: false, customClaims: {} },
    ],
  });
  await assert.rejects(
    requireCurrentAdmin(env.adminRequest, {
      db: env.db,
      auth: env.auth,
      HttpsError: FakeHttpsError,
    }),
    error => error.code === "permission-denied",
  );
});

test("every deployed callable is wrapped in the shared approved-project guard", () => {
  const source = readFileSync(resolve(functionsRoot, "index.js"), "utf8");
  assert.match(source, /function approvedCallable\(handler\)/);
  assert.match(source, /assertApprovedFirebaseProject\(HttpsError, runtimeProjectId, approvedProjectId\)/);

  const callableBlocks = [...source.matchAll(/export const [A-Za-z0-9_]+ = onCall\([\s\S]*?\n\);/g)]
    .map(match => match[0]);
  assert.equal(callableBlocks.length, 11, "all 11 callable functions must be accounted for");
  for (const block of callableBlocks) {
    assert.match(block, /approvedCallable\(/, "each callable must fail closed on an unapproved project");
  }
});

test("all manager-access mutations fail closed in the test-only Firebase project", async () => {
  const env = environment();
  const registryBefore = env.db.inspect("ram_care_security_config/managerRegistryV1");
  const candidateBefore = env.db.inspect("ram_care_manager_candidates/candidate");
  const markerBefore = env.db.inspect("ram_care_admin_access/manager-b");

  const disabledRuntime = { projectId: "ram-care-security-test" };
  const blockedCalls = [
    [
      handler(env, createInitializeManagerRegistryHandler, disabledRuntime),
      { ...env.adminRequest, data: { managerUids: ["manager-a", "manager-b"] } },
    ],
    [
      handler(env, createManagerCandidateHandler, disabledRuntime),
      { ...env.adminRequest, data: { email: "candidate@example.test" } },
    ],
    [
      handler(env, createGrantManagerRoleHandler, disabledRuntime),
      { ...env.adminRequest, data: { uid: "candidate" } },
    ],
    [
      handler(env, createRevokeManagerRoleHandler, disabledRuntime),
      { ...env.adminRequest, data: { uid: "manager-b" } },
    ],
  ];

  for (const [call, request] of blockedCalls) {
    await assert.rejects(call(request), error => error.code === "failed-precondition");
  }

  assert.deepEqual(env.db.inspect("ram_care_security_config/managerRegistryV1"), registryBefore);
  assert.deepEqual(env.db.inspect("ram_care_manager_candidates/candidate"), candidateBefore);
  assert.deepEqual(env.db.inspect("ram_care_admin_access/manager-b"), markerBefore);
  assert.equal(env.db.inspect("ram_care_admin_access/new-owner"), undefined);
  assert.notEqual(env.authUsers.get("candidate").customClaims.admin, true);
  assert.equal(env.authUsers.get("manager-b").customClaims.admin, true);
});

test("all manager-access mutations fail closed on a non-test project that has not been explicitly approved", async () => {
  const projectEnvKeys = ["GCLOUD_PROJECT", "GCP_PROJECT", "GOOGLE_CLOUD_PROJECT", "RAM_CLINICS_APPROVED_PROJECT_ID"];
  const originalEnv = new Map(projectEnvKeys.map(key => [key, process.env[key]]));
  for (const key of projectEnvKeys) delete process.env[key];

  const env = environment();
  const registryBefore = env.db.inspect("ram_care_security_config/managerRegistryV1");
  const candidateBefore = env.db.inspect("ram_care_manager_candidates/candidate");
  const markerBefore = env.db.inspect("ram_care_admin_access/manager-b");
  const unapprovedProject = { projectId: "ram-care-clinic-7496f", approvedProjectId: "" };
  const calls = [
    [
      handler(env, createInitializeManagerRegistryHandler, unapprovedProject),
      { ...env.adminRequest, data: { managerUids: ["manager-a", "manager-b"] } },
    ],
    [
      handler(env, createManagerCandidateHandler, unapprovedProject),
      { ...env.adminRequest, data: { email: "candidate@example.test" } },
    ],
    [
      handler(env, createGrantManagerRoleHandler, unapprovedProject),
      { ...env.adminRequest, data: { uid: "candidate" } },
    ],
    [
      handler(env, createRevokeManagerRoleHandler, unapprovedProject),
      { ...env.adminRequest, data: { uid: "manager-b" } },
    ],
  ];

  try {
    for (const [call, request] of calls) {
      await assert.rejects(call(request), error => error.code === "failed-precondition");
    }
  } finally {
    for (const key of projectEnvKeys) {
      const original = originalEnv.get(key);
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    }
  }

  assert.deepEqual(env.db.inspect("ram_care_security_config/managerRegistryV1"), registryBefore);
  assert.deepEqual(env.db.inspect("ram_care_manager_candidates/candidate"), candidateBefore);
  assert.deepEqual(env.db.inspect("ram_care_admin_access/manager-b"), markerBefore);
  assert.equal(env.authUsers.get("candidate").customClaims.admin, undefined);
  assert.equal(env.authUsers.get("manager-b").customClaims.admin, true);
});

test("manager mutations reject a non-test runtime project that differs from the explicitly approved project", async () => {
  const env = environment();
  const wrongProject = {
    projectId: "ram-care-clinic-7496f",
    approvedProjectId: "clinic-owner-production-project",
  };

  await assert.rejects(
    handler(env, createGrantManagerRoleHandler, wrongProject)({
      ...env.adminRequest, data: { uid: "candidate" },
    }),
    error => error.code === "failed-precondition",
  );

  assert.equal(env.authUsers.get("candidate").customClaims.admin, undefined);
  assert.equal(env.db.inspect("ram_care_admin_access/candidate"), undefined);
  assert.equal(
    env.db.inspect("ram_care_security_config/managerRegistryV1").activeUids.includes("candidate"),
    false,
  );
});

test("all manager-access mutations fail closed when the runtime Firebase project is unknown", async () => {
  const projectEnvKeys = ["GCLOUD_PROJECT", "GCP_PROJECT", "GOOGLE_CLOUD_PROJECT"];
  const originalEnv = new Map(projectEnvKeys.map(key => [key, process.env[key]]));
  for (const key of projectEnvKeys) delete process.env[key];

  const env = environment();
  const registryBefore = env.db.inspect("ram_care_security_config/managerRegistryV1");
  const candidateBefore = env.db.inspect("ram_care_manager_candidates/candidate");
  const markerBefore = env.db.inspect("ram_care_admin_access/manager-b");
  const calls = [
    [
      handler(env, createInitializeManagerRegistryHandler, { projectId: "" }),
      { ...env.adminRequest, data: { managerUids: ["manager-a", "manager-b"] } },
    ],
    [
      handler(env, createManagerCandidateHandler, { projectId: "" }),
      { ...env.adminRequest, data: { email: "candidate@example.test" } },
    ],
    [
      handler(env, createGrantManagerRoleHandler, { projectId: "" }),
      { ...env.adminRequest, data: { uid: "candidate" } },
    ],
    [
      handler(env, createRevokeManagerRoleHandler, { projectId: "" }),
      { ...env.adminRequest, data: { uid: "manager-b" } },
    ],
  ];

  try {
    for (const [call, request] of calls) {
      await assert.rejects(call(request), error => error.code === "failed-precondition");
    }
  } finally {
    for (const key of projectEnvKeys) {
      const original = originalEnv.get(key);
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    }
  }

  assert.deepEqual(env.db.inspect("ram_care_security_config/managerRegistryV1"), registryBefore);
  assert.deepEqual(env.db.inspect("ram_care_manager_candidates/candidate"), candidateBefore);
  assert.deepEqual(env.db.inspect("ram_care_admin_access/manager-b"), markerBefore);
  assert.notEqual(env.authUsers.get("candidate").customClaims.admin, true);
  assert.equal(env.authUsers.get("manager-b").customClaims.admin, true);
});

test("manager nomination requires buyer-owned verified account and never returns setup links", async () => {
  const env = environment({ managerCandidates: {} });
  const create = handler(env, createManagerCandidateHandler);
  await assert.rejects(
    create({ data: { email: "candidate@example.test" } }),
    error => error.code === "permission-denied",
  );

  const result = await create({ ...env.adminRequest, data: { email: "  Candidate@Example.test " } });
  assert.equal(result.uid, "candidate");
  assert.equal(result.email, "candidate@example.test");
  assert.equal(result.activated, false);
  assert.equal(result.awaitingManagerApproval, true);
  assert.equal("emailVerificationLink" in result, false);
  assert.equal("passwordResetLink" in result, false);
  assert.equal(env.authUsers.get("candidate").emailVerified, true);
  assert.equal(env.authUsers.get("candidate").customClaims.admin, undefined);
  assert.deepEqual(env.db.inspect("ram_care_manager_candidates/candidate"), {
    email: "candidate@example.test",
    createdBy: "manager-a",
    status: "pending",
  });
});


test("concurrent nominations cannot overwrite the first manager candidate record", async () => {
  const env = environment({ managerCandidates: {} });
  const create = handler(env, createManagerCandidateHandler);
  const attempts = await Promise.allSettled([
    create({ ...env.adminRequest, data: { email: "candidate@example.test" } }),
    create({ ...env.adminRequest, data: { email: "candidate@example.test" } }),
  ]);
  assert.equal(attempts.filter(item => item.status === "fulfilled").length, 1);
  assert.equal(attempts.filter(item => item.status === "rejected" && item.reason.code === "already-exists").length, 1);
  assert.deepEqual(env.db.inspect("ram_care_manager_candidates/candidate"), {
    email: "candidate@example.test",
    createdBy: "manager-a",
    status: "pending",
  });
});

test("manager nomination refuses unknown or unverified accounts without creating credentials", async () => {
  const env = environment({ managerCandidates: {} });
  const create = handler(env, createManagerCandidateHandler);
  await assert.rejects(
    create({ ...env.adminRequest, data: { email: "new@example.test" } }),
    error => error.code === "failed-precondition",
  );
  assert.equal([...env.authUsers.values()].some(user => user.email === "new@example.test"), false);

  env.authUsers.set("buyer-unverified", {
    uid: "buyer-unverified", email: "buyer@example.test", emailVerified: false,
    disabled: false, customClaims: {},
  });
  await assert.rejects(
    create({ ...env.adminRequest, data: { email: "buyer@example.test" } }),
    error => error.code === "failed-precondition",
  );
  assert.equal(env.db.inspect("ram_care_manager_candidates/buyer-unverified"), undefined);
});

test("manager nomination refuses an account with an existing staff or patient profile", async () => {
  const env = environment({
    profiles: { candidate: { role: "reception", active: true } },
    managerCandidates: {},
  });
  const nominate = handler(env, createManagerCandidateHandler);

  await assert.rejects(
    nominate({ ...env.adminRequest, data: { email: "candidate@example.test" } }),
    error => error.code === "failed-precondition",
  );
  assert.equal(env.db.inspect("ram_care_manager_candidates/candidate"), undefined);
});

test("manager nomination refuses an account that already has manager claims", async () => {
  const env = environment({ managerCandidates: {} });
  env.authUsers.set("existing-manager", {
    uid: "existing-manager", email: "existing-manager@example.test", emailVerified: true,
    disabled: false, customClaims: { admin: true },
  });
  const nominate = handler(env, createManagerCandidateHandler);

  await assert.rejects(
    nominate({ ...env.adminRequest, data: { email: "existing-manager@example.test" } }),
    error => error.code === "failed-precondition",
  );
  assert.equal(env.db.inspect("ram_care_manager_candidates/existing-manager"), undefined);
});

test("manager grant requires a different verified account without a conflicting profile", async () => {
  const env = environment();
  const grant = handler(env, createGrantManagerRoleHandler);
  await assert.rejects(
    grant({ ...env.adminRequest, data: { uid: "manager-a" } }),
    error => error.code === "invalid-argument",
  );
  await assert.rejects(
    grant({ ...env.adminRequest, data: { uid: "missing" } }),
    error => error.code === "not-found",
  );
  env.authUsers.set("candidate", { ...env.authUsers.get("candidate"), emailVerified: false });
  await assert.rejects(
    grant({ ...env.adminRequest, data: { uid: "candidate" } }),
    error => error.code === "failed-precondition",
  );
  env.authUsers.set("candidate", { ...env.authUsers.get("candidate"), emailVerified: true });
  env.docs.set("ram_care_users/candidate", { role: "reception", active: true });
  await assert.rejects(
    grant({ ...env.adminRequest, data: { uid: "candidate" } }),
    error => error.code === "failed-precondition",
  );
});

test("grant refuses a verified account without a server-created manager candidate approval", async () => {
  const env = environment({ managerCandidates: {} });
  await assert.rejects(
    handler(env, createGrantManagerRoleHandler)({ ...env.adminRequest, data: { uid: "candidate" } }),
    error => error.code === "failed-precondition",
  );
  assert.notEqual(env.authUsers.get("candidate").customClaims.admin, true);
  assert.equal(env.db.inspect("ram_care_admin_access/candidate"), undefined);
});

test("grant refuses nominations created by a manager who is no longer active", async () => {
  const env = environment({
    managerCandidates: {
      candidate: {
        email: "candidate@example.test",
        createdBy: "former-manager",
        status: "pending",
      },
    },
  });

  await assert.rejects(
    handler(env, createGrantManagerRoleHandler)({ ...env.adminRequest, data: { uid: "candidate" } }),
    error => error.code === "failed-precondition",
  );

  assert.notEqual(env.authUsers.get("candidate").customClaims.admin, true);
  assert.equal(env.db.inspect("ram_care_admin_access/candidate"), undefined);
  assert.equal(
    env.db.inspect("ram_care_security_config/managerRegistryV1").activeUids.includes("candidate"),
    false,
  );
  assert.deepEqual(env.db.inspect("ram_care_manager_candidates/candidate"), {
    email: "candidate@example.test",
    createdBy: "former-manager",
    status: "pending",
  });
});

test("grant writes active server marker and then grants custom manager claim", async () => {
  const env = environment();
  const result = await handler(env, createGrantManagerRoleHandler)({
    ...env.adminRequest, data: { uid: "candidate" },
  });
  assert.deepEqual(result, {
    success: true, uid: "candidate", email: "candidate@example.test", role: "admin",
  });
  assert.deepEqual(env.db.inspect("ram_care_admin_access/candidate"), { active: true });
  assert.equal(env.authUsers.get("candidate").customClaims.admin, true);
  assert.deepEqual(env.db.inspect("ram_care_manager_candidates/candidate"), {
    email: "candidate@example.test", createdBy: "manager-a", status: "granted",
  });
});

test("manager grant accepts and preserves additional candidate audit metadata", async () => {
  const env = environment();
  env.docs.set("ram_care_manager_candidates/candidate", {
    email: "candidate@example.test",
    createdBy: "manager-a",
    status: "pending",
    createdAt: "2026-12-13T00:00:00.000Z",
  });

  const result = await handler(env, createGrantManagerRoleHandler)({
    ...env.adminRequest, data: { uid: "candidate" },
  });

  assert.equal(result.success, true);
  assert.deepEqual(env.db.inspect("ram_care_manager_candidates/candidate"), {
    email: "candidate@example.test",
    createdBy: "manager-a",
    status: "granted",
    createdAt: "2026-12-13T00:00:00.000Z",
  });
});

test("concurrent grants for the same candidate never duplicate the registry UID", async () => {
  const env = environment();
  const grant = handler(env, createGrantManagerRoleHandler);
  const results = await Promise.all([
    grant({ ...env.adminRequest, data: { uid: "candidate" } }),
    grant({ ...env.adminRequest, data: { uid: "candidate" } }),
  ]);
  assert.equal(results.length, 2);
  const activeUids = env.db.inspect("ram_care_security_config/managerRegistryV1").activeUids;
  assert.equal(activeUids.filter(uid => uid === "candidate").length, 1);
  assert.equal(env.authUsers.get("candidate").customClaims.admin, true);
  assert.deepEqual(env.db.inspect("ram_care_admin_access/candidate"), { active: true });
  assert.deepEqual(env.db.inspect("ram_care_manager_candidates/candidate"), {
    email: "candidate@example.test", createdBy: "manager-a", status: "granted",
  });
});

test("grant fails closed if the auth claim write fails", async () => {
  const env = environment({ failClaimWrite: true });
  await assert.rejects(
    handler(env, createGrantManagerRoleHandler)({ ...env.adminRequest, data: { uid: "candidate" } }),
    error => error.code === "internal",
  );
  assert.deepEqual(env.db.inspect("ram_care_admin_access/candidate"), { active: false });
  assert.notEqual(env.authUsers.get("candidate").customClaims.admin, true);
});

test("clinic buyer takes over manager access and revokes the temporary seller account", async () => {
  const env = environment({
    users: [
      {
        uid: "temporary-seller",
        email: "developer@example.test",
        emailVerified: false,
        disabled: false,
        customClaims: { admin: true },
      },
      {
        uid: "clinic-owner",
        email: "owner@clinic.example",
        emailVerified: true,
        disabled: false,
        customClaims: {},
      },
    ],
    managerCandidates: {
      "clinic-owner": {
        email: "owner@clinic.example",
        createdBy: "temporary-seller",
        status: "pending",
      },
    },
  });
  const sellerRequest = { auth: { uid: "temporary-seller", token: { admin: true } } };

  await handler(env, createGrantManagerRoleHandler)({
    ...sellerRequest,
    data: { uid: "clinic-owner" },
  });

  // The clinic owner signs in with the newly granted manager claim, then removes the seller.
  const clinicOwnerRequest = { auth: { uid: "clinic-owner", token: { admin: true } } };
  const result = await handler(env, createRevokeManagerRoleHandler)({
    ...clinicOwnerRequest,
    data: { uid: "temporary-seller" },
  });

  assert.deepEqual(result, {
    success: true,
    uid: "temporary-seller",
    email: "developer@example.test",
    role: "unassigned",
  });
  assert.deepEqual(
    env.db.inspect("ram_care_security_config/managerRegistryV1").activeUids,
    ["clinic-owner"],
  );
  assert.deepEqual(env.db.inspect("ram_care_admin_access/temporary-seller"), { active: false });
  assert.equal(env.authUsers.get("temporary-seller").customClaims.admin, undefined);
  assert.equal(env.authUsers.get("clinic-owner").customClaims.admin, true);
});

test("revocation retry clears a stale admin claim after Firestore access was already closed", async () => {
  const env = environment();
  const registryPath = "ram_care_security_config/managerRegistryV1";
  const registry = env.db.inspect(registryPath);
  env.docs.set(registryPath, { ...registry, activeUids: ["manager-a"] });
  env.docs.set("ram_care_admin_access/manager-b", { active: false });
  env.setClaimWriteFailure(true);
  const revoke = handler(env, createRevokeManagerRoleHandler);
  await assert.rejects(
    revoke({ ...env.adminRequest, data: { uid: "manager-b" } }),
    error => error.code === "internal",
  );
  assert.equal(env.authUsers.get("manager-b").customClaims.admin, true);

  env.setClaimWriteFailure(false);
  const retry = await revoke({ ...env.adminRequest, data: { uid: "manager-b" } });
  assert.equal(retry.success, true);
  assert.equal(retry.alreadyRevoked, true);
  assert.equal(env.authUsers.get("manager-b").customClaims.admin, undefined);
});

test("revocation closes the marker and removes the claim only if another active manager remains", async () => {
  const env = environment();
  const result = await handler(env, createRevokeManagerRoleHandler)({
    ...env.adminRequest, data: { uid: "manager-b" },
  });
  assert.deepEqual(result, {
    success: true, uid: "manager-b", email: "manager-b@example.test", role: "unassigned",
  });
  assert.deepEqual(env.db.inspect("ram_care_admin_access/manager-b"), { active: false });
  assert.equal(env.authUsers.get("manager-b").customClaims.admin, undefined);
});

test("revocation refuses self-revocation and refuses repeating an already-closed revocation", async () => {
  const env = environment();
  const revoke = handler(env, createRevokeManagerRoleHandler);
  await assert.rejects(
    revoke({ ...env.adminRequest, data: { uid: "manager-a" } }),
    error => error.code === "failed-precondition",
  );

  const onlyOne = environment({
    users: [{
      uid: "manager-a", email: "manager-a@example.test", emailVerified: true,
      disabled: false, customClaims: { admin: true },
    }, {
      uid: "manager-b", email: "manager-b@example.test", emailVerified: true,
      disabled: false, customClaims: { admin: true },
    }],
    markers: { "manager-b": { active: false } },
  });
  await assert.rejects(
    handler(onlyOne, createRevokeManagerRoleHandler)({
      ...onlyOne.adminRequest, data: { uid: "manager-b" },
    }),
    error => error.code === "failed-precondition",
  );
  assert.equal(onlyOne.authUsers.get("manager-b").customClaims.admin, true);
});

test("revoked manager marker blocks a stale admin token before claim refresh", async () => {
  const env = environment({ markers: { "manager-a": { active: false } } });
  await assert.rejects(
    handler(env, createManagerCandidateHandler)({
      ...env.adminRequest, data: { email: "fresh@example.test" },
    }),
    error => error.code === "permission-denied",
  );
});

test("simultaneous cross-revocations cannot remove every active manager", async () => {
  const env = environment();
  const revoke = handler(env, createRevokeManagerRoleHandler);
  const managerBRequest = { auth: { uid: "manager-b", token: { admin: true } } };
  const outcomes = await Promise.allSettled([
    revoke({ ...env.adminRequest, data: { uid: "manager-b" } }),
    revoke({ ...managerBRequest, data: { uid: "manager-a" } }),
  ]);
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter(result => result.status === "rejected").length, 1);
  const registry = env.db.inspect("ram_care_security_config/managerRegistryV1");
  assert.equal(registry.activeUids.length, 1);
  assert.ok(["manager-a", "manager-b"].includes(registry.activeUids[0]));
});

test("one-time registry initialization accepts only existing enabled managers", async () => {
  const env = environment({ registryInitialized: false });
  const initialize = handler(env, createInitializeManagerRegistryHandler);
  const result = await initialize({
    ...env.adminRequest,
    data: { managerUids: ["manager-a", "manager-b"] },
  });
  assert.deepEqual(result, { success: true, initialized: true, managerCount: 2 });
  const registry = env.db.inspect("ram_care_security_config/managerRegistryV1");
  assert.deepEqual(registry.activeUids, ["manager-a", "manager-b"]);
  assert.equal(registry.initialized, true);
  assert.equal(typeof registry.updatedAt, "string");
  assert.deepEqual(env.db.inspect("ram_care_admin_access/manager-a"), { active: true });
  assert.deepEqual(env.db.inspect("ram_care_admin_access/manager-b"), { active: true });
});

test("registry initialization rejects an unverified manager email", async () => {
  const env = environment({
    registryInitialized: false,
    users: [
      { uid: "manager-a", email: "manager-a@example.test", emailVerified: false, disabled: false, customClaims: { admin: true } },
      { uid: "manager-b", email: "manager-b@example.test", emailVerified: true, disabled: false, customClaims: { admin: true } },
    ],
  });
  const initialize = handler(env, createInitializeManagerRegistryHandler);
  await assert.rejects(
    initialize({ ...env.adminRequest, data: { managerUids: ["manager-a", "manager-b"] } }),
    error => error.code === "failed-precondition",
  );
  assert.equal(env.db.inspect("ram_care_security_config/managerRegistryV1"), undefined);
});

test("registry initialization cannot add an unprivileged account or run twice", async () => {
  const env = environment({ registryInitialized: false });
  const initialize = handler(env, createInitializeManagerRegistryHandler);
  await assert.rejects(
    initialize({ ...env.adminRequest, data: { managerUids: ["manager-a", "candidate"] } }),
    error => error.code === "failed-precondition",
  );
  assert.notEqual(env.authUsers.get("candidate").customClaims.admin, true);
  await initialize({ ...env.adminRequest, data: { managerUids: ["manager-a", "manager-b"] } });
  await assert.rejects(
    initialize({ ...env.adminRequest, data: { managerUids: ["manager-a", "manager-b"] } }),
    error => error.code === "already-exists",
  );
});

test("registry initialization refuses to reactivate a manager with a closed marker", async () => {
  const env = environment({
    registryInitialized: false,
    markers: { "manager-b": { active: false } },
  });
  await assert.rejects(
    handler(env, createInitializeManagerRegistryHandler)({
      ...env.adminRequest, data: { managerUids: ["manager-a", "manager-b"] },
    }),
    error => error.code === "failed-precondition",
  );
  assert.equal(env.db.inspect("ram_care_security_config/managerRegistryV1"), undefined);
});

test("manager grant fails closed before any side effects until the trusted registry is initialized", async () => {
  const env = environment({ registryInitialized: false });
  const grant = handler(env, createGrantManagerRoleHandler);

  await assert.rejects(
    grant({ ...env.adminRequest, data: { uid: "candidate" } }),
    error => error.code === "failed-precondition",
  );

  assert.equal(env.db.inspect("ram_care_security_config/managerRegistryV1"), undefined);
  assert.equal(env.db.inspect("ram_care_admin_access/candidate"), undefined);
  assert.equal(env.authUsers.get("candidate").customClaims.admin, undefined);
  assert.deepEqual(env.db.inspect("ram_care_manager_candidates/candidate"), {
    email: "candidate@example.test",
    createdBy: "manager-a",
    status: "pending",
  });
});

test("manager nomination fails closed before any writes until the trusted registry is initialized", async () => {
  const env = environment({ registryInitialized: false, managerCandidates: {} });
  const nominate = handler(env, createManagerCandidateHandler);

  await assert.rejects(
    nominate({ ...env.adminRequest, data: { email: "candidate@example.test" } }),
    error => error.code === "failed-precondition",
  );

  assert.equal(env.db.inspect("ram_care_security_config/managerRegistryV1"), undefined);
  assert.equal(env.db.inspect("ram_care_manager_candidates/candidate"), undefined);
  assert.equal(env.db.inspect("ram_care_admin_access/manager-a")?.active, undefined);
  assert.equal(env.authUsers.get("candidate").customClaims.admin, undefined);
});
