# RAM CLINICS — public booking rollout

## What this adds
- `public/booking.html` is the patient-facing booking page. It does not load the staff app, initialize Firebase in the browser, or require a patient account.
- The page posts only name, phone, branch, visit type, preferred date/time, and a consent flag to `submitPublicBooking`.
- The HTTP function validates every field against allowlists, accepts only RAM CLINICS Pages origins, limits each IP to five submissions per 15-minute window, and stores only a pending booking request.
- It returns no booking document ID and exposes no read/list endpoint.
- Firestore rules remain closed to unauthenticated client writes. The function writes through the server Admin SDK after validation.
- A request is **not a confirmed appointment** until reception contacts the patient.

## Deployment gate — selected Firebase project, backend not deployed

**Do not deploy `submitPublicBooking` to `ram-care-security-test`.** The current RAM CLINICS Firebase project has been identified as `ram-clinics-f55dd`, and `functions/index.js` hard-codes that exact project as its approved runtime target. This confirms the selected project ID, not that the booking backend is live. The public page keeps `APPROVED_PUBLIC_BOOKING_PROJECT_ID` empty as a separate release gate until the function is deployed and independently verified. The function fails closed if the runtime resolves to the test project or any project other than the approved target; a supplied `RAM_CLINICS_APPROVED_PROJECT_ID` must match exactly. No live Cloud Function is currently deployed, and Firestore rules remain deny-all.

Until the clinic-owned production Firebase project is independently confirmed, verify the booking flow only with the local unit tests and emulator using synthetic data:

```bash
npm --prefix functions install
npm --prefix functions test
```

Before final clinic handoff, separately confirm the purchasing clinic's Firebase project ownership, exact project ID, and billing/Cloud Functions readiness. Do not assume the current review project automatically transfers with the product. Confirm the deployed Functions runtime project matches that exact ID; if `RAM_CLINICS_APPROVED_PROJECT_ID` is configured, it must match too. Set the client booking allowlist only after the handler and endpoint have been deployed and independently verified, then run the release verification below against the newly deployed, approved build. Do not copy the developer's test project ID or loosen Firestore rules to make the public form work. If billing/setup is rejected, stop and resolve it rather than permitting anonymous Firestore writes.

## Verify after approved production deployment
Run these checks only after the client allowlist and deployed Functions runtime are confirmed to target the independently approved clinic-owned project, any configured `RAM_CLINICS_APPROVED_PROJECT_ID` matches, and the deployed source has been inspected:

1. Use the approved clinic URL in a private/incognito browser without signing in; do not use the current production URL while it still serves the old test-project build.
2. Submit one clearly synthetic request using a test phone number.
3. Sign into the clinic's authorized manager account and confirm the request appears under **الحجز أونلاين والمواعيد**.
4. Confirm an unauthenticated browser cannot read `ram_care_bookings` or create a booking directly through the Firestore client SDK.
5. Confirm repeated public submissions are rate-limited and the patient sees the pending-confirmation notice.

Until those prerequisites are met, the approved-project guard should keep booking submissions disabled.
