import test from "node:test";
import assert from "node:assert/strict";
import {
  createDeletePatientAccountHandler,
  createEnsurePatientProfileHandler,
  createListAccountUsersHandler,
  createSetAccountAccessHandler,
  createTeamAccountHandler,
  createManagerCandidateHandler,
  createGrantManagerRoleHandler,
  createRevokeManagerRoleHandler,
} from "../account-access.js";

class FakeHttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fakeDb(seed = {}) {
  const store = new Map();
  for (const [collectionName, records] of Object.entries(seed)) {
    const docs = new Map();
    for (const [id, data] of Object.entries(records)) docs.set(id, structuredClone(data));
    store.set(collectionName, docs);
  }
  function getMap(name) {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name);
  }
  function docRef(collectionName, id) {
    return {
      id,
      collectionName,
      async get() {
        const map = getMap(collectionName);
        const value = map.get(id);
        return { id, exists: value !== undefined, data: () => value === undefined ? undefined : structuredClone(value) };
      },
      async set(data) { getMap(collectionName).set(id, structuredClone(data)); },
      async delete() { getMap(collectionName).delete(id); },
    };
  }
  const db = {
    doc(path) {
      const [collectionName, id] = path.split("/");
      return docRef(collectionName, id);
    },
    collection(name) {
      return {
        doc(id) { return docRef(name, id); },
        async get() {
          const docs = [...getMap(name)].map(([id, value]) => ({
            id,
            data: () => structuredClone(value),
            exists: true,
          }));
          return { docs, size: docs.length };
        },
      };
    },
    async runTransaction(callback) {
      const writes = [];
      const transaction = {
        async get(ref) { return ref.get(); },
        set(ref, value) { writes.push(() => ref.set(value)); },
      };
      const result = await callback(transaction);
      for (const write of writes) await write();
      return result;
    },
    inspect(collectionName, id) {
      const value = getMap(collectionName).get(id);
      return value === undefined ? undefined : structuredClone(value);
    },
  };
  return db;
}

function fakeAuth(seedUsers = []) {
  const users = new Map(seedUsers.map(user => [user.uid, structuredClone(user)]));
  if (!users.has("manager-uid")) {
    users.set("manager-uid", {
      uid: "manager-uid",
      email: "manager@example.test",
      emailVerified: true,
      disabled: false,
      customClaims: { admin: true },
    });
  }
  return {
    users,
    async getUser(uid) {
      if (!users.has(uid)) throw Object.assign(new Error("not found"), { code: "auth/user-not-found" });
      return structuredClone(users.get(uid));
    },
    async getUserByEmail(email) {
      const found = [...users.values()].find(user => user.email?.toLowerCase() === email.toLowerCase());
      if (!found) throw Object.assign(new Error("not found"), { code: "auth/user-not-found" });
      return structuredClone(found);
    },
    async listUsers() {
      return { users: [...users.values()].map(value => structuredClone(value)) };
    },
    async createUser(input) {
      if ([...users.values()].some(user => user.email === input.email)) {
        throw Object.assign(new Error("exists"), { code: "auth/email-already-exists" });
      }
      const user = {
        uid: "created-" + users.size,
        email: input.email,
        emailVerified: input.emailVerified === true,
        disabled: input.disabled === true,
        customClaims: {},
      };
      users.set(user.uid, structuredClone(user));
      return structuredClone(user);
    },
    async generatePasswordResetLink(email) { return "https://example.test/reset?email=" + encodeURIComponent(email); },
    async generateEmailVerificationLink(email) { return "https://example.test/verify?email=" + encodeURIComponent(email); },
    async setCustomUserClaims(uid, claims) {
      if (!users.has(uid)) throw Object.assign(new Error("not found"), { code: "auth/user-not-found" });
      users.set(uid, { ...users.get(uid), customClaims: structuredClone(claims) });
    },
    async deleteUser(uid) {
      if (!users.has(uid)) throw Object.assign(new Error("not found"), { code: "auth/user-not-found" });
      users.delete(uid);
    },
  };
}

