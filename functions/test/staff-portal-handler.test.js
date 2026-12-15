import test from "node:test";
import assert from "node:assert/strict";
import { createStaffAccountLinkHandler } from "../staff-portal-handler.js";

class TestHttpsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function fakeEnvironment({
  users = [{ uid: "verified-staff-uid", email: "staff@example.com", emailVerified: true }],
  profiles = {},
  sessionReadiness = null,
  adminMarker = null,
  failProfileWrite = false,
} = {}) {
  const documents = new Map(Object.entries(profiles).map(([uid, profile]) => [
    "ram_care_users/" + uid, structuredClone(profile),
  ]));
  documents.set("ram_care_security_config/managerRegistryV1", {
    initialized: true,
    activeUids: ["synthetic-admin"],
  });
  documents.set("ram_care_admin_access/synthetic-admin", { active: true });
  if (sessionReadiness !== null) {
    documents.set("ram_care_security_config/sessionDoctorAccessV1", structuredClone(sessionReadiness));
  }
  if (adminMarker !== null) {
    documents.set("ram_care_admin_access/synthetic-admin", structuredClone(adminMarker));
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
      const user = users.find(entry => entry.email.toLowerCase() === email.toLowerCase());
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
const INPUT = { data: { email: " STAFF@example.com ", role: "reception" } };
function handler(env) {
  return createStaffAccountLinkHandler({ db: env.db, auth: env.auth, HttpsError: TestHttpsError });
}

test("requires the trusted admin claim", async () => {
  const env = fakeEnvironment();
  await assert.rejects(handler(env)({ data: INPUT.data }), error => error.code === "permission-denied");
  await assert.rejects(handler(env)({ auth: { uid: "staff", token: { admin: false } }, ...INPUT }), error => error.code === "permission-denied");
  assert.equal(env.documents.has("ram_care_users/verified-staff-uid"), false);
});

test("a revoked manager marker blocks staff role assignment with a stale token", async () => {
  const env = fakeEnvironment({ adminMarker: { active: false } });
  await assert.rejects(handler(env)({ ...ADMIN, ...INPUT }), error => error.code === "permission-denied");
  assert.equal(env.documents.has("ram_care_users/verified-staff-uid"), false);
});

test("assigns an approved role only to an existing verified account", async () => {
  const env = fakeEnvironment();
  assert.deepEqual(await handler(env)({ ...ADMIN, ...INPUT }), { assigned: true, alreadyAssigned: false, role: "reception", uid: "verified-staff-uid" });
  assert.deepEqual(env.documents.get("ram_care_users/verified-staff-uid"), { role: "reception", active: true });
});

test("rejects missing and unverified accounts without writing a profile", async () => {
  const missing = fakeEnvironment({ users: [] });
  await assert.rejects(handler(missing)({ ...ADMIN, ...INPUT }), error => error.code === "not-found");

  const unverified = fakeEnvironment({ users: [{ uid: "unverified", email: "staff@example.com", emailVerified: false }] });
  await assert.rejects(handler(unverified)({ ...ADMIN, ...INPUT }), error => error.code === "failed-precondition");
  assert.equal(unverified.documents.has("ram_care_users/unverified"), false);
});

test("never overwrites patient, admin or a different staff role", async () => {
  const patient = fakeEnvironment({ profiles: { "verified-staff-uid": { role: "patient", active: true, patientId: "pat_1" } } });
  await assert.rejects(handler(patient)({ ...ADMIN, ...INPUT }), error => error.code === "failed-precondition");

  const otherRole = fakeEnvironment({ profiles: { "verified-staff-uid": { role: "doctor", active: true } } });
  await assert.rejects(handler(otherRole)({ ...ADMIN, ...INPUT }), error => error.code === "already-exists");

  const admin = fakeEnvironment({ users: [{ uid: "other-admin", email: "staff@example.com", emailVerified: true, customClaims: { admin: true } }] });
  await assert.rejects(handler(admin)({ ...ADMIN, ...INPUT }), error => error.code === "failed-precondition");
});

test("is idempotent for the same active role but does not silently reactivate a disabled profile", async () => {
  const active = fakeEnvironment({ profiles: { "verified-staff-uid": { role: "reception", active: true } } });
  assert.deepEqual(await handler(active)({ ...ADMIN, ...INPUT }), { assigned: true, alreadyAssigned: true, role: "reception", uid: "verified-staff-uid" });

  const inactive = fakeEnvironment({ profiles: { "verified-staff-uid": { role: "reception", active: false } } });
  await assert.rejects(handler(inactive)({ ...ADMIN, ...INPUT }), error => error.code === "failed-precondition");
});

test("session-doctor assignment requires a passed server readiness marker", async () => {
  const closed = fakeEnvironment();
  await assert.rejects(
    handler(closed)({ ...ADMIN, data: { email: "staff@example.com", role: "session_doctor" } }),
    error => error.code === "failed-precondition",
  );
  assert.equal(closed.documents.has("ram_care_users/verified-staff-uid"), false);

  const ready = fakeEnvironment({
    sessionReadiness: { sessionsReady: true, invalidCount: 0, sessionsCount: 0 },
  });
  assert.deepEqual(
    await handler(ready)({ ...ADMIN, data: { email: "staff@example.com", role: "session_doctor" } }),
    { assigned: true, alreadyAssigned: false, role: "session_doctor", uid: "verified-staff-uid" },
  );
  assert.deepEqual(ready.documents.get("ram_care_users/verified-staff-uid"), {
    role: "session_doctor", active: true,
  });
});
test("rejects unsupported roles, malformed email, self assignment, and storage failure", async () => {
  const env = fakeEnvironment();
  await assert.rejects(handler(env)({ ...ADMIN, data: { email: "bad", role: "reception" } }), error => error.code === "invalid-argument");
  await assert.rejects(handler(env)({ ...ADMIN, data: { email: "staff@example.com", role: "admin" } }), error => error.code === "invalid-argument");

  const self = fakeEnvironment({ users: [{ uid: "synthetic-admin", email: "staff@example.com", emailVerified: true }] });
  await assert.rejects(handler(self)({ ...ADMIN, ...INPUT }), error => error.code === "failed-precondition");

  const broken = fakeEnvironment({ failProfileWrite: true });
  await assert.rejects(handler(broken)({ ...ADMIN, ...INPUT }), error => error.code === "unavailable");
  assert.equal(broken.documents.has("ram_care_users/verified-staff-uid"), false);
});
