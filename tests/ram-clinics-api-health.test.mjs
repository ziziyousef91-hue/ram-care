import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, webcrypto } from "node:crypto";
import { handleRamClinicsApiRequest } from "../public/ram-clinics-api.js";

const HEALTH_URL = "https://ram-clinics-ui.pages.dev/api/ram-clinics/health";
const RATE_LIMIT_SECRET = "synthetic-rate-limit-secret-at-least-32-characters";
const BOOTSTRAP_SECRET = "synthetic-owner-bootstrap-secret-at-least-32-characters";
const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FIRESTORE_LIST_URL = "https://firestore.googleapis.com/v1/projects/ram-clinics-f55dd/databases/(default)/documents:listCollectionIds";

async function health(env = {}) {
  const request = new Request(HEALTH_URL, { method: "GET" });
  const response = await handleRamClinicsApiRequest(request, env, new URL(HEALTH_URL));
  return { response, body: await response.json() };
}

async function serviceAccountSecret() {
  const pair = await webcrypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  }, true, ["sign", "verify"]);
  const pkcs8 = new Uint8Array(await webcrypto.subtle.exportKey("pkcs8", pair.privateKey));
  const base64 = Buffer.from(pkcs8).toString("base64");
  const wrapped = base64.match(/.{1,64}/gu).join("\n");
  return {
    raw: JSON.stringify({
      type: "service_account",
      project_id: "ram-clinics-f55dd",
      client_email: "synthetic-" + randomUUID() + "@ram-clinics-f55dd.iam.gserviceaccount.com",
      private_key_id: randomUUID(),
      private_key: "-----BEGIN PRIVATE KEY-----\n" + wrapped + "\n-----END PRIVATE KEY-----",
    }),
  };
}

async function withMockGoogleFetch(handler, callback) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => handler(String(input), init);
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function fingerprintServiceAccount(raw) {
  const digest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function withMockEdgeCache(cache, callback) {
  const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    writable: true,
    value: { default: cache },
  });
  try {
    return await callback();
  } finally {
    if (previousDescriptor) Object.defineProperty(globalThis, "caches", previousDescriptor);
    else delete globalThis.caches;
  }
}

function responseJson(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function liveEnv(rawServiceAccount, { rateLimit = true, bootstrap = true, publicBookingEnabled = false } = {}) {
  return {
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "true",
    RAM_CLINICS_SERVICE_ACCOUNT_JSON: rawServiceAccount,
    ...(rateLimit ? { RAM_CLINICS_RATE_LIMIT_HASH_SECRET: RATE_LIMIT_SECRET } : {}),
    ...(bootstrap ? { RAM_CLINICS_OWNER_BOOTSTRAP_SECRET: BOOTSTRAP_SECRET } : {}),
    ...(publicBookingEnabled ? { RAM_CLINICS_PUBLIC_BOOKING_ENABLED: "true" } : {}),
  };
}

test("health fails closed when runtime secrets are missing", async () => {
  const { response, body } = await health({});
  assert.equal(response.status, 200);
  assert.equal(body.readinessScope, "configuration-only");
  assert.equal(body.liveFirestoreVerified, false);
  assert.equal(body.ready, false);
  assert.equal(body.bookingReady, false);
  assert.equal(Object.hasOwn(body, "publicBookingEnabled"), false, "public health must not disclose the feature-flag state");
  assert.equal(body.ownerBootstrapConfigured, false);
});

test("health reports live readiness only after OAuth and a bounded Firestore metadata read succeed", async () => {
  const account = await serviceAccountSecret();
  const calls = [];
  await withMockGoogleFetch(async (url, init) => {
    calls.push({ url, init });
    if (url === OAUTH_TOKEN_URL) {
      assert.equal(init.method, "POST");
      assert.ok(init.signal instanceof AbortSignal, "Google OAuth token exchange must be time-bounded");
      return responseJson({ access_token: "synthetic-live-probe-token", expires_in: 3600 });
    }
    if (url === FIRESTORE_LIST_URL) {
      assert.equal(init.method, "POST");
      assert.ok(init.signal instanceof AbortSignal, "Firestore metadata probe must be time-bounded");
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer synthetic-live-probe-token");
      assert.deepEqual(JSON.parse(init.body), { pageSize: 1 });
      return responseJson({ collectionIds: ["ram_care_bookings"] });
    }
    throw new Error("Unexpected upstream URL in live readiness test: " + url);
  }, async () => {
    const { response, body } = await health(liveEnv(account.raw, { publicBookingEnabled: true }));
    const cachedResult = await health(liveEnv(account.raw, { publicBookingEnabled: true }));
    assert.equal(response.status, 200);
    assert.equal(body.readinessScope, "live");
    assert.equal(body.liveFirestoreVerified, true);
    assert.equal(cachedResult.body.liveFirestoreVerified, true);
    assert.equal(Object.hasOwn(body, "publicBookingEnabled"), false, "public health must not echo the feature-flag state");
    assert.equal(body.ready, true);
    assert.equal(body.bookingReady, true);
    assert.equal(body.ownerBootstrapConfigured, true);
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes("synthetic-live-probe-token"), false);
    assert.equal(serialized.includes("PRIVATE KEY"), false);
    assert.equal(serialized.includes("ram_care_bookings"), false);
  });
  assert.equal(calls.filter(call => call.url === OAUTH_TOKEN_URL).length, 1);
  assert.equal(calls.filter(call => call.url === FIRESTORE_LIST_URL).length, 1);
});



