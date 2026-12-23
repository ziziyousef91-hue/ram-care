const APPROVED_PROJECT_ID = "ram-clinics-f55dd";
const APPROVED_ORIGIN = "https://ram-clinics-ui.pages.dev";
const MAX_BODY_BYTES = 24 * 1024;
const ADMIN_REGISTRY_PATH = "ram_care_security_config/managerRegistryV1";
const ADMIN_MARKER_PREFIX = "ram_care_admin_access/";
const USER_PROFILE_PREFIX = "ram_care_users/";
const CANDIDATE_PREFIX = "ram_care_manager_candidates/";
const STAFF_MARKER_PATH = "ram_care_security_config/staffCollectionsV1";
const SESSION_MARKER_PATH = "ram_care_security_config/sessionDoctorAccessV1";
const STAFF_ROLES = new Set(["reception", "doctor", "nursing", "intern", "session_doctor"]);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const APPROVED_FIRST_OWNER_EMAIL = "ramclinics8080@gmail.com";

let cachedFirebaseKeys = { until: 0, keys: [] };
let cachedGoogleToken = { key: "", until: 0, token: "" };
let cachedFcmGoogleToken = { key: "", until: 0, token: "" };
const LIVE_FIRESTORE_PROBE_SUCCESS_TTL_MS = 60_000;
const LIVE_FIRESTORE_PROBE_FAILURE_TTL_MS = 5_000;
const LIVE_FIRESTORE_PROBE_EDGE_SUCCESS_TTL_SECONDS = 15 * 60;
const LIVE_FIRESTORE_PROBE_EDGE_FAILURE_TTL_SECONDS = 30;
let cachedFirestoreProbe = { key: "", until: 0, verified: false, failureCode: null, pending: null };

class ApiError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}
function fail(code, message, status) {
  throw new ApiError(code, message, status);
}
function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...headers,
    },
  });
}
function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}
export function isApprovedFirstOwnerEmail(value) {
  return normalizeEmail(value) === APPROVED_FIRST_OWNER_EMAIL;
}
function validUid(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128
    && !value.includes("/") && value !== "." && value !== ".." && !/^__.*__$/u.test(value);
}
function validDocumentId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 512
    && value === value.trim() && !value.includes("/") && value !== "." && value !== ".."
    && !/^__.*__$/u.test(value);
}
function base64UrlEncode(bytes) {
  let binary = "";
  for (const value of bytes) binary += String.fromCharCode(value);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function base64UrlDecode(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new Error("Invalid base64url value.");
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function decodeJwtPart(value) {
  return JSON.parse(new TextDecoder().decode(base64UrlDecode(value)));
}
async function getFirebaseSigningKeys() {
  if (cachedFirebaseKeys.until > Date.now() && cachedFirebaseKeys.keys.length) return cachedFirebaseKeys.keys;
  const response = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com", {
    headers: { accept: "application/json" },
  });
  if (!response.ok) fail("unavailable", "تعذر التحقق الآمن من جلسة Firebase. يمكن المحاولة مرة أخرى.", 503);
  const result = await response.json();
  if (!Array.isArray(result.keys) || !result.keys.length) {
    fail("unavailable", "مفاتيح التحقق من Firebase غير متاحة. يمكن المحاولة مرة أخرى.", 503);
  }
  cachedFirebaseKeys = { keys: result.keys, until: Date.now() + 30 * 60 * 1000 };
  return cachedFirebaseKeys.keys;
}
async function verifyFirebaseIdToken(token) {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3) fail("unauthenticated", "يرجى تسجيل الدخول مرة أخرى.", 401);
  let header;
  let payload;
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
  } catch {
    fail("unauthenticated", "رمز تسجيل الدخول غير صالح.", 401);
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string"
    || payload.aud !== APPROVED_PROJECT_ID
    || payload.iss !== "https://securetoken.google.com/" + APPROVED_PROJECT_ID
    || typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 128
    || typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)
    || typeof payload.iat !== "number" || payload.iat > Math.floor(Date.now() / 1000) + 300
    || payload.iat < Math.floor(Date.now() / 1000) - 24 * 60 * 60
    || (typeof payload.auth_time === "number" && payload.auth_time > Math.floor(Date.now() / 1000) + 300)) {
    fail("unauthenticated", "انتهت جلسة تسجيل الدخول أو لا تخص مشروع العيادة.", 401);
  }
  const keys = await getFirebaseSigningKeys();
  const jwk = keys.find((item) => item.kid === header.kid && item.kty === "RSA");
  if (!jwk) fail("unauthenticated", "تعذر التحقق من جلسة Firebase.", 401);
  let valid = false;
  try {
    const publicKey = await crypto.subtle.importKey(
      "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
    );
    valid = await crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" }, publicKey, base64UrlDecode(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1]),
    );
  } catch {
    valid = false;
  }
  if (!valid) fail("unauthenticated", "رمز تسجيل الدخول غير موثوق.", 401);
  return payload;
}
function serviceAccountConfigurationDiagnostics(raw) {
  const diagnostics = {
    serviceAccountVariablePresent: typeof raw === "string" && raw.length > 0,
    serviceAccountJsonParses: false,
    serviceAccountTypeMatches: false,
    serviceAccountProjectMatches: false,
    serviceAccountEmailPresent: false,
    serviceAccountPrivateKeyLooksPresent: false,
  };
  if (!diagnostics.serviceAccountVariablePresent) return diagnostics;
  let account;
  try {
    account = JSON.parse(raw);
    diagnostics.serviceAccountJsonParses = Boolean(account && typeof account === "object" && !Array.isArray(account));
  } catch {
    return diagnostics;
  }
  diagnostics.serviceAccountTypeMatches = account.type === "service_account";
  diagnostics.serviceAccountProjectMatches = account.project_id === APPROVED_PROJECT_ID;
  diagnostics.serviceAccountEmailPresent = typeof account.client_email === "string" && account.client_email.trim().length > 0;
  diagnostics.serviceAccountPrivateKeyLooksPresent = typeof account.private_key === "string"
    && account.private_key.includes("PRIVATE KEY");
  return diagnostics;
}
function hasValidServiceAccountConfiguration(raw) {
  const diagnostics = serviceAccountConfigurationDiagnostics(raw);
  return diagnostics.serviceAccountJsonParses
    && diagnostics.serviceAccountTypeMatches
    && diagnostics.serviceAccountProjectMatches
    && diagnostics.serviceAccountEmailPresent
    && diagnostics.serviceAccountPrivateKeyLooksPresent;
}
function parseServiceAccount(env) {
  if (env.RAM_CLINICS_WORKER_BACKEND_ENABLED !== "true") {
    fail("unavailable", "خدمة الخادم الآمن غير مفعّلة بعد. لم يتم تعديل أي بيانات.", 503);
  }
  if (typeof env.RAM_CLINICS_SERVICE_ACCOUNT_JSON !== "string" || !env.RAM_CLINICS_SERVICE_ACCOUNT_JSON) {
    fail("unavailable", "إعداد اتصال الخادم الآمن غير مكتمل. لم يتم تعديل أي بيانات.", 503);
  }
  let account;
  try {
    account = JSON.parse(env.RAM_CLINICS_SERVICE_ACCOUNT_JSON);
  } catch {
    fail("unavailable", "إعداد اتصال الخادم الآمن غير صالح. لم يتم تعديل أي بيانات.", 503);
  }
  if (!account || account.type !== "service_account" || account.project_id !== APPROVED_PROJECT_ID
    || typeof account.client_email !== "string" || typeof account.private_key !== "string"
    || !account.private_key.includes("PRIVATE KEY")) {
    fail("failed-precondition", "بيانات خدمة الخادم لا تطابق مشروع Firebase المعتمد. لم يتم تعديل أي بيانات.", 503);
  }
  return account;
}
async function googleAccessToken(env) {
  const account = parseServiceAccount(env);
  const cacheKey = account.project_id + "|" + account.client_email + "|" + (account.private_key_id || "");
  if (cachedGoogleToken.key === cacheKey && cachedGoogleToken.until > Date.now() + 60000) {
    return cachedGoogleToken.token;
  }
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  if (account.private_key_id) header.kid = account.private_key_id;
  const claims = {
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };
  const unsigned = base64UrlEncode(new TextEncoder().encode(JSON.stringify(header))) + "."
    + base64UrlEncode(new TextEncoder().encode(JSON.stringify(claims)));
  const pem = account.private_key.replace(/\\n/g, "\n").replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  let privateKeyBytes;
  try {
    privateKeyBytes = base64UrlDecode(pem.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""));
  } catch {
    const binary = atob(pem);
    privateKeyBytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  }
  let key;
  try {
    key = await crypto.subtle.importKey("pkcs8", privateKeyBytes, {
      name: "RSASSA-PKCS1-v1_5", hash: "SHA-256",
    }, false, ["sign"]);
  } catch {
    const error = new ApiError("failed-precondition", "مفتاح خدمة Firebase غير صالح. لم يتم تعديل أي بيانات.", 503);
    error.diagnosticCode = "private_key_import_failed";
    throw error;
  }
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const assertion = unsigned + "." + base64UrlEncode(new Uint8Array(signature));
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body.access_token !== "string") {
    const error = new ApiError("unavailable", "تعذر الاتصال بخدمات Google الموثوقة. لم يتم تعديل أي بيانات.", 503);
    error.diagnosticCode = body.error === "invalid_grant" ? "oauth_invalid_grant"
      : body.error === "invalid_scope" ? "oauth_invalid_scope" : "oauth_token_rejected";
    throw error;
  }
  cachedGoogleToken = {
    key: cacheKey,
    token: body.access_token,
    until: Date.now() + Math.max(60, Number(body.expires_in) || 3600) * 1000,
  };
  return body.access_token;
}
function parseFcmServiceAccount(env) {
  if (env.RAM_CLINICS_WORKER_BACKEND_ENABLED !== "true") {
    fail("unavailable", "خدمة الخادم الآمن غير مفعّلة بعد. لم يتم إرسال إشعار.", 503);
  }
  const raw = env.RAM_CLINICS_FCM_SERVICE_ACCOUNT_JSON;
  if (typeof raw !== "string" || !raw) {
    fail("unavailable", "إعداد حساب خدمة الإشعارات غير مكتمل. لم يتم إرسال إشعار.", 503);
  }
  let account;
  try {
    account = JSON.parse(raw);
  } catch {
    fail("unavailable", "إعداد حساب خدمة الإشعارات غير صالح. لم يتم إرسال إشعار.", 503);
  }
  if (!account || account.type !== "service_account" || account.project_id !== APPROVED_PROJECT_ID
    || typeof account.client_email !== "string" || typeof account.private_key !== "string"
    || !account.private_key.includes("PRIVATE KEY")) {
    fail("failed-precondition", "حساب خدمة الإشعارات لا يطابق مشروع Firebase المعتمد. لم يتم إرسال إشعار.", 503);
  }
  return account;
}
async function googleFcmAccessToken(env) {
  const account = parseFcmServiceAccount(env);
  const scope = "https://www.googleapis.com/auth/firebase.messaging";
  const cacheKey = account.project_id + "|" + account.client_email + "|" + (account.private_key_id || "") + "|" + scope;
  if (cachedFcmGoogleToken.key === cacheKey && cachedFcmGoogleToken.until > Date.now() + 60000) {
    return cachedFcmGoogleToken.token;
  }
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  if (account.private_key_id) header.kid = account.private_key_id;
  const claims = {
    iss: account.client_email,
    scope,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };
  const unsigned = base64UrlEncode(new TextEncoder().encode(JSON.stringify(header))) + "."
    + base64UrlEncode(new TextEncoder().encode(JSON.stringify(claims)));
  const pem = account.private_key.replace(/\\n/g, "\n").replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  let privateKeyBytes;
  try {
    privateKeyBytes = base64UrlDecode(pem.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""));
  } catch {
    const binary = atob(pem);
    privateKeyBytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  }
  let key;
  try {
    key = await crypto.subtle.importKey("pkcs8", privateKeyBytes, {
      name: "RSASSA-PKCS1-v1_5", hash: "SHA-256",
    }, false, ["sign"]);
  } catch {
    fail("failed-precondition", "مفتاح خدمة الإشعارات غير صالح. لم يتم إرسال إشعار.", 503);
  }
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const assertion = unsigned + "." + base64UrlEncode(new Uint8Array(signature));
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body.access_token !== "string") {
    fail("unavailable", "تعذر اعتماد حساب خدمة الإشعارات لدى Google. لم يتم إرسال إشعار.", 503);
  }
  cachedFcmGoogleToken = {
    key: cacheKey,
    token: body.access_token,
    until: Date.now() + Math.max(60, Number(body.expires_in) || 3600) * 1000,
  };
  return body.access_token;
}