const adminRequest = { auth: { uid: "manager-uid", token: { admin: true } }, data: {} };

test("patient profile bootstrap requires a signed-in account with a verified email", async () => {
  const db = fakeDb();
  const auth = fakeAuth([{ uid: "patient-uid", email: "patient@example.test", emailVerified: true, disabled: false }]);
  const handler = createEnsurePatientProfileHandler({ db, auth, HttpsError: FakeHttpsError });

  await assert.rejects(
    () => handler({ auth: { uid: "patient-uid", token: { email_verified: false } } }),
    error => error instanceof FakeHttpsError && error.code === "failed-precondition",
  );
  assert.equal(db.inspect("ram_care_users", "patient-uid"), undefined);

  const result = await handler({ auth: { uid: "patient-uid", token: { email_verified: true } } });
  assert.deepEqual(result, { status: "pending", active: false });
  assert.deepEqual(db.inspect("ram_care_users", "patient-uid"), {
    role: "patient", active: false, patientId: null, email: "patient@example.test",
  });
  assert.deepEqual(await handler({ auth: { uid: "patient-uid", token: { email_verified: true } } }), result);
});

test("patient bootstrap never overwrites an existing staff role", async () => {
  const db = fakeDb({ ram_care_users: { "staff-uid": { role: "reception", active: true } } });
  const auth = fakeAuth([{ uid: "staff-uid", email: "staff@example.test", emailVerified: true, disabled: false }]);
  const handler = createEnsurePatientProfileHandler({ db, auth, HttpsError: FakeHttpsError });
  await assert.rejects(
    () => handler({ auth: { uid: "staff-uid", token: { email_verified: true } } }),
    error => error instanceof FakeHttpsError && error.code === "failed-precondition",
  );
  assert.deepEqual(db.inspect("ram_care_users", "staff-uid"), { role: "reception", active: true });
});

test("only trusted administrators can list accounts; results omit secrets and include patient labels", async () => {
  const db = fakeDb({
    ram_care_users: { "patient-uid": { role: "patient", active: false, patientId: null, email: "patient@example.test" } },
    ram_care_patient_contacts: { "pat_1": { name: "Synthetic patient", phone: "01000000000" } },
  });
  const auth = fakeAuth([
    { uid: "manager-uid", email: "manager@example.test", emailVerified: true, disabled: false, customClaims: { admin: true } },
    { uid: "patient-uid", email: "patient@example.test", emailVerified: true, disabled: false, customClaims: {} },
  ]);
  const handler = createListAccountUsersHandler({ db, auth, HttpsError: FakeHttpsError });
  await assert.rejects(
    () => handler({ auth: { uid: "staff-uid", token: { admin: false } } }),
    error => error instanceof FakeHttpsError && error.code === "permission-denied",
  );

  const result = await handler(adminRequest);
  assert.equal(result.accounts.length, 2);
  assert.equal(result.accounts.find(row => row.uid === "patient-uid").role, "patient");
  assert.deepEqual(result.patients, [{ id: "pat_1", name: "Synthetic patient" }]);
  assert.equal(Object.hasOwn(result.accounts[0], "password"), false);
});