test("health stores only the readiness boolean in Cloudflare Edge with a bounded TTL", async () => {
  const account = await serviceAccountSecret();
  let cachedUrl = "";
  let cachedResponse = null;
  const cache = {
    async match(request) {
      cachedUrl = request.url;
      return undefined;
    },
    async put(request, response) {
      assert.equal(request.url, cachedUrl);
      cachedResponse = response.clone();
    },
  };
  await withMockEdgeCache(cache, async () => {
    await withMockGoogleFetch(async (url, init) => {
      if (url === OAUTH_TOKEN_URL) {
        assert.ok(init.signal instanceof AbortSignal);
        return responseJson({ access_token: "synthetic-edge-cache-write-token", expires_in: 3600 });
      }
      if (url === FIRESTORE_LIST_URL) {
        assert.equal(new Headers(init.headers).get("authorization"), "Bearer synthetic-edge-cache-write-token");
        assert.deepEqual(JSON.parse(init.body), { pageSize: 1 });
        return responseJson({ collectionIds: ["ram_care_bookings"] });
      }
      throw new Error("Unexpected upstream URL during Edge cache write: " + url);
    }, async () => {
      const { body } = await health(liveEnv(account.raw, { publicBookingEnabled: true }));
      assert.equal(body.liveFirestoreVerified, true);
      assert.equal(body.bookingReady, true);
    });
  });
  assert.match(cachedUrl, /ram-clinics-firestore-probe\?key=[a-f0-9]{64}$/u);
  assert.equal(cachedResponse?.status, 200);
  assert.equal(cachedResponse.headers.get("cache-control"), "public, max-age=900");
  assert.deepEqual(await cachedResponse.json(), { verified: true });
});

test("health reuses a cached Cloudflare Edge probe result without contacting Google", async () => {
  const account = await serviceAccountSecret();
  const fingerprint = await fingerprintServiceAccount(account.raw);
  const cacheUrl = new URL(
    "/.well-known/ram-clinics-firestore-probe?key=" + fingerprint,
    new URL(HEALTH_URL).origin,
  ).toString();
  let matches = 0;
  const cache = {
    async match(request) {
      matches += 1;
      assert.equal(request.url, cacheUrl);
      return responseJson({ verified: true });
    },
    async put() {
      throw new Error("A cache hit must not trigger a fresh cache write.");
    },
  };
  await withMockEdgeCache(cache, async () => {
    await withMockGoogleFetch(async url => {
      throw new Error("Cached readiness must not call Google: " + url);
    }, async () => {
      const { body } = await health(liveEnv(account.raw, { publicBookingEnabled: true }));
      assert.equal(body.readinessScope, "live");
      assert.equal(body.liveFirestoreVerified, true);
      assert.equal(body.ready, true);
      assert.equal(body.bookingReady, true);
    });
  });
  assert.equal(matches, 1);
});