function encodeValue(value) {
  if (value === null) return { nullValue: null };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite number cannot be stored.");
    return Number.isSafeInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  if (value && typeof value === "object") return { mapValue: { fields: encodeFields(value) } };
  throw new Error("Unsupported Firestore field value.");
}
function encodeFields(data) {
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, encodeValue(value)]));
}
function decodeValue(value) {
  if (!value || typeof value !== "object") return null;
  if (Object.hasOwn(value, "nullValue")) return null;
  if (Object.hasOwn(value, "stringValue")) return value.stringValue;
  if (Object.hasOwn(value, "booleanValue")) return value.booleanValue;
  if (Object.hasOwn(value, "integerValue")) return Number(value.integerValue);
  if (Object.hasOwn(value, "doubleValue")) return Number(value.doubleValue);
  if (Object.hasOwn(value, "timestampValue")) return value.timestampValue;
  if (Object.hasOwn(value, "arrayValue")) return (value.arrayValue.values || []).map(decodeValue);
  if (Object.hasOwn(value, "mapValue")) return decodeFields(value.mapValue.fields || {});
  if (Object.hasOwn(value, "referenceValue")) return value.referenceValue;
  if (Object.hasOwn(value, "bytesValue")) return value.bytesValue;
  return null;
}
function decodeFields(fields) {
  return Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [key, decodeValue(value)]));
}
function docResource(path) {
  return "projects/" + APPROVED_PROJECT_ID + "/databases/(default)/documents/" + path;
}
function encodedPath(path) {
  return path.split("/").map((part) => encodeURIComponent(part)).join("/");
}
async function googleJson(env, url, options = {}) {
  const token = await googleAccessToken(env);
  const response = await fetch(url, {
    ...options,
    headers: {
      authorization: "Bearer " + token,
      accept: "application/json",
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  let body;
  try {
    body = await response.json();
  } catch {
    if (response.ok) {
      const error = new ApiError("unavailable", "تعذر الوصول إلى خدمة البيانات الموثوقة. لم يتم تأكيد أي تغيير.", 503);
      error.diagnosticCode = "google_invalid_json_response";
      throw error;
    }
    body = {};
  }
  if (!response.ok) {
    const status = response.status === 401 || response.status === 403 ? 503
      : response.status === 404 ? 404 : response.status === 409 || response.status === 412 ? 409 : 503;
    const code = response.status === 404 ? "not-found" : response.status === 409 || response.status === 412 ? "aborted" : "unavailable";
    const message = response.status === 404 ? "السجل المطلوب غير موجود."
      : response.status === 409 || response.status === 412 ? "تم تغيير البيانات بالتزامن. يرجى إعادة المحاولة."
      : "تعذر الوصول إلى خدمة البيانات الموثوقة. لم يتم تأكيد أي تغيير.";
    const error = new ApiError(code, message, status);
    error.diagnosticCode = response.status === 401 ? "firestore_auth_rejected"
      : response.status === 403 ? "firestore_permission_denied"
        : response.status === 404 ? "firestore_resource_not_found"
          : response.status === 409 || response.status === 412 ? "firestore_conflict"
            : response.status === 429 ? "firestore_rate_limited" : "firestore_http_error";
    throw error;
  }
  if (!body || typeof body !== "object") {
    const error = new ApiError("unavailable", "تعذر الوصول إلى خدمة البيانات الموثوقة. لم يتم تأكيد أي تغيير.", 503);
    error.diagnosticCode = "google_unexpected_response";
    throw error;
  }
  return body;
}
function restRoot() {
  return "https://firestore.googleapis.com/v1/projects/" + APPROVED_PROJECT_ID
    + "/databases/(default)/documents";
}
async function fsGet(env, path) {
  const url = restRoot() + "/" + encodedPath(path);
  const token = await googleAccessToken(env);
  const response = await fetch(url, { headers: { authorization: "Bearer " + token, accept: "application/json" } });
  if (response.status === 404) return null;
  if (!response.ok) fail("unavailable", "تعذر قراءة إعدادات البيانات الآمنة.", 503);
  const document = await response.json();
  return {
    path,
    data: decodeFields(document.fields || {}),
    updateTime: document.updateTime || null,
    createTime: document.createTime || null,
  };
}
async function fsList(env, collectionName, maxDocs) {
  const rows = [];
  let pageToken = "";
  do {
    const query = new URLSearchParams({ pageSize: String(Math.min(1000, maxDocs + 1 - rows.length)) });
    if (pageToken) query.set("pageToken", pageToken);
    const result = await googleJson(env, restRoot() + "/" + encodedPath(collectionName) + "?" + query.toString());
    for (const document of result.documents || []) {
      const id = document.name.split("/").pop();
      rows.push({ id, data: decodeFields(document.fields || {}), updateTime: document.updateTime || null });
      if (rows.length > maxDocs) return { rows, overLimit: true, count: rows.length };
    }
    pageToken = result.nextPageToken || "";
  } while (pageToken);
  return { rows, overLimit: false, count: rows.length };
}
async function fsQueryEqual(env, collectionName, field, value, limit) {
  const result = await googleJson(env, restRoot() + ":runQuery", {
    method: "POST",
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collectionName }],
        where: { fieldFilter: { field: { fieldPath: field }, op: "EQUAL", value: encodeValue(value) } },
        limit,
      },
    }),
  });
  return (Array.isArray(result) ? result : []).filter((row) => row.document).map((row) => {
    const document = row.document;
    return {
      id: document.name.split("/").pop(),
      path: document.name.replace("projects/" + APPROVED_PROJECT_ID + "/databases/(default)/documents/", ""),
      data: decodeFields(document.fields || {}),
      updateTime: document.updateTime || null,
    };
  });
}
function makeWrite(path, data, oldSnapshot, options = {}) {
  const update = { name: docResource(path), fields: encodeFields(data) };
  const currentDocument = options.createOnly ? { exists: false }
    : oldSnapshot?.updateTime ? { updateTime: oldSnapshot.updateTime } : { exists: false };
  const fieldPaths = options.patch ? Object.keys(data)
    : [...new Set([...(oldSnapshot ? Object.keys(oldSnapshot.data) : []), ...Object.keys(data)])];
  const write = { update, updateMask: { fieldPaths }, currentDocument };
  return write;
}

// A nested Firestore document path avoids unsafe encoding of Arabic branch names
// and gives Firestore Rules the exact same deterministic slot key.
export function bookingSlotLockPath(booking) {
  if (!plainObject(booking) || typeof booking.branch !== "string"
    || !booking.branch.trim() || booking.branch !== booking.branch.trim()
    || booking.branch.includes("/") || booking.branch === "." || booking.branch === ".."
    || !validIsoDate(booking.date) || !validTime(booking.time)) {
    throw new TypeError("Invalid booking slot key.");
  }
  return "ram_care_booking_slot_locks/" + booking.branch
    + "/dates/" + booking.date + "/times/" + booking.time;
}

export function buildBookingSlotReservationWrites(bookingId, bookingSnapshot, lockSnapshot, nextStatus, now = new Date()) {
  if (!validDocumentId(bookingId) || !bookingSnapshot?.data
    || !["مؤكد", "تم الدخول للطبيب"].includes(nextStatus)
    || !(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("Invalid booking reservation input.");
  }
  const booking = bookingSnapshot.data;
  const lockPath = bookingSlotLockPath(booking);
  const lockData = {
    bookingId,
    branch: booking.branch,
    date: booking.date,
    time: booking.time,
    active: true,
    updatedAt: now.toISOString(),
  };
  const updatedBooking = {
    ...booking,
    status: nextStatus,
    arrived: nextStatus === "تم الدخول للطبيب" ? true : booking.arrived === true,
    updatedAt: now.toISOString(),
  };
  return {
    lockPath,
    updatedBooking,
    writes: [
      makeWrite(lockPath, lockData, lockSnapshot, { createOnly: !lockSnapshot }),
      makeWrite("ram_care_bookings/" + bookingId, updatedBooking, bookingSnapshot),
    ],
  };
}

async function fsSet(env, path, data, options = {}) {
  const oldSnapshot = options.createOnly ? null : await fsGet(env, path);
  if (options.createOnly && await fsGet(env, path)) fail("already-exists", "السجل موجود بالفعل ولم يتم استبداله.", 409);
  if (!options.createOnly && options.mustExist && !oldSnapshot) fail("not-found", "السجل المطلوب غير موجود.", 404);
  const write = makeWrite(path, data, oldSnapshot, options);
  await googleJson(env, restRoot() + ":commit", { method: "POST", body: JSON.stringify({ writes: [write] }) });
  return true;
}
async function fsCommit(env, writes) {
  await googleJson(env, restRoot() + ":commit", { method: "POST", body: JSON.stringify({ writes }) });
}
function firestoreDocumentFromSnapshot(path, data, updateTime, patch = false) {
  const fields = encodeFields(data);
  const write = { update: { name: docResource(path), fields } };
  const oldFields = arguments.length > 4 && arguments[4] ? arguments[4] : {};
  const fieldPaths = patch ? Object.keys(data) : [...new Set([...Object.keys(oldFields), ...Object.keys(data)])];
  write.updateMask = { fieldPaths };
  write.currentDocument = updateTime ? { updateTime } : { exists: false };
  return write;
}
async function authUserByUid(env, uid) {
  if (!validUid(uid)) fail("invalid-argument", "معرّف الحساب غير صالح.");
  const result = await googleJson(env, "https://identitytoolkit.googleapis.com/v1/projects/" + APPROVED_PROJECT_ID + "/accounts:lookup", {
    method: "POST", body: JSON.stringify({ localId: [uid] }),
  });
  const user = (result.users || [])[0];
  if (!user) fail("not-found", "حساب Firebase المطلوب غير موجود.", 404);
  let customClaims = {};
  try { customClaims = user.customAttributes ? JSON.parse(user.customAttributes) : {}; } catch { fail("failed-precondition", "صلاحيات الحساب غير سليمة وتحتاج مراجعة."); }
  if (!customClaims || typeof customClaims !== "object" || Array.isArray(customClaims)) customClaims = {};
  return {
    uid: user.localId || uid,
    email: user.email || "",
    emailVerified: user.emailVerified === true,
    phoneNumber: user.phoneNumber || "",
    disabled: user.disabled === true,
    customClaims,
  };
}
async function authUserByEmail(env, email) {
  const result = await googleJson(env, "https://identitytoolkit.googleapis.com/v1/projects/" + APPROVED_PROJECT_ID + "/accounts:query", {
    method: "POST",
    body: JSON.stringify({ expression: [{ email }], returnUserInfo: true, limit: 10 }),
  });
  const users = result.userInfo;
  if (!Array.isArray(users)) fail("unavailable", "تعذر التحقق من حساب Firebase بأمان.", 503);
  const target = users.find((user) => normalizeEmail(user.email) === normalizeEmail(email));
  if (!target) fail("not-found", "لا يوجد حساب مسجّل بهذا البريد حتى الآن.", 404);
  let customClaims = {};
  try { customClaims = target.customAttributes ? JSON.parse(target.customAttributes) : {}; } catch { fail("failed-precondition", "صلاحيات الحساب غير سليمة وتحتاج مراجعة."); }
  return {
    uid: target.localId || target.userId,
    email: target.email || "",
    emailVerified: target.emailVerified === true,
    phoneNumber: target.phoneNumber || "",
    disabled: target.disabled === true,
    customClaims: customClaims && typeof customClaims === "object" && !Array.isArray(customClaims) ? customClaims : {},
  };
}
function hasVerifiedAuthContact(user) {
  return Boolean(user && (user.emailVerified === true
    || (typeof user.phoneNumber === "string" && /^\+[1-9]\d{7,14}$/.test(user.phoneNumber))));
}
async function authListUsers(env) {
  const all = [];
  for (let offset = 0; offset <= 5000; offset += 500) {
    const result = await googleJson(env, "https://identitytoolkit.googleapis.com/v1/projects/" + APPROVED_PROJECT_ID + "/accounts:query", {
      method: "POST",
      body: JSON.stringify({ returnUserInfo: true, limit: "500", offset: String(offset) }),
    });
    const users = result.userInfo;
    if (!Array.isArray(users)) fail("unavailable", "تعذر فحص حسابات Firebase بأمان.", 503);
    all.push(...users);
    if (users.length < 500) return all;
  }
  fail("failed-precondition", "عدد حسابات Firebase تجاوز حد الفحص الآمن؛ لم يتم تغيير أي صلاحية.", 409);
}
async function authSetClaims(env, uid, customClaims) {
  const claims = customClaims && typeof customClaims === "object" && !Array.isArray(customClaims) ? customClaims : {};
  const serialized = JSON.stringify(claims);
  if (new TextEncoder().encode(serialized).length > 1000) fail("failed-precondition", "بيانات الصلاحيات أكبر من الحد الآمن.", 400);
  await googleJson(env, "https://identitytoolkit.googleapis.com/v1/projects/" + APPROVED_PROJECT_ID + "/accounts:update", {
    method: "POST",
    body: JSON.stringify({ localId: uid, customAttributes: serialized }),
  });
}
async function authRevokeRefreshTokens(env, uid) {
  try {
    await googleJson(env, "https://identitytoolkit.googleapis.com/v1/projects/" + APPROVED_PROJECT_ID + "/accounts:update", {
      method: "POST",
      body: JSON.stringify({ localId: uid, validSince: String(Math.floor(Date.now() / 1000)) }),
    });
  } catch {}
}
export function isVerifiedAdminAccount(tokenClaims, user) {
  return tokenClaims?.admin === true
    && user?.disabled === false
    && user?.emailVerified === true
    && user?.customClaims?.admin === true;
}

async function requireCurrentAdmin(env, tokenClaims, { allowUninitializedRegistry = false } = {}) {
  const uid = tokenClaims.sub;
  if (tokenClaims.admin !== true) fail("permission-denied", "يلزم حساب مدير موثّق لتنفيذ العملية.", 403);
  const user = await authUserByUid(env, uid);
  if (!isVerifiedAdminAccount(tokenClaims, user)) {
    fail("permission-denied", "حساب المدير يجب أن يكون مفعّلًا وبريده موثّقًا وصلاحيته الحالية مؤكدة.", 403);
  }
  const marker = await fsGet(env, ADMIN_MARKER_PREFIX + uid);
  if (marker && marker.data.active !== true) fail("permission-denied", "تم إغلاق صلاحية هذا المدير.", 403);
  const registry = await fsGet(env, ADMIN_REGISTRY_PATH);
  if (!registry) {
    if (!allowUninitializedRegistry) {
      fail("failed-precondition", "يجب تهيئة سجل المديرين المعتمد قبل العمليات الإدارية.", 409);
    }
    return { uid, user };
  }
  if (registry.data.initialized !== true || !Array.isArray(registry.data.activeUids)
    || !registry.data.activeUids.includes(uid)) {
    fail("permission-denied", "الحساب غير موجود في سجل المديرين المعتمد.", 403);
  }
  if (!marker || marker.data.active !== true) {
    fail("permission-denied", "هذا المدير لا يملك علامة وصول نشطة من الخادم.", 403);
  }
  return { uid, user };
}

async function requireBookingManagementAccess(env, tokenClaims) {
  if (tokenClaims.admin === true) {
    await requireCurrentAdmin(env, tokenClaims);
    return;
  }
  const user = await authUserByUid(env, tokenClaims.sub);
  if (user.disabled || user.customClaims.admin === true || !isVerifiedOnboardingIdentity(tokenClaims, user)) {
    fail("permission-denied", "الحساب يحتاج بريدًا مؤكدًا أو رقم موبايل موثّقًا لإدارة المواعيد.", 403);
  }
  const profileDoc = await fsGet(env, USER_PROFILE_PREFIX + tokenClaims.sub);
  const profile = profileDoc?.data || {};
  if (sortedKeys(profile) !== "active,role" || profile.role !== "reception" || profile.active !== true) {
    fail("permission-denied", "تأكيد المواعيد متاح للمدير أو الاستقبال النشط فقط.", 403);
  }
  const readinessDoc = await fsGet(env, STAFF_MARKER_PATH);
  if (!readinessDoc?.data || readinessDoc.data.bookingsReady !== true) {
    fail("failed-precondition", "وصول الاستقبال للمواعيد غير معتمد بعد.", 409);
  }
}
function sortedKeys(data) {
  return Object.keys(data || {}).sort().join(",");
}
function validIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function validTime(value) {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/u.test(value);
}
function validTimestamp(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 100 && Number.isFinite(Date.parse(value));
}
function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function onlyKeys(data, allowed) {
  return plainObject(data) && Object.keys(data).every((key) => allowed.includes(key));
}
function requiredKeys(data, required) {
  return plainObject(data) && required.every((key) => Object.hasOwn(data, key));
}
function textField(data, key, max, required = false, nonEmpty = false) {
  if (!Object.hasOwn(data, key)) return !required;
  const value = data[key];
  return typeof value === "string" && value.length <= max && (!nonEmpty || value.trim().length > 0);
}
function validContact(data) {
  return onlyKeys(data, ["name", "phone", "updatedAt"]) && requiredKeys(data, ["name", "phone"])
    && textField(data, "name", 150, true, true) && textField(data, "phone", 30, true, true)
    && (!Object.hasOwn(data, "updatedAt") || validTimestamp(data.updatedAt));
}
export function validBookingRecord(data) {
  return onlyKeys(data, ["name", "phone", "branch", "visitType", "date", "time", "status", "arrived", "updatedAt", "patientId"])
    && requiredKeys(data, ["name", "phone", "branch", "visitType", "date", "time", "status"])
    && textField(data, "name", 150, true, true) && textField(data, "phone", 30, true, true)
    && textField(data, "branch", 120, true, true) && !data.branch.includes("/")
    && data.branch !== "." && data.branch !== ".."
    && textField(data, "visitType", 80, true, true)
    && validIsoDate(data.date) && validTime(data.time)
    && ["طلب أونلاين جديد", "في انتظار تأكيد الريسبشن", "مؤكد", "تم الدخول للطبيب", "ملغي"].includes(data.status)
    && (!Object.hasOwn(data, "arrived") || typeof data.arrived === "boolean")
    && (!Object.hasOwn(data, "patientId") || (validDocumentId(data.patientId) && data.patientId.length <= 512))
    && (!Object.hasOwn(data, "updatedAt") || validTimestamp(data.updatedAt));
}
export function isActiveConfirmedBooking(data) {
  return Boolean(data && data.status !== "ملغي"
    && (data.arrived === true || data.status === "مؤكد" || data.status === "تم الدخول للطبيب"));
}

function isValidBookingSlotLock(snapshot, bookingId, booking) {
  const lock = snapshot?.data;
  return Boolean(lock
    && sortedKeys(lock) === "active,bookingId,branch,date,time,updatedAt"
    && lock.active === true
    && lock.bookingId === bookingId
    && lock.branch === booking.branch
    && lock.date === booking.date
    && lock.time === booking.time
    && validTimestamp(lock.updatedAt));
}

async function updateBookingStatus(env, tokenClaims, data) {
  await requireBookingManagementAccess(env, tokenClaims);
  if (!onlyKeys(data, ["bookingId", "action"]) || !requiredKeys(data, ["bookingId", "action"])
    || !validDocumentId(data.bookingId) || data.bookingId.length > 512
    || !["confirm", "arrive", "cancel"].includes(data.action)) {
    fail("invalid-argument", "معرّف الموعد أو العملية غير صالح.");
  }

  const bookingId = data.bookingId;
  const action = data.action;
  const bookingPath = "ram_care_bookings/" + bookingId;
  const initial = await fsGet(env, bookingPath);
  if (!initial) fail("not-found", "الموعد غير موجود.", 404);
  if (!validBookingRecord(initial.data)) fail("failed-precondition", "سجل الموعد غير سليم؛ لم يتغير.", 409);
  const lockPath = bookingSlotLockPath(initial.data);

  if (action === "cancel") {
    if (initial.data.arrived === true || initial.data.status === "تم الدخول للطبيب") {
      fail("failed-precondition", "لا يمكن إلغاء موعد تم تسجيل حضور المريض فيه.", 409);
    }
    if (initial.data.status === "ملغي") return { success: true, bookingId, status: "ملغي", arrived: false, alreadyUpdated: true };
    const lock = await fsGet(env, lockPath);
    if (lock && !isValidBookingSlotLock(lock, bookingId, initial.data)) {
      fail("already-exists", "وقت الموعد مرتبط بحجز آخر؛ لم يتم تحريره.", 409);
    }
    const updatedBooking = {
      ...initial.data,
      status: "ملغي",
      arrived: false,
      updatedAt: new Date().toISOString(),
    };
    const writes = [makeWrite(bookingPath, updatedBooking, initial)];
    if (lock) writes.push({ delete: docResource(lockPath), currentDocument: { updateTime: lock.updateTime } });
    await fsCommit(env, writes);
    await safelyNotifyLinkedPatientOfBookingStatus(env, updatedBooking, bookingId);
    return { success: true, bookingId, status: "ملغي", arrived: false };
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const bookingSnapshot = attempt === 0 ? initial : await fsGet(env, bookingPath);
    if (!bookingSnapshot || !validBookingRecord(bookingSnapshot.data)) {
      fail("failed-precondition", "تعذر إعادة قراءة الموعد بأمان؛ لم يتغير.", 409);
    }
    const booking = bookingSnapshot.data;
    if (booking.status === "ملغي") fail("failed-precondition", "هذا الموعد ملغي؛ يرجى إنشاء طلبًا جديدًا بدل إعادة تفعيله.", 409);

    const attemptLockPath = bookingSlotLockPath(booking);
    const lockSnapshot = await fsGet(env, attemptLockPath);
    if (lockSnapshot && !isValidBookingSlotLock(lockSnapshot, bookingId, booking)) {
      fail("already-exists", "هذا الوقت محجوز بالفعل في الفرع والتاريخ المحددين.", 409);
    }

    const sameDate = await fsQueryEqual(env, "ram_care_bookings", "date", booking.date, 501);
    if (sameDate.length >= 501) {
      fail("resource-exhausted", "تعذر التحقق من المواعيد المؤكدة بأمان؛ لم يتغير الموعد.", 503);
    }
    const conflictingBooking = sameDate.find(({ id, data: row }) =>
      id !== bookingId && row.branch === booking.branch && row.time === booking.time
      && isActiveConfirmedBooking(row)
    );
    if (conflictingBooking) fail("already-exists", "هذا الوقت مؤكد بالفعل في الفرع المختار. يرجى اختيار وقت آخر.", 409);

    const nextStatus = action === "arrive" ? "تم الدخول للطبيب" : "مؤكد";
    if (lockSnapshot && isActiveConfirmedBooking(booking)
      && (action === "confirm" || booking.status === "تم الدخول للطبيب")) {
      return { success: true, bookingId, status: booking.status, arrived: booking.arrived === true, alreadyUpdated: true };
    }

    const reservation = buildBookingSlotReservationWrites(
      bookingId, bookingSnapshot, lockSnapshot, nextStatus, new Date(),
    );
    try {
      await fsCommit(env, reservation.writes);
      await safelyNotifyLinkedPatientOfBookingStatus(env, reservation.updatedBooking, bookingId);
      return {
        success: true,
        bookingId,
        status: reservation.updatedBooking.status,
        arrived: reservation.updatedBooking.arrived === true,
      };
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "aborted" || attempt === 1) throw error;
    }
  }
  fail("aborted", "تغيّرت حالة الموعد بالتزامن. يرجى تحديث القائمة ثم إعادة المحاولة.", 409);
}

