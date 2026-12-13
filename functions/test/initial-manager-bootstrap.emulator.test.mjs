import test from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { bootstrapFirstClinicManager } from "../scripts/bootstrap-first-manager.mjs";

const AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST;

if (!AUTH_EMULATOR_HOST || !FIRESTORE_EMULATOR_HOST) {
  throw new Error(
    "These integration tests must run inside firebase emulators:exec with both Auth and Firestore enabled.",
  );
}

async function withEmulatorProject(projectId, callback) {
  // Each scenario gets its own emulator project namespace so registry/auth state
  // cannot leak from one case into another. The IDs are deliberately demo-only.
  if (!projectId.startsWith("demo-ram-clinics-bootstrap-")) {
    throw new Error("Refusing to use a non-demo project ID in the bootstrap emulator test.");
  }
  const app = initializeApp({ projectId }, "bootstrap-integration-" + projectId);
  const auth = getAuth(app);
  const db = getFirestore(app);
  try {
    return await callback({ projectId, approvedProjectId: projectId, auth, db });
  } finally {
    await deleteApp(app);
  }
}

async function createVerifiedOwner(auth, suffix) {
  return auth.createUser({
    email: "owner-" + suffix + "@example.test",
    password: "Emulator-only-password-012345!",
    emailVerified: true,
    disabled: false,
  });
}

test("dry-run preflight is read-only against real Auth and Firestore emulators", async () => {
  await withEmulatorProject("demo-ram-clinics-bootstrap-dry", async env => {
    const owner = await createVerifiedOwner(env.auth, "dry");
    const result = await bootstrapFirstClinicManager({
      ...env,
      ownerEmail: owner.email,
    });

    assert.equal(result.dryRun, true);
    assert.equal(result.ready, true);
    assert.equal(result.writesPerformed, false);
    assert.equal((await env.auth.getUser(owner.uid)).customClaims?.admin, undefined);
    assert.equal((await env.db.doc("ram_care_security_config/managerRegistryV1").get()).exists, false);
    assert.equal((await env.db.doc("ram_care_admin_access/" + owner.uid).get()).exists, false);
  });
});

test("confirmed first-owner apply writes a valid registry, marker, and Auth claim in the emulators", async () => {
  await withEmulatorProject("demo-ram-clinics-bootstrap-apply", async env => {
    const owner = await createVerifiedOwner(env.auth, "apply");
    const result = await bootstrapFirstClinicManager({
      ...env,
      ownerEmail: owner.email,
      apply: true,
      confirmedProjectId: env.projectId,
      confirmedOwnerEmail: owner.email,
    });

    const verifiedOwner = await env.auth.getUser(owner.uid);
    const registry = await env.db.doc("ram_care_security_config/managerRegistryV1").get();
    const marker = await env.db.doc("ram_care_admin_access/" + owner.uid).get();

    assert.equal(result.success, true);
    assert.equal(result.registryInitialized, true);
    assert.equal(verifiedOwner.customClaims?.admin, true);
    assert.deepEqual(registry.data()?.activeUids, [owner.uid]);
    assert.equal(registry.data()?.initialized, true);
    assert.deepEqual(marker.data(), { active: true });
  });
});

test("a nested subcollection beneath a missing parent blocks bootstrap in the real Firestore emulator", async () => {
  await withEmulatorProject("demo-ram-clinics-bootstrap-nested", async env => {
    const owner = await createVerifiedOwner(env.auth, "nested");
    await env.db.doc(
      "ram_care_nested_archive/missing-parent/records/record-1",
    ).set({ payload: "synthetic emulator-only record" });

    await assert.rejects(
      bootstrapFirstClinicManager({
        ...env,
        ownerEmail: owner.email,
      }),
      /documents or nested subcollections/,
    );

    assert.equal((await env.auth.getUser(owner.uid)).customClaims?.admin, undefined);
    assert.equal((await env.db.doc("ram_care_security_config/managerRegistryV1").get()).exists, false);
    assert.equal((await env.db.doc("ram_care_admin_access/" + owner.uid).get()).exists, false);
  });
});