test("live Firestore access does not enable public booking until the clinic sets its explicit gate", async () => {
  const account = await serviceAccountSecret();
  await withMockGoogleFetch(async (url, init) => {
    if (url === OAUTH_TOKEN_URL) {
      assert.ok(init.signal instanceof AbortSignal);
      return responseJson({ access_token: "synthetic-live-probe-token-no-booking-gate", expires_in: 3600 });
    }
    if (url === FIRESTORE_LIST_URL) {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer synthetic-live-probe-token-no-booking-gate");
      return responseJson({ collectionIds: [] });
    }
    throw new Error("Unexpected upstream URL while testing the default-deny booking gate: " + url);
  }, async () => {
    const { body } = await health(liveEnv(account.raw));
    assert.equal(body.readinessScope, "live");
    assert.equal(body.liveFirestoreVerified, true);
    assert.equal(body.ready, true);
    assert.equal(Object.hasOwn(body, "publicBookingEnabled"), false, "public health must not disclose the feature-flag state");
    assert.equal(body.bookingReady, false);
  });
});

test("health stays fail-closed when Firestore denies the live metadata read", async () => {
  const account = await serviceAccountSecret();
  await withMockGoogleFetch(async (url, init) => {
    if (url === OAUTH_TOKEN_URL) {
      return responseJson({ access_token: "synthetic-live-probe-token-denied", expires_in: 3600 });
    }
    if (url === FIRESTORE_LIST_URL) {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer synthetic-live-probe-token-denied");
      return responseJson({ error: { status: "PERMISSION_DENIED" } }, 403);
    }
    throw new Error("Unexpected upstream URL in denied readiness test: " + url);
  }, async () => {
    const { response, body } = await health(liveEnv(account.raw));
    assert.equal(response.status, 200);
    assert.equal(body.readinessScope, "live-probe-failed");
    assert.equal(body.liveFirestoreVerified, false);
    assert.equal(body.ready, false);
    assert.equal(body.bookingReady, false);
    assert.equal(body.ownerBootstrapConfigured, true);
    assert.equal(JSON.stringify(body).includes("PERMISSION_DENIED"), false);
  });
});

test("a verified Firestore connection is not enough to enable booking without the rate-limit secret", async () => {
  const account = await serviceAccountSecret();
  await withMockGoogleFetch(async url => {
    if (url === OAUTH_TOKEN_URL) return responseJson({ access_token: "synthetic-live-probe-token-no-rate", expires_in: 3600 });
    if (url === FIRESTORE_LIST_URL) return responseJson({ collectionIds: [] });
    throw new Error("Unexpected upstream URL in missing rate-limit test: " + url);
  }, async () => {
    const { body } = await health(liveEnv(account.raw, { rateLimit: false, bootstrap: false, publicBookingEnabled: true }));
    assert.equal(body.readinessScope, "live");
    assert.equal(body.liveFirestoreVerified, true);
    assert.equal(body.ready, true);
    assert.equal(body.bookingReady, false);
    assert.equal(body.ownerBootstrapConfigured, false);
  });
});


test("health fails closed when Google rejects the service-account token exchange", async () => {
  const account = await serviceAccountSecret();
  const requests = [];
  await withMockGoogleFetch(async (url, init) => {
    requests.push(url);
    assert.equal(url, OAUTH_TOKEN_URL, "a token rejection must stop before the Firestore request");
    assert.ok(init.signal instanceof AbortSignal, "Google OAuth token exchange must be time-bounded");
    return responseJson({ error: "invalid_grant" }, 400);
  }, async () => {
    const { body } = await health(liveEnv(account.raw));
    assert.equal(body.readinessScope, "live-probe-failed");
    assert.equal(body.liveFirestoreVerified, false);
    assert.equal(body.ready, false);
    assert.equal(body.bookingReady, false);
    assert.equal(JSON.stringify(body).includes("invalid_grant"), false);
  });
  assert.deepEqual(requests, [OAUTH_TOKEN_URL]);
});

test("health fails closed when the service-account private key is malformed", async () => {
  const invalidServiceAccount = JSON.stringify({
    type: "service_account",
    project_id: "ram-clinics-f55dd",
    client_email: "synthetic-invalid-key@ram-clinics-f55dd.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----synthetic-test-invalid-key-----END PRIVATE KEY-----",
  });
  const { body } = await health(liveEnv(invalidServiceAccount));
  assert.equal(body.readinessScope, "live-probe-failed");
  assert.equal(body.liveFirestoreVerified, false);
  assert.equal(body.ready, false);
  assert.equal(body.bookingReady, false);
});
