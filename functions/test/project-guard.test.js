import test from "node:test";
import assert from "node:assert/strict";
import {
  assertApprovedFirebaseProject,
  getFirebaseProjectApprovalFailure,
} from "../project-guard.js";

class FakeHttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

test("shared Firebase project guard allows only an explicitly approved non-test project", () => {
  const keys = [
    "GCLOUD_PROJECT",
    "GCP_PROJECT",
    "GOOGLE_CLOUD_PROJECT",
    "RAM_CLINICS_APPROVED_PROJECT_ID",
  ];
  const previous = new Map(keys.map(key => [key, process.env[key]]));

  try {
    for (const key of keys) delete process.env[key];

    assert.match(
      getFirebaseProjectApprovalFailure("", ""),
      /runtime project ID could not be resolved/,
      "unknown runtime project must fail closed",
    );

    assert.match(
      getFirebaseProjectApprovalFailure("ram-care-security-test", "ram-care-security-test"),
      /disabled in the test-only project/,
      "the test project is blocked even if explicitly named as approved",
    );

    assert.match(
      getFirebaseProjectApprovalFailure("ram-care-clinic-prod", ""),
      /no clinic-approved Firebase project ID is configured/,
      "a non-test project is still blocked when approval is absent",
    );

    assert.match(
      getFirebaseProjectApprovalFailure("ram-care-clinic-a", "ram-care-clinic-b"),
      /not the explicitly approved clinic project/,
      "a mismatched runtime project must fail closed",
    );

    assert.equal(
      getFirebaseProjectApprovalFailure("ram-care-clinic-prod", "ram-care-clinic-prod"),
      null,
      "only an exact match to an explicit approved project is allowed",
    );

    assert.throws(
      () => assertApprovedFirebaseProject(FakeHttpsError, "ram-care-clinic-a", "ram-care-clinic-b"),
      error => error instanceof FakeHttpsError && error.code === "failed-precondition",
    );

    process.env.GCLOUD_PROJECT = "ram-care-clinic-prod";
    process.env.RAM_CLINICS_APPROVED_PROJECT_ID = "ram-care-clinic-prod";
    assert.match(
      getFirebaseProjectApprovalFailure("ram-care-clinic-prod", ""),
      /no clinic-approved Firebase project ID is configured/,
      "an explicit empty approval must fail closed even if the environment override matches the runtime",
    );
    assert.equal(
      getFirebaseProjectApprovalFailure(undefined, undefined),
      null,
      "environment fallback is available only when no explicit approval argument was supplied",
    );
  } finally {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
