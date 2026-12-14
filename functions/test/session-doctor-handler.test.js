import test from "node:test";
import assert from "node:assert/strict";
import {
  createListMyAssignedSessionsHandler,
  createUpdateMyAssignedSessionStatusHandler,
} from "../session-doctor-handler.js";

class FakeHttpsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function session(id, doctorUid) {
  return {
    id, patientName: "Synthetic Patient", type: "Physiotherapy",
    price: 300, doctor: "Synthetic Doctor", doctorUid,
    docPercent: 50, docShare: 150, date: "2099-01-01",
    status: "لم تتم بعد", updatedAt: "2026-12-10T10:00:00.000Z",
  };
}

function environment({ readiness = { sessionsReady: true, invalidCount: 0, sessionsCount: 2 },
  sessions = { own: session("own", "session-doctor"), other: session("other", "other-doctor") },
  doctorProfile = { role: "session_doctor", active: true },
  doctorAuth = { uid: "session-doctor", disabled: false, emailVerified: true, customClaims: {} },
} = {}) {
  const store = new Map();
  for (const [id, data] of Object.entries(sessions)) store.set("ram_care_sessions/" + id, structuredClone(data));
  store.set("ram_care_users/session-doctor", structuredClone(doctorProfile));
  store.set("ram_care_security_config/sessionDoctorAccessV1", structuredClone(readiness));
  const authUsers = new Map([
    ["session-doctor", structuredClone(doctorAuth)],
    ["other-doctor", { uid: "other-doctor", disabled: false, emailVerified: true, customClaims: {} }],
    ["trusted-admin", { uid: "trusted-admin", disabled: false, emailVerified: true, customClaims: { admin: true } }],
  ]);

  function ref(path) {
    const id = path.split("/").at(-1);
    return {
      id,
      async get() {
        const data = store.get(path);
        return { id, exists: data !== undefined, data: () => data === undefined ? undefined : structuredClone(data) };
      },
      async update(patch) {
        const data = store.get(path);
        if (!data) throw new Error("missing record");
        store.set(path, { ...data, ...structuredClone(patch) });
      },
    };
  }
  const db = {
    doc: ref,
    async runTransaction(callback) {
      const writes = [];
      const transaction = {
        get: documentRef => documentRef.get(),
        update: (documentRef, patch) => writes.push([documentRef, structuredClone(patch)]),
      };
      const result = await callback(transaction);
      for (const [documentRef, patch] of writes) await documentRef.update(patch);
      return result;
    },
    collection(name) {
      return {
        doc(id) { return ref(name + "/" + id); },
        where(field, operator, value) {
          return {
            limit(limit) {
              return {
                async get() {
                  if (operator !== "==") throw new Error("unsupported query");
                  const docs = [...store.entries()]
                    .filter(([path, data]) => path.startsWith(name + "/") && data[field] === value)
                    .slice(0, limit)
                    .map(([path, data]) => ({
                      id: path.slice(name.length + 1),
                      data: () => structuredClone(data),
                    }));
                  return { size: docs.length, docs };
                },
              };
            },
          };
        },
      };
    },
    record(id) { return structuredClone(store.get("ram_care_sessions/" + id)); },
  };
  const auth = {
    async getUser(uid) {
      const user = authUsers.get(uid);
      if (!user) throw new Error("missing user");
      return structuredClone(user);
    },
  };
  return { db, auth };
}

const DOCTOR_REQUEST = { auth: { uid: "session-doctor", token: { email_verified: true } } };
function list(env) {
  return createListMyAssignedSessionsHandler({ ...env, HttpsError: FakeHttpsError });
}
function update(env) {
  return createUpdateMyAssignedSessionStatusHandler({ ...env, HttpsError: FakeHttpsError });
}

test("assigned-session listing returns only allowlisted fields for the current UID", async () => {
  const env = environment();
  const result = await list(env)(DOCTOR_REQUEST);
  assert.deepEqual(result.sessions, [{
    id: "own",
    patientName: "Synthetic Patient",
    type: "Physiotherapy",
    date: "2099-01-01",
    status: "لم تتم بعد",
  }]);
  assert.equal("price" in result.sessions[0], false);
  assert.equal("docShare" in result.sessions[0], false);
  assert.equal("doctorUid" in result.sessions[0], false);
});

test("listing denies missing role, unready marker, and administrator accounts", async () => {
  const unready = environment({ readiness: { sessionsReady: false, invalidCount: 1, sessionsCount: 2 } });
  await assert.rejects(list(unready)(DOCTOR_REQUEST), error => error.code === "failed-precondition");

  const wrongRole = environment({ doctorProfile: { role: "doctor", active: true } });
  await assert.rejects(list(wrongRole)(DOCTOR_REQUEST), error => error.code === "permission-denied");

  const admin = environment();
  await assert.rejects(list(admin)({ auth: { uid: "trusted-admin", token: { admin: true } } }),
    error => error.code === "permission-denied");
});

test("session doctor can update only status on an assigned valid session", async () => {
  const env = environment();
  const result = await update(env)({ ...DOCTOR_REQUEST, data: { sessionId: "own", status: "تمت" } });
  assert.deepEqual(result.session, {
    id: "own",
    patientName: "Synthetic Patient",
    type: "Physiotherapy",
    date: "2099-01-01",
    status: "تمت",
  });
  assert.equal(env.db.record("own").price, 300);
  assert.equal(env.db.record("own").docShare, 150);
  assert.equal(env.db.record("own").status, "تمت");
  await assert.rejects(
    update(env)({ ...DOCTOR_REQUEST, data: { sessionId: "other", status: "تمت" } }),
    error => error.code === "permission-denied",
  );
  await assert.rejects(
    update(env)({ ...DOCTOR_REQUEST, data: { sessionId: "own", status: "deleted" } }),
    error => error.code === "invalid-argument",
  );
  await assert.rejects(
    update(env)({ ...DOCTOR_REQUEST, data: { sessionId: "own", status: "تمت", price: 1 } }),
    error => error.code === "invalid-argument",
  );
});
