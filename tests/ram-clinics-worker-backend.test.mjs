import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../public/_worker.js";
import { buildBookingSlotReservationWrites, bookingSlotLockPath, isActiveConfirmedBooking, isApprovedFirstOwnerEmail, isPreBootstrapCollectionInventorySafe, isSafePreBootstrapCollectionSet, isVerifiedAdminAccount, validatePublicBookingInput, validBookingRecord } from "../public/ram-clinics-api.js";

const ORIGIN = "https://ram-clinics-ui.pages.dev";

function request(path, { method = "GET", origin = ORIGIN, body, headers = {} } = {}) {
  return new Request(new URL(path, ORIGIN), {
    method,
    headers: {
      ...(origin === null ? {} : { origin }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
function addDays(isoDate, days) {
  const date = new Date(isoDate + "T00:00:00.000Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function cairoToday(now) {
  const values = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now).map(part => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}
function validBooking(now = new Date()) {
  return {
    name: "Synthetic Test Patient",
    phone: "01000000000",
    branch: "الفرع الرئيسي",
    visitType: "كشف جديد",
    date: addDays(cairoToday(now), 1),
    time: "16:00",
    consent: true,
    website: "",
  };
}


test("trusted Worker booking validator rejects unsupported status values", () => {
  const base = {
    name: "Synthetic Test Patient",
    phone: "01000000000",
    branch: "الفرع الرئيسي",
    visitType: "كشف جديد",
    date: "2032-03-11",
    time: "16:00",
    status: "في انتظار تأكيد الريسبشن",
  };
  assert.equal(validBookingRecord(base), true);
  assert.equal(validBookingRecord({ ...base, status: "Confirmed" }), false);
  assert.equal(validBookingRecord({ ...base, status: "pending" }), false);
});

test("booking slot locks use the same branch/date/time key and reject unsafe path segments", () => {
  const booking = {
    branch: "فرع التغذية العلاجية",
    date: "2032-03-11",
    time: "16:30",
  };
  assert.equal(
    bookingSlotLockPath(booking),
    "ram_care_booking_slot_locks/فرع التغذية العلاجية/dates/2032-03-11/times/16:30",
  );
  assert.throws(() => bookingSlotLockPath({ ...booking, branch: "فرع/مخالف" }), /Invalid booking slot key/);
  assert.equal(isActiveConfirmedBooking({ status: "طلب أونلاين جديد" }), false);
  assert.equal(isActiveConfirmedBooking({ status: "مؤكد" }), true);
  assert.equal(isActiveConfirmedBooking({ status: "تم الدخول للطبيب" }), true);
  assert.equal(isActiveConfirmedBooking({ status: "ملغي", arrived: true }), false);
});

test("concurrent confirmations for the same slot produce one atomic reservation", async () => {
  const makeSnapshot = id => ({
    data: {
      name: "Synthetic " + id,
      phone: "01000000000",
      branch: "الفرع الرئيسي",
      visitType: "كشف جديد",
      date: "2032-03-11",
      time: "16:00",
      status: "في انتظار تأكيد الريسبشن",
      arrived: false,
      updatedAt: "2032-03-10T08:00:00.000Z",
    },
    updateTime: "2032-03-10T08:00:00.000Z",
  });
  const bookings = new Map([
    ["book-A", makeSnapshot("A")],
    ["book-B", makeSnapshot("B")],
  ]);
  const documents = new Map();
  for (const [id, snapshot] of bookings) {
    documents.set("projects/ram-clinics-f55dd/databases/(default)/documents/ram_care_bookings/" + id, {
      updateTime: snapshot.updateTime,
    });
  }

  // Firestore commit semantics: every precondition is checked before any write is applied.
  const fakeAtomicCommit = async writes => {
    for (const write of writes) {
      if (!write.update) continue;
      const current = documents.get(write.update.name);
      if (write.currentDocument?.exists === false && current) {
        const error = new Error("ALREADY_EXISTS");
        error.code = "aborted";
        throw error;
      }
      if (write.currentDocument?.updateTime && current?.updateTime !== write.currentDocument.updateTime) {
        const error = new Error("ABORTED");
        error.code = "aborted";
        throw error;
      }
    }
    for (const write of writes) {
      if (!write.update) continue;
      documents.set(write.update.name, {
        updateTime: "2032-03-10T08:00:01.000Z",
        bookingId: write.update.name.endsWith("/times/16:00") ? write.update.fields?.bookingId?.stringValue : undefined,
      });
    }
  };

  const attempts = [...bookings.entries()].map(([id, snapshot]) => {
    const reservation = buildBookingSlotReservationWrites(id, snapshot, null, "مؤكد", new Date("2032-03-10T08:00:01.000Z"));
    return fakeAtomicCommit(reservation.writes);
  });
  const results = await Promise.allSettled(attempts);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.filter(result => result.status === "rejected").length, 1);
  const lockPath = "projects/ram-clinics-f55dd/databases/(default)/documents/ram_care_booking_slot_locks/الفرع الرئيسي/dates/2032-03-11/times/16:00";
  assert.equal(documents.has(lockPath), true);
});


test("booking management routes confirm, arrival and cancellation through the trusted Worker", async () => {
  const page = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(page, /callWorkerCallable\("updateBookingStatus", data\)/);
  assert.match(page, /applyServerBookingStatus\(booking, "confirm", btn\)/);
  assert.match(page, /applyServerBookingStatus\(booking, "arrive", btn\)/);
  assert.match(page, /callServerBookingStatus\(\{ bookingId: id, action: "cancel" \}\)/);
  assert.match(page, /status: "في انتظار تأكيد الريسبشن"/);
  assert.doesNotMatch(page, /b\.status = "مؤكد";/);
  assert.doesNotMatch(page, /b\.status = "تم الدخول للطبيب";/);
});

test("first-owner bootstrap permits only known operational booking collections", () => {
  assert.equal(isSafePreBootstrapCollectionSet([]), true);
  assert.equal(isSafePreBootstrapCollectionSet(["ram_care_bookings"]), true);
  assert.equal(isSafePreBootstrapCollectionSet([
    "ram_care_bookings",
    "ram_care_public_booking_limits",
    "ram_care_booking_slot_locks",
  ]), true);
  assert.equal(isSafePreBootstrapCollectionSet(["ram_care_security_config"]), false);
  assert.equal(isSafePreBootstrapCollectionSet(["ram_care_patient_medical"]), false);
  assert.equal(isSafePreBootstrapCollectionSet(["ram_care_bookings", "unknown_collection"]), false);
  assert.equal(isSafePreBootstrapCollectionSet(null), false);
});

test("first-owner bootstrap validates every paginated Firestore collection-ID response", async () => {
  const requests = [];
  const allOperational = await isPreBootstrapCollectionInventorySafe(async requestData => {
    requests.push(requestData);
    if (!requestData.pageToken) {
      return { collectionIds: ["ram_care_bookings"], nextPageToken: "next-page" };
    }
    return { collectionIds: ["ram_care_public_booking_limits", "ram_care_booking_slot_locks"] };
  });
  assert.equal(allOperational, true);
  assert.deepEqual(requests, [
    { pageSize: 1000 },
    { pageSize: 1000, pageToken: "next-page" },
  ]);

  const unknownOnLaterPage = await isPreBootstrapCollectionInventorySafe(async requestData => {
    if (!requestData.pageToken) {
      return { collectionIds: ["ram_care_bookings"], nextPageToken: "later-page" };
    }
    return { collectionIds: ["ram_care_security_config"] };
  });
  assert.equal(unknownOnLaterPage, false);

  await assert.rejects(
    isPreBootstrapCollectionInventorySafe(async () => ({ collectionIds: [], nextPageToken: "continues" })),
    /تعذر إكمال فحص خلو قاعدة البيانات ضمن الحد الآمن/u,
  );
  await assert.rejects(
    isPreBootstrapCollectionInventorySafe(async () => ({ unexpected: [] })),
    /تعذر التحقق من خلو قاعدة البيانات/u,
  );
});

test("first-manager bootstrap is pinned to the approved clinic handoff email", () => {
  assert.equal(isApprovedFirstOwnerEmail("ramclinics8080@gmail.com"), true);
  assert.equal(isApprovedFirstOwnerEmail(" RAMCLINICS8080@GMAIL.COM "), true);
  assert.equal(isApprovedFirstOwnerEmail("seller@example.com"), false);
  assert.equal(isApprovedFirstOwnerEmail("ramclinics8080+buyer@gmail.com"), false);
});

test("admin access requires a verified, enabled account and a live admin claim", () => {
  const tokenClaims = { admin: true };
  const verifiedAdmin = {
    disabled: false,
    emailVerified: true,
    customClaims: { admin: true },
  };
  assert.equal(isVerifiedAdminAccount(tokenClaims, verifiedAdmin), true);
  assert.equal(isVerifiedAdminAccount(tokenClaims, { ...verifiedAdmin, emailVerified: false }), false);
  assert.equal(isVerifiedAdminAccount(tokenClaims, { ...verifiedAdmin, disabled: true }), false);
  assert.equal(isVerifiedAdminAccount(tokenClaims, { ...verifiedAdmin, customClaims: {} }), false);
  assert.equal(isVerifiedAdminAccount({ admin: false }, verifiedAdmin), false);
});

test("Worker health exposes only safe metadata and stays disabled without explicit settings", async () => {
  const response = await worker.fetch(request("/api/ram-clinics/health"), {});
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.service, "RAM CLINICS");
  assert.equal(body.mode, "worker-backend");
  assert.equal(body.projectId, "ram-clinics-f55dd");
  assert.equal(body.ready, false);
  assert.equal(body.bookingReady, false);
  assert.equal(body.readinessScope, "configuration-only");
  assert.equal(body.liveFirestoreVerified, false);
  assert.equal(Object.hasOwn(body, "diagnostics"), false);
  assert.equal(JSON.stringify(body).includes("private_key"), false);
  assert.equal(JSON.stringify(body).includes("service_account"), false);
});

test("originless health GET is allowed for same-origin pages while an unapproved Origin is rejected", async () => {
  const originless = await worker.fetch(request("/api/ram-clinics/health", { origin: null }), {});
  const originlessBody = await originless.json();
  assert.equal(originless.status, 200);
  assert.equal(originlessBody.ready, false);
  assert.equal(originlessBody.bookingReady, false);

  const unapproved = await worker.fetch(
    request("/api/ram-clinics/health", { origin: "https://attacker.example" }),
    {},
  );
  assert.equal(unapproved.status, 403);

  const previewHost = await worker.fetch(
    new Request("https://preview-branch.ram-clinics-ui.pages.dev/api/ram-clinics/health", { method: "GET" }),
    {},
  );
  assert.equal(previewHost.status, 403,
    "originless health reads must not be served on preview hosts that could trigger live Firestore probes");
});

test("Worker health stays closed when service-account configuration is only syntactically valid", async () => {
  const serviceAccount = JSON.stringify({
    type: "service_account",
    project_id: "ram-clinics-f55dd",
    client_email: "synthetic-worker-health@example.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----synthetic-test-only-----END PRIVATE KEY-----",
  });
  const baseEnv = {
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "true",
    RAM_CLINICS_SERVICE_ACCOUNT_JSON: serviceAccount,
  };

  const withoutRateLimitSecret = await worker.fetch(
    request("/api/ram-clinics/health", { origin: null }), baseEnv,
  );
  const withoutRateLimitBody = await withoutRateLimitSecret.json();
  assert.equal(withoutRateLimitSecret.status, 200);
  assert.equal(withoutRateLimitBody.readinessScope, "live-probe-failed");
  assert.equal(withoutRateLimitBody.liveFirestoreVerified, false);
  assert.equal(withoutRateLimitBody.ready, false);
  assert.equal(withoutRateLimitBody.bookingReady, false);

  const complete = await worker.fetch(
    request("/api/ram-clinics/health", { origin: null }),
    { ...baseEnv, RAM_CLINICS_RATE_LIMIT_HASH_SECRET: "x".repeat(32) },
  );
  const completeBody = await complete.json();
  assert.equal(complete.status, 200);
  assert.equal(completeBody.readinessScope, "live-probe-failed");
  assert.equal(completeBody.liveFirestoreVerified, false);
  assert.equal(completeBody.ready, false);
  assert.equal(completeBody.bookingReady, false);
  assert.equal(JSON.stringify(completeBody).includes("synthetic-worker-health@example"), false);
  assert.equal(JSON.stringify(completeBody).includes("PRIVATE KEY"), false);
});

test("RAM CLINICS API rejects a preview host even when Origin is spoofed as approved", async () => {
  const previewRequest = new Request(
    "https://preview-branch.ram-clinics-ui.pages.dev/api/ram-clinics/public-booking",
    {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    },
  );
  const response = await worker.fetch(previewRequest, {});
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.error?.code, "permission-denied");
});

test("Worker backend rejects other origins before reading backend settings", async () => {
  const response = await worker.fetch(
    request("/api/ram-clinics/callable/listMyPatientBookings", {
      method: "POST",
      origin: "https://attacker.example",
      body: { data: {} },
    }),
    { RAM_CLINICS_SERVICE_ACCOUNT_JSON: '{"private_key":"DO_NOT_EXPOSE"}' },
  );
  const raw = await response.text();

  assert.equal(response.status, 403);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(raw.includes("DO_NOT_EXPOSE"), false);
  assert.equal(raw.includes("private_key"), false);
});

test("Worker privileged endpoints fail closed while the backend enable flag is unset", async () => {
  for (const path of [
    "/api/ram-clinics/callable/listMyPatientBookings",
    "/api/ram-clinics/callable/updateBookingStatus",
    "/api/ram-clinics/callable/initializeManagerRegistry",
    "/api/ram-clinics/initialize-first-owner",
  ]) {
    const response = await worker.fetch(
      request(path, { method: "POST", body: { data: {} } }),
      {},
    );
    const body = await response.json();

    assert.equal(response.status, 503, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(body.error?.code, "unavailable");
    assert.equal(JSON.stringify(body).includes("service_account"), false);
  }
});

test("Public bookings remain disabled until both the backend and public booking gate are enabled", async () => {
  const backendOff = await worker.fetch(
    request("/api/ram-clinics/public-booking", { method: "POST", body: validBooking() }),
    {},
  );
  const backendOffBody = await backendOff.json();
  assert.equal(backendOff.status, 503);
  assert.equal(backendOffBody.success, false);
  assert.match(backendOffBody.message, /غير متاحة مؤقتًا/);

  const previousFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    throw new Error("The public booking gate should reject before any Google request.");
  };
  try {
    const backendOnButBookingOff = await worker.fetch(
      request("/api/ram-clinics/public-booking", { method: "POST", body: validBooking() }),
      {
        RAM_CLINICS_WORKER_BACKEND_ENABLED: "true",
        RAM_CLINICS_RATE_LIMIT_HASH_SECRET: "synthetic-rate-limit-secret-at-least-32-characters",
        RAM_CLINICS_SERVICE_ACCOUNT_JSON: JSON.stringify({
          type: "service_account",
          project_id: "ram-clinics-f55dd",
          client_email: "synthetic-gate-test@ram-clinics-f55dd.iam.gserviceaccount.com",
          private_key: "-----BEGIN PRIVATE KEY-----synthetic-only-----END PRIVATE KEY-----",
        }),
      },
    );
    const body = await backendOnButBookingOff.json();
    assert.equal(backendOnButBookingOff.status, 503);
    assert.equal(body.success, false);
    assert.match(body.message, /غير متاحة مؤقتًا/);
    assert.equal(upstreamCalls, 0, "disabled public booking must not attempt Google/Firestore access");
  } finally {
    globalThis.fetch = previousFetch;
  }
});


test("Public booking POST stays closed when the public flag is on but Firestore readiness is not verified", async () => {
  const previousFetch = globalThis.fetch;
  const upstreamCalls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    upstreamCalls.push(url);
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ error: "invalid_grant" }), {
        status: 400,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }
    throw new Error("A disabled/unready booking must not call Firestore: " + url);
  };
  try {
    const response = await worker.fetch(
      request("/api/ram-clinics/public-booking", { method: "POST", body: validBooking() }),
      {
        RAM_CLINICS_WORKER_BACKEND_ENABLED: "true",
        RAM_CLINICS_PUBLIC_BOOKING_ENABLED: "true",
        RAM_CLINICS_RATE_LIMIT_HASH_SECRET: "synthetic-rate-limit-secret-at-least-32-characters",
        RAM_CLINICS_SERVICE_ACCOUNT_JSON: JSON.stringify({
          type: "service_account",
          project_id: "ram-clinics-f55dd",
          client_email: "synthetic-unready-post@ram-clinics-f55dd.iam.gserviceaccount.com",
          private_key: "-----BEGIN PRIVATE KEY-----synthetic-invalid-key-----END PRIVATE KEY-----",
        }),
      },
    );
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.success, false);
    assert.match(body.message, /غير متاحة مؤقتًا/);
    assert.equal(upstreamCalls.includes("https://firestore.googleapis.com/v1/projects/ram-clinics-f55dd/databases/(default)/documents:listCollectionIds"), false);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("Worker public booking rejects non-JSON requests before attempting database access", async () => {
  const response = await worker.fetch(
    request("/api/ram-clinics/public-booking", {
      method: "POST",
      body: validBooking(),
      headers: { "content-type": "text/plain" },
    }),
    { RAM_CLINICS_WORKER_BACKEND_ENABLED: "true", RAM_CLINICS_PUBLIC_BOOKING_ENABLED: "true" },
  );
  const body = await response.json();

  assert.equal(response.status, 415);
  assert.equal(body.success, false);
  assert.match(body.message, /JSON/);
});

test("Worker health does not turn on the backend based on secrets alone", async () => {
  const response = await worker.fetch(
    request("/api/ram-clinics/health"),
    { RAM_CLINICS_SERVICE_ACCOUNT_JSON: '{"type":"service_account"}' },
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ready, false);
  assert.equal(JSON.stringify(body).includes('"private_key"'), false);
});

test("Worker rejects unknown backend routes and unsupported methods", async () => {
  const unknown = await worker.fetch(
    request("/api/ram-clinics/not-a-route", { method: "POST", body: {} }),
    { RAM_CLINICS_WORKER_BACKEND_ENABLED: "true" },
  );
  assert.equal(unknown.status, 404);

  const method = await worker.fetch(
    request("/api/ram-clinics/callable/listMyPatientBookings", { method: "GET" }),
    { RAM_CLINICS_WORKER_BACKEND_ENABLED: "true" },
  );
  assert.equal(method.status, 405);
});

test("Worker protected route accepts preflight only from the approved origin", async () => {
  const response = await worker.fetch(
    request("/api/ram-clinics/callable/listMyPatientBookings", { method: "OPTIONS" }),
    {},
  );
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), ORIGIN);
  assert.match(response.headers.get("access-control-allow-headers"), /Authorization/i);
});

