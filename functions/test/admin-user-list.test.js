import test from "node:test";
import assert from "node:assert/strict";
import { selectEligibleManagerAccounts } from "../scripts/list-admin-claim-users.mjs";

test("read-only account audit selects only enabled accounts with a strict admin claim", () => {
  const result = selectEligibleManagerAccounts([
    { uid: "z-enabled-admin", email: "manager@example.test", emailVerified: true, disabled: false, customClaims: { admin: true }, passwordHash: "must-not-be-output" },
    { uid: "a-enabled-admin", email: "owner@example.test", emailVerified: false, disabled: false, customClaims: { admin: true } },
    { uid: "disabled-admin", email: "disabled@example.test", disabled: true, customClaims: { admin: true } },
    { uid: "string-claim", email: "string@example.test", disabled: false, customClaims: { admin: "true" } },
    { uid: "ordinary-user", email: "user@example.test", disabled: false, customClaims: { role: "admin" } },
  ]);

  assert.equal(result.enabledAdminClaimCount, 2);
  assert.equal(result.disabledAdminClaimCount, 1);
  assert.deepEqual(result.eligibleManagers, [
    { uid: "a-enabled-admin", email: "owner@example.test", emailVerified: false },
    { uid: "z-enabled-admin", email: "manager@example.test", emailVerified: true },
  ]);
  assert.equal(JSON.stringify(result).includes("passwordHash"), false);
});

test("the account audit does not promote string or inferred administrator roles", () => {
  const result = selectEligibleManagerAccounts([
    { uid: "string-claim", customClaims: { admin: "true" } },
    { uid: "role-only", customClaims: { role: "admin" } },
    { uid: "no-claims", customClaims: {} },
  ]);

  assert.deepEqual(result, {
    eligibleManagers: [],
    enabledAdminClaimCount: 0,
    disabledAdminClaimCount: 0,
  });
});

test("disabled administrator claims are reported but excluded from the eligible registry list", () => {
  const result = selectEligibleManagerAccounts([
    { uid: "disabled-1", disabled: true, customClaims: { admin: true } },
    { uid: "enabled-1", disabled: false, customClaims: { admin: true } },
  ]);

  assert.deepEqual(result.eligibleManagers, [
    { uid: "enabled-1", email: null, emailVerified: false },
  ]);
  assert.equal(result.disabledAdminClaimCount, 1);
});
