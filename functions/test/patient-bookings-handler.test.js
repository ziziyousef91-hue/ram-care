import test from "node:test";
import assert from "node:assert/strict";
import { createPatientBookingsHandler } from "../patient-bookings-handler.js";

class TestHttpsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const PATIENT = { role: "patient", active: true, patientId: "pat_12345" };

function booking(id, overrides = {}) {
  return {
    id,
    name: "Synthetic Patient",
    phone: "01000000000",
    branch: "Test Branch",
    visitType: "Follow-up",
    date: "2099-01-01",
    time: "10:00",
    status: "Pending",
    arrived: false,
    patientId: "pat_12345",
    updatedAt: "2098-12-30T00:00:00.000Z",
    ...overrides,
  };
}

function environment({ profile = PATIENT, rows = [booking("own")] } = {}) {
  let queryState = {};
  const db = {
    doc(path) {
      return {
        async get() {
          return { exists: profile !== null, data: () => profile ? structuredClone(profile) : undefined };
        },
      };
    },
    collection(name) {
      assert.equal(name, "ram_care_bookings");
      return {
        where(field, op, value) {
          queryState = { field, op, value };
          return {
            limit(max) {
              queryState.max = max;
              return {
                async get() {
                  const matching = rows.filter(item => item.patientId === value);
                  return {
                    size: matching.length,
                    docs: matching.slice(0, max).map(item => ({
                      id: item.id,
                      data: () => {
                        const { id, ...documentData } = item;
                        return structuredClone(documentData);
                      },
                    })),
                  };
                },
              };
            },
          };
        },
      };
    },
  };
  return { db, queryState: () => queryState };
}

function handler(env) {
  return createPatientBookingsHandler({ db: env.db, HttpsError: TestHttpsError });
}
const AUTH = { auth: { uid: "patient-uid", token: { email_verified: true } } };

test("requires authenticated and email-verified patient", async () => {
  const env = environment();
  await assert.rejects(handler(env)({ data: {} }), error => error.code === "unauthenticated");
  await assert.rejects(handler(env)({ auth: { uid: "patient-uid", token: { email_verified: false } } }), error => error.code === "failed-precondition");
});

test("returns only validated scheduling fields for the linked patient", async () => {
  const env = environment({ rows: [
    booking("later", { date: "2099-02-01", secret: "must not be returned" }),
    booking("own", { date: "2099-01-01" }),
    booking("other", { patientId: "pat_other" }),
    booking("malformed", { diagnosis: "must not be returned" }),
  ]});
  const result = await handler(env)(AUTH);
  assert.deepEqual(result, {
    bookings: [{
      id: "own",
      branch: "Test Branch",
      visitType: "Follow-up",
      date: "2099-01-01",
      time: "10:00",
      status: "Pending",
    }],
    count: 1,
    limited: false,
  });
  assert.deepEqual(env.queryState(), { field: "patientId", op: "==", value: "pat_12345", max: 100 });
});

test("does not expose bookings to missing, inactive, staff, or malformed profiles", async () => {
  for (const profile of [
    null,
    { role: "patient", active: false, patientId: "pat_12345" },
    { role: "doctor", active: true },
    { role: "patient", active: true, patientId: "../other" },
    { role: "patient", active: true, patientId: "pat_12345", extra: "deny" },
  ]) {
    await assert.rejects(handler(environment({ profile })) (AUTH), error => error.code === "permission-denied");
  }
});

test("surfaces server failures instead of silently returning an empty patient list", async () => {
  const env = environment();
  env.db.collection = () => ({ where: () => ({ limit: () => ({ get: async () => { throw new Error("unavailable"); } }) }) });
  await assert.rejects(handler(env)(AUTH), error => error.code === "unavailable");
});
