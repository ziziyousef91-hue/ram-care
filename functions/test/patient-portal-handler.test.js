import test from "node:test";
import assert from "node:assert/strict";
import { createPatientPortalLinkHandler } from "../patient-portal-handler.js";

class TestHttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fakeEnvironment({
  users = [{ uid: "verified-patient-uid", email: "patient@example.com", emailVerified: true }],
  contacts = { "pat_12345": { name: "Synthetic Patient", phone: "01000000000" } },
  profiles = {},
  markers = {},
  failProfileWrite = false,
} = {}) {
  const documents = new Map([
    ["ram_care_security_config/managerRegistryV1", { initialized: true, activeUids: ["synthetic-admin"] }],
    ["ram_care_admin_access/synthetic-admin", { active: true }],
  ]);
  for (const [patientId, value] of Object.entries(contacts)) {
    documents.set("ram_care_patient_contacts/" + patientId, structuredClone(value));
  }
  for (const [uid, value] of Object.entries(profiles)) {
    documents.set("ram_care_users/" + uid, structuredClone(value));
  }
  for (const [uid, value] of Object.entries(markers)) {
    documents.set("ram_care_admin_access/" + uid, structuredClone(value));
  }
  const db = {
    doc(path) {
      return {
        async get() {
          const value = documents.get(path);
          return { exists: value !== undefined, data: () => value ? structuredClone(value) : undefined };
        },
        async set(value) {
          if (failProfileWrite) throw new Error("synthetic write failure");
          documents.set(path, structuredClone(value));
        },
      };
    },
  };
  const auth = {
    async getUser(uid) {
      if (uid === "synthetic-admin") {
        return { uid, email: "admin@example.com", emailVerified: true, disabled: false, customClaims: { admin: true } };
      }
      const found = users.find(entry => entry.uid === uid);
      if (!found) throw Object.assign(new Error("user not found"), { code: "auth/user-not-found" });
      return structuredClone(found);
    },
    async getUserByEmail(email) {
      const user = users.find((entry) => entry.email.toLowerCase() === email.toLowerCase());
      if (!user) {
        const error = new Error("user not found");
        error.code = "auth/user-not-found";
        throw error;
      }
      return user;
    },
  };
  return { db, auth, documents };
}

const ADMIN = { auth: { uid: "synthetic-admin", token: { admin: true } } };
const INPUT = { data: { email: " PATIENT@example.com ", patientId: "pat_12345" } };

function handler(env) {
  return createPatientPortalLinkHandler({ db: env.db, auth: env.auth, HttpsError: TestHttpsError });
}

test("rejects callers without the trusted admin claim before lookup", async () => {
  const env = fakeEnvironment();
  const link = handler(env);
  for (const request of [{ data: INPUT.data }, { auth: { uid: "staff", token: { admin: false } }, data: INPUT.data }]) {
    await assert.rejects(link(request), (error) => error.code === "permission-denied");
  }
  assert.equal(env.documents.has("ram_care_users/verified-patient-uid"), false);
});

test("a revoked manager marker blocks privileged patient linking with a stale token", async () => {
  const env = fakeEnvironment({ markers: { "synthetic-admin": { active: false } } });
  await assert.rejects(handler(env)({ ...ADMIN, ...INPUT }), error => error.code === "permission-denied");
  assert.equal(env.documents.has("ram_care_users/verified-patient-uid"), false);
});

test("links only an existing, verified patient account to an existing record", async () => {
  const env = fakeEnvironment();
  const result = await handler(env)({ ...ADMIN, ...INPUT });
  assert.deepEqual(result, { linked: true, alreadyLinked: false, patientId: "pat_12345" });
  assert.deepEqual(env.documents.get("ram_care_users/verified-patient-uid"), {
    role: "patient",
    active: true,
    patientId: "pat_12345",
  });
});

test("refuses to link a different account that already has the trusted admin claim", async () => {
  const adminUser = fakeEnvironment({
    users: [{
      uid: "second-admin",
      email: "patient@example.com",
      emailVerified: true,
      customClaims: { admin: true },
    }],
  });
  await assert.rejects(handler(adminUser)({ ...ADMIN, ...INPUT }), (error) => error.code === "failed-precondition");
  assert.equal(adminUser.documents.has("ram_care_users/second-admin"), false);
});

test("does not link unverified or missing accounts", async () => {
  const unverified = fakeEnvironment({
    users: [{ uid: "unverified", email: "patient@example.com", emailVerified: false }],
  });
  await assert.rejects(handler(unverified)({ ...ADMIN, ...INPUT }), (error) => error.code === "failed-precondition");
  assert.equal(unverified.documents.has("ram_care_users/unverified"), false);

  const missing = fakeEnvironment({ users: [] });
  await assert.rejects(handler(missing)({ ...ADMIN, ...INPUT }), (error) => error.code === "not-found");
});

test("does not overwrite a staff role or relink an account to another patient", async () => {
  const staff = fakeEnvironment({ profiles: { "verified-patient-uid": { role: "doctor", active: true } } });
  await assert.rejects(handler(staff)({ ...ADMIN, ...INPUT }), (error) => error.code === "already-exists");
  assert.deepEqual(staff.documents.get("ram_care_users/verified-patient-uid"), { role: "doctor", active: true });

  const other = fakeEnvironment({ profiles: { "verified-patient-uid": { role: "patient", active: true, patientId: "pat_other" } } });
  await assert.rejects(handler(other)({ ...ADMIN, ...INPUT }), (error) => error.code === "already-exists");
});

test("refuses to accept a malformed pre-existing patient profile", async () => {
  const malformed = fakeEnvironment({
    profiles: { "verified-patient-uid": { role: "patient", active: true, patientId: "pat_12345", email: "unexpected@example.com" } },
  });
  await assert.rejects(handler(malformed)({ ...ADMIN, ...INPUT }), (error) => error.code === "failed-precondition");
});

test("is idempotent for an already linked active patient and refuses to silently reactivate disabled accounts", async () => {
  const active = fakeEnvironment({ profiles: { "verified-patient-uid": { role: "patient", active: true, patientId: "pat_12345" } } });
  assert.deepEqual(await handler(active)({ ...ADMIN, ...INPUT }), {
    linked: true, alreadyLinked: true, patientId: "pat_12345",
  });

  const disabled = fakeEnvironment({ profiles: { "verified-patient-uid": { role: "patient", active: false, patientId: "pat_12345" } } });
  await assert.rejects(handler(disabled)({ ...ADMIN, ...INPUT }), (error) => error.code === "failed-precondition");
});

test("rejects malformed identifiers and refuses to link the administrator as a patient", async () => {
  const env = fakeEnvironment();
  await assert.rejects(handler(env)({ ...ADMIN, data: { email: "bad", patientId: "pat_12345" } }), (error) => error.code === "invalid-argument");
  await assert.rejects(handler(env)({ ...ADMIN, data: { email: "patient@example.com", patientId: "../other" } }), (error) => error.code === "invalid-argument");

  const self = fakeEnvironment({
    users: [{ uid: "synthetic-admin", email: "patient@example.com", emailVerified: true }],
  });
  await assert.rejects(handler(self)({ ...ADMIN, ...INPUT }), (error) => error.code === "failed-precondition");
});

test("keeps an error if the server cannot write the profile", async () => {
  const env = fakeEnvironment({ failProfileWrite: true });
  await assert.rejects(handler(env)({ ...ADMIN, ...INPUT }), (error) => error.code === "unavailable");
  assert.equal(env.documents.has("ram_care_users/verified-patient-uid"), false);
});