function validMedical(data) {
  return onlyKeys(data, ["history", "diagnosis", "clinicalNotes", "updatedAt", "updatedBy"])
    && textField(data, "history", 10000) && textField(data, "diagnosis", 10000)
    && textField(data, "clinicalNotes", 10000) && textField(data, "updatedBy", 200)
    && (!Object.hasOwn(data, "updatedAt") || validTimestamp(data.updatedAt));
}
function validTreatment(data) {
  return onlyKeys(data, ["medicationPlan", "treatmentPlan", "sessionsPlan", "updatedAt", "updatedBy"])
    && textField(data, "medicationPlan", 10000) && textField(data, "treatmentPlan", 10000)
    && textField(data, "sessionsPlan", 5000) && textField(data, "updatedBy", 200)
    && (!Object.hasOwn(data, "updatedAt") || validTimestamp(data.updatedAt));
}
function validAdminPatient(data) {
  return onlyKeys(data, ["address", "age", "job", "branch", "type", "doctor", "stage", "updatedAt"])
    && requiredKeys(data, ["address", "age", "job", "branch", "type", "doctor", "stage", "updatedAt"])
    && textField(data, "address", 500, true) && textField(data, "age", 20, true)
    && textField(data, "job", 200, true) && textField(data, "branch", 160, true)
    && textField(data, "type", 160, true) && textField(data, "doctor", 200, true)
    && textField(data, "stage", 160, true) && validTimestamp(data.updatedAt);
}
function validPayment(payment) {
  if (!onlyKeys(payment, ["id", "amount", "date", "method", "reference", "note", "createdAt", "createdBy"])
    || !requiredKeys(payment, ["id", "amount", "date", "method"])) return false;
  if (!textField(payment, "id", 160, true, true) || payment.id.includes("/")
    || typeof payment.amount !== "number" || !Number.isFinite(payment.amount) || payment.amount <= 0 || payment.amount > 100000000
    || !validIsoDate(payment.date) || !textField(payment, "method", 80, true, true)
    || !textField(payment, "reference", 160) || !textField(payment, "note", 500)
    || !textField(payment, "createdBy", 160)) return false;
  return !Object.hasOwn(payment, "createdAt") || payment.createdAt === "" || validTimestamp(payment.createdAt);
}
function validFinance(data) {
  if (!onlyKeys(data, ["examFee", "medsCost", "payments", "updatedAt"])
    || !requiredKeys(data, ["examFee", "medsCost", "payments", "updatedAt"])) return false;
  if (typeof data.examFee !== "number" || !Number.isFinite(data.examFee) || data.examFee < 0
    || typeof data.medsCost !== "number" || !Number.isFinite(data.medsCost) || data.medsCost < 0
    || !Array.isArray(data.payments) || !validTimestamp(data.updatedAt)) return false;
  const seen = new Set();
  for (const payment of data.payments) {
    if (!validPayment(payment) || seen.has(payment.id)) return false;
    seen.add(payment.id);
  }
  return true;
}
function validReceptionNotes(data) {
  return onlyKeys(data, ["receptionNotes", "updatedAt"])
    && requiredKeys(data, ["receptionNotes", "updatedAt"])
    && textField(data, "receptionNotes", 5000, true)
    && validTimestamp(data.updatedAt);
}
const readinessValidators = {
  contacts: validContact,
  admin: validAdminPatient,
  medical: validMedical,
  treatment: validTreatment,
  finance: validFinance,
  receptionNotes: validReceptionNotes,
  bookings: validBookingRecord,
};
async function auditAndApproveStaffReadiness(env, claims) {
  await requireCurrentAdmin(env, claims);
  const names = {
    contacts: "ram_care_patient_contacts",
    admin: "ram_care_patient_admin",
    medical: "ram_care_patient_medical",
    treatment: "ram_care_patient_treatment",
    finance: "ram_care_patient_finance",
    receptionNotes: "ram_care_patient_reception_notes",
    bookings: "ram_care_bookings",
    legacyPatientRecords: "ram_care_patients",
  };
  const collections = {};
  try {
    const entries = await Promise.all(Object.entries(names).map(async ([key, name]) =>
      [key, await fsList(env, name, 5000)]));
    for (const [key, result] of entries) collections[key] = result;
  } catch {
    try {
      await fsSet(env, STAFF_MARKER_PATH, { contactsReady: false, bookingsReady: false, medicalReady: false, treatmentReady: false });
    } catch {}
    fail("unavailable", "تعذر فحص البيانات بأمان؛ تم إغلاق وصول الموظفين.", 503);
  }
  const overLimit = Object.values(collections).some((item) => item.overLimit);
  if (overLimit) {
    await fsSet(env, STAFF_MARKER_PATH, { contactsReady: false, bookingsReady: false, medicalReady: false, treatmentReady: false });
    return {
      approved: false,
      reason: "collection_over_audit_limit",
      counts: Object.fromEntries(Object.entries(collections).map(([key, value]) => [key, value.count])),
      message: "تجاوزت مجموعة حد الفحص الآمن، لذلك يظل وصول الموظفين مغلقًا.",
    };
  }
  const groups = ["contacts", "admin", "medical", "treatment", "finance", "receptionNotes", "bookings"];
  const counts = Object.fromEntries(groups.map((group) => [group, collections[group].rows.length]));
  counts.legacyPatientRecords = collections.legacyPatientRecords.rows.length;
  const invalid = Object.fromEntries(groups.map((group) => [
    group, collections[group].rows.reduce((total, row) => total + (readinessValidators[group](row.data) ? 0 : 1), 0),
  ]));
  const splitGroups = ["contacts", "admin", "medical", "treatment", "finance", "receptionNotes"];
  const ids = Object.fromEntries(splitGroups.map((group) => [group, new Set(collections[group].rows.map((row) => row.id))]));
  const allIds = new Set(splitGroups.flatMap((group) => [...ids[group]]));
  const incompletePatientSplits = [...allIds].filter((id) => splitGroups.some((group) => !ids[group].has(id))).length;
  const noPatientRecords = splitGroups.every((group) => counts[group] === 0) && counts.legacyPatientRecords === 0;
  const schemasValid = Object.values(invalid).every((value) => value === 0);
  const cleanLaunchReady = noPatientRecords && counts.bookings === 0 && schemasValid && incompletePatientSplits === 0;
  const populatedStoreReady = counts.contacts > 0 && schemasValid && incompletePatientSplits === 0 && counts.legacyPatientRecords === 0;
  const approved = cleanLaunchReady || populatedStoreReady;
  const marker = { contactsReady: approved, bookingsReady: approved, medicalReady: approved, treatmentReady: approved };
  await fsSet(env, STAFF_MARKER_PATH, marker);
  return { approved, cleanLaunchReady, counts, invalid, incompletePatientSplits, marker,
    message: approved ? "اجتاز فحص سلامة البيانات." : "فشل فحص سلامة البيانات؛ يظل وصول الموظفين مغلقًا." };
}
function validSessionRecord(id, data) {
  const allowed = ["id", "patientName", "type", "price", "doctor", "doctorUid", "docPercent", "docShare", "date", "status", "updatedAt"];
  return onlyKeys(data, allowed) && requiredKeys(data, allowed) && data.id === id && validDocumentId(data.id)
    && data.id.length <= 160 && typeof data.patientName === "string" && data.patientName.trim().length > 0 && data.patientName.length <= 150
    && typeof data.type === "string" && data.type.trim().length > 0 && data.type.length <= 160
    && typeof data.doctor === "string" && data.doctor.trim().length > 0 && data.doctor.length <= 200
    && validUid(data.doctorUid) && validIsoDate(data.date) && ["لم تتم بعد", "تمت"].includes(data.status)
    && validTimestamp(data.updatedAt)
    && typeof data.price === "number" && Number.isFinite(data.price) && data.price >= 0 && data.price <= 100000000
    && typeof data.docPercent === "number" && Number.isFinite(data.docPercent) && data.docPercent >= 0 && data.docPercent <= 100
    && typeof data.docShare === "number" && Number.isFinite(data.docShare) && data.docShare >= 0 && data.docShare <= 100000000
    && data.docShare === Math.round(data.price * data.docPercent / 100);
}
async function auditAndApproveSessionDoctors(env, claims) {
  await requireCurrentAdmin(env, claims);
  let result;
  try { result = await fsList(env, "ram_care_sessions", 5000); }
  catch {
    try { await fsSet(env, SESSION_MARKER_PATH, { sessionsReady: false, invalidCount: 1, sessionsCount: 0 }); } catch {}
    fail("unavailable", "تعذر فحص الجلسات؛ يظل وصول أطباء الجلسات مغلقًا.", 503);
  }
  let invalidCount = 0;
  if (result.overLimit) {
    invalidCount = result.count - 5000;
  } else {
    const users = new Map();
    for (const session of result.rows) {
      if (!validSessionRecord(session.id, session.data)) { invalidCount += 1; continue; }
      const uid = session.data.doctorUid;
      let userPromise = users.get(uid);
      if (!userPromise) {
        userPromise = (async () => {
          const profile = await fsGet(env, USER_PROFILE_PREFIX + uid);
          const user = await authUserByUid(env, uid);
          return { profile: profile?.data || {}, user };
        })();
        users.set(uid, userPromise);
      }
      try {
        const account = await userPromise;
        if (sortedKeys(account.profile) !== "active,role" || account.profile.role !== "session_doctor" || account.profile.active !== true
          || account.user.disabled || !hasVerifiedAuthContact(account.user) || account.user.customClaims.admin === true) invalidCount += 1;
      } catch { invalidCount += 1; }
    }
  }
  const sessionsReady = !result.overLimit && invalidCount === 0;
  const marker = { sessionsReady, invalidCount, sessionsCount: result.count };
  await fsSet(env, SESSION_MARKER_PATH, marker);
  return { approved: sessionsReady, sessionsCount: result.count, invalidCount,
    message: sessionsReady ? "تم اعتماد سجلات أطباء الجلسات." : "وصول أطباء الجلسات يظل مغلقًا حتى إصلاح السجلات." };
}
async function linkPatientAccountToRecord(env, claims, data) {
  await requireCurrentAdmin(env, claims);
  const email = normalizeEmail(data.email);
  const patientId = data.patientId;
  if (!emailPattern.test(email) || email.length > 254) fail("invalid-argument", "يرجى إدخال بريد مريض صالح.");
  if (!validDocumentId(patientId)) fail("invalid-argument", "معرّف ملف المريض غير صالح.");
  const contact = await fsGet(env, "ram_care_patient_contacts/" + patientId);
  if (!contact) fail("not-found", "ملف المريض المحدد غير موجود.", 404);
  if (typeof contact.data.name !== "string" || !contact.data.name.trim()
    || typeof contact.data.phone !== "string" || !contact.data.phone.trim()) {
    fail("failed-precondition", "بيانات اتصال المريض غير مكتملة.");
  }
  const user = await authUserByEmail(env, email);
  if (user.disabled || user.customClaims.admin === true || !user.emailVerified || user.uid === claims.sub) {
    fail("failed-precondition", "حساب المريض يجب أن يكون مفعّلًا ومؤكد البريد وألا يكون حساب مدير أو الحساب الحالي.");
  }
  const path = USER_PROFILE_PREFIX + user.uid;
  const existing = await fsGet(env, path);
  if (existing) {
    const profile = existing.data;
    if (profile.role !== "patient") fail("already-exists", "الحساب مرتبط بدور موظف ولا يمكن تحويله إلى مريض هنا.", 409);
    if (sortedKeys(profile) !== "active,patientId,role") fail("failed-precondition", "ملف الحساب يحتوي حقولًا غير متوقعة ويحتاج مراجعة.");
    if (profile.patientId !== patientId) fail("already-exists", "الحساب مرتبط بملف مريض آخر.", 409);
    if (profile.active !== true) fail("failed-precondition", "بوابة هذا المريض معطّلة وتحتاج مراجعة.");
    return { linked: true, alreadyLinked: true, patientId };
  }
  await fsSet(env, path, { role: "patient", active: true, patientId }, { createOnly: true });
  return { linked: true, alreadyLinked: false, patientId };
}
async function linkStaffAccountToRole(env, claims, data) {
  await requireCurrentAdmin(env, claims);
  const email = normalizeEmail(data.email);
  const role = data.role;
  if (!emailPattern.test(email) || email.length > 254) fail("invalid-argument", "يرجى إدخال بريد موظف صالح.");
  if (typeof role !== "string" || !STAFF_ROLES.has(role)) fail("invalid-argument", "يرجى اختيار دور موظف مدعوم.");
  if (role === "session_doctor") {
    const marker = await fsGet(env, SESSION_MARKER_PATH);
    if (!marker || marker.data.sessionsReady !== true || marker.data.invalidCount !== 0
      || !Number.isInteger(marker.data.sessionsCount) || marker.data.sessionsCount < 0) {
      fail("failed-precondition", "يجب اجتياز فحص سجلات الجلسات قبل تعيين دور طبيب الجلسات.", 409);
    }
  }
  const user = await authUserByEmail(env, email);
  if (user.disabled || user.customClaims.admin === true || !user.emailVerified || user.uid === claims.sub) {
    fail("failed-precondition", "حساب الموظف يجب أن يكون مفعّلًا ومؤكد البريد وألا يكون مديرًا أو الحساب الحالي.");
  }
  const path = USER_PROFILE_PREFIX + user.uid;
  const existing = await fsGet(env, path);
  if (existing) {
    const profile = existing.data;
    if (sortedKeys(profile) !== "active,role" || !STAFF_ROLES.has(profile.role) || typeof profile.active !== "boolean") {
      fail("failed-precondition", "ملف الحساب غير متوافق أو غير سليم؛ لم يتغير الدور.");
    }
    if (profile.role !== role) fail("already-exists", "الحساب له دور آخر بالفعل؛ يرجى مراجعة الدور صراحة قبل تغييره.", 409);
    if (profile.active !== true) fail("failed-precondition", "حساب الموظف معطّل ويحتاج مراجعة قبل إعادة التفعيل.");
    return { assigned: true, alreadyAssigned: true, role, uid: user.uid };
  }
  await fsSet(env, path, { role, active: true }, { createOnly: true });
  return { assigned: true, alreadyAssigned: false, role, uid: user.uid };
}
const ONBOARDING_CODES_PREFIX = "ram_care_onboarding_codes/";
const ONBOARDING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DEFAULT_INVITE_EXPIRY_HOURS = 168; // 7 days
const MAX_INVITE_EXPIRY_HOURS = 720; // 30 days

