# RAM CLINICS — isolated Cloudflare D1 schema prototype

Status: **schema and validation prototype only; not deployed, not bound to Pages, and not connected to the live booking form or receptionist dashboard.**

## Included

- `schema.sql`: minimal SQLite/D1 tables for booking requests and status-change audit entries.
- `booking-validation.mjs`: pure validation helper for method, trusted HTTPS origin configuration, JSON content type, body size consistency, allowlisted values, real calendar dates checked against the clinic timezone (default `Africa/Cairo`), and explicit consent. It is not wired to a route and does not persist data.
- Synthetic tests for valid/invalid requests, date validation, and audit referential/transition constraints.
- `API-CONTRACT.md`: proposed route contract and security/release checklist. It is design documentation, not implemented endpoints.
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

1. Confirm the schema and validation tests pass in CI and compare SQLite behavior with the Cloudflare D1 runtime.
2. Implement the proposed routes in `API-CONTRACT.md` with strict request limits, server-side allowlists, date/time validation, origin protections, abuse controls, and generic public responses.
3. Establish a clinic-owned, trusted staff-role source and buyer-owned manager handoff. Verify staff identity and role server-side; never trust a role supplied by the browser.
4. Make status changes and audit writes atomic; ensure anonymous users cannot list or change requests.
5. Adapt the reception dashboard to this same store and prove a synthetic request appears there and its status change persists.
6. Test malformed/oversized requests, unsupported methods, invalid dates, missing consent, cross-origin requests, throttling, anonymous access, inactive staff, wrong/forged roles, unknown IDs, invalid transitions, concurrent updates, and audit atomicity.
7. Only after tests and a separate review, decide whether to create a D1 database/binding in the clinic-owned Cloudflare account. Do not enable the public form before that gate.

This prototype does not make the booking feature ready for patients or clinic handoff.
