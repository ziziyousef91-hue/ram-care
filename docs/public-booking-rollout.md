# RAM CLINICS — public booking rollout

## What this adds
- `public/booking.html` is the patient-facing booking page. It does not load the staff app, initialize Firebase in the browser, or require a patient account.
- The page posts only name, phone, branch, visit type, preferred date/time, and a consent flag to `submitPublicBooking`.
- The HTTP function validates every field against allowlists, accepts only RAM CLINICS Pages origins, limits each IP to five submissions per 15-minute window, and stores only a pending booking request.
- It returns no booking document ID and exposes no read/list endpoint.
- Firestore rules remain closed to unauthenticated client writes. The function writes through the server Admin SDK after validation.
- A request is **not a confirmed appointment** until reception contacts the patient.

## Deployment gate — not yet approved

**Do not deploy `submitPublicBooking` to `ram-care-security-test`.** The current server handler intentionally returns HTTP 503 and writes nothing when the runtime project is the test project, the approved project ID is missing, or the IDs do not match.

Until the clinic-owned production Firebase project is independently confirmed, verify the booking flow only with the local unit tests and emulator using synthetic data:

```bash
npm --prefix functions install
npm --prefix functions test
```

After a clinic-owned project is approved, first confirm its exact project ID and billing/Cloud Functions readiness with the clinic owner. Configure `RAM_CLINICS_APPROVED_PROJECT_ID` to that exact ID in the deployed Functions environment, set the client booking allowlist to match the same project and deployed endpoint, then run the release verification below against the newly deployed, approved build. Do not copy the developer's test project ID or loosen Firestore rules to make the public form work. If billing/setup is rejected, stop and resolve it rather than permitting anonymous Firestore writes.

## Verify after approved production deployment
Run these checks only after the client allowlist and server `RAM_CLINICS_APPROVED_PROJECT_ID` match the independently approved clinic-owned project, and the deployed source has been inspected:

1. Use the approved clinic URL in a private/incognito browser without signing in; do not use the current production URL while it still serves the old test-project build.
2. Submit one clearly synthetic request using a test phone number.
3. Sign into the clinic's authorized manager account and confirm the request appears under **الحجز أونلاين والمواعيد**.
4. Confirm an unauthenticated browser cannot read `ram_care_bookings` or create a booking directly through the Firestore client SDK.
5. Confirm repeated public submissions are rate-limited and the patient sees the pending-confirmation notice.

Until those prerequisites are met, the approved-project guard should keep booking submissions disabled.