function normalizeOnboardingCode(raw) {
  if (typeof raw !== "string") return "";
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function validateOnboardingCodeFormat(raw) {
  const normalized = normalizeOnboardingCode(raw);
  // Accepts RAM + 12 unambiguous chars (e.g. RAM-XXXX-XXXX-XXXX)
  if (!/^RAM[A-HJ-NP-Z2-9]{12}$/.test(normalized)) return null;
  return normalized;
}

function generateOnboardingCode() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let body = "";
  for (let i = 0; i < 12; i += 1) {
    body += ONBOARDING_ALPHABET[bytes[i] % ONBOARDING_ALPHABET.length];
  }
  return "RAM-" + body.slice(0, 4) + "-" + body.slice(4, 8) + "-" + body.slice(8, 12);
}

async function hashOnboardingCode(raw) {
  const normalized = validateOnboardingCodeFormat(raw);
  if (!normalized) fail("invalid-argument", "صيغة رمز الدعوة غير صالحة. يجب أن يبدأ الرمز بـ RAM- ويتبع بـ 12 خانة.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("ram-clinics-onboarding-v1:" + normalized));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safeExpiryIso(rawHours) {
  const hours = rawHours == null ? DEFAULT_INVITE_EXPIRY_HOURS : Number(rawHours);
  if (!Number.isFinite(hours) || hours < 1 || hours > MAX_INVITE_EXPIRY_HOURS) {
    fail("invalid-argument", "مدة صلاحية رمز الدعوة يجب أن تكون بين ساعة واحدة و 30 يومًا.");
  }
  return new Date(Date.now() + Math.floor(hours) * 60 * 60 * 1000).toISOString();
}

async function createPatientInviteCode(env, claims, data) {
  await requireCurrentAdmin(env, claims);
  const patientId = data.patientId;
  if (!validDocumentId(patientId)) fail("invalid-argument", "معرّف ملف المريض غير صالح.");
  const contact = await fsGet(env, "ram_care_patient_contacts/" + patientId);
  if (!contact) fail("not-found", "ملف المريض المحدد غير موجود.", 404);
  if (typeof contact.data.name !== "string" || !contact.data.name.trim()
    || typeof contact.data.phone !== "string" || !contact.data.phone.trim()) {
    fail("failed-precondition", "بيانات اتصال المريض غير مكتملة.");
  }
  let boundEmail = "";
  if (data.email != null && String(data.email).trim() !== "") {
    boundEmail = normalizeEmail(data.email);
    if (!emailPattern.test(boundEmail) || boundEmail.length > 254) {
      fail("invalid-argument", "صيغة البريد الإلكتروني المربوط بالرمز غير صالحة.");
    }
  }
  const expiresAt = safeExpiryIso(data.expiresInHours);
  const code = generateOnboardingCode();
  const codeHash = await hashOnboardingCode(code);
  const nowIso = new Date().toISOString();
  await fsSet(env, ONBOARDING_CODES_PREFIX + codeHash, {
    type: "patient",
    patientId,
    boundEmail,
    used: false,
    usedByUid: "",
    usedAt: "",
    createdByUid: claims.sub,
    createdAt: nowIso,
    expiresAt,
  }, { createOnly: true });
  return {
    created: true,
    type: "patient",
    patientId,
    code,
    expiresAt,
    boundEmail: boundEmail || null,
    message: "تم إنشاء رمز ربط المريض بنجاح. يُستخدم الرمز مرة واحدة فقط.",
  };
}

function isVerifiedPhoneIdentity(claims, user) {
  return Boolean(claims && typeof claims.phone_number === "string"
    && /^\+[1-9]\d{7,14}$/.test(claims.phone_number)
    && user && user.phoneNumber === claims.phone_number);
}
function isVerifiedOnboardingIdentity(claims, user) {
  return Boolean((claims?.email_verified === true && user?.emailVerified === true)
    || isVerifiedPhoneIdentity(claims, user));
}
async function redeemPatientInviteCode(env, claims, data) {
  const codeHash = await hashOnboardingCode(data.code);
  const user = await authUserByUid(env, claims.sub);
  const emailVerified = claims.email_verified === true && user.emailVerified === true;
  if (!isVerifiedOnboardingIdentity(claims, user)) {
    fail("failed-precondition", "يرجى تأكيد البريد الإلكتروني أو التحقق من رقم الموبايل أولًا قبل تفعيل رمز الربط.", 409);
  }
  if (user.disabled || user.customClaims.admin === true) {
    fail("permission-denied", "هذا الحساب غير مؤهل للربط بملف مريض.", 403);
  }
  const codePath = ONBOARDING_CODES_PREFIX + codeHash;
  const codeDoc = await fsGet(env, codePath);
  if (!codeDoc) fail("not-found", "رمز الربط غير صحيح أو غير موجود.", 404);
  const record = codeDoc.data || {};
  if (record.type !== "patient" || !validDocumentId(record.patientId)) {
    fail("failed-precondition", "رمز الدعوة هذا ليس مخصصًا لربط ملف مريض.", 409);
  }
  if (record.used === true) {
    fail("already-exists", "تم استخدام رمز الربط هذا مسبقًا. يرجى طلب رمز جديد من الاستقبال.", 409);
  }
  const expiresMs = Date.parse(record.expiresAt || "");
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    fail("failed-precondition", "انتهت صلاحية رمز الربط. يرجى طلب رمز جديد من الاستقبال.", 409);
  }
  const userEmail = normalizeEmail(user.email);
  if (record.boundEmail && (!emailVerified || normalizeEmail(record.boundEmail) !== userEmail)) {
    fail("permission-denied", "رمز الربط مخصص لبريد إلكتروني مؤكد. يجب استخدام الحساب المرتبط بذلك البريد.", 403);
  }
  const contact = await fsGet(env, "ram_care_patient_contacts/" + record.patientId);
  if (!contact) fail("not-found", "ملف المريض المرتبط بالرمز غير موجود حاليًا.", 404);
  const profilePath = USER_PROFILE_PREFIX + user.uid;
  const existingProfile = await fsGet(env, profilePath);
  if (existingProfile) {
    const profile = existingProfile.data || {};
    if (profile.role !== "patient") {
      fail("already-exists", "الحساب مرتبط بدور موظف ولا يمكن تحويله إلى حساب مريض.", 409);
    }
    if (profile.patientId !== record.patientId) {
      fail("already-exists", "الحساب مرتبط بالفعل بملف مريض آخر.", 409);
    }
    fail("already-exists", "الحساب مرتبط بهذا الملف مسبقًا.", 409);
  }
  const profilesForPatient = await fsQueryEqual(env, "ram_care_users", "patientId", record.patientId, 1);
  if (profilesForPatient.length) {
    fail("already-exists", "ملف المريض مرتبط بحساب آخر بالفعل. سجّل الدخول بالحساب القديم واربط الموبايل من الملف الشخصي بدل إنشاء حساب جديد.", 409);
  }
  // A create-only link marker makes duplicate account linking race-safe: only one UID can claim a patientId.
  const patientLinkPath = "ram_care_patient_account_links/" + record.patientId;
  const existingPatientLink = await fsGet(env, patientLinkPath);
  if (existingPatientLink) {
    fail("already-exists", "ملف المريض مرتبط بحساب آخر بالفعل. سجّل الدخول بالحساب القديم واربط الموبايل من الملف الشخصي بدل إنشاء حساب جديد.", 409);
  }
  const nowIso = new Date().toISOString();
  await fsCommit(env, [
    makeWrite(codePath, { ...record, used: true, usedByUid: user.uid, usedAt: nowIso }, codeDoc, { mustExist: true }),
    makeWrite(profilePath, { role: "patient", active: true, patientId: record.patientId }, null, { createOnly: true }),
    makeWrite(patientLinkPath, { patientId: record.patientId, uid: user.uid, createdAt: nowIso }, null, { createOnly: true }),
  ]);
  return {
    linked: true,
    patientId: record.patientId,
    message: "تم ربط الحساب بملف المريض بنجاح.",
  };
}

async function createStaffInviteCode(env, claims, data) {
  await requireCurrentAdmin(env, claims);
  const role = data.role;
  if (typeof role !== "string" || !STAFF_ROLES.has(role)) {
    fail("invalid-argument", "يرجى اختيار دور موظف مدعوم.");
  }
  if (role === "session_doctor") {
    const marker = await fsGet(env, SESSION_MARKER_PATH);
    if (!marker || marker.data.sessionsReady !== true || marker.data.invalidCount !== 0
      || !Number.isInteger(marker.data.sessionsCount) || marker.data.sessionsCount < 0) {
      fail("failed-precondition", "يجب اجتياز فحص سجلات الجلسات قبل إنشاء دعوة طبيب جلسات.", 409);
    }
  }
  let boundEmail = "";
  if (data.email != null && String(data.email).trim() !== "") {
    boundEmail = normalizeEmail(data.email);
    if (!emailPattern.test(boundEmail) || boundEmail.length > 254) {
      fail("invalid-argument", "صيغة البريد الإلكتروني المربوط بالدعوة غير صالحة.");
    }
  }
  const expiresAt = safeExpiryIso(data.expiresInHours);
  const code = generateOnboardingCode();
  const codeHash = await hashOnboardingCode(code);
  const nowIso = new Date().toISOString();
  await fsSet(env, ONBOARDING_CODES_PREFIX + codeHash, {
    type: "staff",
    role,
    boundEmail,
    used: false,
    usedByUid: "",
    usedAt: "",
    createdByUid: claims.sub,
    createdAt: nowIso,
    expiresAt,
  }, { createOnly: true });
  return {
    created: true,
    type: "staff",
    role,
    code,
    expiresAt,
    boundEmail: boundEmail || null,
    message: "تم إنشاء رمز دعوة الموظف بنجاح. يُستخدم الرمز مرة واحدة فقط.",
  };
}

