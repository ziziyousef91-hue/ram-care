# RAM Care offline queue and local-cache security audit

## Scope and status

This is a code-review note for the current `index.html` on the security-review branch. It does not change the production app or connect to Firebase. The production UI file is intentionally unchanged until the role-aware design and tests are ready.

## Confirmed current behavior

- The current app authorizes only the configured admin UID in its authentication callback.
- Firestore listeners and pending-operation flushing are gated by `isAdminAuthenticated`.
- Local state caches are restored only after that admin check.
- The queue uses one shared `ram_v2_pending_operations` localStorage key and queue entries contain operation, collection type, document ID, item payload, and timestamp, but no authenticated UID or role binding.
- The current `clearLocalStateWhileLoggedOut()` clears in-memory state and collection caches but intentionally preserves the persisted pending queue. The explicit logout flow attempts to sync and refuses logout if operations remain pending.
- The current import flow accepts arrays from a JSON backup and enqueues upserts for each record; it does not perform a full schema validation before queueing.
- Export/backup files include the current state and can contain sensitive patient and financial data. They must be treated as confidential and stored only in a trusted location.

## Why staff access must not be enabled yet

A shared queue key without identity binding is not an acceptable foundation for multiple staff accounts. If staff roles were added without changing the queue/cache model, queued operations and cached records could be replayed or exposed across identities on the same device. UI-only hiding of fields is not an authorization control.

## Required design before staff rollout

1. **Identity-bound queue envelope:** every queued operation must include the authenticated UID and a schema version. Before restore or replay, verify the queue owner equals the current UID. Never replay another user's queue.
2. **Role and operation allowlist:** validate the collection and operation against a server-authorized role. Do not trust role values stored in localStorage, HTML controls, imported JSON, or client-provided custom claims.
3. **Collection-level payload schemas:** validate every imported and queued item against an explicit allowlist for its destination collection. Reject unknown fields rather than copying them.
4. **Separate caches by identity and data domain:** key local cache entries by UID and schema version; keep contact, medical, treatment, operational notes, and finance in separate caches. Do not hydrate a role's state from the legacy combined patient cache.
5. **Logout/account-switch behavior:** stop listeners, clear the active user's in-memory state and sensitive caches, and handle unsynced changes explicitly. Never silently drop pending edits; never replay them under a different account. If offline logout is supported, retain an encrypted/exportable user-owned queue outside the active session, not a shared plaintext queue.
6. **Conflict and delete handling:** keep deterministic per-document ordering; prevent stale upserts from following a delete; test conflict resolution with two authorized accounts and a revoked account.
7. **Import/export controls:** imports must be schema-validated before any state mutation or queue insertion. Exports should require an explicit user action and warning that the downloaded file contains sensitive data.
8. **Emulator and browser tests:** test offline edits, reconnect, delete, account switching, revoked staff, inactive profile, malformed import, duplicate IDs, localStorage tampering, stale queue replay, and cross-tab behavior for every role.
9. **Fail closed:** if profile lookup or authorization cannot be verified, staff listeners and writes must remain stopped. A permission-denied response must not be converted into a local-only operation that will later replay without revalidation.

## Release gate

Do not merge role-enabled UI, publish proposed rules, or migrate production records until:
- the data-split migration is reconciled on synthetic test data;
- the role rules and the new document-read schema guards pass emulator tests;
- the identity-bound offline queue and cache are integrated into the app and pass browser tests;
- legacy combined patient documents remain admin-only;
- an independent backup exists and the deployment plan is reviewed.

The currently deployed rules and production `index.html` are unchanged by this audit.