test("public booking input accepts only safe fields and a future Cairo-local slot", () => {
  const now = new Date("2032-03-10T08:00:00.000Z");
  const valid = validatePublicBookingInput(validBooking(now), now);
  assert.equal(valid.ok, true);
  assert.equal(valid.spam, false);
  assert.deepEqual(valid.data, {
    name: "Synthetic Test Patient",
    phone: "01000000000",
    branch: "الفرع الرئيسي",
    visitType: "كشف جديد",
    date: addDays(cairoToday(now), 1),
    time: "16:00",
  });
});

test("public booking rejects unknown fields, missing consent and invalid date/time choices", () => {
  const now = new Date("2032-03-10T08:00:00.000Z");
  const base = validBooking(now);

  assert.deepEqual(validatePublicBookingInput({ ...base, diagnosis: "must-not-be-accepted" }, now), {
    ok: false, reason: "unknown_field",
  });
  assert.deepEqual(validatePublicBookingInput({ ...base, consent: false }, now), {
    ok: false, reason: "consent_required",
  });
  assert.deepEqual(validatePublicBookingInput({ ...base, date: "2032-02-30" }, now), {
    ok: false, reason: "invalid_date",
  });
  assert.deepEqual(validatePublicBookingInput({ ...base, time: "09:00" }, now), {
    ok: false, reason: "invalid_time",
  });
  assert.deepEqual(validatePublicBookingInput({ ...base, date: addDays(cairoToday(now), 91) }, now), {
    ok: false, reason: "date_out_of_range",
  });
});