async function redeemStaffInviteCode(env, claims, data) {
  const codeHash = await hashOnboardingCode(data.code);
  const user = await authUserByUid(env, claims.sub);
  const emailVerified = claims.email_verified === true && user.emailVerified === true;
  if (!isVerifiedOnboardingIdentity(claims, user)) {
    fail("failed-precondition", "يرجى تأكيد البريد الإلكتروني أو التحقق من رقم الموبايل أولًا قبل تفعيل رمز الدعوة.", 409);
  }
  if (user.disabled || user.customClaims.admin === true) {
    fail("permission-denied", "هذا الحساب غير مؤهل لتفعيل صلاحية موظف.", 403);
  }
  const codePath = ONBOARDING_CODES_PREFIX + codeHash;
  const codeDoc = await fsGet(env, codePath);
  if (!codeDoc) fail("not-found", "رمز الدعوة غير صحيح أو غير موجود.", 404);
  const record = codeDoc.data || {};
  if (record.type !== "staff" || typeof record.role !== "string" || !STAFF_ROLES.has(record.role)) {
    fail("failed-precondition", "رمز الدعوة هذا ليس مخصصًا لتفعيل حساب موظف.", 409);
  }
  if (record.used === true) {
    fail("already-exists", "تم استخدام رمز الدعوة هذا مسبقًا. يرجى طلب رمز جديد من المدير.", 409);
  }
  const expiresMs = Date.parse(record.expiresAt || "");
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    fail("failed-precondition", "انتهت صلاحية رمز الدعوة. يرجى طلب رمز جديد من المدير.", 409);
  }
  const userEmail = normalizeEmail(user.email);
  if (record.boundEmail && (!emailVerified || normalizeEmail(record.boundEmail) !== userEmail)) {
    fail("permission-denied", "رمز الدعوة مخصص لبريد إلكتروني مؤكد. يجب استخدام الحساب المرتبط بذلك البريد.", 403);
  }
  if (record.role === "session_doctor") {
    const marker = await fsGet(env, SESSION_MARKER_PATH);
    if (!marker || marker.data.sessionsReady !== true || marker.data.invalidCount !== 0
      || !Number.isInteger(marker.data.sessionsCount) || marker.data.sessionsCount < 0) {
      fail("failed-precondition", "يجب اجتياز فحص سجلات الجلسات قبل تفعيل دور طبيب الجلسات.", 409);
    }
  }
  const profilePath = USER_PROFILE_PREFIX + user.uid;
  const existingProfile = await fsGet(env, profilePath);
  if (existingProfile) {
    fail("already-exists", "الحساب مرتبط بدور سابق بالفعل؛ يلزم مراجعة المدير قبل أي تغيير.", 409);
  }
  const nowIso = new Date().toISOString();
  // Role comes strictly from the server-stored invite record, never from client input.
  await fsCommit(env, [
    makeWrite(codePath, { ...record, used: true, usedByUid: user.uid, usedAt: nowIso }, codeDoc, { mustExist: true }),
    makeWrite(profilePath, { role: record.role, active: true }, null, { createOnly: true }),
  ]);
  return {
    assigned: true,
    role: record.role,
    uid: user.uid,
    message: "تم تفعيل صلاحية الموظف بنجاح.",
  };
}

async function listMyPatientBookings(env, claims) {
  const user = await authUserByUid(env, claims.sub);
  if (user.disabled || user.customClaims.admin === true || !isVerifiedOnboardingIdentity(claims, user)) {
    fail("failed-precondition", "يرجى تأكيد البريد الإلكتروني أو التحقق من رقم الموبايل قبل عرض المواعيد.", 409);
  }
  const profileDoc = await fsGet(env, USER_PROFILE_PREFIX + claims.sub);
  if (!profileDoc) fail("permission-denied", "هذا الحساب غير مرتبط بملف مريض.", 403);
  const profile = profileDoc.data;
  if (sortedKeys(profile) !== "active,patientId,role" || profile.role !== "patient" || profile.active !== true
    || !validDocumentId(profile.patientId)) fail("permission-denied", "هذا الحساب ليس له ملف مريض نشط.", 403);
  const results = await fsQueryEqual(env, "ram_care_bookings", "patientId", profile.patientId, 100);
  const bookings = results.filter((row) => {
    const data = row.data;
    return validBookingRecord(data) && data.patientId === profile.patientId;
  }).map((row) => ({
    id: row.id, branch: row.data.branch, visitType: row.data.visitType,
    date: row.data.date, time: row.data.time, status: row.data.status,
  })).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  return { bookings, count: bookings.length, limited: results.length >= 100 };
}
async function requireSessionDoctor(env, claims) {
  if (claims.admin === true) fail("permission-denied", "يلزم حساب طبيب جلسات نشط.", 403);
  const user = await authUserByUid(env, claims.sub);
  if (user.disabled || !isVerifiedOnboardingIdentity(claims, user) || user.customClaims.admin === true) {
    fail("permission-denied", "الحساب غير مؤهل للوصول إلى جلسات الطبيب.", 403);
  }
  const profileDoc = await fsGet(env, USER_PROFILE_PREFIX + claims.sub);
  const readinessDoc = await fsGet(env, SESSION_MARKER_PATH);
  const profile = profileDoc?.data || {};
  if (sortedKeys(profile) !== "active,role" || profile.role !== "session_doctor" || profile.active !== true) {
    fail("permission-denied", "الحساب ليس له دور طبيب جلسات نشط.", 403);
  }
  const readiness = readinessDoc?.data || {};
  if (readiness.sessionsReady !== true || readiness.invalidCount !== 0 || !Number.isInteger(readiness.sessionsCount) || readiness.sessionsCount < 0) {
    fail("failed-precondition", "الوصول مغلق حتى اجتياز فحص الجلسات.", 409);
  }
  return claims.sub;
}
async function listMyAssignedSessions(env, claims) {
  const uid = await requireSessionDoctor(env, claims);
  const rows = await fsQueryEqual(env, "ram_care_sessions", "doctorUid", uid, 1001);
  if (rows.length > 1000) fail("resource-exhausted", "عدد الجلسات كبير؛ يلزم تفعيل التصفح بالصفحات.", 429);
  const sessions = [];
  for (const row of rows) {
    if (row.data.doctorUid !== uid || !validSessionRecord(row.id, row.data)) {
      fail("failed-precondition", "أحد سجلات الجلسات غير سليم؛ تم إيقاف الوصول.", 409);
    }
    sessions.push({ id: row.id, patientName: row.data.patientName, type: row.data.type, date: row.data.date, status: row.data.status });
  }
  sessions.sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id));
  return { sessions };
}
async function updateMyAssignedSessionStatus(env, claims, data) {
  const uid = await requireSessionDoctor(env, claims);
  if (!plainObject(data) || Object.keys(data).some((key) => !["sessionId", "status"].includes(key))
    || !validDocumentId(data.sessionId) || data.sessionId.length > 160
    || !["تمت", "لم تتم بعد"].includes(data.status)) {
    fail("invalid-argument", "معرّف الجلسة أو الحالة غير صالح.");
  }
  const path = "ram_care_sessions/" + data.sessionId;
  const existing = await fsGet(env, path);
  if (!existing) fail("not-found", "الجلسة غير موجودة.", 404);
  if (existing.data.doctorUid !== uid) fail("permission-denied", "الجلسة غير مرتبطة بحسابك.", 403);
  if (!validSessionRecord(data.sessionId, existing.data)) fail("failed-precondition", "سجل الجلسة غير سليم؛ يرجى مراجعة المدير.");
  await fsCommit(env, [firestoreDocumentFromSnapshot(path, {
    status: data.status,
    updatedAt: new Date().toISOString(),
  }, existing.updateTime, true)]);
  return { session: {
    id: data.sessionId, patientName: existing.data.patientName, type: existing.data.type,
    date: existing.data.date, status: data.status,
  } };
}
async function createManagerCandidate(env, claims, data) {
  const actor = await requireCurrentAdmin(env, claims);
  const registry = await requireInitializedManagerRegistry(env, actor.uid);
  const email = normalizeEmail(data.email);
  if (!emailPattern.test(email) || email.length > 254) fail("invalid-argument", "يرجى إدخال بريدًا إلكترونيًا صالحًا.");
  const user = await authUserByEmail(env, email);
  if (user.disabled || !user.emailVerified || !user.email || normalizeEmail(user.email) !== email || user.customClaims.admin === true) {
    fail("failed-precondition", "يجب أن يكون حساب المالك موجودًا ومفعّلًا ومؤكد البريد وألا يكون مديرًا قائمًا.");
  }
  if (await fsGet(env, USER_PROFILE_PREFIX + user.uid)) fail("failed-precondition", "للحساب دور موظف أو مريض؛ يرجى استخدام حساب مدير منفصل.");
  if (await fsGet(env, CANDIDATE_PREFIX + user.uid)) fail("already-exists", "يوجد ترشيح سابق لهذا الحساب.", 409);
  await fsSet(env, CANDIDATE_PREFIX + user.uid, { email, createdBy: actor.uid, status: "pending" }, { createOnly: true });
  return { uid: user.uid, email, activated: false, awaitingManagerApproval: true };
}
async function grantManagerRole(env, claims, data) {
  const actor = await requireCurrentAdmin(env, claims);
  let registry = await requireInitializedManagerRegistry(env, actor.uid);
  const uid = data.uid;
  if (!validUid(uid) || uid === actor.uid) fail("invalid-argument", "يرجى اختيار حساب مرشح مختلفًا وصالحًا.");
  const target = await authUserByUid(env, uid);
  if (!target.email || target.disabled || !target.emailVerified) fail("failed-precondition", "يجب تأكيد بريد المرشح وأن يكون حسابه مفعّلًا.");
  if (target.customClaims.admin === true) fail("already-exists", "هذا الحساب لديه صلاحية مدير بالفعل.", 409);
  const candidatePath = CANDIDATE_PREFIX + uid;
  const candidateDoc = await fsGet(env, candidatePath);
  const candidate = candidateDoc?.data;
  if (!candidate || candidate.status !== "pending" || typeof candidate.createdBy !== "string"
    || candidate.email !== normalizeEmail(target.email)) fail("failed-precondition", "لا يمكن منح الصلاحية إلا لمرشح مُسجّل ومؤكد من مسار التسليم الآمن.");
  if (await fsGet(env, USER_PROFILE_PREFIX + uid)) fail("failed-precondition", "للحساب ملف موظف أو مريض؛ يرجى استخدام حساب مدير منفصل.");
  if (!Array.isArray(registry.data.activeUids) || registry.data.activeUids.includes(uid)) {
    fail("already-exists", "الحساب موجود بالفعل في سجل المديرين.", 409);
  }
  if (!registry.data.activeUids.includes(candidate.createdBy)) fail("failed-precondition", "المدير الذي رشّح الحساب لم يعد نشطًا.");
  const markerPath = ADMIN_MARKER_PREFIX + uid;
  if (await fsGet(env, markerPath)) fail("failed-precondition", "يوجد مؤشر وصول سابق لهذا الحساب؛ يلزم مراجعته قبل منحه الصلاحية.");
  const registryUpdated = { initialized: true, activeUids: [...registry.data.activeUids, uid], updatedAt: new Date().toISOString() };
  await fsCommit(env, [
    makeWrite(ADMIN_REGISTRY_PATH, registryUpdated, registry),
    makeWrite(markerPath, { active: true }, null, { createOnly: true }),
    makeWrite(candidatePath, { ...candidate, status: "granted" }, candidateDoc),
  ]);
  try {
    await authSetClaims(env, uid, { ...(target.customClaims || {}), admin: true });
  } catch {
    try {
      const latestRegistry = await fsGet(env, ADMIN_REGISTRY_PATH);
      const latestMarker = await fsGet(env, markerPath);
      const latestCandidate = await fsGet(env, candidatePath);
      if (latestRegistry && latestMarker && latestMarker.data.active === true
        && latestRegistry.data.activeUids.includes(uid) && latestCandidate?.data.status === "granted") {
        const rollbackRegistry = { initialized: true, activeUids: latestRegistry.data.activeUids.filter((item) => item !== uid), updatedAt: new Date().toISOString() };
        await fsCommit(env, [
          makeWrite(ADMIN_REGISTRY_PATH, rollbackRegistry, latestRegistry),
          makeWrite(markerPath, { active: false }, latestMarker),
          makeWrite(candidatePath, { ...latestCandidate.data, status: "pending" }, latestCandidate),
        ]);
      }
    } catch {}
    fail("unavailable", "تعذر إكمال منح صلاحية المدير. أُغلقت علامة الوصول احتياطيًا إن أمكن؛ يرجى إعادة الفحص قبل المحاولة.", 503);
  }
  return { success: true, uid, email: target.email, role: "admin" };
}
async function revokeManagerRole(env, claims, data) {
  const actor = await requireCurrentAdmin(env, claims);
  const uid = data.uid;
  if (!validUid(uid) || uid === actor.uid) fail("failed-precondition", "لا يمكن سحب صلاحيتك من هذه الشاشة.");
  const target = await authUserByUid(env, uid);
  const registryDoc = await fsGet(env, ADMIN_REGISTRY_PATH);
  const markerPath = ADMIN_MARKER_PREFIX + uid;
  const markerDoc = await fsGet(env, markerPath);
  const activeUids = registryDoc?.data?.activeUids;
  if (registryDoc?.data?.initialized === true && Array.isArray(activeUids)
    && !activeUids.includes(uid) && markerDoc?.data?.active === false) {
    if (target.customClaims.admin === true) {
      const remainingClaims = { ...(target.customClaims || {}) };
      delete remainingClaims.admin;
      await authSetClaims(env, uid, remainingClaims);
      await authRevokeRefreshTokens(env, uid);
    }
    return { success: true, uid, email: target.email || "", role: "unassigned", alreadyRevoked: true };
  }
  if (target.customClaims.admin !== true) fail("failed-precondition", "الحساب المحدد ليس مديرًا.");
  if (!registryDoc || registryDoc.data.initialized !== true || !Array.isArray(activeUids)) {
    fail("failed-precondition", "سجل المديرين غير مهيّأ؛ يلزم فحص الوصول يدويًا قبل السحب.", 409);
  }
  if (!activeUids.includes(actor.uid)) fail("permission-denied", "الحساب الحالي غير نشط في سجل المديرين.", 403);
  if (!activeUids.includes(uid)) fail("failed-precondition", "المدير المحدد غير نشط في السجل.");
  if (markerDoc && markerDoc.data.active !== true) fail("failed-precondition", "تم إغلاق وصول هذا المدير بالفعل.");
  const remaining = activeUids.filter((item) => item !== uid);
  if (!remaining.length) fail("failed-precondition", "يجب الإبقاء على مدير نشط واحد على الأقل.", 409);
  await fsCommit(env, [
    makeWrite(ADMIN_REGISTRY_PATH, { initialized: true, activeUids: remaining, updatedAt: new Date().toISOString() }, registryDoc),
    makeWrite(markerPath, { active: false }, markerDoc),
  ]);
  const remainingClaims = { ...(target.customClaims || {}) };
  delete remainingClaims.admin;
  try {
    await authSetClaims(env, uid, remainingClaims);
    await authRevokeRefreshTokens(env, uid);
  } catch {
    fail("unavailable", "تم إغلاق وصول Firestore، لكن تنظيف مطالبة Auth لم يكتمل؛ يرجى إعادة محاولة السحب.", 503);
  }
  return { success: true, uid, email: target.email || "", role: "unassigned" };
}
async function initializeManagerRegistry(env, claims, data) {
  const actor = await requireCurrentAdmin(env, claims, { allowUninitializedRegistry: true });
  const managerUids = data.managerUids;
  if (!Array.isArray(managerUids) || managerUids.length < 1 || managerUids.length > 20
    || managerUids.some((uid) => !validUid(uid)) || new Set(managerUids).size !== managerUids.length
    || !managerUids.includes(actor.uid)) fail("invalid-argument", "قدّمي قائمة UID فريدة تضم حساب المدير الحالي (من 1 إلى 20).");
  const verified = [];
  for (const uid of managerUids) {
    const user = await authUserByUid(env, uid);
    if (user.disabled || user.customClaims.admin !== true || !user.emailVerified) {
      fail("failed-precondition", "كل حساب مدرج يجب أن يكون مديرًا قائمًا مفعّلًا ومؤكد البريد.");
    }
    verified.push(uid);
  }
  if (await fsGet(env, ADMIN_REGISTRY_PATH)) fail("already-exists", "تم إنشاء سجل المديرين بالفعل؛ التهيئة لا تُكرر.", 409);
  const writes = [makeWrite(ADMIN_REGISTRY_PATH, { initialized: true, activeUids: verified, updatedAt: new Date().toISOString() }, null, { createOnly: true })];
  for (const uid of verified) {
    const markerPath = ADMIN_MARKER_PREFIX + uid;
    const marker = await fsGet(env, markerPath);
    if (marker && marker.data.active !== true) fail("failed-precondition", "أحد الحسابات المدرجة لديه علامة وصول مغلقة؛ يلزم مراجعتها.");
    if (!marker) writes.push(makeWrite(markerPath, { active: true }, null, { createOnly: true }));
  }
  await fsCommit(env, writes);
  return { success: true, initialized: true, managerCount: verified.length };
}
const PRE_BOOTSTRAP_OPERATIONAL_COLLECTIONS = new Set([
  "ram_care_bookings",
  "ram_care_public_booking_limits",
  "ram_care_booking_slot_locks",
]);

