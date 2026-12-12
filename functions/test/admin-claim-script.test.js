import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../scripts/admin-claim.mjs", import.meta.url), "utf8");
const deployConfig = JSON.parse(readFileSync(new URL("../../firebase.json", import.meta.url), "utf8"));

test("admin claim helper is project-locked and defaults to read-only verification", () => {
  assert.match(source, /EXPECTED_PROJECT_ID = "ram-care-security-test"/);
  assert.match(source, /activeProjectId !== EXPECTED_PROJECT_ID/);
  assert.match(source, /confirmedProjectId !== EXPECTED_PROJECT_ID/);
  assert.match(source, /mode = "verify"/);
  assert.match(source, /CONFIRM_ADMIN_CLAIM_UID !== uid/);
  assert.match(source, /setCustomUserClaims\(uid,/);
  assert.match(source, /\.\.\.\(user\.customClaims \|\| \{\}\)/);
  assert.match(source, /user\.customClaims\?\.admin !== true/);
  assert.ok(deployConfig.functions.ignore.includes("scripts/**"), "the manual admin-claim tool must not ship with deployed Cloud Functions");
});
