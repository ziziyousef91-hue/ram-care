# RAM Clinics — offline queue and local-cache security audit

## Scope and status

This audit covers the review-branch `index.html` and `offline-queue-security.js`. It does not connect to Firebase, inspect live patient records, migrate data, publish rules, or deploy the app. The production site and published Firestore rules remain unchanged. The displayed brand is **RAM Clinics**; internal `ram-care` names are retained for compatibility.

## Current access boundary

- The currently deployed production path remains admin-only. This review branch adds a separate conservative baseline file at `firestore.rules`; that file is new relative to `main` and has not been published to Firebase.
- The review branch checks staff roles against a server-managed `ram_care_users/{uid}` profile and routes staff to separated contact, booking, medical, and treatment collections.
- The admin path still uses combined legacy patient records. Staff must never receive access to that combined collection.
- Proposed role rules have not been published, and no live records have been migrated.

## Changes on the review branch

1. **UID-bound queue envelopes.** The envelope and each operation carry the authenticated UID and schema version. Unknown fields, invalid IDs/timestamps, wrong owners, invalid operations, and unsupported versions are rejected. Operations are revalidated immediately before replay.
2. **Per-UID caches.** Patient, booking, session, subscription, inventory, and separated staff caches are scoped by account. Logged-out in-memory state and record caches are cleared; pending queues are preserved for recovery rather than replayed by another UID.
3. **Canonical payload allowlists.** Patient, booking, session, subscription, inventory, contact, medical, and treatment records have explicit field and type/range constraints. Booking/session dates and times, share calculations, subscription balances/slots, and Firestore document IDs are checked.
4. **Import preflight.** JSON import checks the root, collection arrays, duplicate IDs, payload schemas, and candidate queue before applying state. Import merges by ID rather than silently removing records absent from a backup.
5. **Sensitive export warnings.** CSV and JSON export require an authorized admin session and confirmation.
6. **PWA cache refresh.** The service-worker cache version is incremented to refresh the changed app/manifest assets when deployed.
7. **Safer migration preview.** The local-only splitter blocks invalid/duplicate patient and booking IDs, validates booking fields, keeps IDs outside document bodies, flags repeated phone candidates for manual review without merging, and restricts output permissions where supported.
8. **Brand update.** The app title/header, installable PWA name, privacy page, README, and review documentation now use **RAM Clinics**.
9. **Automated checks.** Unit, browser-module syntax/guard, migration, and Firestore emulator tests cover the review branch. A new check verifies the visible title and installable PWA metadata.

## Important limitations

- `localStorage` is not encrypted. UID-scoped keys reduce accidental cross-account mixing but do not protect against device compromise, browser developer-tools access, or malicious same-origin script execution.
- Migration/reconciliation against a separate test Firebase project is not complete. The browser checks use local Auth/Firestore emulators and do not change or prove production readiness.
- Extended isolated Chromium E2E passed on head `0edb239ffa5af3b8c2c688d96b1809fe75d14008` in runs [48249275226](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48249275226) and [48249282963](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48249282963). Coverage includes doctor access to synthetic clinical data, nursing treatment-only visibility, intern access denial while policy is pending, hostile document-ID HTML injection attempts, reception offline create/delete, access revocation, cross-tab sign-out, account-switch queue isolation, tampered queues, and valid/invalid backup import cases.
- Unknown historical fields are intentionally rejected and must be reviewed/mapped deliberately; do not strip them automatically.
- Operational notes and finance remain admin-only/review-only. Nursing and intern access should not be broadened without explicit policy and tests.

## Release gate

Do not merge this branch, enable staff access in production, publish proposed rules, or migrate live records until the synthetic test-project migration rehearsal, reconciliation, explicit role-policy review (especially intern, finance, and free-text notes), and encrypted-backup/rollback review pass.

The production app, live data, and published Firestore rules remain unchanged.
