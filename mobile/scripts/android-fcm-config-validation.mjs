import assert from "node:assert/strict";

export function validateApprovedAndroidFirebaseConfig(config, {
  appId = "com.ramclinics.app",
  projectId = "ram-clinics-f55dd",
  projectNumber = "571061190162",
} = {}) {
  assert.equal(
    config?.project_info?.project_id,
    projectId,
    "Firebase Android config must point to the approved production project.",
  );
  assert.equal(
    String(config?.project_info?.project_number),
    String(projectNumber),
    "Firebase Android config must use the approved project number.",
  );
  assert.ok(
    Array.isArray(config?.client)
      && config.client.some(client => client?.client_info?.android_client_info?.package_name === appId),
    "google-services.json must include the approved Android package ID.",
  );
  return true;
}

export function hasEnabledFirebaseInstallationIds(manifest) {
  assert.equal(typeof manifest, "string", "Android manifest content must be text.");
  return /<meta-data\b(?=[^>]*\bandroid:name\s*=\s*["']firebase_messaging_installation_id_enabled["'])(?=[^>]*\bandroid:value\s*=\s*["']true["'])[^>]*>/su.test(manifest);
}
