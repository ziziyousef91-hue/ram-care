# RAM Clinics — security review and rollout plan

This is a review-only branch. Nothing in this PR has been merged or deployed to GitHub Pages or Firebase. The production application and published Firestore rules remain unchanged. The product display name is **RAM Clinics**; repository, cache prefix, Firebase project, and legacy collection identifiers keep their existing technical names for compatibility.

## Current security boundary

- Production on `main` remains on the admin-only Firestore rules baseline.
- This review branch validates staff sign-in against a server-managed `ram_care_users/{uid}` profile with an allowlisted role and `active: true`; the client cannot grant itself a role.
- Review-branch staff routes use separate contact, booking, medical, and treatment collections instead of the combined legacy patient collection.
- The admin workflow still uses legacy combined patient records. Those records must remain inaccessible to staff.
- Proposed role-aware rules are test-only and have not been published. No live records have been migrated or deployed.

## Completed on the review branch

1. Preserved an admin-only Firestore rules baseline.
2. Added proposed role rules with strict employee-profile schemas, active-profile checks, record field/type/length validation, and denial of staff reads from malformed or combined legacy records.
3. Added Firestore emulator tests for role boundaries, inactive/contaminated profiles, client-forged roles, malformed/nested records, queries, and deletion guards.
4. Added a local-only patient and booking backup splitter. It has no Firebase connection or database write path; it strips document IDs from payloads, blocks duplicate/invalid IDs and malformed bookings, and reports repeated phone candidates for manual review.
5. Hardened UID-bound offline queue envelopes, scoped record caches, payload allowlists, date/time and calculated-amount checks, queue revalidation before replay, and import batch validation.
6. Added review-branch staff profile handling and separate read/write paths while keeping production unchanged.
7. Required doctor writes to clinical and treatment records to identify the authenticated writer in `updatedBy`; tests reject omitted or spoofed audit identities.
8. Added warnings before sensitive exports, safer queue handling on logout, PWA cache versioning, automated tests, and the **RAM Clinics** display-name update.
9. Updated the app title/header, PWA manifest, privacy page, README, and security documentation to use the new product name.

## Remaining work before any production rollout

1. **Rehearse migration on a separate Firebase test project.** Use synthetic test data, compare IDs/counts/field sets, and manually review duplicates, malformed records, unknown legacy fields, and free-text notes.
2. **Resolve un-migrated domains.** Operational notes and finance remain admin-only/review-only. Nursing and intern permissions require explicit policy review rather than inferred access.
3. **Run browser end-to-end tests.** Verify staff login/profile revocation, role-specific reads and writes, offline edits, reconnect, deletion, tampered queues, imports, cross-tab behavior, account switching, and logout/cache clearing.
4. **Review backups and rollout/rollback.** Create an independent encrypted backup and documented rollback procedure. Obtain explicit approval before any production rules, migration, or deployment changes.

## Verification

Commit `caccd643df701b4f84ee286ba567f15f3e1ca053` passed GitHub Actions run [48193202160](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48193202160) with **31/31 tests passing** after adding audit-actor enforcement to the proposed rules. Regression coverage was then extended to assert the browser save path and both clinical rule guards; the resulting branch head must pass CI again. Automated checks do not replace real-browser end-to-end testing.

## Safety rule

Do not merge, deploy, publish proposed rules, enable production staff access, or migrate production data until the remaining items above pass review. Keep the PR in draft state until then.
