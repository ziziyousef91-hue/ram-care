# RAM Care offline queue and local-cache security audit

## Scope and status

This audit covers the review-branch `index.html` and `offline-queue-security.js`. It does not connect to Firebase, inspect live patient records, migrate data, publish rules, or deploy the app. The deployed app and production Firestore rules remain unchanged.

## Existing access boundary

- The application still authenticates only the configured admin UID. Employee roles are not enabled.
- Firestore listeners and queue replay are gated behind the admin-authenticated flag.
- The patient UI and `ram_care_patients` collection still use a combined legacy document with contact, clinical, workflow, and financial fields. UI-only field hiding is not a security boundary.
- The app must not enable reception, doctor, nursing, or intern accounts against this combined collection. The separate role-aware rules remain a proposal only.

## Changes made on the review branch

1. **UID-bound queue envelopes.** Each operation and the envelope are tied to the authenticated UID. The helper validates operation type, collection, document ID, timestamp, envelope version, and owner UID. A mismatched or malformed queue blocks replay and is retained for review.
2. **Per-UID local caches.** Patient, booking, session, subscription, and inventory caches use identity-scoped keys. The legacy unscoped cache is considered only for the existing admin UID and is migrated once. Logged-out in-memory state and record caches are cleared; pending queues are retained unless logout follows successful synchronization.
3. **Canonical payload allowlists.** Each current legacy collection has an explicit set of permitted record fields and type/range checks. Unknown fields, invalid numeric amounts, or nested unapproved objects are rejected before an operation is added to the queue. Subscription slots have a separate nested schema.
4. **Import preflight and batch queueing.** JSON import requires an object root, arrays for provided collections, valid record IDs, no duplicate IDs within a collection, and all records passing their per-collection schema. The complete candidate queue batch is persisted before imported state is applied.
5. **Export warning.** CSV and JSON export require a confirmed admin session and a warning because exports can contain identifiable, clinical, and financial information.
6. **Service-worker update.** The cache version is bumped and the queue helper is precached for offline startup.
7. **Automated checks.** Node tests cover queue ownership and payload schemas, current application record shapes, and embedded browser-module syntax/security guards. Firestore emulator tests cover proposed role boundaries and contaminated/malformed documents.

## Important limitations still open

- `localStorage` is not encrypted. UID-scoped keys reduce accidental cross-account mixing; they do not protect against another script running on the same origin, device compromise, or someone with browser devtools access.
- The app still uses a combined patient document and has not been refactored to separate contact/booking, medical, treatment, operational notes, and finance collections.
- No staff role is enabled in the app, and proposed role rules have not been published.
- The current payload schemas cover fields used by the current review-branch legacy UI. Real backups or historical records with extra fields or different shapes will be rejected and require review; do not blindly strip unknown fields.
- Automated emulator/unit/syntax checks are not a replacement for real-browser tests. Offline edit, reconnect, delete, conflict/replay, cross-tab, account switch, and logout behavior remain to be tested on the updated branch.
- Queue persistence and remote write completion can still be affected by browser storage failure or cross-tab concurrency. Browser-level conflict and recovery tests remain a release gate.

## Release gate

Do not merge this branch into the deployed app, enable staff logins, publish proposed rules, or migrate production records until all are completed and reviewed:

- review canonical schemas against synthetic representative exports and handle legacy variants deliberately;
- rehearse migration using synthetic data on a separate Firebase test project and reconcile IDs/counts;
- refactor the app to subscribe to and write only permitted separated collections for each role;
- run browser end-to-end tests for online/offline edits, reconnect, delete, malformed import, duplicate IDs, localStorage tampering, account switching, inactive/revoked employees, and cross-tab sync;
- create an independent encrypted backup and approve deployment/rollback steps.

The production app, live data, and published Firestore rules remain unchanged.