export function isSafePreBootstrapCollectionSet(collectionIds) {
  return Array.isArray(collectionIds)
    && collectionIds.every((id) => typeof id === "string" && PRE_BOOTSTRAP_OPERATIONAL_COLLECTIONS.has(id));
}

export async function isPreBootstrapCollectionInventorySafe(listCollectionIdsPage) {
  if (typeof listCollectionIdsPage !== "function") {
    throw new TypeError("A Firestore collection-page reader is required.");
  }
  let pageToken = "";
  for (let pageNumber = 0; pageNumber < 20; pageNumber += 1) {
    const request = { pageSize: 1000 };
    if (pageToken) request.pageToken = pageToken;
    const result = await listCollectionIdsPage(request);
    // Firestore's protobuf-JSON response may omit the default-valued empty
    // repeated field entirely, so {} is a valid empty collection inventory.
    const collectionIds = result?.collectionIds == null ? [] : result.collectionIds;
    const validResponse = result !== null && typeof result === "object" && !Array.isArray(result)
      && Array.isArray(collectionIds)
      && collectionIds.every(id => typeof id === "string")
      && (result.nextPageToken == null || typeof result.nextPageToken === "string")
      && Object.keys(result).every(key => ["collectionIds", "nextPageToken"].includes(key));
    if (!validResponse) {
      fail("unavailable", "تعذر التحقق من خلو قاعدة البيانات؛ لم يتم منح الصلاحية.", 503);
    }
    // Public booking activity may predate first-owner setup. Allow only these
    // operational collections; any other collection ID blocks bootstrap.
    if (!isSafePreBootstrapCollectionSet(collectionIds)) return false;
    pageToken = result.nextPageToken || "";
    if (!pageToken) return true;
  }
  fail("failed-precondition", "تعذر إكمال فحص خلو قاعدة البيانات ضمن الحد الآمن؛ لم يتم منح الصلاحية.", 409);
}

async function firestoreIsEmpty(env) {
  const root = "https://firestore.googleapis.com/v1/projects/" + APPROVED_PROJECT_ID + "/databases/(default)/documents";
  return isPreBootstrapCollectionInventorySafe((body) => googleJson(env, root + ":listCollectionIds", {
    method: "POST", body: JSON.stringify(body),
  }));
}
function constantTimeSecretMatch(expected, provided) {
  if (typeof expected !== "string" || typeof provided !== "string") return false;
  const left = new TextEncoder().encode(expected);
  const right = new TextEncoder().encode(provided);
  if (left.length < 32 || left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i += 1) difference |= left[i] ^ right[i];
  return difference === 0;
}
async function initializeFirstOwner(env, tokenClaims, data) {
  const configuredBootstrapSecret = env.RAM_CLINICS_OWNER_BOOTSTRAP_SECRET;
  if (typeof configuredBootstrapSecret !== "string" || configuredBootstrapSecret.length < 32) {
    fail("unavailable", "تهيئة أول مالك غير مفعّلة بأمان؛ لم تتغير أي صلاحيات.", 503);
  }
  if (!constantTimeSecretMatch(configuredBootstrapSecret, data.bootstrapSecret)) {
    fail("permission-denied", "رمز التهيئة غير صحيح؛ لم تتغير أي صلاحيات.", 403);
  }
  const uid = tokenClaims.sub;
  const email = normalizeEmail(tokenClaims.email);
  if (tokenClaims.email_verified !== true || !emailPattern.test(email)) {
    fail("failed-precondition", "يرجى تأكيد بريد حساب المالك قبل تفعيل الإدارة.", 409);
  }
  if (!isApprovedFirstOwnerEmail(email)) {
    fail("permission-denied", "تهيئة أول مالك مقصورة على بريد مالك العيادة المعتمد. / First-owner setup is restricted to the approved clinic owner email.", 403);
  }
  if (data.confirmProjectId !== APPROVED_PROJECT_ID || normalizeEmail(data.confirmOwnerEmail) !== email
    || data.confirmed !== true) {
    fail("failed-precondition", "يرجى إدخال معرّف مشروع Firebase والبريد نفسه وتأكيد الطلب صراحة قبل تهيئة أول مالك.", 409);
  }
  const owner = await authUserByUid(env, uid);
  if (owner.disabled || !owner.emailVerified || normalizeEmail(owner.email) !== email || owner.customClaims.admin === true) {
    fail("failed-precondition", "حساب المالك يجب أن يكون مفعّلًا ومؤكد البريد وغير مفعّل كمدير سابقًا.", 409);
  }
  if (await fsGet(env, ADMIN_REGISTRY_PATH)) fail("failed-precondition", "سجل المديرين موجود؛ لا يمكن استخدام تهيئة أول مالك.", 409);
  const users = await authListUsers(env);
  if (users.some((item) => {
    let parsed = {};
    try { parsed = item.customAttributes ? JSON.parse(item.customAttributes) : {}; } catch { return true; }
    return parsed && parsed.admin === true;
  })) fail("failed-precondition", "يوجد حساب لديه مطالبة مدير بالفعل؛ يرجى استخدام مسار نقل إدارة مُراجع.", 409);
  const [profile, marker, candidate] = await Promise.all([
    fsGet(env, USER_PROFILE_PREFIX + uid),
    fsGet(env, ADMIN_MARKER_PREFIX + uid),
    fsGet(env, CANDIDATE_PREFIX + uid),
  ]);
  if (profile || marker || candidate) fail("failed-precondition", "توجد سجلات صلاحيات سابقة للحساب؛ يلزم فحص يدوي.", 409);
  if (!await firestoreIsEmpty(env)) fail("failed-precondition", "قاعدة البيانات ليست فارغة تمامًا؛ تهيئة أول مالك مسموحة للمشروع الجديد فقط.", 409);
  const registry = { initialized: true, activeUids: [uid], updatedAt: new Date().toISOString() };
  await fsCommit(env, [
    makeWrite(ADMIN_REGISTRY_PATH, registry, null, { createOnly: true }),
    makeWrite(ADMIN_MARKER_PREFIX + uid, { active: true }, null, { createOnly: true }),
  ]);
  try {
    await authSetClaims(env, uid, { ...(owner.customClaims || {}), admin: true });
  } catch {
    try {
      const latestRegistry = await fsGet(env, ADMIN_REGISTRY_PATH);
      const latestMarker = await fsGet(env, ADMIN_MARKER_PREFIX + uid);
      if (latestRegistry && latestMarker) {
        await fsCommit(env, [
          makeWrite(ADMIN_REGISTRY_PATH, { initialized: true, activeUids: [], updatedAt: new Date().toISOString() }, latestRegistry),
          makeWrite(ADMIN_MARKER_PREFIX + uid, { active: false }, latestMarker),
        ]);
      }
    } catch {}
    fail("unavailable", "لم تكتمل تهيئة المالك؛ تم إغلاق الوصول احتياطيًا إن أمكن. لا تعيدي المحاولة قبل مراجعة حالة الصلاحيات.", 503);
  }
  return { success: true, initialized: true, ownerUid: uid, role: "admin", requiresTokenRefresh: true };
}

const PUBLIC_BOOKING_BRANCHES = new Set(["الفرع الرئيسي", "فرع التغذية العلاجية", "فرع العلاج الطبيعي"]);
const PUBLIC_BOOKING_TYPES = new Set(["كشف جديد", "متابعة", "جلسة علاج طبيعي"]);
const PUBLIC_BOOKING_TIMES = new Set([
  "16:00", "16:30", "17:00", "17:30", "18:00", "18:30",
  "19:00", "19:30", "20:00", "20:30", "21:00",
]);
const PUBLIC_BOOKING_FIELDS = new Set([
  "name", "phone", "branch", "visitType", "date", "time", "consent", "website",
]);
const PUBLIC_BOOKING_RATE_WINDOW_MS = 15 * 60 * 1000;
const PUBLIC_BOOKING_RATE_LIMIT = 5;

function cairoDateString(value) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(value);
  const part = (type) => parts.find((item) => item.type === type)?.value;
  return part("year") + "-" + part("month") + "-" + part("day");
}
function cairoLocalDateTimeString(value) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(value);
  const part = (type) => parts.find((item) => item.type === type)?.value;
  return part("year") + "-" + part("month") + "-" + part("day") + "T" + part("hour") + ":" + part("minute");
}
function addIsoDays(value, days) {
  const date = new Date(value + "T00:00:00.000Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
export function validatePublicBookingInput(input, now = new Date()) {
  if (!plainObject(input)) return { ok: false, reason: "invalid_payload" };
  if (Object.keys(input).some((key) => !PUBLIC_BOOKING_FIELDS.has(key))) return { ok: false, reason: "unknown_field" };
  if (Object.hasOwn(input, "website") && typeof input.website !== "string") return { ok: false, reason: "invalid_payload" };
  // Honeypot submissions intentionally receive the public success shape but are never written.
  if (typeof input.website === "string" && input.website.trim() !== "") return { ok: true, spam: true };
  if (input.consent !== true) return { ok: false, reason: "consent_required" };
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 2 || name.length > 120 || /[\u0000-\u001F\u007F]/u.test(name)) return { ok: false, reason: "invalid_name" };
  const phone = typeof input.phone === "string" ? input.phone.trim() : "";
  const digits = (phone.match(/\d/g) || []).length;
  if (phone.length < 7 || phone.length > 30 || !/^[0-9+().\s-]+$/u.test(phone) || digits < 7 || digits > 15) {
    return { ok: false, reason: "invalid_phone" };
  }
  if (!PUBLIC_BOOKING_BRANCHES.has(input.branch)) return { ok: false, reason: "invalid_branch" };
  if (!PUBLIC_BOOKING_TYPES.has(input.visitType)) return { ok: false, reason: "invalid_visit_type" };
  if (!validIsoDate(input.date)) return { ok: false, reason: "invalid_date" };
  const today = cairoDateString(now);
  if (input.date < today || input.date > addIsoDays(today, 90)) return { ok: false, reason: "date_out_of_range" };
  if (!PUBLIC_BOOKING_TIMES.has(input.time)) return { ok: false, reason: "invalid_time" };
  if (input.date + "T" + input.time <= cairoLocalDateTimeString(now)) return { ok: false, reason: "time_in_past" };
  return {
    ok: true,
    spam: false,
    data: { name, phone, branch: input.branch, visitType: input.visitType, date: input.date, time: input.time },
  };
}
function publicBookingValidationMessage(reason) {
  const messages = {
    invalid_payload: "البيانات المرسلة غير مكتملة أو غير صحيحة.",
    unknown_field: "تعذر قبول الطلب بسبب وجود بيانات غير مسموح بها.",
    consent_required: "يرجى الموافقة على استخدام بيانات التواصل لإرسال طلب الحجز.",
    invalid_name: "يرجى إدخال الاسم بشكل صحيح.",
    invalid_phone: "يرجى مراجعة رقم الهاتف أو واتساب.",
    invalid_branch: "يرجى اختيار فرعًا من القائمة.",
    invalid_visit_type: "يرجى اختيار نوع الزيارة من القائمة.",
    invalid_date: "يرجى اختيار تاريخًا صحيحًا.",
    date_out_of_range: "يرجى اختيار تاريخًا من اليوم وحتى 90 يومًا قادمًا.",
    invalid_time: "يرجى اختيار وقتًا من القائمة.",
    time_in_past: "يرجى اختيار وقتًا لاحقًا؛ الموعد المحدد مرّ بالفعل.",
  };
  return messages[reason] || "يرجى مراجعة البيانات ثم يمكن المحاولة مرة أخرى.";
}
async function rateLimitHmacHex(env, ip) {
  const secret = env.RAM_CLINICS_RATE_LIMIT_HASH_SECRET;
  if (typeof secret !== "string" || new TextEncoder().encode(secret).length < 32) {
    throw new ApiError("unavailable", "تعذر تهيئة الحماية من الطلبات المتكررة بأمان. لم يتم إرسال أي طلب.", 503);
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(ip || "unknown"),
  );
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function consumePublicBookingRateLimit(env, ip, nowMs) {
  const path = "ram_care_public_booking_limits/" + await rateLimitHmacHex(env, ip);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const previousDoc = await fsGet(env, path);
    const previous = previousDoc?.data || {};
    const start = Number(previous.windowStartMs);
    const count = Number(previous.count);
    const inWindow = Number.isFinite(start) && nowMs >= start && nowMs - start < PUBLIC_BOOKING_RATE_WINDOW_MS;
    if (inWindow && Number.isFinite(count) && count >= PUBLIC_BOOKING_RATE_LIMIT) {
      throw new ApiError("resource-exhausted", "تم إرسال طلبات كثيرة من هذا الاتصال. يرجى المحاولة بعد 15 دقيقة.", 429);
    }
    const next = {
      windowStartMs: inWindow ? start : nowMs,
      count: inWindow && Number.isFinite(count) ? count + 1 : 1,
      updatedAt: new Date(nowMs).toISOString(),
    };
    try {
      await fsCommit(env, [makeWrite(path, next, previousDoc, { createOnly: !previousDoc })]);
      return;
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "aborted") throw error;
    }
  }
  throw new ApiError("unavailable", "تعذر التحقق من حد الطلبات بأمان. لم يتم إرسال أي طلب.", 503);
}
export async function buildNotificationEventId(eventType, eventId, recipientUid) {
  if (typeof eventType !== "string" || !eventType || eventType.length > 80
    || typeof eventId !== "string" || !eventId || eventId.length > 512
    || !validUid(recipientUid)) {
    fail("invalid-argument", "معرّف حدث الإشعار غير صالح.");
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(eventType + "|" + eventId + "|" + recipientUid),
  );
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return "evt_" + hex;
}

