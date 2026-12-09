# RAM Clinics — security review and rollout plan

This is a review-only branch. Nothing in this PR has been merged or deployed to GitHub Pages or Firebase. The production application and published Firestore rules remain unchanged. The product display name is **RAM Clinics**; repository, cache prefix, Firebase project, and legacy collection identifiers keep their existing technical names for compatibility.

## Current security boundary

- Production on `main` remains on the admin-only Firestore rules baseline.
- This review branch validates staff sign-in against a server-managed `ram_care_users/{uid}` profile with an allowlisted role and `active: true`; the client cannot grant itself a role.
- Review-branch staff routes use separate contact, booking, medical, and treatment collections instead of the combined legacy patient collection.
- The admin workflow still uses legacy combined patient records. Those records must remain inaccessible to staff.
- Proposed role-aware rules are test-only and have not been published. No live records have been migrated or deployed.

## Completed on the review branch

1. Added an explicit admin-only safety baseline in `firestore.rules` on this review branch. The `main` branch did not previously include this file; it has not been published to Firebase, so deployed rules remain unchanged.
2. Added proposed role rules with strict employee-profile schemas, active-profile checks, record field/type/length validation, and denial of staff reads from malformed or combined legacy records.
3. Added Firestore emulator tests for role boundaries, inactive/contaminated profiles, client-forged roles, malformed/nested records, queries, deletion guards, and the migration-readiness gate required before staff collection lists are enabled.
4. Added a local-only patient and booking backup splitter. It has no Firebase connection or database write path; it strips document IDs from payloads, blocks duplicate/invalid IDs and malformed bookings, and reports repeated phone candidates for manual review.
5. Hardened UID-bound offline queue envelopes, scoped record caches, payload allowlists, date/time and calculated-amount checks, queue revalidation before replay, and import batch validation.
6. Added review-branch staff profile handling and separate read/write paths while keeping production unchanged.
7. Required doctor writes to clinical and treatment records to identify the authenticated writer in `updatedBy`; tests reject omitted or spoofed audit identities.
8. Added a live listener for each staff member's own authorization profile. If the profile is deleted, deactivated, malformed, or changed to another role—or the profile read is denied—the app clears visible/cached records and signs the user out while preserving their pending offline queue for recovery.
9. Added a locked-down `ram_care_security_config/staffCollectionsV1` readiness marker. Staff collection list queries stay blocked until an admin has audited the separated data; managed staff collections are excluded from the generic admin fallback so even admin writes must pass their schema checks.
10. Added a live listener for the readiness marker. If the required data domains are no longer approved, the app clears sensitive records/caches and signs the employee out while preserving pending offline edits for recovery.
11. Added warnings before sensitive exports, safer queue handling on logout, PWA cache versioning, automated tests, and the **RAM Clinics** display-name update.
12. Updated the app title/header, PWA manifest, privacy page, README, and security documentation to use the new product name.

## Remaining work before any production rollout

1. **Rehearse migration on a separate Firebase test project.** Use synthetic test data, compare IDs/counts/field sets, and manually review duplicates, malformed records, unknown legacy fields, and free-text notes.
2. **Resolve un-migrated domains.** Operational notes and finance remain admin-only/review-only. Nursing and intern permissions require explicit policy review rather than inferred access.
3. **Browser end-to-end checks.** The expanded isolated Chromium suite passed on head `0edb239ffa5af3b8c2c688d96b1809fe75d14008` in both push run [48249275226](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48249275226) and pull-request run [48249282963](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48249282963). It covers reception offline create/delete and reconnect, doctor clinical access and contact-field restrictions, nursing treatment-only visibility, intern access denial pending policy approval, profile/readiness revocation, cache clearing/sign-out, cross-tab sign-out, account-switch queue isolation, tampered-queue rejection, malformed-import rejection, successful synthetic backup import/sync, and hostile document-ID HTML-injection checks. Policy decisions for intern/finance/free-text notes and the separate Firebase test-project rehearsal remain release gates.
4. **Review backups and rollout/rollback.** Create an independent encrypted backup and documented rollback procedure. Obtain explicit approval before any production rules, migration, or deployment changes.

## Verification

The functional code baseline `569b87ea349e7c9391135fc396e22e91bad01cbc` passed run [48247380296](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48247380296). The expanded role-browser baseline `0edb239ffa5af3b8c2c688d96b1809fe75d14008` passed both run [48249275226](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48249275226) and run [48249282963](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48249282963), including Firestore emulator tests and all expanded Chromium browser checks.

These checks validate only the review branch and local emulators. They do not replace migration/reconciliation against the separate Firebase test project or independent encrypted-backup/rollback review.
## Latest verification update — 2026-12-09

The latest tested code head `d51a83fa105d0dc56b0403f5888d9b8fb13274fd` passed both GitHub Actions push run [48268062538](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48268062538) and pull-request run [48268072476](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48268072476). Both completed successfully, including the Firestore emulator/Node test step and the full Chromium staff browser end-to-end suite.

The added `tests/migration-emulator.test.mjs` runs a synthetic legacy backup through the local splitter; reconciles input/accepted counts, IDs and field allowlists; seeds only synthetic split payloads into a dedicated local Firestore Emulator test project; and verifies reception, doctor, nursing and intern access boundaries against the proposed rules. This is local-emulator verification and does not replace the separate `ram-care-security-test` Firebase project rehearsal.

