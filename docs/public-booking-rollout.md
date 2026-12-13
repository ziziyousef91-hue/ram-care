# RAM CLINICS — public booking rollout

## What this adds
- `public/booking.html` is the patient-facing booking page. It does not load the staff app, initialize Firebase in the browser, or require a patient account.
- The page posts only name, phone, branch, visit type, preferred date/time, and a consent flag to `submitPublicBooking`.
- The HTTP function validates every field against allowlists, accepts only RAM CLINICS Pages origins, limits each IP to five submissions per 15-minute window, and stores only a pending booking request.
- It returns no booking document ID and exposes no read/list endpoint.
- Firestore rules remain closed to unauthenticated client writes. The function writes through the server Admin SDK after validation.
- A request is **not a confirmed appointment** until reception contacts the patient.

## Deploy the function
Run from the repository root in Cloud Shell after the production-bound public-booking branch is checked out:

```bash
npm --prefix functions install
npm --prefix functions test
firebase --project ram-care-security-test deploy --only functions:submitPublicBooking
```

Do not loosen Firestore rules to make the public form work. If function deployment is rejected because the project is not configured for Cloud Functions billing, stop and resolve the project setup rather than permitting anonymous Firestore writes.

## Verify after deployment
1. Open `https://ram-clinics-ui.pages.dev/booking.html` in a private/incognito browser without signing in.
2. Submit one clearly synthetic request, using a test phone number.
3. Sign into RAM CLINICS as the authorized manager and confirm the request appears under **الحجز أونلاين والمواعيد**.
4. Confirm an unauthenticated browser cannot read `ram_care_bookings` or create a booking directly through the Firestore client SDK.
5. Confirm repeated public submissions are rate-limited and the patient sees the pending-confirmation notice.

The frontend may be deployed before or after the function, but submissions will fail until `submitPublicBooking` has been deployed to `ram-care-security-test`.
