# RAM CLINICS — Cloudflare D1 prototype release gates

**Status: prototype only. Not approved for real bookings or patient data.**

This directory contains an isolated implementation candidate. Passing local/emulator tests does not mean the live RAM CLINICS site uses D1 or that any endpoint is deployed.

## Current verified scope

- SQLite/D1 schema and status-transition/audit-trigger tests run in CI.
- Request validation, route-handler behavior, and the mock-D1 adapter have isolated tests.
- The public booking handler is disabled unless explicitly enabled by its injected configuration.
- Staff endpoints require an injected identity verifier and role resolver; this prototype does not provide production implementations for them.
- No live D1 database binding, real identity verifier, production rate limiter, or abuse-challenge integration is configured by these files.

## Required gates before any real booking data

**Tenant boundary:** This prototype schema has no `clinic_id` column and therefore assumes one isolated database per clinic. Never share this database or its staff credentials across clinics. If the product is operated as a multi-clinic service, add and enforce a server-derived clinic/tenant identifier in every booking query, mutation, role lookup, and audit record, with cross-tenant denial tests before use.

1. **Identity verification:** verify Firebase ID-token signatures and claims using a maintained, supported verifier; reject expired, wrong-project, wrong-issuer, and wrong-audience tokens. Never trust a client-supplied UID or role.
2. **Role authorization:** resolve active staff roles server-side, scoped to this clinic. A disabled or missing profile must deny access. The clinic purchaser must be able to take ownership; do not hard-code the developer's account as permanent manager.
3. **Abuse protection:** configure a real server-side rate limiter and challenge verification, with safe failure behavior. Client-only checks do not count.
4. **Data minimization:** retain only the fields required to schedule a visit. Do not log names, phone numbers, or free-text medical details. Define retention and deletion behavior before collecting data.
5. **Database setup:** create a separate D1 database for a non-production environment, apply the schema through a reviewed migration, and bind it only to the staging Pages project. Do not point a prototype at production data.
6. **Route wiring:** connect the reviewed handler to the actual Pages routing entrypoint and verify that all unrecognized paths/methods fail closed. The adapter in this directory is not wired into the live app.
7. **End-to-end security tests:** use isolated test identities and a disposable database to verify unauthenticated denial, inactive-role denial, wrong-role denial, cross-clinic isolation, rate-limit behavior, challenge failure, invalid origins, oversized bodies, duplicate requests, status conflicts, and atomic audit records.
8. **Operational checks:** verify backups/export, deletion workflow, incident response, error monitoring without personal data, and a tested rollback.
9. **Release approval:** inspect the exact commit and all required CI checks. Deploy to a protected preview first; manually verify it. Production enablement requires a separate explicit approval.

## No-cost constraint

Do not enable a paid Cloudflare or Firebase feature, create a billable resource, or change the Firebase plan as part of this prototype. If a required security control cannot be delivered within the free plan, keep booking submission disabled and explain the limitation instead of silently weakening protection.

## Current release decision

**NO-GO for live booking submission.** Keep the public booking route disabled until all gates above are implemented and verified. Do not merge this prototype into production or claim that the live app stores bookings in D1 based only on these tests.
