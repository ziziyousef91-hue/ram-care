import test from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { bootstrapFirstClinicManager } from "../scripts/bootstrap-first-manager.mjs";

const AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT_ID = "demo-ram-clinics-bootstrap-suite";

function assertLoopbackHost(host, name) {
  const match = /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/iu.exec(host || "");
  if (!match) {
    throw new Error(name + " must point to a loopback emulator host, not a remote service.");
  }
}

assertLoopbackHost(AUTH_EMULATOR_HOST, "FIREBASE_AUTH_EMULATOR_HOST");
assertLoopbackHost(FIRESTORE_EMULATOR_HOST, "FIRESTORE_EMULATOR_HOST");

async function resetEmulatorState(auth, db) {
  // The integration suite uses one demo project ID for all emulators. Clean
  // previous synthetic state before each scenario so the suite tests isolation
  // rather than relying on the emulator's multi-project mode.
  const users = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    users.push(...page.users);
    pageToken = page.pageToken;
  } while (pageToken);

  for (let offset = 0; offset < users.length; offset += 1000) {
    const batch = users.slice(offset, offset + 1000);
    if (batch.length) await auth.deleteUsers(batch.map(user => user.uid));
  }

  for (const collection of await db.listCollections()) {
    await db.recursiveDelete(collection);
  }
}

async function withEmulatorProject(callback) {
  const app = initializeApp({ projectId: PROJECT_ID }, "bootstrap-integration");
  const auth = getAuth(app);
  const db = getFirestore(app);
  try {
    await resetEmulatorState(auth, db);
    return await callback({ projectId: PROJECT_ID, approvedProjectId: PROJECT_ID, auth, db });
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
  await withEmulatorProject(async env => {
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
  await withEmulatorProject(async env => {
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
  await withEmulatorProject(async env => {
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
