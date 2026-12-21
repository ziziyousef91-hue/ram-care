import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";

import { handleRamClinicsApiRequest } from "../public/ram-clinics-api.js";

const HEALTH_URL = "https://ram-clinics-ui.pages.dev/api/ram-clinics/health";

test("health reports a safe fixed code when the service-account private key cannot be imported", async () => {
  const env = {
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "true",
    RAM_CLINICS_SERVICE_ACCOUNT_JSON: JSON.stringify({
      type: "service_account",
      project_id: "ram-clinics-f55dd",
      client_email: "firebase-adminsdk-fbsvc@ram-clinics-f55dd.iam.gserviceaccount.com",
      private_key_id: "unit-test-key",
      // Intentionally malformed test-only key: this verifies diagnostics without any real secret.
      private_key: "-----BEGIN PRIVATE KEY-----\\nnot-a-valid-key\\n-----END PRIVATE KEY-----\\n",
    }),
    RAM_CLINICS_OWNER_BOOTSTRAP_SECRET: "test-only-owner-secret-long-enough-32",
    RAM_CLINICS_RATE_LIMIT_HASH_SECRET: "test-only-rate-limit-secret-long-enough-32",
    RAM_CLINICS_PUBLIC_BOOKING_ENABLED: "false",
  };
  const request = new Request(HEALTH_URL, { method: "GET" });
  const response = await handleRamClinicsApiRequest(request, env, new URL(HEALTH_URL));
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.projectId, "ram-clinics-f55dd");
  assert.equal(body.firestoreProbeFailure, "private_key_import_failed");
  assert.equal(body.liveFirestoreVerified, false);
  assert.equal(body.ready, false);
  assert.equal(body.bookingReady, false);
  assert.equal(JSON.stringify(body).includes("not-a-valid-key"), false);
  assert.equal(JSON.stringify(body).includes("test-only-owner-secret"), false);
});

test("health identifies configuration-only readiness without attempting Firebase access", async () => {
  const env = {
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "true",
    RAM_CLINICS_SERVICE_ACCOUNT_JSON: "",
    RAM_CLINICS_PUBLIC_BOOKING_ENABLED: "false",
  };
  const request = new Request(HEALTH_URL, { method: "GET" });
  const response = await handleRamClinicsApiRequest(request, env, new URL(HEALTH_URL));
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.readinessScope, "configuration-only");
  assert.equal(body.firestoreProbeFailure, "configuration_not_ready");
  assert.equal(body.liveFirestoreVerified, false);
  assert.equal(body.ready, false);
  assert.equal(body.bookingReady, false);
});

function testServiceAccount(privateKeyId) {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return JSON.stringify({
    type: "service_account",
    project_id: "ram-clinics-f55dd",
    client_email: "firebase-adminsdk-fbsvc@ram-clinics-f55dd.iam.gserviceaccount.com",
    private_key_id: privateKeyId,
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  });
}

async function withMockFetch(mockFetch, callback) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

test("health accepts a valid empty Firestore response with omitted collectionIds", async () => {
  const env = {
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "true",
    RAM_CLINICS_SERVICE_ACCOUNT_JSON: testServiceAccount("test-empty-list-key-20261221"),
    RAM_CLINICS_RATE_LIMIT_HASH_SECRET: "test-only-rate-limit-secret-long-enough-32",
    RAM_CLINICS_OWNER_BOOTSTRAP_SECRET: "test-only-owner-secret-long-enough-32",
    RAM_CLINICS_PUBLIC_BOOKING_ENABLED: "false",
  };

  await withMockFetch(async (resource) => {
    const url = typeof resource === "string" ? resource : resource.url;
    if (url === "https://oauth2.googleapis.com/token") {
      return jsonResponse({ access_token: "synthetic-test-access-token", expires_in: 3600 });
    }
    if (url.includes("firestore.googleapis.com/v1/projects/ram-clinics-f55dd/databases/(default)/documents:listCollectionIds")) {
      // Empty protobuf repeated fields are permitted to be omitted from ProtoJSON.
      return jsonResponse({});
    }
    throw new Error("Unexpected test fetch target.");
  }, async () => {
    const request = new Request(HEALTH_URL, { method: "GET" });
    const response = await handleRamClinicsApiRequest(request, env, new URL(HEALTH_URL));
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.liveFirestoreVerified, true);
    assert.equal(body.ready, true);
    assert.equal(body.bookingReady, false);
    assert.equal(body.firestoreProbeFailure, null);
  });
});

test("health rejects a non-JSON 200 response instead of treating it as an empty Firestore database", async () => {
  const env = {
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "true",
    RAM_CLINICS_SERVICE_ACCOUNT_JSON: testServiceAccount("test-invalid-json-key-20261221"),
    RAM_CLINICS_RATE_LIMIT_HASH_SECRET: "test-only-rate-limit-secret-long-enough-32",
    RAM_CLINICS_PUBLIC_BOOKING_ENABLED: "false",
  };

  await withMockFetch(async (resource) => {
    const url = typeof resource === "string" ? resource : resource.url;
    if (url === "https://oauth2.googleapis.com/token") {
      return jsonResponse({ access_token: "synthetic-test-access-token", expires_in: 3600 });
    }
    if (url.includes("firestore.googleapis.com/v1/projects/ram-clinics-f55dd/databases/(default)/documents:listCollectionIds")) {
      return new Response("<html>not JSON</html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    throw new Error("Unexpected test fetch target.");
  }, async () => {
    const request = new Request(HEALTH_URL, { method: "GET" });
    const response = await handleRamClinicsApiRequest(request, env, new URL(HEALTH_URL));
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.liveFirestoreVerified, false);
    assert.equal(body.ready, false);
    assert.equal(body.bookingReady, false);
    assert.equal(body.firestoreProbeFailure, "google_invalid_json_response");
  });
});

test("health rejects a JSON array as a Firestore collection-list response", async () => {
  const env = {
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "true",
    RAM_CLINICS_SERVICE_ACCOUNT_JSON: testServiceAccount("test-array-response-key-20261221"),
    RAM_CLINICS_RATE_LIMIT_HASH_SECRET: "test-only-rate-limit-secret-long-enough-32",
    RAM_CLINICS_PUBLIC_BOOKING_ENABLED: "false",
  };

  await withMockFetch(async (resource) => {
    const url = typeof resource === "string" ? resource : resource.url;
    if (url === "https://oauth2.googleapis.com/token") {
      return jsonResponse({ access_token: "synthetic-test-access-token", expires_in: 3600 });
    }
    if (url.includes("firestore.googleapis.com/v1/projects/ram-clinics-f55dd/databases/(default)/documents:listCollectionIds")) {
      return jsonResponse([]);
    }
    throw new Error("Unexpected test fetch target.");
  }, async () => {
    const request = new Request(HEALTH_URL, { method: "GET" });
    const response = await handleRamClinicsApiRequest(request, env, new URL(HEALTH_URL));
    const body = await response.json();

    assert.equal(body.liveFirestoreVerified, false);
    assert.equal(body.ready, false);
    assert.equal(body.bookingReady, false);
    assert.equal(body.firestoreProbeFailure, "firestore_unexpected_response");
  });
});
