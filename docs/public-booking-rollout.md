# RAM CLINICS — public booking rollout

## Current implementation

- `public/booking.html` is a separate patient-facing form; it does not initialize Firebase in the browser or require a patient account.
- The page sends the patient's name, phone, branch, visit type, preferred date/time, and consent to the same-origin Cloudflare Pages Worker route `/api/ram-clinics/public-booking`.
- The Worker validates input, accepts requests only from the approved Pages origin, applies an IP-based rate limit, prevents conflicts with active confirmed appointments, and stores a pending request through the server-side Firestore REST API.
- The response exposes no booking document ID and there is no public read/list endpoint.
- A submitted request is **not a confirmed appointment** until reception contacts the patient.

## Live-readiness gate

The production health route observed on 2026-12-20 reported `readinessScope: "configuration-only"`. Its former `ready` and `bookingReady` values reflected environment-variable shape and configuration; they did **not** prove that Google accepted the service-account key, that the Worker could access the clinic Firestore database, or that a booking write would succeed. The review branch now replaces that configuration-only signal with an actual read-only probe; the production response stays unchanged until an approved deployment.

**Do not use configuration-only readiness to enable the public form.** The page checks `readinessScope === "live"`, `liveFirestoreVerified === true`, and `bookingReady === true`. The server also rejects direct public-booking POST requests unless `RAM_CLINICS_PUBLIC_BOOKING_ENABLED=true`; for every POST it additionally checks the configured rate-limit secret and a cached/read-only live Firestore metadata probe before processing the request. A disabled button is not access control. The public health response does not echo the feature-flag value; it exposes only the effective `bookingReady` state. When the probe fails, the Worker reports `readinessScope: "live-probe-failed"`; when required environment configuration is absent, it reports `configuration-only`:
- `readinessScope === "live"`
- `liveFirestoreVerified === true`
- `bookingReady === true`

The review-branch Worker now performs a read-only `listCollectionIds` request with a one-item page size after obtaining a Google access token. It exposes only a boolean, caches successful results for 15 minutes in Cloudflare Edge and one minute per isolate, and caches failures for 30 seconds at Edge and five seconds per isolate. This is deliberately conservative because Firestore bills a `listCollectionIds` request as one document read; the free tier provides 50,000 reads per day for the eligible default database ([pricing details](https://firebase.google.com/docs/firestore/pricing), [free quota](https://firebase.google.com/docs/firestore/quotas)). The probe does not read patient documents or return collection names, and still does not prove Firestore write permission or a successful booking write. This code is not live in production until the reviewed branch is approved, merged, and deliberately deployed.

## Production state observed on 2026-12-20

The canonical Pages Worker returned `ready: true`, `bookingReady: true`, and `ownerBootstrapConfigured: true`, while explicitly labeling its readiness scope as `configuration-only`. Its separate prototype build-info and static-check endpoints continued to report `productionReady: false` and `clinicDataAccess: "disabled"`. The static check verified only markup and default disabled attributes; it did not prove that the browser keeps the form disabled after the health request.

This mismatch is a release blocker, not evidence that the Firestore backend works. No production booking was submitted during this review.

## Required before enabling bookings

Keep `RAM_CLINICS_PUBLIC_BOOKING_ENABLED` unset/false by default. Enable it only during a separately approved, controlled handoff smoke test after the approved project, service-account access, and backend source have been reviewed. The read-only metadata probe alone does not prove that a booking write will succeed.

1. Confirm CI passes the success, permission-denied, malformed-key, missing-secret, and rate-limit-secret cases for the new probe.
2. Run `npm test`, the Pages release verifier, and browser E2E checks against the review build.
3. Inspect the served preview and confirm it returns only `readinessScope`, boolean readiness flags, and no collection IDs/secrets.
4. Only after explicit approval, reconcile the verified source with the production branch and deploy; then separately approve any synthetic production smoke test.

Firestore client rules remaining deny-all is not a substitute for this gate: server-side Worker requests use a privileged service account, while client-side access is governed separately by deployed Firestore Rules. Do not loosen rules or enable Firebase Blaze as a shortcut.
