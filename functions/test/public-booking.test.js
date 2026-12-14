import test from "node:test";
import assert from "node:assert/strict";
import {
  createPublicBookingHandler,
  isAllowedPublicBookingOrigin,
  validatePublicBookingInput,
} from "../public-booking.js";

const FIXED_NOW = new Date("2026-05-10T12:00:00.000Z");
const ORIGIN = "https://ram-clinics-ui.pages.dev";

function validInput(overrides = {}) {
  return {
    name: "مريم أحمد",
    phone: "01012345678",
    branch: "الفرع الرئيسي",
    visitType: "كشف جديد",
    date: "2026-05-11",
    time: "17:00",
    consent: true,
    website: "",
    ...overrides,
  };
}

function fakeDb() {
  const documents = new Map();
  const bookings = [];
  let nextBooking = 0;

  function ref(collectionName, id) {
    return {
      collectionName,
      id,
      async set(value) {
        documents.set(collectionName + "/" + id, structuredClone(value));
        if (collectionName === "ram_care_bookings") {
          bookings.push({ id, ...structuredClone(value) });
        }
      },
    };
  }

  const db = {
    collection(name) {
      return {
        doc(id) {
          return ref(name, id || "booking-" + (++nextBooking));
        },
        where(field, operator, value) {
          return {
            async get() {
              const prefix = name + "/";
              const docs = [...documents.entries()]
                .filter(([key, record]) => key.startsWith(prefix) && operator === "==" && record[field] === value)
                .map(([key, record]) => ({
                  id: key.slice(prefix.length),
                  data: () => structuredClone(record),
                }));
              return { docs, size: docs.length };
            },
          };
        },
      };
    },
    async runTransaction(callback) {
      const writes = [];
      const transaction = {
        async get(documentRef) {
          const value = documents.get(documentRef.collectionName + "/" + documentRef.id);
          return {
            exists: value !== undefined,
            data: () => value === undefined ? undefined : structuredClone(value),
          };
        },
        set(documentRef, value, options = {}) {
          writes.push({ documentRef, value: structuredClone(value), merge: options.merge === true });
        },
      };
      const result = await callback(transaction);
      for (const write of writes) {
        const key = write.documentRef.collectionName + "/" + write.documentRef.id;
        const current = documents.get(key) || {};
        documents.set(key, write.merge ? { ...current, ...write.value } : write.value);
      }
      return result;
    },
  };

  return { db, documents, bookings };
}

function fakeResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    set(name, value) {
      this.headers[name.toLowerCase()] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
    send(value) {
      this.body = value;
      return this;
    },
  };
}

function fakeRequest({ method = "POST", origin = ORIGIN, ip = "192.0.2.25", body = validInput() } = {}) {
  return {
    method,
    ip,
    headers: { origin, "content-type": "application/json" },
    body,
    get(name) {
      return this.headers[name.toLowerCase()] || "";
    },
  };
}

const UNIT_TEST_PROJECT_ID = "ram-care-booking-unit-test";
function createTestBookingHandler(options) {
  return createPublicBookingHandler({
    projectId: UNIT_TEST_PROJECT_ID,
    approvedProjectId: UNIT_TEST_PROJECT_ID,
    ...options,
  });
}

test("accepts production origin by default and rejects unconfigured preview origins", () => {
  assert.equal(isAllowedPublicBookingOrigin(ORIGIN), true);
  assert.equal(isAllowedPublicBookingOrigin("https://a2276b37.ram-clinics-ui.pages.dev"), false);
  assert.equal(isAllowedPublicBookingOrigin("https://example.com"), false);
  assert.equal(isAllowedPublicBookingOrigin("http://ram-clinics-ui.pages.dev"), false);
  assert.equal(isAllowedPublicBookingOrigin("https://ram-clinics-ui.pages.dev.attacker.example"), false);
});

