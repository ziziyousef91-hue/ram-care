# RAM CLINICS — receptionist/D1 integration gap

Status: **review note only; no runtime or production changes.**

Reviewed against the current RAM CLINICS dashboard on branch `feature/ram-clinics-patient-portal-roles-2026-12-13` and the isolated D1 prototype on `prototype/cloudflare-d1-booking-schema-2026-12-14`.

## Finding

The existing receptionist dashboard cannot be switched to the prototype API by changing only the public form URL. The dashboard currently loads booking records through the Firestore listener/reconciliation path and uses the shared `saveRecord` / `deleteRecord` flows for mutations. Its booking UI also supports reception workflows beyond basic public intake.

The D1 prototype currently defines a narrower booking lifecycle. Mixing these stores would create a split workflow: a public request might be written to D1 while the dashboard continues reading Firestore, so reception would not see it.

## Existing dashboard contract that must be preserved or deliberately redesigned

- **List/read:** the dashboard reads bookings from the authenticated Firestore collection path and renders `state.bookings`.
- **Create from dashboard:** the internal booking form creates dashboard-shaped records with an ID, name, phone, date, time, branch, visit type and workflow fields.
- **Status/actions:** confirmation, arrival/doctor-entry status, cancellation/deletion and timestamp updates are handled by dashboard event handlers.
- **Patient linking:** authorized admin/reception users can link a booking to an existing patient record. This is a separate authorization-sensitive workflow and must not disappear during migration.
- **Authorization:** dashboard role checks are client-side UX gates, not a substitute for server-side verification on any new API.

The D1 prototype currently uses `preferred_date`, `preferred_time`, English statuses (`pending`, `confirmed`, `cancelled`) and a constrained public-intake record. It does not yet model the dashboard's arrival state, patient-linking operation, all internal booking fields, or the existing Firestore synchronization semantics. The API handler and adapter are dependency-injected prototypes, not live endpoints.

## Required integration sequence

1. **Choose one canonical store** for public and receptionist bookings. Do not dual-write or silently mirror Firestore and D1 without a reviewed consistency strategy.
2. **Specify a versioned booking DTO** mapping public intake and internal bookings, including IDs, branch/type allowlists, date/time/time-zone semantics, status transitions, arrival/doctor-entry state, patient linking, created/updated timestamps, and audit identity. Reject unknown client-supplied fields.
3. **Implement server endpoints** for reception list, create, status/arrival changes, cancellation and patient linking. Every route must verify the Firebase ID token, resolve an active clinic-scoped role server-side, authorize each action, and audit mutations. Public callers must never list or mutate existing requests.
4. **Adapt the dashboard in one reviewed change** so all booking reads and mutations use that same API/store. Remove its direct booking collection listener/writes only after the replacement path is complete and tested; do not leave Firestore and D1 as competing sources.
5. **Add integration tests with synthetic data** proving that a public request appears in reception, the receptionist can safely update its status, patient linking remains restricted, and concurrent/unauthorized operations fail closed. Include migration/rollback and retention/deletion behavior.
6. **Verify on a protected preview** using disposable data and real deployed bindings/identity verification. Do not rely on unit tests alone to claim runtime integration.
7. **Keep public submission disabled** until all gates pass and the clinic owner explicitly approves release. No Firebase billing changes or paid resource creation are authorized by this note.

## Release decision

**NO-GO for live booking writes.** This review identifies the missing end-to-end work; it does not implement it, create a database, connect secrets, change Firebase rules, or deploy anything. The current public booking page must continue to state that no request was sent while the server endpoint is unavailable.