test("public booking honeypot never returns data to be written", () => {
  const now = new Date("2032-03-10T08:00:00.000Z");
  const result = validatePublicBookingInput({
    name: "",
    phone: "",
    branch: "",
    visitType: "",
    date: "",
    time: "",
    consent: false,
    website: "bot-filled-this",
  }, now);

  assert.deepEqual(result, { ok: true, spam: true });
});


test("first-owner initialization requires a server-only one-time secret before reading or changing account claims", async () => {
  const source = await readFile(new URL("../public/ram-clinics-api.js", import.meta.url), "utf8");
  const page = await readFile(new URL("../public/manager-signup.html", import.meta.url), "utf8");
  const start = source.indexOf("async function initializeFirstOwner(env, tokenClaims, data) {");
  const end = source.indexOf("\nasync function handleCallable(", start);
  assert.ok(start >= 0 && end > start, "first-owner initialization implementation should be present");
  const block = source.slice(start, end);
  const secretCheck = block.indexOf("constantTimeSecretMatch(configuredBootstrapSecret, data.bootstrapSecret)");
  const userRead = block.indexOf("const owner = await authUserByUid(env, uid)");
  const firestoreWrite = block.indexOf("await fsCommit(env, [");
  assert.ok(secretCheck >= 0 && userRead > secretCheck && firestoreWrite > secretCheck,
    "the server-only secret must be checked before account or Firestore changes");
  assert.match(source, /env\.RAM_CLINICS_OWNER_BOOTSTRAP_SECRET/);
  assert.match(page, /id="firstOwnerBootstrapSecret" type="password"[^>]*required[^>]*minlength="32"/);
  assert.doesNotMatch(page, /const\s+RAM_CLINICS_OWNER_BOOTSTRAP_SECRET\s*=/,
    "the bootstrap secret must not be embedded in the public page");
});
