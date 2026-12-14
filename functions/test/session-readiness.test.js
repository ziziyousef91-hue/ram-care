import test from "node:test";
import assert from "node:assert/strict";
import { createSessionReadinessHandler, isSessionRecordSchemaValid } from "../session-readiness.js";

class FakeHttpsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function validSession(id, doctorUid = "session-doctor-uid") {
  return {
    id,
    patientName: "Synthetic Patient",
    type: "Physiotherapy",
    price: 200,
    doctor: "Synthetic Session Doctor",
    doctorUid,
    docPercent: 50,
    docShare: 100,
    date: "2099-01-01",
    status: "لم تتم بعد",
    updatedAt: "2026-12-10T10:00:00.000Z",
  };
}

function fakeEnvironment({
  sessions = {},
  profiles = {},
  authUsers = {},
  managerRegistry = { initialized: true, activeUids: ["trusted-admin"] },
  adminMarker = { active: true },
} = {}) {
  const store = new Map();
  for (const [id, data] of Object.entries(sessions)) store.set("ram_care_sessions/" + id, structuredClone(data));
  for (const [id, data] of Object.entries(profiles)) store.set("ram_care_users/" + id, structuredClone(data));
  if (managerRegistry !== null) {
    store.set("ram_care_security_config/managerRegistryV1", structuredClone(managerRegistry));
  }
  if (adminMarker !== null) {
    store.set("ram_care_admin_access/trusted-admin", structuredClone(adminMarker));
  }
  const users = new Map(Object.entries(authUsers));
  users.set("trusted-admin", users.get("trusted-admin") || {
    uid: "trusted-admin", disabled: false, emailVerified: true, customClaims: { admin: true },
  });
  const ref = path => ({
    async get() {
      const data = store.get(path);
      return { exists: data !== undefined, data: () => data === undefined ? undefined : structuredClone(data) };
    },
    async set(data) { store.set(path, structuredClone(data)); },
  });
  const db = {
    doc: ref,
    collection(name) {
      return {
        doc(id) { return ref(name + "/" + id); },
        limit(count) {
          return {
            async get() {
              const all = [...store.entries()].filter(([path]) => path.startsWith(name + "/"));
              const picked = all.slice(0, count);
              return {
                size: picked.length,
                docs: picked.map(([path, data]) => ({
                  id: path.slice(name.length + 1),
                  data: () => structuredClone(data),
                })),
              };
            },
          };
        },
      };
    },
    marker() {
      const marker = store.get("ram_care_security_config/sessionDoctorAccessV1");
      return marker === undefined ? undefined : structuredClone(marker);
    },
  };
  const auth = {
    async getUser(uid) {
      const user = users.get(uid);
      if (!user) throw new Error("unknown user");
      return structuredClone(user);
    },
  };
  return { db, auth };
}

const ADMIN = { auth: { uid: "trusted-admin", token: { admin: true } } };
function handler(env) {
  return createSessionReadinessHandler({ db: env.db, auth: env.auth, HttpsError: FakeHttpsError });
}

test("session schema accepts a valid assigned session and rejects dangerous or inconsistent fields", () => {
  const record = validSession("session-1");
  assert.equal(isSessionRecordSchemaValid("session-1", record), true);
  assert.equal(isSessionRecordSchemaValid("different-id", record), false);
  assert.equal(isSessionRecordSchemaValid("session-1", { ...record, docShare: 199 }), false);
  assert.equal(isSessionRecordSchemaValid("session-1", { ...record, financeNotes: "unexpected" }), false);
  assert.equal(isSessionRecordSchemaValid("session-1", { ...record, date: "2099-02-30" }), false);
});

test("session audit requires a trusted administrator and rechecks the current Auth claim", async () => {
  const env = fakeEnvironment();
  await assert.rejects(handler(env)({ auth: { uid: "staff", token: {} } }),
    error => error instanceof FakeHttpsError && error.code === "permission-denied");
  const stale = fakeEnvironment({ authUsers: {
    "trusted-admin": { uid: "trusted-admin", disabled: false, customClaims: {} },
  } });
  await assert.rejects(handler(stale)(ADMIN),
    error => error instanceof FakeHttpsError && error.code === "permission-denied");
  assert.equal(env.db.marker(), undefined);
});

