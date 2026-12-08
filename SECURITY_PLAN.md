# RAM Care security review — staged plan

This is a review-only branch. Nothing here has been merged or deployed to GitHub Pages or Firebase. The live app and published Firestore rules remain unchanged.

## Current security boundary

- Login still accepts only the configured admin UID.
- The role selector and `applyPermissions()` change the interface only; they do not authorize access.
- Patient contact, medical, workflow, and financial details remain combined in the legacy `ram_care_patients` document.
- `firestore.rules` remains the admin-only baseline.
- `firestore.roles-proposed.rules` is a test proposal and has not been published.
- The review branch contains UID-bound offline queues, per-UID record caches, per-collection payload allowlists, validated batch import, export warnings, and tests. This does not yet constitute a fully role-aware production app.

## Completed on the review branch

1. Preserved an admin-only Firestore rules baseline.
2. Added proposed role-aware rules using server-managed user profiles, allowlisted fields, field type/length checks, and denied reads of combined or contaminated legacy documents for staff.
3. Added emulator tests covering admin/reception/doctor/nursing/intern boundaries, inactive profiles, forged client roles, malformed/nested data, collection query behavior, and deletion guards.
4. Added a local-only patient-backup splitter and synthetic fixture tests; it has no Firebase connection or database write path.
5. Added versioned, UID-bound offline queue envelopes and account-scoped caches. Queue restore/replay checks owner UID and schema; suspicious queues are retained and fail closed.
6. Added explicit field/type/range allowlists for patient, booking, session, subscription, and inventory queue payloads. Subscription slots have a nested schema.
7. Added preflight validation and atomic queue-batch persistence for JSON import, including object root, collection arrays, record IDs, and duplicate-ID checks.
8. Added explicit warnings before CSV/JSON export and precached the helper module for offline app startup.
9. Added unit tests for payload schemas/current record shapes, queue ownership, browser-module syntax/security gates, and Firestore emulator rules.

## Remaining work before any staff rollout

1. **Verify payload schemas against legacy variants:** review only synthetic representative backups and deliberately map historical fields not in the allowlists. Do not strip unknown fields from real records automatically.
2. **Separate the data model:** implement UI and Firestore listeners/writes for contact/booking, medical, treatment, operational notes, and finance collections. Staff must never read the legacy combined collection.
3. **Profile and role flow:** after the data model is separated, load the authorized role from a server-managed profile and fail closed if the profile is missing, inactive, or unreadable.
4. **Browser integration tests:** prove offline edits, reconnect, delete, conflict/replay, logout/account switch, foreign/tampered queue, invalid import, duplicate IDs, inactive/revoked staff, and cross-tab behavior.
5. **Test-project migration rehearsal:** use synthetic data in a separate Firebase test project; reconcile IDs/counts, duplicates, malformed fields, and manual-review records.
6. **Backup and release planning:** create an independent encrypted backup and reviewed rollout/rollback steps. Obtain explicit approval before any production rules or live-data changes.

## Verification

CI passed for commit `02679914bc933b8de10e148d7070650c726d10ff`. Later payload-schema and export-warning changes are under verification in the latest Actions run. No real-browser end-to-end test has been performed yet.

## Safety rule

Do not merge, deploy, publish proposed rules, or migrate production data until the remaining items above pass review. Keep this pull request in draft state until the review and release gates are complete.
