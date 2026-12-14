# RAM CLINICS — Pages/D1 runtime setup and release boundary

Status: implementation candidate on an isolated branch. **Do not enable patient bookings or merge to the live Pages branch yet.**

## Pages binding

The Worker imports the runtime modules under `public/_worker-modules/`. The Cloudflare Pages D1 binding must be named exactly `DB`. A binding by itself does not mean the schema has been applied or that routes are ready.

Apply `migrations/0001_d1_booking.sql` to a disposable, clinic-owned D1 database for staging first, then verify the required tables and triggers exist. Do not run this migration against any database containing real patient information during initial validation.

## Required runtime variables and secrets

Use the clinic-owned Cloudflare account. Store secrets as secret values, not in source control.

| Name | Type | Safe initial value / purpose |
|---|---|---|
| `RAM_CLINICS_PUBLIC_ORIGIN` | Variable | `https://ram-clinics-ui.pages.dev` |
| `RAM_CLINICS_PUBLIC_BOOKING_ENABLED` | Variable | `false` — public writes stay disabled |
| `RAM_CLINICS_RECEPTION_D1_READY` | Variable | `false` — reception still uses Firestore until its full D1 replacement is reviewed |
| `RAM_CLINICS_D1_STAFF_API_ENABLED` | Variable | `false` — enable only after the D1 migration and staff authorization checks pass |
| `RAM_CLINICS_D1_PATIENT_API_ENABLED` | Variable | `false` — allow only verified patient accounts to read bookings linked to their profile |
| `RAM_CLINICS_MANAGER_BOOTSTRAP_ENABLED` | Variable | `false` — leave off until buyer-owned manager handoff and single-owner takeover are fully reviewed |
| `RAM_CLINICS_TURNSTILE_SITE_KEY` | Variable | Public key for a Turnstile widget configured on the production hostname |
| `RAM_CLINICS_TURNSTILE_SECRET_KEY` | Secret | Server-side Turnstile Siteverify key |
| `RAM_CLINICS_RATE_LIMIT_HASH_SECRET` | Secret | Long, randomly generated HMAC key; never reuse a Firebase password or commit it |
| `RAM_CLINICS_OWNER_BOOTSTRAP_SECRET` | Secret | One-time owner-initialization secret; leave unset until the manager handoff flow is reviewed |

Do not set the three feature flags to true as part of initial deployment. If any required control cannot be made available within the clinic’s existing no-additional-billing plan, leave the relevant feature disabled.

## Current integration status and production boundary

- The public booking form calls the same-origin Pages API and stays disabled unless the feature gates, D1 schema, Turnstile controls, and rate limiter are ready.
- The staff dashboard now has a separate **“حجوزات الموقع الإلكتروني”** panel for D1-originated public requests. It fetches the list with the signed-in Firebase ID token and supports confirmation, cancellation, arrival marking, and linking to a patient record. These records are deliberately kept separate from older Firestore bookings so there is no silent merge or overwrite.
- Linked D1 appointments can appear in the patient portal through a separate read-only endpoint. That endpoint derives the patient record ID from the authenticated user's server-read Firestore profile; it does not trust a patient ID supplied by the browser. It remains disabled unless its own feature flag is enabled.
- The pre-existing appointments created inside the dashboard remain in Firestore. This is a staged dual-store transition, not yet a single canonical booking database.
- The D1 manager-bootstrap route is not a complete buyer-handoff UI. Do not enable it or establish a production manager through the current draft.
- Automated tests use synthetic fixtures and injected dependencies. They do not verify the live Cloudflare account, deployed D1 binding/schema, secrets, Turnstile, Firebase token service, or remote production configuration.

## Release gates

1. Apply the migration to a **disposable clinic-owned staging D1 database**, not a database containing real patient information, and verify all required tables and triggers.
2. Set up \`RAM_CLINICS_PUBLIC_ORIGIN\`, Turnstile site/secret keys and the long random \`RAM_CLINICS_RATE_LIMIT_HASH_SECRET\` as the correct Cloudflare Pages variables/secrets; keep all feature flags false until the staged end-to-end path passes.
3. Verify the full public request → D1 → reception panel → status/arrival/patient-link audit → linked patient portal read, including disabled-feature behavior and inactive/wrong-role accounts.
4. Test wrong origins, oversized input, rate-limit exhaustion, Turnstile failure, conflicting status changes, anonymous staff/patient requests and manager-takeover safety.
5. Review the staged dual-store behavior and buyer-owned manager handoff; test a protected Pages preview.
6. Only then consider a separate explicit production-release approval.

No Firebase Functions deployment, Firebase plan upgrade, paid-resource creation, or production data migration is part of this branch.

No Firebase Functions deployment, Firebase plan upgrade, paid-resource creation, or production data migration is part of this branch.