test("accepts an exact preview origin only when explicitly configured for the test deployment", () => {
  const previewOrigin = "https://feature-ram-clinics-role-ses.ram-clinics-ui.pages.dev";
  assert.equal(isAllowedPublicBookingOrigin(previewOrigin), false);
  assert.equal(isAllowedPublicBookingOrigin(previewOrigin, [previewOrigin]), true);
  assert.equal(
    isAllowedPublicBookingOrigin("https://attacker.ram-clinics-ui.pages.dev", [previewOrigin]),
    false,
  );
  assert.equal(isAllowedPublicBookingOrigin("http://feature-ram-clinics-role-ses.ram-clinics-ui.pages.dev", [previewOrigin]), false);
});

test("validates and narrows the public request to contact and appointment fields", () => {
  const result = validatePublicBookingInput(validInput(), FIXED_NOW);
  assert.equal(result.ok, true);
  assert.equal(result.spam, false);
  assert.deepEqual(result.data, {
    name: "مريم أحمد",
    phone: "01012345678",
    branch: "الفرع الرئيسي",
    visitType: "كشف جديد",
    date: "2026-05-11",
    time: "17:00",
  });
});

test("rejects extra fields, missing consent, malformed phones, and past or distant dates", () => {
  assert.equal(validatePublicBookingInput(validInput({ diagnosis: "not allowed" }), FIXED_NOW).reason, "unknown_field");
  assert.equal(validatePublicBookingInput(validInput({ consent: false }), FIXED_NOW).reason, "consent_required");
  assert.equal(validatePublicBookingInput(validInput({ phone: "123" }), FIXED_NOW).reason, "invalid_phone");
  assert.equal(validatePublicBookingInput(validInput({ date: "2026-05-09" }), FIXED_NOW).reason, "date_out_of_range");
  assert.equal(validatePublicBookingInput(validInput({ date: "2026-08-20" }), FIXED_NOW).reason, "date_out_of_range");
  assert.equal(validatePublicBookingInput(validInput({ time: "12:00" }), FIXED_NOW).reason, "invalid_time");
  assert.equal(
    validatePublicBookingInput(validInput({ date: "2026-05-10", time: "20:30" }), new Date("2026-05-10T18:00:00.000Z")).reason,
    "time_in_past",
  );
});

test("booking mutation fails closed when no explicitly approved project is configured", async () => {
  const fake = fakeDb();
  const handler = createPublicBookingHandler({
    db: fake.db,
    now: () => FIXED_NOW,
    projectId: "ram-care-clinic-unapproved",
    approvedProjectId: "",
  });
  const response = fakeResponse();

  await handler(fakeRequest(), response);

  assert.equal(response.statusCode, 503);
  assert.equal(response.body.success, false);
  assert.match(response.body.message, /متوقفة حتى يتم اعتماد مشروع Firebase/);
  assert.equal(fake.bookings.length, 0);
  assert.equal(fake.documents.size, 0);
});

test("booking mutation refuses the test-only Firebase project even if it is configured as approved", async () => {
  const fake = fakeDb();
  const handler = createPublicBookingHandler({
    db: fake.db,
    now: () => FIXED_NOW,
    projectId: "ram-care-security-test",
    approvedProjectId: "ram-care-security-test",
  });
  const response = fakeResponse();

  await handler(fakeRequest(), response);

  assert.equal(response.statusCode, 503);
  assert.equal(response.body.success, false);
  assert.equal(fake.bookings.length, 0);
  assert.equal(fake.documents.size, 0);
});

test("booking mutation refuses a runtime project that differs from the explicit approval", async () => {
  const fake = fakeDb();
  const handler = createPublicBookingHandler({
    db: fake.db,
    now: () => FIXED_NOW,
    projectId: "ram-care-clinic-unapproved",
    approvedProjectId: "clinic-owner-production-project",
  });
  const response = fakeResponse();

  await handler(fakeRequest(), response);

  assert.equal(response.statusCode, 503);
  assert.equal(response.body.success, false);
  assert.equal(fake.bookings.length, 0);
  assert.equal(fake.documents.size, 0);
});

