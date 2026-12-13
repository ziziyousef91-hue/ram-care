import test from "node:test";
import assert from "node:assert/strict";
import { createSessionReadinessHandler, isSessionRecordSchemaValid } from "../session-readiness.js";

class FakeHttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fakeDb({ sessions = {}, users = {} } = {}) {
  const store = {
    ram_care_sessions: new Map(Object.entries(sessions).map(([id, value]) => [id, structuredClone(value)])),
    ram_care_users: new Map(Object.entries(users).map(([id, value]) => [id, structuredClone(value)])),
    ram_care_security_config: new Map(),
  };
  const getMap = name => store[name] || (store[name] = new Map());
  function ref(name, id) {
    return {
      id,
      async get() {
        const data = getMap(name).get(id);
        return { id, exists: data !== undefined, data: () => data === undefined ? undefined : structuredClone(data) };
      },
      async set(data) { getMap(name).set(id, structuredClone(data)); },
    };
  }
  return {
    collection(name) {
      return {
        doc(id) { return ref(name, id); },
        limit(count) {
          return {
            async get() {
              const values = [...getMap(name)];
              const slice = values.slice(0, count);
              return {
                size: slice.length,
                docs: slice.map(([id, data]) => ({ id, data: () => structuredClone(data) })),
              };
            },
          };
        },
      };
    },
    doc(path) {
      const [name, id] = path.split("/");
      return ref(name, id);
    },
    marker() {
      return structuredClone(getMap("ram_care_security_config").get("sessionDoctorAccessV1"));
    },
  };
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

const admin = { auth: { uid: "trusted-admin", token: { admin: true } } };
function fakeAuth({ isAdmin = true, disabled = false } = {}) {
  return {
    async getUser(uid) {
      if (uid !== "trusted-admin") throw new Error("unknown user");
      return { uid, disabled, customClaims: isAdmin ? { admin: true } : {} };
    },
  };
}

test("session record validator accepts a correct assigned session and rejects invalid arithmetic", () => {
  const record = validSession("session-1");
  assert.equal(isSessionRecordSchemaValid("session-1", record), true);
  assert.equal(isSessionRecordSchemaValid("different-id", record), false);
  assert.equal(isSessionRecordSchemaValid("session-1", { ...record, docShare: 199 }), false);
  assert.equal(isSessionRecordSchemaValid("session-1", { ...record, secretFinance: 50 }), false);
  assert.equal(isSessionRecordSchemaValid("session-1", { ...record, date: "2099-02-30" }), false);
});

test("session audit is admin-only", async () => {
  const db = fakeDb();
  const handler = createSessionReadinessHandler({ db, auth: fakeAuth(), HttpsError: FakeHttpsError });
  await assert.rejects(
    () => handler({ auth: { uid: "staff", token: {} } }),
    error => error instanceof FakeHttpsError && error.code === "permission-denied",
  );
  assert.equal(db.marker(), undefined);
});


test("session audit rejects a stale admin token after the server-side claim was revoked", async () => {
  const db = fakeDb();
  const handler = createSessionReadinessHandler({
    db,
    auth: fakeAuth({ isAdmin: false }),
    HttpsError: FakeHttpsError,
  });
  await assert.rejects(
    () => handler(admin),
    error => error instanceof FakeHttpsError && error.code === "permission-denied",
  );
  assert.equal(db.marker(), undefined);
});


test("session audit rejects an otherwise valid admin whose access marker is disabled", async () => {
  const db = fakeDb();
  await db.doc("ram_care_admin_access/trusted-admin").set({ active: false });
  const handler = createSessionReadinessHandler({ db, auth: fakeAuth(), HttpsError: FakeHttpsError });
  await assert.rejects(
    () => handler(admin),
    error => error instanceof FakeHttpsError && error.code === "permission-denied",
  );
  assert.equal(db.marker(), undefined);
});

test("empty clean-launch session collection may be approved", async () => {
  const db = fakeDb();
  const handler = createSessionReadinessHandler({ db, auth: fakeAuth(), HttpsError: FakeHttpsError });
  const result = await handler(admin);
  assert.deepEqual(result, {
    approved: true,
    sessionsCount: 0,
    invalidCount: 0,
    message: "Session access is approved; records passed the structural and account-link check.",
  });
  assert.deepEqual(db.marker(), { sessionsReady: true, invalidCount: 0, sessionsCount: 0 });
});

test("session audit refuses legacy records without an authenticated session-doctor mapping", async () => {
  const db = fakeDb({
    sessions: { "legacy-session": { patientName: "Synthetic Patient", price: 100 } },
    users: { "session-doctor-uid": { role: "session_doctor", active: true } },
  });
  const handler = createSessionReadinessHandler({ db, auth: fakeAuth(), HttpsError: FakeHttpsError });
  const result = await handler(admin);
  assert.equal(result.approved, false);
  assert.equal(result.invalidCount, 1);
  assert.deepEqual(db.marker(), { sessionsReady: false, invalidCount: 1, sessionsCount: 1 });
});

test("session audit refuses a record mapped to a general doctor instead of a session doctor", async () => {
  const db = fakeDb({
    sessions: { "session-1": validSession("session-1", "general-doctor-uid") },
    users: { "general-doctor-uid": { role: "doctor", active: true } },
  });
  const handler = createSessionReadinessHandler({ db, auth: fakeAuth(), HttpsError: FakeHttpsError });
  const result = await handler(admin);
  assert.equal(result.approved, false);
  assert.equal(result.invalidCount, 1);
  assert.deepEqual(db.marker(), { sessionsReady: false, invalidCount: 1, sessionsCount: 1 });
});

test("session audit approves records only when the assigned UID belongs to a session doctor", async () => {
  const db = fakeDb({
    sessions: { "session-1": validSession("session-1") },
    users: { "session-doctor-uid": { role: "session_doctor", active: false } },
  });
  const handler = createSessionReadinessHandler({ db, auth: fakeAuth(), HttpsError: FakeHttpsError });
  const result = await handler(admin);
  assert.equal(result.approved, true);
  assert.deepEqual(db.marker(), { sessionsReady: true, invalidCount: 0, sessionsCount: 1 });
});
