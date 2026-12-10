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


## Review branch update — 2026-12-10 atomic backup restore

The review branch now validates current split-model patient backups (including payment ledger and audit metadata) before restore. It writes the patient's six separated documents and any included bookings, sessions, subscriptions, and inventory records in one Firestore batch. The handler blocks restore while offline changes remain queued, requires a server connection for non-empty imports, rejects more than 80 patients or more than 500 total writes before committing, and updates visible/local state only after the batch succeeds. The root and `public/` entry points remain identical; both service workers use cache version `ram-care-cache-v7`.

Synthetic browser coverage now includes a multi-domain backup (patient + booking + session), the split patient medical/treatment/finance documents, and a valid but oversized 501-booking backup which must leave no first record written and must not change the offline queue.

This improves **failed-import atomicity**, not rollback of a successful import: the batch uses non-destructive merge writes, and a later correction of a successfully imported but mistaken backup still requires a separately rehearsed reconciliation/rollback procedure. Do not treat this note as cloud-project verification or authorization to publish production rules, deploy, or enable staff.
