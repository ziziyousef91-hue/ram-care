# RAM CLINICS — D1 API contract (design only)

Status: **contract and security checklist only**. No routes are implemented by this document. Do not bind a D1 database, enable the public form, or deploy from this specification alone.

## Proposed routes

### `POST /api/bookings` — public intake

- Accept only `POST` with `Content-Type: application/json`; reject other methods with `405`.
- Enforce a small request-body limit (suggested maximum 8 KiB) before parsing.
- Accept only: patient name, phone, branch, visit type, preferred date, preferred time, and an explicit privacy-consent flag.
- Validate all fields on the server using allowlists. Never accept a client-supplied request ID, status, timestamps, or staff identity.
- Validate a real calendar date, clinic timezone, and future booking window; the database format check is only a second line of defense.
- Require same-origin browser requests and a server-controlled abuse control (for example, Turnstile plus per-IP throttling). CORS alone is not authentication and must not be treated as a CSRF defense.
- Generate IDs and timestamps on the server. Store the consent timestamp only after consent is explicitly provided.
- Return a generic acknowledgement without the internal request ID or patient data. Avoid responses that disclose whether a phone number already exists.
- Keep public intake disabled behind a server-side feature flag until database binding, abuse controls, retention rules, and end-to-end tests are complete.

### `GET /api/staff/bookings` — staff list

- Require a Firebase ID token in the Authorization header.
- Verify the token server-side with a trusted verifier and validate issuer, audience/project ID, expiry, and subject.
- Resolve the user's active staff role from a server-trusted source. Do not trust a browser-supplied role or an unverified custom header.
- Require an active, explicitly approved reception/manager role before reading bookings.
- Return only the fields the reception workflow needs. Do not expose audit internals or bulk-export functionality by default.
- Return `401` for missing/invalid authentication and `403` for authenticated but unauthorized users.

### `PATCH /api/staff/bookings/:id/status` — status update

- Require the same verified staff authentication and active-role check as the list route.
- Allow only a status value from `pending`, `confirmed`, or `cancelled`; reject any other field or transition.
- Perform the status change and audit insert in one D1 batch/transaction, with a compare-and-set condition on the prior status to prevent concurrent updates from silently overwriting one another.
- Derive `changed_by_subject` from the verified token, never from the request body.
- Do not return the full patient record after a status change.

## Required security and release gates

1. Use a clinic-owned Cloudflare account and confirm D1 availability and free-tier limits at the time of setup. Do not enable billing or add a paid plan without explicit approval.
2. Store no Firebase service-account private key in frontend code or public repository. Prefer a supported server-side token verification approach that does not require shipping secrets to clients.
3. Define a trusted role source and buyer-owned manager handoff before staff routes are implemented. Firebase Auth identity alone does not imply manager permission.
4. Set data retention/deletion rules, privacy notice, contact access, and incident response before collecting real patient contact details.
5. Test with synthetic data: malformed JSON, oversized body, wrong method, invalid date, disallowed values, missing consent, cross-origin request, throttling, unauthenticated staff access, inactive staff, wrong role, forged role, unknown booking ID, invalid transition, concurrent updates, and audit atomicity.
6. Adapt the receptionist dashboard to these endpoints only after they exist and pass the above tests. Do not leave a mixed Firestore/D1 workflow that shows one store while updating another.
7. Test the deployed Pages runtime and database binding with synthetic records, then independently review the code and access controls.
8. Only after all gates pass may the public booking feature flag be enabled. Until then, the existing booking page must continue to say that no request was sent.

## Data-minimization notes

- Do not collect diagnosis, clinical notes, national ID, payment data, or unnecessary demographic information in public booking.
- Keep contact data out of audit rows and logs. Redact phone numbers from error/analytics logs.
- Ensure public endpoints cannot list, search, or retrieve submitted bookings.
- A schema-only test is not proof that Cloudflare D1 runtime, Pages bindings, authentication, authorization, or deployment works.
