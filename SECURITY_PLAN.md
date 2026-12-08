# RAM Care security review — staged plan

This is a review-only branch. Nothing here has been merged or deployed to GitHub Pages or Firebase. The live app and published Firestore rules remain unchanged.

## Current security boundary

- Login still accepts only the configured admin UID.
- The role selector and `applyPermissions()` change the interface only; they do not authorize access.
- Patient contact, medical, workflow, and financial details remain combined in the legacy `ram_care_patients` document.
- `firestore.rules` remains the admin-only baseline; `firestore.roles-proposed.rules` is a test proposal and has not been published.
- The review branch contains UID-bound offline queues, per-UID record caches, per-collection payload allowlists, validated batch import, export warnings, a safer local migration preview, and automated tests. This does not yet constitute a fully role-aware production app.

## Completed on the review branch

1. Preserved an admin-only Firestore rules baseline.
2. Added proposed role-aware rules with strict employee-profile schemas, active-profile checks, collection field/type/length allowlists, and denied staff reads of combined or contaminated legacy documents. Free-text reception notes remain admin-only pending content review.
3. Added emulator tests for admin/reception/doctor/nursing/intern boundaries, inactive and contaminated profiles, forged client roles, malformed/nested data, collection-query behavior, and deletion guards.
4. Added a local-only patient/booking backup splitter and synthetic fixture tests; it has no Firebase connection or database write path, excludes `id` from document bodies, and blocks malformed/duplicate bookings.
5. Added versioned, UID-bound offline queue envelopes and account-scoped caches. Queue restore/replay validates owner and schema; suspicious queues are retained and fail closed.
6. Added field/type/range allowlists for the current patient, booking, session, subscription, and inventory payloads, including valid document IDs, dates/times, share calculations, subscription balances, and nested slots.
7. Added JSON import preflight and atomic queue-batch persistence. Import merges by record ID and does not silently remove records missing from the backup.
8. Added warnings before CSV/JSON export, precached the queue helper for offline startup, and protected local migration-preview outputs against accidental overwrite where file permissions are supported.
9. Added unit tests for payload schemas/current record shapes, queue ownership and tampering, migration-preview safeguards, browser-module syntax/security gates, and proposed Firestore rules.

## Remaining work before any staff rollout

1. **Reconcile historical records:** review synthetic representative backups and decide explicit mappings for records/fields outside the strict schemas. Do not drop unknown fields from real data automatically.
2. **Separate the data model:** implement UI and Firestore listeners/writes for contact/booking, medical, treatment, reviewed operational notes, and finance collections. Staff must never read the combined legacy patient collection.
3. **Profile and role flow:** only after the data model is separated, load authorized roles from server-managed profiles and fail closed if a profile is missing, inactive, malformed, or unreadable.
4. **Browser integration tests:** prove role-specific sign-in, reads/writes, offline edits, reconnect, delete, conflict/replay, logout/account switch, foreign/tampered queue, invalid import, duplicate IDs, inactive/revoked staff, and cross-tab behavior.
5. **Test-project migration rehearsal:** use synthetic data in a separate Firebase test project; reconcile IDs/counts, duplicates, malformed fields, and manual-review records.
6. **Backup and release planning:** create an independent encrypted backup and reviewed rollout/rollback steps. Obtain explicit approval before any production rules or live-data changes.

## Verification

Use the GitHub Actions run for the exact latest branch head to verify checks; earlier successful commits do not automatically validate later changes. Passing automated rules/unit/syntax tests will still not replace the required real-browser offline and cross-tab tests.

## Safety rule

Do not merge, deploy, publish proposed rules, or migrate production data until the remaining items above pass review. Keep this pull request in draft state until the review and release gates are complete.