const PUSH_NOTIFICATION_COPY = Object.freeze({
  newBooking: Object.freeze({
    title: "حجز جديد / New booking",
    body: "يوجد طلب حجز جديد يحتاج مراجعة / A new booking is waiting for review.",
    type: "booking",
  }),
  bookingUpdated: Object.freeze({
    title: "تحديث الموعد / Appointment update",
    body: "تم تحديث حالة موعدك. يرجى فتح التطبيق للتفاصيل / Your appointment was updated. Open the app for details.",
    type: "booking",
  }),
  sessionAssigned: Object.freeze({
    title: "جلسة جديدة مسندة / New session assigned",
    body: "تم إسناد جلسة جديدة إلى حسابك. افتح التطبيق للتفاصيل / A new session has been assigned to your account. Open the app for details.",
    type: "session",
  }),
  testPush: Object.freeze({
    title: "اختبار إشعارات RAM CLINICS / RAM CLINICS notification test",
    body: "إذا وصلك هذا التنبيه، فإشعارات الهاتف تعمل / If you received this notification, phone alerts are working.",
    type: "system",
  }),
});

async function sendFcmNotification(env, token, copy) {
  if (typeof token !== "string" || token.length < 1 || token.length > 4096) return false;
  try {
    const accessToken = await googleFcmAccessToken(env);
    const response = await fetch(
      "https://fcm.googleapis.com/v1/projects/" + APPROVED_PROJECT_ID + "/messages:send",
      {
        method: "POST",
        headers: {
          authorization: "Bearer " + accessToken,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: copy.title, body: copy.body },
            data: { type: copy.type },
            android: { priority: "HIGH" },
          },
        }),
      },
    );
    if (!response.ok) {
      // Never fail the underlying booking operation because push delivery failed.
      console.warn("RAM CLINICS FCM delivery returned status", response.status);
      return false;
    }
    return true;
  } catch (error) {
    console.warn("RAM CLINICS FCM delivery is unavailable:", error instanceof ApiError ? error.code : "network_error");
    return false;
  }
}

async function createAndDeliverUserNotification(env, recipientUid, copy, suppliedNotificationId = null) {
  if (!validUid(recipientUid)) return;
  const notificationId = suppliedNotificationId || crypto.randomUUID().replace(/-/g, "");
  const notificationPath = "ram_care_notifications/" + notificationId;
  const previous = suppliedNotificationId ? await fsGet(env, notificationPath) : null;
  if (previous) {
    if (previous.data.recipientUid !== recipientUid || previous.data.type !== copy.type) {
      fail("failed-precondition", "معرّف إشعار موجود لنوع أو حساب مختلف.", 409);
    }
    // A deterministic notification ID means another request already created it.
    // Do not fan out the same lock-screen push again on retries.
    return;
  } else {
    await fsSet(env, notificationPath, {
      recipientUid,
      title: copy.title,
      body: copy.body,
      type: copy.type,
      createdAt: new Date(),
      readAt: null,
    }, { createOnly: true });
  }

  // Device registration documents are scoped under the same UID. Keep the
  // delivery fan-out bounded so a corrupted token collection cannot stall a booking.
  const result = await fsList(env, "ram_care_push_tokens/" + recipientUid + "/devices", 50);
  const devices = result.rows.slice(0, 50).filter(({ data }) =>
    data && data.ownerUid === recipientUid
      && typeof data.token === "string" && data.token.length > 0
      && ["android", "ios"].includes(data.platform)
  );
  await Promise.all(devices.map(({ data }) => sendFcmNotification(env, data.token, copy)));
}

async function sendTestPushToMyDevice(env, claims, data) {
  const actor = await requireCurrentAdmin(env, claims);
  if (!onlyKeys(data, ["deviceId"]) || !requiredKeys(data, ["deviceId"])
    || !validDocumentId(data.deviceId) || data.deviceId.length > 128) {
    fail("invalid-argument", "معرّف الجهاز غير صالح.");
  }

  // The client can name only one device under the authenticated manager's own UID.
  // Never accept a token or target UID directly from browser input.
  const device = await fsGet(
    env,
    "ram_care_push_tokens/" + actor.uid + "/devices/" + data.deviceId,
  );
  if (!device || device.data.ownerUid !== actor.uid
    || !["android", "ios"].includes(device.data.platform)
    || typeof device.data.token !== "string" || !device.data.token.length) {
    fail("failed-precondition", "يرجى تفعيل إشعارات الهاتف على هذا الجهاز أولًا.");
  }

  const notificationId = crypto.randomUUID().replace(/-/g, "");
  await fsSet(env, "ram_care_notifications/" + notificationId, {
    recipientUid: actor.uid,
    title: PUSH_NOTIFICATION_COPY.testPush.title,
    body: PUSH_NOTIFICATION_COPY.testPush.body,
    type: PUSH_NOTIFICATION_COPY.testPush.type,
    createdAt: new Date(),
    readAt: null,
  }, { createOnly: true });

  const delivered = await sendFcmNotification(env, device.data.token, PUSH_NOTIFICATION_COPY.testPush);
  if (!delivered) {
    fail("unavailable", "تم حفظ إشعار الاختبار داخل التطبيق، لكن تعذر تأكيد إرساله للهاتف. يرجى مراجعة إعداد FCM وصلاحيات حساب الخدمة.", 503);
  }
  return { success: true, notificationId, platform: device.data.platform };
}

async function safelyNotifyStaffOfNewBooking(env, bookingId) {
  try {
    const recipients = new Set();
    const reception = await fsQueryEqual(env, "ram_care_users", "role", "reception", 101);
    for (const row of reception) {
      if (sortedKeys(row.data) !== "active,role" || row.data.active !== true) continue;
      try {
        const user = await authUserByUid(env, row.id);
        if (!user.disabled && hasVerifiedAuthContact(user)) recipients.add(row.id);
      } catch {}
    }

    const registry = await fsGet(env, ADMIN_REGISTRY_PATH);
    if (registry?.data?.initialized === true && Array.isArray(registry.data.activeUids)) {
      for (const uid of registry.data.activeUids) {
        if (!validUid(uid)) continue;
        try {
          const [marker, user] = await Promise.all([
            fsGet(env, ADMIN_MARKER_PREFIX + uid),
            authUserByUid(env, uid),
          ]);
          if (marker?.data?.active === true && !user.disabled && user.emailVerified) recipients.add(uid);
        } catch {}
      }
    }

    await Promise.all([...recipients].map(async uid => {
      try {
        const notificationId = await buildNotificationEventId("new-booking", bookingId, uid);
        await createAndDeliverUserNotification(env, uid, PUSH_NOTIFICATION_COPY.newBooking, notificationId);
      } catch (error) {
        console.warn("RAM CLINICS new-booking notification was not delivered:", error instanceof ApiError ? error.code : "unavailable");
      }
    }));
  } catch (error) {
    // A notification problem must never turn a successfully saved booking into a
    // reported failure, which could cause the patient to submit duplicate bookings.
    console.warn("RAM CLINICS new-booking notification fan-out failed:", error instanceof ApiError ? error.code : "unavailable");
  }
}

async function notifySessionAssigned(env, claims, data) {
  const actor = await requireCurrentAdmin(env, claims);
  if (!onlyKeys(data, ["sessionId"]) || !requiredKeys(data, ["sessionId"])
    || !validDocumentId(data.sessionId) || data.sessionId.length > 160) {
    fail("invalid-argument", "معرّف الجلسة غير صالح.");
  }
  const session = await fsGet(env, "ram_care_sessions/" + data.sessionId);
  if (!session || !validSessionRecord(data.sessionId, session.data)) {
    fail("failed-precondition", "الجلسة غير موجودة أو بياناتها تحتاج مراجعة؛ لم يتم إرسال إشعار.", 409);
  }

  const recipientUid = session.data.doctorUid;
  const profile = await fsGet(env, USER_PROFILE_PREFIX + recipientUid);
  if (!profile?.data || sortedKeys(profile.data) !== "active,role"
    || profile.data.active !== true || profile.data.role !== "session_doctor") {
    fail("failed-precondition", "حساب دكتور الجلسات غير معتمد؛ لم يتم إرسال إشعار.", 409);
  }
  const user = await authUserByUid(env, recipientUid);
  if (user.disabled || !hasVerifiedAuthContact(user) || user.customClaims.admin === true) {
    fail("failed-precondition", "حساب دكتور الجلسات غير مفعّل أو غير موثّق؛ لم يتم إرسال إشعار.", 409);
  }

  const eventDigest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode("session-assigned|" + data.sessionId + "|" + recipientUid + "|" + session.data.updatedAt),
  );
  const eventHash = Array.from(new Uint8Array(eventDigest), byte => byte.toString(16).padStart(2, "0")).join("");
  const eventId = "session_" + eventHash;
  const eventPath = "ram_care_notification_events/" + eventId;
  const notificationPath = "ram_care_notifications/" + eventId;
  const existingEvent = await fsGet(env, eventPath);
  if (existingEvent && await fsGet(env, notificationPath)) {
    return { success: true, alreadyNotified: true, recipientUid };
  }

  if (!existingEvent) {
    try {
      await fsSet(env, eventPath, {
        type: "session-assignment",
        sessionId: data.sessionId,
        recipientUid,
        createdBy: actor.uid,
        createdAt: new Date(),
      }, { createOnly: true });
    } catch (error) {
      if (!(error instanceof ApiError) || !["already-exists", "aborted"].includes(error.code)) throw error;
      const event = await fsGet(env, eventPath);
      if (!event) throw error;
      if (await fsGet(env, notificationPath)) {
        return { success: true, alreadyNotified: true, recipientUid };
      }
    }
  }

  try {
    await createAndDeliverUserNotification(
      env, recipientUid, PUSH_NOTIFICATION_COPY.sessionAssigned, eventId,
    );
  } catch (error) {
    const existingNotification = await fsGet(env, notificationPath).catch(() => null);
    if (!existingNotification || existingNotification.data.recipientUid !== recipientUid
      || existingNotification.data.type !== "session") {
      throw error;
    }
    // The in-app notification was persisted; a subsequent push delivery issue
    // should not make the caller retry the assignment write itself.
  }
  return { success: true, alreadyNotified: false, recipientUid };
}

async function safelyNotifyLinkedPatientOfBookingStatus(env, booking, bookingId) {
  try {
    if (!booking || !validDocumentId(bookingId || "") || !validDocumentId(booking.patientId || "")) return;
    const rows = await fsQueryEqual(env, "ram_care_users", "patientId", booking.patientId, 5);
    const recipients = rows.filter(({ data }) =>
      data && sortedKeys(data) === "active,patientId,role"
        && data.role === "patient" && data.active === true
        && data.patientId === booking.patientId
    );
    await Promise.all(recipients.map(async row => {
      try {
        const user = await authUserByUid(env, row.id);
        if (user.disabled || !hasVerifiedAuthContact(user)) return;
        const notificationId = await buildNotificationEventId("booking-status", bookingId + "|" + String(booking.updatedAt || booking.status), row.id);
        await createAndDeliverUserNotification(env, row.id, PUSH_NOTIFICATION_COPY.bookingUpdated, notificationId);
      } catch (error) {
        console.warn("RAM CLINICS booking-update notification was not delivered:", error instanceof ApiError ? error.code : "unavailable");
      }
    }));
  } catch (error) {
    console.warn("RAM CLINICS linked-patient notification fan-out failed:", error instanceof ApiError ? error.code : "unavailable");
  }
}

async function submitPublicBooking(env, request, input) {
  const now = new Date();
  const validation = validatePublicBookingInput(input, now);
  if (!validation.ok) {
    return { status: 400, body: { success: false, message: publicBookingValidationMessage(validation.reason) } };
  }
  if (validation.spam) {
    return { status: 201, body: { success: true, message: "تم استلام طلبك. سيتواصل معك الاستقبال لتأكيد الموعد." } };
  }
  try {
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    await consumePublicBookingRateLimit(env, ip, now.getTime());
    // The public route must not reserve a slot over a confirmed, active appointment.
    const sameDate = await fsQueryEqual(env, "ram_care_bookings", "date", validation.data.date, 501);
    if (sameDate.length >= 501) {
      return { status: 503, body: { success: false, message: "تعذر التحقق من المواعيد المؤكدة بأمان. لم يتم إرسال الطلب؛ يمكن المحاولة لاحقًا." } };
    }
    const slotAlreadyConfirmed = sameDate.some(({ data }) =>
      data.branch === validation.data.branch
      && data.time === validation.data.time
      && isActiveConfirmedBooking(data)
    );
    if (slotAlreadyConfirmed) {
      return { status: 409, body: { success: false, message: "هذا الوقت مؤكد بالفعل في الفرع المختار. يرجى اختيار وقت آخر." } };
    }
    const bookingId = crypto.randomUUID().replace(/-/g, "");
    await fsSet(env, "ram_care_bookings/" + bookingId, {
      ...validation.data,
      status: "طلب أونلاين جديد",
      updatedAt: now.toISOString(),
    }, { createOnly: true });
    await safelyNotifyStaffOfNewBooking(env, bookingId);
    return {
      status: 201,
      body: { success: true, message: "تم استلام طلبك. الحجز غير نهائي حتى يتواصل معك الاستقبال لتأكيد الموعد." },
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) {
      return { status: 429, body: { success: false, message: error.message } };
    }
    return {
      status: error instanceof ApiError ? error.status : 503,
      body: {
        success: false,
        message: error instanceof ApiError && error.status === 409
          ? "تغيّرت حالة المواعيد أثناء التحقق. لم يتم تأكيد الحجز؛ يمكن المحاولة مرة أخرى."
          : "تعذر إرسال الطلب حاليًا. يمكن المحاولة مرة أخرى بعد قليل.",
      },
    };
  }
}

