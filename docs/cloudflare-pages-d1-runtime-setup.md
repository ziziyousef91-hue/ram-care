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
| `RAM_CLINICS_D1_STAFF_API_ENABLED` | Variable | `false` — do not expose staff list/update routes before dashboard integration |
| `RAM_CLINICS_MANAGER_BOOTSTRAP_ENABLED` | Variable | `false` — buyer handoff UI and the D1 role registry are not yet end-to-end integrated |
| `RAM_CLINICS_TURNSTILE_SITE_KEY` | Variable | Public key for a Turnstile widget configured on the production hostname |
| `RAM_CLINICS_TURNSTILE_SECRET_KEY` | Secret | Server-side Turnstile Siteverify key |
| `RAM_CLINICS_RATE_LIMIT_HASH_SECRET` | Secret | Long, randomly generated HMAC key; never reuse a Firebase password or commit it |
| `RAM_CLINICS_OWNER_BOOTSTRAP_SECRET` | Secret | One-time owner-initialization secret; leave unset until the manager handoff flow is reviewed |

Do not set the three feature flags to true as part of initial deployment. If any required control cannot be made available within the clinic’s existing no-additional-billing plan, leave the relevant feature disabled.

## Why real bookings remain disabled

1. The reception dashboard currently reads/writes bookings through Firestore and supports arrival/doctor-entry status and patient linking. This branch does not yet migrate that entire workflow to D1.
2. The public and staff runtime paths must use one canonical booking store. Enabling public D1 writes while reception continues reading Firestore would make incoming bookings invisible to staff.
3. The manager bootstrap endpoint writes to a D1 role registry only. Until the buyer-owned manager flow and the existing app’s authorization/UI use the same trusted registry, it must not be enabled.
4. CI tests use synthetic fixtures and injected dependencies. They do not verify the Cloudflare account, live binding, Turnstile secrets, Firebase token service, or the receptionist workflow against a deployed disposable database.

## Release gates

- Apply the migration only to staging and verify schema readiness.
- Test Firebase token verification with disposable, verified synthetic staff identities.
- Test Turnstile failure, rate-limit exhaustion, wrong origin, oversized requests, duplicate/conflicting status changes, anonymous staff access, inactive roles, and manager-bootstrap races.
- Adapt the reception dashboard and preserve every supported status/arrival/patient-linking action in a reviewed change.
- Test the whole path: synthetic public request → D1 → receptionist list → status update → audit record.
- Check retention/deletion and error logging for absence of patient names/phone numbers.
- Review CI and a protected Pages preview.
- Only then consider a separate explicit production-release approval.

No Firebase Functions deployment, Firebase plan upgrade, paid-resource creation, or production data migration is part of this branch.