## Safety rule

Do not merge, deploy, publish proposed rules, enable production staff access, or migrate production data until the remaining items above pass review. Keep the PR in draft state until then.


## Admin identity alignment finding — 2026-12-09

The review of `index.html` and `firestore.roles-proposed.rules` found two different admin authorization mechanisms:

- The browser currently recognizes the admin by comparing the signed-in Firebase UID with a fixed UID constant.
- The proposed Firestore rules authorize admin operations only when the verified Firebase Auth token contains the server-issued `admin: true` custom claim.

The project owner reports that the fixed UID in the browser file belongs to their account. This is user-reported and has not been independently verified through Firebase Admin SDK or token inspection. Project ownership in the Firebase Console alone does not prove that a user's ID token contains the custom claim.

**Release blocker:** do not assume the account can pass both mechanisms. Before any rollout, choose one consistent authorization design and test it in the isolated test project with synthetic accounts. If using the custom claim, issue it only through a trusted Admin SDK/server-side process after verifying the intended account, then verify the claim without sharing ID tokens or credentials. Do not grant admin based solely on a client-editable Firestore profile or the doctor/reception role.

No UID or custom claim was changed by this review. No Firebase rules were published, no cloud data was changed, and no production deployment or merge was performed.

## Latest admin-claim test verification — 2026-12-09

The review branch head `84535dd9b8cc8b57ea1d5d6bc5ea369389116257` passed GitHub Actions push run [48378279781](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48378279781). The run completed successfully through both the Firestore rules tests in the local emulator and the isolated Chromium staff browser end-to-end checks. The admin-claim test now seeds a synthetic document in the correct `ram_care_patient_admin` collection and verifies that a matching UID alone is denied, a synthetic context with the trusted `admin: true` claim is allowed, and a doctor context without that claim is denied.

This remains local-emulator evidence only. It does not verify any real user's custom claim in Firebase Authentication or Firestore access in the separate `ram-care-security-test` cloud project. No production rules were published, no live data was changed, and no merge or deployment was performed.


## Owner-reported Rules Playground observations — 2026-12-09

The project owner reported the following Rules Playground simulation outcomes: unauthenticated read **DENIED**, unauthenticated create **DENIED**, and authenticated `get` for `ram_care_security_probe/test-only` **DENIED**. These are recorded strictly as Rules Playground simulations. They are not proof of a live cloud request, a production Firestore rules deployment, or an integration test against the separate `ram-care-security-test` Firebase project.

## Owner-managed login scope and current review PR

The clinic owner manages the manager account and login details; this review does not request credentials, ID tokens, or account secrets. Other code/security review work continues independently. The current branch is tracked in [draft PR #2](https://github.com/ziziyousef91-hue/ram-care/pull/2). GitHub Actions run [48378621636](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48378621636) passed its local Firestore-emulator and isolated Chromium staff browser tests. This is local test evidence only.

The admin identity alignment finding above remains a production-release gate: the browser's fixed-UID check and the proposed rules' trusted `admin: true` claim must be aligned and verified in the isolated test project. This note does not authorize changing the owner-managed account, publishing rules, merging, deploying, or migrating live data.


## Deployment artifact parity finding — 2026-12-10

A review of the possible static deployment outputs found that the root `index.html` had the primary split-patient model, preview-host guard, and trusted admin-claim check, while `public/index.html` was an older monolithic app without the host guard and still referenced the retired combined patient collection. This could make the deployed artifact depend on Cloudflare Pages' configured output directory.

The review branch now synchronizes `public/index.html` with the root entry point, includes the local modules it imports under `public/`, synchronizes the public manifest/icon, and updates both service workers to cache the split-model modules under cache version `ram-care-cache-v6`. A regression test checks that both entry points enforce the host and trusted-claim guards, avoid the retired combined patient collection, import required local modules, target the same Firebase project, and that each deployment output includes the required modules and cache entries.

This is a repository-level fix only. The current GitHub Actions run must pass before treating the reviewed branch as verified. The actual Cloudflare Pages build/output-directory setting still must be checked during release review. No project settings, production Firebase rules, live patient data, merge status, or old application deployment were changed.


## Admin authorization alignment update — 2026-12-10

The review branch now uses the same authorization signal in the browser and proposed Firestore rules: only the verified Firebase Auth ID token claim `admin: true` opens the admin UI. A matching hard-coded UID alone no longer grants the browser admin state. The fixed production UID remains only for narrowly scoped legacy cache compatibility; it is not an authorization check.

The isolated Chromium E2E setup now issues `admin: true` to a synthetic test user through the Firebase Admin SDK connected to the local Auth Emulator. It no longer rewrites proposed Firestore rules to authorize that user by UID. The test verifies that the emulator user has the claim before running the browser workflow. The new dependency is confined to the test-only Node package; it is not imported into the browser app.

**Production release gate remains:** a trusted operator must verify that the intended production manager account has the correct claim in the production Firebase project, using the Admin SDK or Firebase Console tooling as appropriate. Do not send ID tokens, credentials, or service-account keys into chat or commit them. No production claim was issued or changed here. The updated local emulator/browser workflow must pass before this branch is considered verified.