async function getManagerRegistryStatus(env, tokenClaims) {
  // This read-only status check exists because Firestore rules intentionally
  // hide manager registry documents from accounts that have not yet passed
  // registry validation. Never let the browser self-assert manager status.
  if (tokenClaims?.admin !== true || typeof tokenClaims.sub !== "string" || !tokenClaims.sub) {
    fail("permission-denied", "يلزم حساب مدير موثّق للتحقق من سجل المديرين.", 403);
  }
  const uid = tokenClaims.sub;
  const user = await authUserByUid(env, uid);
  if (!isVerifiedAdminAccount(tokenClaims, user)) {
    fail("permission-denied", "حساب المدير يجب أن يكون مفعّلًا وبريده موثّقًا وصلاحيته الحالية مؤكدة.", 403);
  }
  const marker = await fsGet(env, ADMIN_MARKER_PREFIX + uid);
  if (marker && marker.data?.active !== true) {
    fail("permission-denied", "علامة وصول المدير مغلقة؛ تم إيقاف التحقق.", 403);
  }
  const registry = await fsGet(env, ADMIN_REGISTRY_PATH);
  if (!registry) {
    return { ready: false, registryExists: false, canInitialize: true };
  }
  const data = registry.data || {};
  if (data.initialized !== true || !Array.isArray(data.activeUids)
    || data.activeUids.some((item) => typeof item !== "string" || !item || item.includes("/"))
    || new Set(data.activeUids).size !== data.activeUids.length
    || !data.activeUids.includes(uid) || !marker || marker.data?.active !== true) {
    fail("permission-denied", "سجل المديرين أو علامة الوصول لا يصرّحان بهذا الحساب.", 403);
  }
  return { ready: true, registryExists: true, canInitialize: false };
}
async function handleCallable(env, tokenClaims, name, data) {
  if (!plainObject(data)) fail("invalid-argument", "بيانات الطلب غير صالحة.");
  switch (name) {
    case "auditAndApproveStaffReadiness": return auditAndApproveStaffReadiness(env, tokenClaims);
    case "linkPatientAccountToRecord": return linkPatientAccountToRecord(env, tokenClaims, data);
    case "linkStaffAccountToRole": return linkStaffAccountToRole(env, tokenClaims, data);
    case "createPatientInviteCode": return createPatientInviteCode(env, tokenClaims, data);
    case "redeemPatientInviteCode": return redeemPatientInviteCode(env, tokenClaims, data);
    case "createStaffInviteCode": return createStaffInviteCode(env, tokenClaims, data);
    case "redeemStaffInviteCode": return redeemStaffInviteCode(env, tokenClaims, data);
    case "auditAndApproveSessionDoctors": return auditAndApproveSessionDoctors(env, tokenClaims);
    case "initializeManagerRegistry": return initializeManagerRegistry(env, tokenClaims, data);
    case "createManagerCandidate": return createManagerCandidate(env, tokenClaims, data);
    case "grantManagerRole": return grantManagerRole(env, tokenClaims, data);
    case "revokeManagerRole": return revokeManagerRole(env, tokenClaims, data);
    case "sendTestPushToMyDevice": return sendTestPushToMyDevice(env, tokenClaims, data);
    case "notifySessionAssigned": return notifySessionAssigned(env, tokenClaims, data);
    case "listMyAssignedSessions": return listMyAssignedSessions(env, tokenClaims);
    case "updateMyAssignedSessionStatus": return updateMyAssignedSessionStatus(env, tokenClaims, data);
    case "updateBookingStatus": return updateBookingStatus(env, tokenClaims, data);
    case "listMyPatientBookings": return listMyPatientBookings(env, tokenClaims);
    case "initializeFirstOwner": return initializeFirstOwner(env, tokenClaims, data);
    default: fail("not-found", "عملية الخادم غير معروفة.", 404);
  }
}
async function readJsonBody(request, maximumBytes = MAX_BODY_BYTES) {
  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!contentType.split(";")[0].trim().startsWith("application/json")) {
    fail("invalid-argument", "نوع الطلب غير مدعوم؛ يرجى استخدام JSON.", 415);
  }
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > maximumBytes) fail("invalid-argument", "حجم الطلب أكبر من المسموح.", 413);
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > maximumBytes) fail("invalid-argument", "حجم الطلب أكبر من المسموح.", 413);
  try { return JSON.parse(raw); } catch { fail("invalid-argument", "صيغة JSON غير صحيحة."); }
}
async function serviceAccountConfigFingerprint(raw) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function firestoreProbeEdgeCache(cacheOrigin, cacheKey) {
  try {
    if (typeof caches === "undefined" || !caches.default
      || typeof caches.default.match !== "function" || typeof caches.default.put !== "function") return null;
    const request = new Request(
      new URL("/.well-known/ram-clinics-firestore-probe?key=" + encodeURIComponent(cacheKey), cacheOrigin),
      { method: "GET" },
    );
    return { cache: caches.default, request };
  } catch {
    return null;
  }
}

const SAFE_FIRESTORE_PROBE_FAILURE_CODES = new Set([
  "private_key_import_failed", "oauth_invalid_grant", "oauth_invalid_scope",
  "oauth_token_rejected", "oauth_token_exchange_failed", "firestore_auth_rejected",
  "firestore_permission_denied", "firestore_resource_not_found", "firestore_conflict",
  "firestore_rate_limited", "firestore_http_error", "firestore_network_or_timeout",
  "firestore_unexpected_response", "google_invalid_json_response", "google_unexpected_response",
  "probe_in_progress", "probe_failed",
]);
function safeFirestoreProbeFailureCode(value) {
  return typeof value === "string" && SAFE_FIRESTORE_PROBE_FAILURE_CODES.has(value)
    ? value : "probe_failed";
}

async function verifyLiveFirestoreAccess(env, cacheOrigin = APPROVED_ORIGIN) {
  const rawServiceAccount = env.RAM_CLINICS_SERVICE_ACCOUNT_JSON;
  if (env.RAM_CLINICS_WORKER_BACKEND_ENABLED !== "true"
    || !hasValidServiceAccountConfiguration(rawServiceAccount)) return false;

  let cacheKey;
  try { cacheKey = await serviceAccountConfigFingerprint(rawServiceAccount); }
  catch { return false; }

  const now = Date.now();
  if (cachedFirestoreProbe.key === cacheKey) {
    if (cachedFirestoreProbe.pending) return cachedFirestoreProbe.pending;
    if (cachedFirestoreProbe.until > now) return cachedFirestoreProbe.verified;
  }

  const edgeCache = firestoreProbeEdgeCache(cacheOrigin, cacheKey);
  if (edgeCache) {
    try {
      const response = await edgeCache.cache.match(edgeCache.request);
      if (response?.ok) {
        const payload = await response.json();
        if (typeof payload?.verified === "boolean") {
          cachedFirestoreProbe = {
            key: cacheKey,
            verified: payload.verified,
            failureCode: payload.verified ? null : safeFirestoreProbeFailureCode(payload.failureCode),
            until: Date.now() + (payload.verified ? LIVE_FIRESTORE_PROBE_SUCCESS_TTL_MS : LIVE_FIRESTORE_PROBE_FAILURE_TTL_MS),
            pending: null,
          };
          return payload.verified;
        }
      }
    } catch {
      // Edge cache is an optimization only; a cache failure falls through to a live probe.
    }
  }

  // Another request in this isolate may have populated the local cache while
  // this request was checking the shared Edge cache.
  if (cachedFirestoreProbe.key === cacheKey) {
    if (cachedFirestoreProbe.pending) return cachedFirestoreProbe.pending;
    if (cachedFirestoreProbe.until > Date.now()) return cachedFirestoreProbe.verified;
  }

  let pending;
  pending = (async () => {
    let verified = false;
    let failureCode = "firestore_network_or_timeout";
    let stage = "oauth_token_exchange";
    try {
      // Separate token acquisition from the Firestore call so the public health
      // response can report a safe stage code without revealing Google error text.
      await googleAccessToken(env);
      stage = "firestore_request";
      const result = await googleJson(env, restRoot() + ":listCollectionIds", {
        method: "POST",
        body: JSON.stringify({ pageSize: 1 }),
        signal: AbortSignal.timeout(4_000),
      });
      // Protobuf JSON omits default-valued empty repeated fields, so an empty
      // Firestore database may validly return no collectionIds property at all.
      const collectionIds = result.collectionIds == null ? [] : result.collectionIds;
      verified = result !== null && typeof result === "object" && !Array.isArray(result)
        && Array.isArray(collectionIds)
        && collectionIds.every(id => typeof id === "string")
        && (result.nextPageToken == null || typeof result.nextPageToken === "string");
      failureCode = verified ? null : "firestore_unexpected_response";
    } catch (error) {
      failureCode = error && typeof error.diagnosticCode === "string"
        ? error.diagnosticCode
        : stage === "oauth_token_exchange" ? "oauth_token_exchange_failed" : "firestore_network_or_timeout";
      verified = false;
    }
    if (cachedFirestoreProbe.key === cacheKey && cachedFirestoreProbe.pending === pending) {
      cachedFirestoreProbe = {
        key: cacheKey,
        verified,
        failureCode,
        until: Date.now() + (verified ? LIVE_FIRESTORE_PROBE_SUCCESS_TTL_MS : LIVE_FIRESTORE_PROBE_FAILURE_TTL_MS),
        pending: null,
      };
    }
    if (edgeCache) {
      const ttl = verified ? LIVE_FIRESTORE_PROBE_EDGE_SUCCESS_TTL_SECONDS : LIVE_FIRESTORE_PROBE_EDGE_FAILURE_TTL_SECONDS;
      try {
        await edgeCache.cache.put(edgeCache.request, new Response(JSON.stringify({ verified, failureCode }), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "public, max-age=" + String(ttl),
          },
        }));
      } catch {
        // The process-local cache remains available if Edge Cache storage fails.
      }
    }
    return verified;
  })();

  cachedFirestoreProbe = {
    key: cacheKey,
    verified: false,
    failureCode: "probe_in_progress",
    until: now + LIVE_FIRESTORE_PROBE_FAILURE_TTL_MS,
    pending,
  };
  return pending;
}

export async function handleRamClinicsApiRequest(request, env, url = new URL(request.url)) {
  const origin = request.headers.get("origin") || "";
  const corsHeaders = origin === APPROVED_ORIGIN ? {
    "access-control-allow-origin": APPROVED_ORIGIN,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type",
    "access-control-max-age": "600",
    "vary": "Origin",
  } : {};
  const send = (body, status) => json(body, status, corsHeaders);
  const isOriginlessHealthRead = !origin && request.method === "GET"
    && url.pathname === "/api/ram-clinics/health";
  if (origin !== APPROVED_ORIGIN && !isOriginlessHealthRead) {
    return send({ error: { code: "permission-denied", message: "هذا المسار متاح فقط من تطبيق RAM CLINICS الأصلي." } }, 403);
  }
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (url.pathname === "/api/ram-clinics/health") {
    if (request.method !== "GET") return send({ error: { code: "method-not-allowed", message: "Method not allowed." } }, 405);
    const backendEnabled = env.RAM_CLINICS_WORKER_BACKEND_ENABLED === "true";
    const serviceAccountReady = hasValidServiceAccountConfiguration(env.RAM_CLINICS_SERVICE_ACCOUNT_JSON);
    const rateLimitSecret = env.RAM_CLINICS_RATE_LIMIT_HASH_SECRET;
    const rateLimitReady = typeof rateLimitSecret === "string"
      && new TextEncoder().encode(rateLimitSecret).length >= 32;
    const publicBookingGateOpen = env.RAM_CLINICS_PUBLIC_BOOKING_ENABLED === "true";
    const ownerBootstrapSecret = env.RAM_CLINICS_OWNER_BOOTSTRAP_SECRET;
    const ownerBootstrapSecretReady = typeof ownerBootstrapSecret === "string"
      && new TextEncoder().encode(ownerBootstrapSecret).length >= 32;
    const liveProbeEligible = backendEnabled && serviceAccountReady;
    const liveFirestoreVerified = liveProbeEligible ? await verifyLiveFirestoreAccess(env, url.origin) : false;
    return send({
      service: "RAM CLINICS",
      mode: "worker-backend",
      projectId: APPROVED_PROJECT_ID,
      readinessScope: !liveProbeEligible ? "configuration-only" : liveFirestoreVerified ? "live" : "live-probe-failed",
      liveFirestoreVerified,
      firestoreProbeFailure: liveFirestoreVerified ? null
        : !liveProbeEligible ? "configuration_not_ready"
          : safeFirestoreProbeFailureCode(cachedFirestoreProbe.failureCode),
      ready: backendEnabled && serviceAccountReady && liveFirestoreVerified,
      bookingReady: backendEnabled && serviceAccountReady && rateLimitReady && liveFirestoreVerified && publicBookingGateOpen,
      ownerBootstrapConfigured: backendEnabled && serviceAccountReady && ownerBootstrapSecretReady,
      // Only a successful, read-only Firestore metadata request can set
      // liveFirestoreVerified. Diagnostics are fixed allowlisted codes only; no upstream text or secrets leave this route.
    }, 200);
  }
  if (request.method !== "POST") return send({ error: { code: "method-not-allowed", message: "Method not allowed." } }, 405);
  const isBootstrapPath = url.pathname === "/api/ram-clinics/initialize-first-owner";
  const isPublicBookingPath = url.pathname === "/api/ram-clinics/public-booking";
  const match = /^\/api\/ram-clinics\/callable\/([A-Za-z0-9]+)$/u.exec(url.pathname);
  if (!isBootstrapPath && !isPublicBookingPath && !match) return send({ error: { code: "not-found", message: "Not found." } }, 404);
  if (env.RAM_CLINICS_WORKER_BACKEND_ENABLED !== "true") {
    return isPublicBookingPath
      ? send({ success: false, message: "خدمة الحجز غير متاحة مؤقتًا. لم يتم إرسال أي طلب." }, 503)
      : send({ error: { code: "unavailable", message: "خدمة الخادم الآمن غير مفعّلة؛ لم يتم تعديل أي بيانات." } }, 503);
  }
  if (isPublicBookingPath) {
    try {
      // Validate request format before reporting the feature gate; this does not access Firebase.
      const contentType = (request.headers.get("content-type") || "").toLowerCase();
      if (!contentType.split(";")[0].trim().startsWith("application/json")) {
        return send({ success: false, message: "نوع الطلب غير مدعوم؛ يرجى استخدام JSON." }, 415);
      }
      // Fail closed: public booking stays disabled unless the clinic explicitly opens the gate.
      if (env.RAM_CLINICS_PUBLIC_BOOKING_ENABLED !== "true") {
        return send({ success: false, message: "خدمة الحجز غير متاحة مؤقتًا. لم يتم إرسال أي طلب." }, 503);
      }
      const body = await readJsonBody(request, 8 * 1024);
      const rateLimitSecret = env.RAM_CLINICS_RATE_LIMIT_HASH_SECRET;
      const rateLimitReady = typeof rateLimitSecret === "string"
        && new TextEncoder().encode(rateLimitSecret).length >= 32;
      if (!rateLimitReady || !await verifyLiveFirestoreAccess(env, url.origin)) {
        return send({ success: false, message: "خدمة الحجز غير متاحة مؤقتًا. لم يتم إرسال أي طلب." }, 503);
      }
      const result = await submitPublicBooking(env, request, body);
      return send(result.body, result.status);
    } catch (error) {
      return send({
        success: false,
        message: error instanceof ApiError ? error.message : "تعذر إرسال الطلب حاليًا. يمكن المحاولة مرة أخرى بعد قليل.",
      }, error instanceof ApiError ? error.status : 503);
    }
  }
  const authHeader = request.headers.get("authorization") || "";
  const tokenMatch = /^Bearer\s+(.+)$/iu.exec(authHeader);
  if (!tokenMatch) return send({ error: { code: "unauthenticated", message: "يرجى تسجيل الدخول مرة أخرى." } }, 401);
  try {
    const tokenClaims = await verifyFirebaseIdToken(tokenMatch[1]);
    const user = await authUserByUid(env, tokenClaims.sub);
    if (user.disabled) fail("permission-denied", "الحساب معطّل في Firebase Authentication.", 403);
    const parsed = await readJsonBody(request);
    const data = plainObject(parsed) && Object.hasOwn(parsed, "data") ? parsed.data : parsed;
    const result = isBootstrapPath
      ? await initializeFirstOwner(env, tokenClaims, data)
      : match[1] === "getManagerRegistryStatus"
        ? await getManagerRegistryStatus(env, tokenClaims)
        : await handleCallable(env, tokenClaims, match[1], data);
    return send({ data: result }, 200);
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 503;
    const code = error instanceof ApiError ? error.code : "unavailable";
    const message = error instanceof ApiError ? error.message : "تعذر إكمال الطلب بأمان. لم يتم تأكيد أي تغيير.";
    return send({ error: { code, message } }, status);
  }
}
