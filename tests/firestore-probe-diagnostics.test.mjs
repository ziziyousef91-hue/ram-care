import assert from "node:assert/strict";
import test from "node:test";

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