test("manager can link one verified patient account to one real patient record only", async () => {
  const db = fakeDb({
    ram_care_patient_contacts: {
      "pat_1": { name: "Patient One", phone: "01000000000" },
      "pat_2": { name: "Patient Two", phone: "01000000001" },
    },
    ram_care_users: {
      "patient-1": { role: "patient", active: false, patientId: null, email: "one@example.test" },
    },
  });
  const auth = fakeAuth([
    { uid: "patient-1", email: "one@example.test", emailVerified: true, disabled: false, customClaims: {} },
    { uid: "patient-2", email: "two@example.test", emailVerified: true, disabled: false, customClaims: {} },
    { uid: "unverified", email: "no@example.test", emailVerified: false, disabled: false, customClaims: {} },
    { uid: "manager-uid", email: "manager@example.test", emailVerified: true, disabled: false, customClaims: { admin: true } },
  ]);
  const handler = createSetAccountAccessHandler({ db, auth, HttpsError: FakeHttpsError });
  const result = await handler({ ...adminRequest, data: { uid: "patient-1", role: "patient", active: true, patientId: "pat_1" } });
  assert.deepEqual(result, { success: true, uid: "patient-1", role: "patient", active: true, patientId: "pat_1" });
  assert.deepEqual(db.inspect("ram_care_users", "patient-1"), {
    role: "patient", active: true, patientId: "pat_1", email: "one@example.test",
  });

  await assert.rejects(
    () => handler({ ...adminRequest, data: { uid: "patient-2", role: "patient", active: true, patientId: "pat_1" } }),
    error => error instanceof FakeHttpsError && error.code === "already-exists",
  );
  await assert.rejects(
    () => handler({ ...adminRequest, data: { uid: "unverified", role: "patient", active: true, patientId: "pat_2" } }),
    error => error instanceof FakeHttpsError && error.code === "failed-precondition",
  );
  await assert.rejects(
    () => handler({ ...adminRequest, data: { uid: "manager-uid", role: "reception", active: false } }),
    error => error instanceof FakeHttpsError && error.code === "failed-precondition",
  );
});

test("manager can create a staff login and receive a one-time password reset link", async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  const handler = createTeamAccountHandler({ db, auth, HttpsError: FakeHttpsError });
  const result = await handler({ ...adminRequest, data: { email: " FrontDesk@Example.test ", role: "reception" } });
  assert.equal(result.email, "frontdesk@example.test");
  assert.equal(result.role, "reception");
  assert.match(result.passwordResetLink, /^https:\/\/example\.test\/reset\?/u);
  assert.deepEqual(db.inspect("ram_care_users", result.uid), { role: "reception", active: true });
  await assert.rejects(
    () => handler({ ...adminRequest, data: { email: "frontdesk@example.test", role: "reception" } }),
    error => error instanceof FakeHttpsError && error.code === "already-exists",
  );
  await assert.rejects(
    () => handler({ auth: { uid: "staff", token: { admin: false } }, data: { email: "x@example.test", role: "doctor" } }),
    error => error instanceof FakeHttpsError && error.code === "permission-denied",
  );
});



test("manager handoff requires verified email, promotes a fresh account, and never revokes the last manager", async () => {
  const db = fakeDb();
  const auth = fakeAuth([{
    uid: "manager-uid", email: "current-manager@example.test", emailVerified: true,
    disabled: false, customClaims: { admin: true },
  }]);
  const createCandidate = createManagerCandidateHandler({ db, auth, HttpsError: FakeHttpsError });
  const grantManager = createGrantManagerRoleHandler({ db, auth, HttpsError: FakeHttpsError });
  const revokeManager = createRevokeManagerRoleHandler({ db, auth, HttpsError: FakeHttpsError });

  const candidate = await createCandidate({
    ...adminRequest,
    data: { email: "clinic.manager@example.test" },
  });
  assert.equal(candidate.activated, false);
  assert.match(candidate.emailVerificationLink, /^https:\/\/example\.test\/verify\?/u);
  assert.match(candidate.passwordResetLink, /^https:\/\/example\.test\/reset\?/u);
  assert.equal(auth.users.get(candidate.uid).customClaims.admin, undefined);

  await assert.rejects(
    () => grantManager({ ...adminRequest, data: { uid: candidate.uid } }),
    error => error instanceof FakeHttpsError && error.code === "failed-precondition",
  );

  auth.users.set(candidate.uid, { ...auth.users.get(candidate.uid), emailVerified: true });
  assert.deepEqual(
    await grantManager({ ...adminRequest, data: { uid: candidate.uid } }),
    { success: true, uid: candidate.uid, email: "clinic.manager@example.test", role: "admin" },
  );
  assert.equal(auth.users.get(candidate.uid).customClaims.admin, true);
  assert.deepEqual(db.inspect("ram_care_admin_access", candidate.uid), { active: true });

  const newManagerRequest = { auth: { uid: candidate.uid, token: { admin: true } }, data: { uid: "manager-uid" } };
  assert.deepEqual(
    await revokeManager(newManagerRequest),
    { success: true, uid: "manager-uid", email: "current-manager@example.test", role: "unassigned" },
  );
  assert.equal(auth.users.get("manager-uid").customClaims.admin, undefined);
  assert.equal(auth.users.get(candidate.uid).customClaims.admin, true);
  assert.deepEqual(db.inspect("ram_care_admin_access", "manager-uid"), { active: false });

  await assert.rejects(
    () => revokeManager({ auth: { uid: candidate.uid, token: { admin: true } }, data: { uid: candidate.uid } }),
    error => error instanceof FakeHttpsError && error.code === "failed-precondition",
  );
  await assert.rejects(
    () => revokeManager({ auth: { uid: candidate.uid, token: { admin: true } }, data: { uid: "missing-uid" } }),
    error => error instanceof FakeHttpsError && error.code === "not-found",
  );
});


