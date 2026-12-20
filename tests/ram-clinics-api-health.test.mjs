import test from "node:test";
import assert from "node:assert/strict";
import { handleRamClinicsApiRequest } from "../public/ram-clinics-api.js";

const HEALTH_URL = "https://ram-clinics-ui.pages.dev/api/ram-clinics/health";
const PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\\nsynthetic-test-key-material\\n-----END PRIVATE KEY-----";
const SERVICE_ACCOUNT_SECRET = JSON.stringify({
  type: "service_account",
  project_id: "ram-clinics-f55dd",
  client_email: "synthetic-worker@ram-clinics-f55dd.iam.gserviceaccount.com",
  private_key: PRIVATE_KEY,
});
const RATE_LIMIT_SECRET = "synthetic-rate-limit-secret-at-least-32-characters";
const BOOTSTRAP_SECRET = "synthetic-owner-bootstrap-secret-at-least-32-characters";

async function health(env = {}) {
  const request = new Request(HEALTH_URL, { method: "GET" });
  const response = await handleRamClinicsApiRequest(request, env, new URL(HEALTH_URL));
  return { response, body: await response.json() };
}

test("health fails closed when runtime secrets are missing", async () => {
  const { response, body } = await health({});
  assert.equal(response.status, 200);
  assert.equal(body.readinessScope, "configuration-only");
  assert.equal(body.ready, false);
  assert.equal(body.bookingReady, false);
  assert.equal(body.ownerBootstrapConfigured, false);
});

test("first-owner readiness remains false when the bootstrap secret is absent and live Firestore is unverified", async () => {
  const { body } = await health({
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "true",
    RAM_CLINICS_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT_SECRET,
    RAM_CLINICS_RATE_LIMIT_HASH_SECRET: RATE_LIMIT_SECRET,
  });
  assert.equal(body.readinessScope, "live-probe-failed");
  assert.equal(body.liveFirestoreVerified, false);
  assert.equal(body.ready, false);
  assert.equal(body.bookingReady, false);
  assert.equal(body.ownerBootstrapConfigured, false);
});

test("health reports failed live verification without returning secret material", async () => {
  const { body } = await health({
    RAM_CLINICS_WORKER_BACKEND_ENABLED: "true",
    RAM_CLINICS_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT_SECRET,
    RAM_CLINICS_RATE_LIMIT_HASH_SECRET: RATE_LIMIT_SECRET,
    RAM_CLINICS_OWNER_BOOTSTRAP_SECRET: BOOTSTRAP_SECRET,
  });
  assert.equal(body.readinessScope, "live-probe-failed");
  assert.equal(body.liveFirestoreVerified, false);
  assert.equal(body.ready, false);
  assert.equal(body.bookingReady, false);
  assert.equal(body.ownerBootstrapConfigured, true);
  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes(PRIVATE_KEY), false);
  assert.equal(serialized.includes(RATE_LIMIT_SECRET), false);
  assert.equal(serialized.includes(BOOTSTRAP_SECRET), false);
});
