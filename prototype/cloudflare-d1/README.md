# RAM CLINICS — isolated Cloudflare D1 schema prototype

Status: **schema-only experiment; not deployed, not bound to Pages, and not connected to the live booking form or receptionist dashboard.**

## Included

- `schema.sql`: minimal SQLite/D1 tables for pending booking requests and status-change audit entries.
- Allowlisted branches, visit types, times, and status values.
- No diagnoses, clinical notes, national IDs, or payment details.
- An audit record stores the verified staff subject, request ID, statuses, and timestamp—not a second copy of patient contact details.

## Deliberately not included

- No D1 database creation or binding.
- No Pages API route and no public POST endpoint.
- No Firebase token verifier, staff authorization, rate limiting, Turnstile, or CORS policy.
- No change to `public/booking.html`; its approval guard must remain closed.
- No receptionist dashboard integration.
- No deployment, merge, production settings, Firebase rules, or billing changes.

## Required before any end-to-end test

1. Review and test the schema using a local SQLite/D1-compatible test environment and synthetic data.
2. Implement a POST-only intake route with strict JSON/content-length limits, server-side allowlists, date validation, origin checks, abuse controls, and a generic response that does not reveal an internal ID.
3. Implement authenticated staff list/status endpoints. Verify Firebase ID tokens and role authority on the server; never trust a role supplied by the browser.
4. Use atomic status updates and audit writes; ensure anonymous users cannot list or change requests.
5. Adapt the reception dashboard to this same store and prove a synthetic request appears there and its status change persists.
6. Add automated tests for invalid input, oversize bodies, unsupported methods, cross-origin requests, anonymous staff-route access, unauthorized roles, race conditions, and audit logging.
7. Only after all tests and a separate review, decide whether to create a D1 database/binding in the clinic-owned Cloudflare account. Do not enable the public form before that gate.

This prototype does not make the booking feature ready for patients or clinic handoff.
