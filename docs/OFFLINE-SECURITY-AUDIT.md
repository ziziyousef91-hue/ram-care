# RAM Care offline queue and local-cache security audit

## Scope and status

This audit covers the review-branch `index.html` and `offline-queue-security.js`. It does not connect to Firebase, inspect live patient records, migrate data, publish rules, or deploy the app. The deployed app and production Firestore rules remain unchanged.

## Existing access boundary

- The application still authenticates only the configured admin UID. Employee roles are not enabled.
- Firestore listeners and queue replay are gated behind the admin-authenticated flag.
- The patient UI and `ram_care_patients` collection still use a combined legacy document with contact, clinical, workflow, and financial fields. UI-only field hiding is not a security boundary.
- The proposed staff rules are not published. Do not enable reception, doctor, nursing, or intern accounts against this combined legacy collection.

## Changes made on the review branch

1. **UID-bound queue envelopes.** The envelope and each operation carry the authenticated UID and a schema version. The helper rejects unknown queue-envelope keys, invalid IDs, malformed timestamps, wrong owners, invalid operations, and unsupported versions. Every operation is revalidated immediately before replay.
2. **Per-UID local caches.** Patient, booking, session, subscription, and inventory caches use identity-scoped keys. The legacy unscoped cache is considered only for the existing admin UID and is migrated once. Logged-out in-memory state and record caches are cleared; pending queues are retained unless logout follows successful synchronization.
3. **Canonical payload schemas.** Patient, booking, session, subscription, and inventory payloads have explicit field allowlists, required fields, value/type/range checks, and valid Firestore document IDs. Booking/session dates and times are checked. Session/provider-share calculations, subscription remaining balances and staff-share calculations, slot count, slot order, and subscription-slot schema are checked too. Unknown fields and unapproved nested objects are rejected before an operation enters the queue.
4. **Import preflight and batch queueing.** JSON import requires an object root, arrays for provided collections, valid IDs, no duplicate IDs within a collection, and every record passing its canonical schema. The complete candidate queue batch is persisted before imported state is applied. Imports merge records by ID without silently deleting records that are absent from a backup.
5. **Export warning.** CSV and JSON export require a confirmed admin session and show a warning because exports can contain identifiable, clinical, and financial information.
6. **Service-worker update.** The cache version is bumped and the queue helper is precached for offline startup.
7. **Safer local migration preview.** The backup splitter blocks invalid Firestore document IDs, reports repeated phone numbers for manual review without merging patients, refuses to overwrite an existing output directory, and restricts output file permissions where the platform supports it.
8. **Automated checks.** Node tests cover queue ownership and payload schemas, current application record shapes, migration-preview safety, and embedded browser-module syntax/security guards. Firestore emulator tests cover proposed role boundaries, profile schema validation, and contaminated/malformed documents.

## Important limitations still open

- `localStorage` is not encrypted. UID-scoped keys reduce accidental cross-account mixing; they do not protect against another script running on the same origin, device compromise, or someone with browser devtools access.
- The admin path still uses combined legacy patient documents. Review-branch staff paths now use separate contact, booking, medical, and treatment collections, but migration reconciliation and real-browser testing remain outstanding. Operational notes and finance remain admin-only.
- No staff role is enabled in the app, and proposed role rules have not been published.
- The current payload schemas cover fields used by the review-branch legacy UI. Historical records or backups with extra fields or different shapes are rejected and require deliberate review; do not blindly strip unknown fields. The app needs reconciliation/normalization rules before the new code can safely be adopted against all real records.
- Automated emulator/unit/syntax checks are not a replacement for real-browser tests. Offline edit, reconnect, delete, conflict/replay, cross-tab, account switch, and logout behavior remain to be tested on the updated branch.
- Queue persistence and remote write completion can still be affected by browser storage failure or cross-tab concurrency. Browser-level conflict and recovery tests remain a release gate.

## Release gate

Do not merge this branch into the deployed app, enable staff logins, publish proposed rules, or migrate production records until all are completed and reviewed:

- reconcile canonical schemas against synthetic representative exports, then deliberately map any legacy variants;
- rehearse patient and booking migration using synthetic data on a separate Firebase test project and reconcile IDs/counts;
- refactor the app to use only permitted separated collections and server-authorized roles;
- run browser end-to-end tests for online/offline edits, reconnect, delete, malformed import, duplicate IDs, localStorage tampering, account switching, inactive/revoked employees, and cross-tab sync;
- create an independent encrypted backup and approve deployment/rollback steps.

The production app, live data, and published Firestore rules remain unchanged.
