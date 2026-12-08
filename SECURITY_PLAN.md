# RAM Care security review — staged plan

This branch is for review only. Nothing here has been merged or deployed to GitHub Pages or Firebase. The live app and published Firestore rules remain unchanged.

## Current security boundary

- The login flow still accepts only the configured admin UID.
- The role selector and `applyPermissions()` change the interface only; they do not authorize access.
- The patient collection still stores contact details, medical information, workflow state, and financial fields together.
- `firestore.rules` intentionally remains the admin-only baseline.
- `firestore.roles-proposed.rules` is an unpublishing test proposal; it does not grant roles in production.
- The review branch now contains UID-bound offline queue envelopes, per-UID record-cache keys, blocked replay for malformed/foreign queues, import structure/duplicate-ID preflight, and tests. This does not yet equal a fully role-aware production app.

## Completed on the review branch

1. Preserved an admin-only Firestore rules baseline.
2. Added proposed role-aware rules with active server-side profiles, collection allowlists, type/length checks, and denial of staff reads of legacy combined or contaminated documents.
3. Added emulator tests covering role boundaries, inactive profiles, forged client roles, malformed/nested documents, and query/delete guards.
4. Added a local-only backup splitter with synthetic fixture tests; it does not connect to Firebase or write to any database.
5. Added versioned, UID-bound offline queue helpers and account-scoped local cache integration to the review-branch app. The old queue can be upgraded only after the current admin UID is confirmed; invalid queues fail closed and are retained.
6. Added import preflight for JSON shape, collection arrays, string record IDs, and duplicate IDs, then validates/persists the complete candidate operation batch before applying imported state.
7. Added automated checks for the offline helper and the syntax/security gates in the embedded browser module.

## Remaining work before any staff rollout

1. **Canonical payload schemas:** validate allowed fields and field types for every queued/imported record in each legacy collection; reject unknown fields before queue/cache mutation.
2. **Separate data model:** implement the UI and Firestore listeners/writes for contact/booking, medical, treatment, operational notes, and finance collections. Never expose legacy `ram_care_patients` to staff.
3. **Profile and role flow:** only after the app uses the separated model, load roles from server-managed employee profiles and fail closed if profile lookup or activity status cannot be verified.
4. **Browser integration tests:** verify online/offline edits, reconnect, deletes, conflict/replay handling, logout/account switch, queue owner mismatch, tampered localStorage, malformed imports, duplicate IDs, revoked/inactive staff, and cross-tab synchronization.
5. **Test-project migration rehearsal:** use synthetic data in a separate Firebase test project. Check IDs/counts, duplicates, malformed fields, and manual-review fields before deciding any production mapping.
6. **Backup and release planning:** produce an independent encrypted backup, reviewed rollout and rollback steps, and obtain explicit approval before any production rules or live-data changes.

## Verification recorded

The CI workflow passed for commit `7012129b55b95bc4f9633c45e6d2413d4d3774d2`, including the current proposed-rules tests, queue helper tests, and client-module syntax/gate tests. This does not mean browser end-to-end tests were performed; they remain outstanding.

## Safety rule

Do not merge, deploy, publish proposed rules, or migrate production data until the remaining items above pass review. Keep this pull request in draft state until the review and release gates are complete.
