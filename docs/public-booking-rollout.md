# RAM CLINICS — public booking rollout

## Current implementation

- `public/booking.html` is a separate patient-facing form; it does not initialize Firebase in the browser or require a patient account.
- The page sends the patient's name, phone, branch, visit type, preferred date/time, and consent to the same-origin Cloudflare Pages Worker route `/api/ram-clinics/public-booking`.
- The Worker validates input, accepts requests only from the approved Pages origin, applies an IP-based rate limit, prevents conflicts with active confirmed appointments, and stores a pending request through the server-side Firestore REST API.
- The response exposes no booking document ID and there is no public read/list endpoint.
- A submitted request is **not a confirmed appointment** until reception contacts the patient.

## Live-readiness gate

The public health route currently reports `readinessScope: "configuration-only"`. Its `ready` and `bookingReady` values reflect environment-variable shape and configuration; they do **not** prove that Google accepted the service-account key, that the Worker can access the clinic Firestore database, or that a booking write will succeed.

**Do not use configuration-only readiness to enable the public form.** The page now requires all three conditions:
- `readinessScope === "live"`
- `liveFirestoreVerified === true`
- `bookingReady === true`

The current health response does not yet return the live-verification marker, so this change deliberately leaves public submissions disabled until a separate read-only backend probe has been implemented and tested. Do not submit synthetic bookings to production merely to probe availability.

## Production state observed on 2026-12-20

The canonical Pages Worker returned `ready: true`, `bookingReady: true`, and `ownerBootstrapConfigured: true`, while explicitly labeling its readiness scope as `configuration-only`. Its separate prototype build-info and static-check endpoints continued to report `productionReady: false` and `clinicDataAccess: "disabled"`. The static check verified only markup and default disabled attributes; it did not prove that the browser keeps the form disabled after the health request.

This mismatch is a release blocker, not evidence that the Firestore backend works. No production booking was submitted during this review.

## Required before enabling bookings

1. Implement a bounded, read-only live readiness probe that verifies the configured service account can obtain a Google access token and perform a minimal read against the approved Firestore project. Keep the probe rate/cost bounded and never return collection names, documents, secrets, or patient data.
2. Make the health route return `readinessScope: "live"`, `liveFirestoreVerified: true`, and `bookingReady: true` only after the probe succeeds; failures must remain closed.
3. Test positive and negative probe outcomes with isolated mocks/emulators, and ensure network/auth/permission failures leave the booking form disabled.
4. Run `npm test`, the Pages release verifier, and browser E2E checks against the review build.
5. Only after explicit approval, reconcile the verified source with the production branch and deploy; then perform a separately approved smoke test using synthetic data.

Firestore client rules remaining deny-all is not a substitute for this gate: server-side Worker requests use a privileged service account, while client-side access is governed separately by deployed Firestore Rules. Do not loosen rules or enable Firebase Blaze as a shortcut.