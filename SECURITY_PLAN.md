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
3. Added Firestore emulator tests for role boundaries, inactive/contaminated profiles, client-forged roles, malformed/nested records, queries, deletion guards, and the migration-readiness gate required before staff collection lists are enabled.
4. Added a local-only patient and booking backup splitter. It has no Firebase connection or database write path; it strips document IDs from payloads, blocks duplicate/invalid IDs and malformed bookings, and reports repeated phone candidates for manual review.
5. Hardened UID-bound offline queue envelopes, scoped record caches, payload allowlists, date/time and calculated-amount checks, queue revalidation before replay, and import batch validation.
6. Added review-branch staff profile handling and separate read/write paths while keeping production unchanged.
7. Required doctor writes to clinical and treatment records to identify the authenticated writer in `updatedBy`; tests reject omitted or spoofed audit identities.
8. Added a live listener for each staff member's own authorization profile. If the profile is deleted, deactivated, malformed, or changed to another role—or the profile read is denied—the app clears visible/cached records and signs the user out while preserving their pending offline queue for recovery.
9. Added a locked-down `ram_care_security_config/staffCollectionsV1` readiness marker. Staff collection list queries stay blocked until an admin has audited the separated data; managed staff collections are excluded from the generic admin fallback so even admin writes must pass their schema checks.
10. Added warnings before sensitive exports, safer queue handling on logout, PWA cache versioning, automated tests, and the **RAM Clinics** display-name update.
11. Updated the app title/header, PWA manifest, privacy page, README, and security documentation to use the new product name.

## Remaining work before any production rollout

1. **Rehearse migration on a separate Firebase test project.** Use synthetic test data, compare IDs/counts/field sets, and manually review duplicates, malformed records, unknown legacy fields, and free-text notes.
2. **Resolve un-migrated domains.** Operational notes and finance remain admin-only/review-only. Nursing and intern permissions require explicit policy review rather than inferred access.
3. **Expand browser end-to-end coverage.** A Playwright test now exercises reception login, hides the diagnosis editor and synthetic diagnosis, then deactivates the staff profile during the session and verifies sign-out and cache clearing against local emulators. Still to cover: offline edits/reconnect/deletion, tampered queues, imports, cross-tab behavior, account switching, and broader role-specific journeys.
4. **Review backups and rollout/rollback.** Create an independent encrypted backup and documented rollback procedure. Obtain explicit approval before any production rules, migration, or deployment changes.

## Verification

Commit `b17a2f4edbb792c2957cf7e9203945ad7342ae44` passed GitHub Actions runs [48193555066](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48193555066) and [48193559523](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48193559523), with **32/32 unit/emulator and source checks passing** at that stage. The first Playwright attempt correctly exposed that collection-level schema checks deny Firestore list queries instead of filtering results. The proposed rules now use a strict admin-controlled readiness marker to block staff lists until the separated data has been audited, while validating every new write and blocking malformed direct reads. The updated browser suite is being rerun against isolated emulators. Automated tests do not replace a separate Firebase test-project migration rehearsal.

## Safety rule

Do not merge, deploy, publish proposed rules, enable production staff access, or migrate production data until the remaining items above pass review. Keep the PR in draft state until then.
