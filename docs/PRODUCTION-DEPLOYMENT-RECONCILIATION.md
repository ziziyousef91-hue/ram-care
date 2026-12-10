# Production deployment reconciliation — release gate

This document is a safety checklist, not permission to deploy. Do not publish Firestore rules, promote a Pages deployment, enable staff access, or migrate real patient data without explicit release approval.

## 1. Current observed state

- Review branch: `ram-care-primary-new-model-2026-12-09`.
- Draft review: [PR #2](https://github.com/ziziyousef91-hue/ram-care/pull/2).
- Latest local-emulator and browser E2E CI run: [48431431569](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48431431569), success.
- Production Pages URL: `https://ram-clinics-ui.pages.dev`.
- Read-only source inspection of the production Pages URL found no `approvedProductionHosts` guard, no trusted `admin: true` claim check, active use of `ram_care_patients`, and a client-side `ADMIN_UID` constant. Treat the production artifact as unreconciled.
- Anonymous Firestore sentinel GET returned 403 in production and the isolated test project. This proves only those unauthenticated requests were denied; it does not prove authenticated role boundaries.
- No production rules were published and no live patient records were read or migrated during this review.

## 2. Cloudflare Pages reconciliation

A person with authorized Cloudflare dashboard access should inspect **Workers & Pages → ram-clinics-ui → Deployments / Settings** without promoting or editing anything initially.

Record and compare:
- connected Git repository and production branch;
- production deployment commit SHA and source branch;
- build command, root directory, and output directory;
- latest production deployment timestamp and any custom build configuration;
- whether `ram-clinics-ui.pages.dev` is in fact the intended production project or an old/parallel Pages project.

Do not copy a production deployment's settings into another project blindly. First establish which source and deployment are authoritative. Keep the old `ram-care` Worker intact until the replacement has been independently verified.

After the mismatch is explained, deploy only to a non-production preview and confirm its source SHA and expected security markers. A release candidate must not read/write the legacy combined collection and must enforce trusted custom claims. Do not promote to production until every release gate below is signed off.

## 3. Authenticated cloud-role test plan (isolated test project only)

Use only synthetic test identities and synthetic documents in `ram-care-security-test`. Never share passwords, ID tokens, service-account keys, or real patient data in GitHub or chat. Use a trusted server/Admin SDK path to provision claims; never let the browser set its own admin claim.

Required checks:
- Admin with trusted `admin: true`: intended allowed operations succeed.
- Reception: contact/booking operations allowed by policy; medical and treatment reads/writes denied.
- Doctor: approved medical/treatment operations allowed; finance and admin-only notes denied.
- Nursing: approved treatment reads/operations allowed; medical, finance, and admin-only notes denied.
- Intern, inactive account, missing/malformed role profile, and unauthenticated visitor: deny by default.
- Direct document reads **and list queries** tested, including dirty/malformed synthetic documents.
- Readiness flags remain false until a deterministic validator and reconciliation pass; test that an attempted access is denied while flags are false.
- Revoke readiness flags and verify access is denied again (rollback behavior).

Capture only test outcome, synthetic document IDs, project ID, rules version/commit, and timestamps. Do not capture tokens or personal data. A 403 anonymous request and local emulator success do not substitute for this matrix.

## 4. Data readiness and rollback

- Run the local readiness validator against a synthetic migration report.
- Resolve duplicates, malformed IDs, unknown fields, count mismatches, finance, reception notes, sessions, subscriptions, and inventory before marking the related collections ready.
- Rehearse migration and reconciliation in the isolated test project only.
- Test encrypted backup restore and rollback; keep backup material outside GitHub.
- Keep the PR Draft and production blocked until Cloudflare source alignment, authenticated cloud role tests, migration rehearsal, and rollback review are documented.

## 5. Explicit stop conditions

Stop and leave readiness flags closed if the deployment source/SHA is uncertain, any role test differs from policy, any count or schema mismatch remains, any unknown field is encountered, or rollback is unproven. Do not fix uncertainty by enabling billing, adding a payment method, publishing proposed rules, or reading live patient records.


## Review branch update — 2026-12-10 atomic, create-only backup restore

The review branch validates current split-model patient backups (including payment ledger and audit metadata) before restore. It builds all patient and companion-collection targets, then uses one Firestore transaction to read every target before any write. If **any target document already exists**, the transaction aborts with no writes; the importer does not merge or overwrite existing records. Concurrent creation of a target ID is covered by transaction conflict detection. The handler blocks restore while offline changes remain queued, requires a server connection for non-empty imports, rejects empty backups, more than 80 patients, or more than 500 total writes before committing, and updates visible/local state only after the transaction succeeds. Root and `public/` entry points must remain identical; both service workers use cache version `ram-care-cache-v8`.

Synthetic browser coverage includes a multi-domain backup (patient + booking + session), split patient medical/treatment/finance documents, an oversized 501-booking backup that must not write any record, and a collision case proving that a new patient earlier in a backup is not written if a later booking ID already exists. The original colliding booking must remain unchanged and no offline queue entry may be created.

Create-only import now offers a **guarded in-session rollback** for the most recent successful import. The undo is available only while the same account's page session remains open; it reads and verifies every imported document against the original payload, then deletes all of them in one transaction. If even one document is missing or changed, the entire undo is refused and no imported record is deleted. The in-memory journal is intentionally cleared on logout/account change and is not durable across reloads, so this is not a replacement for a separately rehearsed, durable rollback workflow in the isolated Firebase test project. Never delete imported records blindly after a later edit. Do not treat this note as cloud-project verification or authorization to publish production rules, deploy, or enable staff.


## Read-only preview parity check — 2026-12-10

A fresh read-only fetch of `https://ram-care-primary-new-model-2.ram-clinics-ui.pages.dev/` still showed the preview-safe login gate, but the served HTML did not contain the current create-only restore marker (`backup-restore-conflict`) present in the reviewed branch. The Cloudflare PR status metadata also reported the latest `ram-care` Worker build as `Failed / Not deployed` for commit `f20e2d2f79a4b6be91cf2d147574219c6e711a9d`; this is not evidence that the Pages preview deployment changed.

Treat the preview as **not reconciled to the current reviewed source**. Do not use it for real accounts or patient data, and do not claim the latest source is deployed until Cloudflare Pages shows a successful preview with the reviewed commit SHA. No deployment was triggered from this review, and no production target was edited.


## Current release verification — 2026-12-10 (read-only)

This section supersedes earlier live-page observations above where they conflict with this fresh source inspection.

- Latest GitHub Actions runs on review head `81412d8b0ac228f80d85fc8963297e86ec4e41cf`: [push run 48498942301](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48498942301) and [PR run 48498947478](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48498947478) both completed successfully. The PR job log reports **97 tests passed, 0 failed** in the Firestore emulator suite; Chromium E2E completed successfully. The browser test code explicitly checks both guarded rollback outcomes: a modified imported session blocks the entire rollback, then restoring the exact synthetic payload allows atomic rollback while preserving a pre-existing conflicting booking.
- Fresh read-only fetch of the branch preview `https://ram-care-primary-new-model-2.ram-clinics-ui.pages.dev/` returned HTTP 200 and contains `approvedProductionHosts`, the refreshed trusted-claim check `getIdTokenResult(user, true)`, and the create-only restore conflict/rollback logic. This establishes that those markers are currently served; it does **not** prove the exact Pages deployment SHA or test authenticated cloud access. The preview host remains outside the app's allowlist and must not be used with real credentials or live patient data.
- Fresh read-only fetch of production `https://ram-clinics-ui.pages.dev/` returned HTTP 200 and **does contain** the hostname guard. Correction: the prior statement that this live page had no host guard is outdated. The normal patient list uses the separated collections; the legacy collection name `ram_care_patients` appears in a retirement comment and the read-only readiness audit's legacy collection map, not as the normal patient-list listener.
- The production-served HTML still **does not contain** `getIdTokenResult(user, true)` / the trusted `admin: true` token-claim gate and does not contain the current create-only restore conflict marker. Its login gate still grants the UI admin state based on the fixed `ADMIN_UID`. The checked-in production branch `ram-care-security-launch-2026-12-09` also lacks the current host/claim guards, while `main/index.html` is a different, older-sized entry point. Public HTML inspection does not identify the controlling Pages project, build root, connected branch, or deployed commit SHA.
- The checked-in `firestore.rules` remains the UID-only safety baseline. The separate `firestore.roles-proposed.rules` uses a trusted `admin: true` claim for admin access and role-specific staff access, but has not been published or cloud-verified. The reviewed app's trusted-claim UI gate and the current UID-only rules are therefore not yet a verified end-to-end authorization contract for the real manager account.
- **Release remains blocked** until an authorized Cloudflare dashboard owner reconciles the actual Pages project/build SHA to the reviewed source; the intended manager's trusted claim and role behavior are verified using synthetic accounts in the isolated Firebase project; and data readiness plus a durable rollback rehearsal are evidenced. No production deployment, Firebase rule publication, staff activation, or live-patient migration was performed for this check.


## Manual isolated admin-claim check — 2026-12-10

- The test-only web checker at `public/test-admin-claim.html` is restricted to `ram-care-security-test`, rejects the known production Firebase configuration, uses in-memory client auth persistence, clears the entered password field after the check, signs out, and deletes its Firebase app instance. It imports Firebase Authentication only and does not import the Firestore SDK.
- The operator reported that sign-in to the isolated test project succeeded and that `getIdTokenResult(user, true)` returned the trusted `admin: true` claim.
- This confirms the authentication claim only. It does **not** prove that Firestore authorizes admin reads/writes, nor does it prove staff-role boundaries.
- The isolated project's deployed Firestore rules remain the previously verified deny-all baseline; no rules were published or changed. Authenticated Firestore role verification therefore remains blocked until an explicitly authorized, isolated rules-test rehearsal is approved. Do not use production data, publish proposed rules, promote Pages, enable staff, or merge this Draft PR as part of this check.

## CI result after adding the isolated claim checker — 2026-12-10

- Push workflow run [48619957684](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48619957684) and pull-request workflow run [48619971745](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48619971745) both succeeded for review head `1a6ea44742a8f13671c30188761a08a3e726dadd`.
- The local Firestore rules test suite reported **97 passed, 0 failed**. The isolated browser E2E suite passed synthetic backup import/sync, reception offline create/delete, doctor clinical access, nursing treatment-only access, intern access denial pending policy, profile/readiness revocation, cross-tab sign-out, account-switch queue isolation, and tampered-queue rejection.
- These are local emulator/browser tests only, not authenticated cloud Firestore authorization tests. Production rules and deployment remain unchanged; PR #2 remains Draft and unmerged.


## Current release verification — 2026-12-11 (read-only production audit, login UX fix, and PWA cache update)

- Review branch head after the current code changes: `7a05523d3d7ced4cf11cf49c36936c66996aa7dc`. PR #2 remains **open, Draft, and unmerged**.
- GitHub Actions PR run [48659588638](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48659588638) completed successfully for the previous code head: **98 tests passed, 0 failed**, and the isolated Chromium browser E2E suite passed. The additional entry-point/service-worker parity test and cache-version change are in newer head `7a05523...`; push run [48660151636](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48660151636) was still pending at the time of this note, so do not claim the newest head has a completed CI result.
- The reviewed `index.html` and `public/index.html` are byte-for-byte identical at blob SHA `a447ce7a3db398d3c4edf9a78a7d059dc90aac5e`. The login button starts disabled and only becomes enabled after the approved-host guard and Firebase initialization are reached. Unapproved preview hosts are blocked before Firebase initialization and see a notice not to use real credentials or data. This fixes the misleading appearance of an active button; it does **not** make login available on a disconnected preview.
- The root `sw.js` and `public/sw.js` are byte-for-byte identical and now use `ram-care-cache-v9`. A regression test checks that both HTML entry points and both service workers remain identical. A fresh read-only fetch of the branch preview `/sw.js` returned HTTP 200 and `ram-care-cache-v9`; the branch preview homepage returned HTTP 200, served the disabled login button, and displayed the preview-offline notice. This does not establish the exact Cloudflare Pages deployment commit SHA.
- Fresh read-only fetch of production `https://ram-clinics-ui.pages.dev/` returned HTTP 200. Its currently served HTML **does contain** `approvedProductionHosts` and blocks non-approved hostnames. The normal patient-list listener uses the separated patient collections; `ram_care_patients` remains in retirement/audit references rather than as an active patient-list listener.
- The same production-served HTML still **does not** contain `getIdTokenResult(user, true)` or a trusted `claims.admin === true` gate. Its client-side admin path still checks `user.uid === ADMIN_UID`. The reviewed branch instead requires a refreshed server-issued `admin: true` claim. The checked-in UID-only production rules and proposed claim/role rules are not yet reconciled or cloud-verified as one end-to-end authorization contract.
- No Firestore rules were changed or published; no production deployment/promote action was performed; no staff access was enabled; and no live patient records were read or migrated.

**Release remains blocked.** Required evidence: identify the controlling Cloudflare Pages project/build root and exact production commit SHA; align the deployment source to the reviewed candidate without prematurely promoting it; verify authenticated cloud role boundaries using synthetic identities under an explicitly approved isolated rules-test rehearsal; then complete migration-readiness reconciliation and a durable backup/rollback rehearsal. Keep PR #2 Draft until these gates are satisfied.