test("an old admin claim cannot call manager functions once the server marker is false", async () => {
  const db = fakeDb({
    ram_care_admin_access: { "manager-uid": { active: false } },
  });
  const auth = fakeAuth([{
    uid: "manager-uid", email: "current-manager@example.test", emailVerified: true,
    disabled: false, customClaims: { admin: true },
  }]);
  const handler = createListAccountUsersHandler({ db, auth, HttpsError: FakeHttpsError });
  await assert.rejects(
    () => handler(adminRequest),
    error => error instanceof FakeHttpsError && error.code === "permission-denied",
  );
});

test("session-doctor accounts stay inactive until the server readiness marker passes", async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  const create = createTeamAccountHandler({ db, auth, HttpsError: FakeHttpsError });
  const assign = createSetAccountAccessHandler({ db, auth, HttpsError: FakeHttpsError });

  const result = await create({ ...adminRequest, data: { email: "session.doc@example.test", role: "session_doctor" } });
  assert.equal(result.active, false);
  assert.deepEqual(db.inspect("ram_care_users", result.uid), { role: "session_doctor", active: false });

  await assert.rejects(
    () => assign({ ...adminRequest, data: { uid: result.uid, role: "session_doctor", active: true } }),
    error => error instanceof FakeHttpsError && error.code === "failed-precondition",
  );

  await db.doc("ram_care_security_config/sessionDoctorAccessV1").set({
    sessionsReady: true, invalidCount: 0, sessionsCount: 0,
  });
  const activated = await assign({ ...adminRequest, data: { uid: result.uid, role: "session_doctor", active: true } });
  assert.equal(activated.active, true);
  assert.deepEqual(db.inspect("ram_care_users", result.uid), { role: "session_doctor", active: true });
});

test("patient account deletion revokes mapping and login without deleting clinic records", async () => {
  const db = fakeDb({
    ram_care_users: { "patient-uid": { role: "patient", active: true, patientId: "pat_1", email: "patient@example.test" } },
    ram_care_patient_contacts: { "pat_1": { name: "Patient", phone: "01000000000" } },
  });
  const auth = fakeAuth([{ uid: "patient-uid", email: "patient@example.test", emailVerified: true, disabled: false }]);
  const handler = createDeletePatientAccountHandler({ db, auth, HttpsError: FakeHttpsError });
  assert.deepEqual(await handler({ auth: { uid: "patient-uid", token: {} } }), { success: true });
  assert.equal(db.inspect("ram_care_users", "patient-uid"), undefined);
  assert.deepEqual(db.inspect("ram_care_patient_contacts", "pat_1"), { name: "Patient", phone: "01000000000" });
  await assert.rejects(
    () => handler({ auth: { uid: "patient-uid", token: {} } }),
    error => error instanceof FakeHttpsError && error.code === "failed-precondition",
  );
});