test("honeypot submissions receive a generic success response but write no booking", async () => {
  const fake = fakeDb();
  const handler = createTestBookingHandler({ db: fake.db, now: () => FIXED_NOW });
  const response = fakeResponse();
  await handler(fakeRequest({ body: { website: "bot-filled-this" } }), response);
  assert.equal(response.statusCode, 201);
  assert.equal(response.body.success, true);
  assert.equal(fake.bookings.length, 0);
});

test("rejects a public request when the requested branch/time is already confirmed", async () => {
  const fake = fakeDb();
  fake.documents.set("ram_care_bookings/already-confirmed", {
    name: "Existing synthetic booking",
    phone: "01000000000",
    branch: "الفرع الرئيسي",
    visitType: "كشف جديد",
    date: "2026-05-11",
    time: "17:00",
    status: "مؤكد",
    arrived: false,
    updatedAt: FIXED_NOW.toISOString(),
  });
  const handler = createTestBookingHandler({ db: fake.db, now: () => FIXED_NOW });
  const response = fakeResponse();

  await handler(fakeRequest(), response);

  assert.equal(response.statusCode, 409);
  assert.equal(response.body.success, false);
  assert.equal(fake.bookings.length, 0);
});

test("public submit writes only a safe booking request and returns no document identifier", async () => {
  const fake = fakeDb();
  const handler = createTestBookingHandler({ db: fake.db, now: () => FIXED_NOW });
  const response = fakeResponse();

  await handler(fakeRequest(), response);

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.success, true);
  assert.match(response.body.message, /غير نهائي/);
  assert.equal(Object.hasOwn(response.body, "id"), false);
  assert.equal(fake.bookings.length, 1);
  assert.deepEqual(Object.keys(fake.bookings[0]).filter((key) => key !== "id").sort(), [
    "branch", "date", "name", "phone", "status", "time", "updatedAt", "visitType",
  ]);
  assert.equal(fake.bookings[0].status, "طلب أونلاين جديد");
  const limitKeys = [...fake.documents.keys()].filter((key) => key.startsWith("ram_care_public_booking_limits/"));
  assert.equal(limitKeys.length, 1);
  assert.equal(limitKeys[0].includes("192.0.2.25"), false, "rate-limit documents must not expose raw IP addresses");
  assert.equal(response.headers["access-control-allow-origin"], ORIGIN);
  assert.equal(response.headers["cache-control"], "no-store");
});

test("public booking handler accepts only its explicitly configured preview origin", async () => {
  const fake = fakeDb();
  const previewOrigin = "https://feature-ram-clinics-role-ses.ram-clinics-ui.pages.dev";
  const handler = createTestBookingHandler({
    db: fake.db,
    now: () => FIXED_NOW,
    allowedOrigins: [previewOrigin],
  });
  const response = fakeResponse();

  await handler(fakeRequest({ origin: previewOrigin }), response);

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.success, true);
  assert.equal(fake.bookings.length, 1);
});

test("rejects unapproved origins and unsupported methods without writes", async () => {
  const fake = fakeDb();
  const handler = createTestBookingHandler({ db: fake.db, now: () => FIXED_NOW });

  const wrongOrigin = fakeResponse();
  await handler(fakeRequest({ origin: "https://attacker.example" }), wrongOrigin);
  assert.equal(wrongOrigin.statusCode, 403);

  const wrongMethod = fakeResponse();
  await handler(fakeRequest({ method: "GET" }), wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);

  assert.equal(fake.bookings.length, 0);
});

test("rate-limits repeated public submissions from one IP without opening Firestore rules", async () => {
  const fake = fakeDb();
  const handler = createTestBookingHandler({ db: fake.db, now: () => FIXED_NOW });
  const statuses = [];

  for (let index = 0; index < 6; index += 1) {
    const response = fakeResponse();
    await handler(fakeRequest({ body: validInput({ phone: "01012345678" }) }), response);
    statuses.push(response.statusCode);
  }

  assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
  assert.equal(fake.bookings.length, 5);
});
