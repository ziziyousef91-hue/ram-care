# RAM Care offline queue and local-cache security audit

## Scope and status

This audit covers the current review-branch `index.html` and `offline-queue-security.js`. It does not connect to Firebase, inspect live patient records, migrate data, publish rules, or deploy the app. The deployed app and production Firestore rules are unchanged.

## Existing access boundary

- The application still authenticates only the configured admin UID. Employee roles are not enabled.
- Firestore listeners and queue replay remain gated behind the admin-authenticated flag.
- The patient UI and underlying `ram_care_patients` collection still use a combined legacy document containing contact, clinical, workflow, and financial fields. UI-only field hiding is not security.
- The app must not enable reception, doctor, nursing, or intern accounts against this combined collection. The separate role-aware rule file remains a proposal only.

## Changes made on the review branch

1. **UID-bound versioned queue envelope.** `offline-queue-security.js` validates operation type, collection, record ID, timestamp, schema version, and owner UID. The persisted envelope carries `ownerUid`; every operation carries its UID. The UI refuses to restore or replay an envelope owned by a different account or with an invalid shape.
2. **Account-scoped local record caches.** Patient, booking, session, subscription, and inventory caches use per-UID keys. The old unscoped cache is considered only when the authenticated UID is the existing admin, and only for a one-time cache migration. Logged-out UI state is cleared.
3. **Fail-closed handling of suspicious queues.** If an existing queue cannot be parsed, has a different owner, or cannot be migrated, automatic replay is blocked and the queue is retained for recovery rather than silently discarded or sent. Each outgoing operation is checked against the active UID and schema version immediately before replay.
4. **Import preflight and batch queueing.** JSON imports require an object root, arrays for provided collections, non-empty string IDs, and no duplicate IDs within a collection. All candidate operations are validated and persisted as one queue batch before imported state is applied. This is structural validation, **not yet a full field-level schema allowlist for every legacy collection**.
5. **Service-worker update.** The cache version is bumped and the offline queue helper is precached so the app does not rely on a missing module during offline startup.
6. **Automated checks.** Node tests cover queue ownership/envelope validation and the embedded browser module's syntax; Firestore emulator tests cover proposed rules, role boundaries, malformed/nested documents, and denied access to contaminated records.

## Important limitations still open

- `localStorage` is not encrypted. UID-scoped keys reduce accidental cross-account mixing; they do not protect data from another script running on the same origin, device compromise, or a user with browser devtools access.
- The production app still uses a combined patient document and has not been refactored to use the separate contact, medical, treatment, booking, and finance collections.
- No staff role is allowed into the app yet. The role-aware rules have not been published.
- The current import preflight does not yet validate every field against a canonical per-collection schema. Full collection allowlists and safer export controls remain release gates.
- No real-browser end-to-end test has yet proved offline edit, reconnect, deletion, stale queue, account switching, cross-tab, and logout behavior on the updated review branch. Automated syntax/logic tests are not a substitute for these tests.
- Queue persistence and remote write completion can still be affected by browser storage failures or concurrency. Conflict/replay behavior requires dedicated browser tests before production use.

## Release gate

Do not merge this branch into the deployed app, enable staff logins, publish proposed rules, or migrate production records until all of the following have been completed and reviewed:

- complete field-level payload validation for each writable collection;
- migration rehearsal on synthetic data and reconciliation of record counts/IDs on a separate test Firebase project;
- app refactor so staff only subscribe to and write their permitted separated collections;
- browser end-to-end tests for online/offline edit, reconnect, delete, malformed import, duplicate IDs, localStorage tampering, account switching, revoked/inactive employees, and cross-tab synchronization;
- independent backup and an approved deployment/rollback plan.

The production app, live data, and published Firestore rules remain unchanged.