test("session audit requires active manager-registry membership and an active server marker", async () => {
  const omitted = fakeEnvironment({
    managerRegistry: { initialized: true, activeUids: [] },
  });
  await assert.rejects(handler(omitted)(ADMIN),
    error => error instanceof FakeHttpsError && error.code === "permission-denied");
  assert.equal(omitted.db.marker(), undefined, "an omitted manager must not change the readiness marker");

  const missingMarker = fakeEnvironment({ adminMarker: null });
  await assert.rejects(handler(missingMarker)(ADMIN),
    error => error instanceof FakeHttpsError && error.code === "permission-denied");
  assert.equal(missingMarker.db.marker(), undefined, "a missing active marker must not change readiness");

  const closedMarker = fakeEnvironment({ adminMarker: { active: false } });
  await assert.rejects(handler(closedMarker)(ADMIN),
    error => error instanceof FakeHttpsError && error.code === "permission-denied");
  assert.equal(closedMarker.db.marker(), undefined, "a revoked manager must not change readiness");
});

test("empty clean-launch session collection can be approved", async () => {
  const env = fakeEnvironment();
  const result = await handler(env)(ADMIN);
  assert.deepEqual(result, {
    approved: true,
    sessionsCount: 0,
    invalidCount: 0,
    message: "Session access is approved; records passed the structural and account-link check.",
  });
  assert.deepEqual(env.db.marker(), { sessionsReady: true, invalidCount: 0, sessionsCount: 0 });
});

test("legacy or malformed sessions keep session-doctor access closed", async () => {
  const env = fakeEnvironment({
    sessions: { "legacy-session": { patientName: "Synthetic Patient", price: 100 } },
  });
  const result = await handler(env)(ADMIN);
  assert.equal(result.approved, false);
  assert.equal(result.invalidCount, 1);
  assert.deepEqual(env.db.marker(), { sessionsReady: false, invalidCount: 1, sessionsCount: 1 });
});

test("every session must map to an active verified session-doctor account", async () => {
  const inactive = fakeEnvironment({
    sessions: { "session-1": validSession("session-1") },
    profiles: { "session-doctor-uid": { role: "session_doctor", active: false } },
    authUsers: { "session-doctor-uid": {
      uid: "session-doctor-uid", disabled: false, emailVerified: true, customClaims: {},
    } },
  });
  const result = await handler(inactive)(ADMIN);
  assert.equal(result.approved, false);
  assert.equal(result.invalidCount, 1);

  const wrongRole = fakeEnvironment({
    sessions: { "session-1": validSession("session-1") },
    profiles: { "session-doctor-uid": { role: "doctor", active: true } },
    authUsers: { "session-doctor-uid": {
      uid: "session-doctor-uid", disabled: false, emailVerified: true, customClaims: {},
    } },
  });
  assert.equal((await handler(wrongRole)(ADMIN)).approved, false);
});

test("session audit rejects profiles with unexpected fields", async () => {
  const env = fakeEnvironment({
    sessions: { "session-1": validSession("session-1") },
    profiles: { "session-doctor-uid": {
      role: "session_doctor",
      active: true,
      unexpectedField: "synthetic-extra-field",
    } },
    authUsers: { "session-doctor-uid": {
      uid: "session-doctor-uid", disabled: false, emailVerified: true, customClaims: {},
    } },
  });
  const result = await handler(env)(ADMIN);
  assert.equal(result.approved, false);
  assert.equal(result.invalidCount, 1);
  assert.deepEqual(env.db.marker(), { sessionsReady: false, invalidCount: 1, sessionsCount: 1 });
});

test("audit approves only fully valid records assigned to active verified session doctors", async () => {
  const env = fakeEnvironment({
    sessions: { "session-1": validSession("session-1") },
    profiles: { "session-doctor-uid": { role: "session_doctor", active: true } },
    authUsers: { "session-doctor-uid": {
      uid: "session-doctor-uid", disabled: false, emailVerified: true, customClaims: {},
    } },
  });
  const result = await handler(env)(ADMIN);
  assert.equal(result.approved, true);
  assert.equal(result.invalidCount, 0);
  assert.deepEqual(env.db.marker(), { sessionsReady: true, invalidCount: 0, sessionsCount: 1 });
});
