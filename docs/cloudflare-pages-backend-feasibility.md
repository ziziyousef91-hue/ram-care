# RAM CLINICS — Cloudflare Pages backend feasibility (exploratory)

Date: 2026-12-14

Status: **Research note only. No backend has been ported, deployed, or approved for production.** This note does not change the existing Firebase Functions architecture in this PR.

## Decision summary

Do not deploy the current Firebase Functions source as Cloudflare Pages Functions by copying files or changing the endpoint URL. A no-new-Firebase-billing path may be possible, but it requires a deliberate backend adapter and security review. Until that work passes tests, keep the app fail-closed and keep the release blocked.

The current no-billing preference makes a Cloudflare-hosted adapter worth evaluating as an isolated prototype. It is not yet a release recommendation.

## Cloudflare Pages settings confirmed by the project owner on 2026-12-14

The dashboard screenshot confirms the current project configuration:

- Git repository: `ziziyousef91-hue/ram-care`
- Production branch: `ram-care-security-launch-2026-12-09`
- Build command: blank
- Build output directory: `public`
- Root directory: blank (repository root)
- Automatic production deployments: enabled
- Preview deployments: all non-production branches; preview access restricted by Cloudflare Access
- No environment variables/secrets are currently listed in the screenshot
- Pages Functions bindings/runtime are visible, but no bindings or compatibility date are configured in the screenshot

This confirms that the deployed static assets come from `public/`, while the repository-root `functions/` directory remains Firebase Functions source. Do not change the Pages root/output settings yet: switching the root to `public` changes how the repository is built and could affect asset paths and deployment behavior. The existing branch preview deployment is not evidence that production has switched to the reviewed Firebase project.

The current review branch now implements the Advanced Mode option as a code-only experiment in `public/_worker.js`, using the existing `public` output directory. It exposes only prototype diagnostics, fixed fictional appointments, and sanitized deployment metadata, and forwards other requests to `env.ASSETS.fetch(request)`. Cloudflare produced a successful preview for code commit `38603ca7abb2ca35abbd6a843e934af580af4174`, but external checks encountered Cloudflare Access (`login_required`), so the live routes are not independently verified yet. Keep dashboard build/output settings unchanged, do not add service-account credentials or production secrets, and do not connect this Worker to Firebase until a separate backend security design is implemented and reviewed.

## Concrete constraints found in this repository

1. `firebase.json` declares `functions` as the Firebase Functions source directory, and CI installs/tests it with `npm --prefix functions ...`.
2. Cloudflare Pages Functions expects a `/functions` directory at the Pages project root, not inside the static output directory. The existing Firebase source directory therefore conflicts with the conventional Pages Functions layout when the repository root is the Pages project root. The alternative Advanced Mode `_worker.js` entrypoint is a different routing/deployment model and would need its own review.
An alternative not selected in this review branch would be setting the Pages **project root directory** to `public/` and its build output directory to `.`; then `public/functions/` could be the file-based Pages Functions root while repo-root `functions/` remains Firebase source. That would require a dashboard configuration change, so it is intentionally left untouched while the Advanced Mode experiment is reviewed.
3. `functions/index.js` currently wraps Firebase Functions v2 `onCall` / `onRequest` handlers and initializes `firebase-admin`. The client uses Firebase callable functions for manager access, patient/staff linking, session assignment, and related operations; public booking calls a Firebase Cloud Functions URL.
4. The existing server logic relies on privileged Firebase Auth and Firestore operations. Cloudflare's runtime supports only a subset of Node.js APIs. The official Firebase Admin SDK expects Node.js 22+, and Firestore's standard server client uses gRPC for operations such as snapshot listeners. A Cloudflare port must not assume that the existing Admin SDK and Functions wrappers will run unchanged.
5. On this review branch, the dashboard, patient portal, staff-request page, and owner-signup page explicitly allowlist `ram-clinics-f55dd`. The public-booking allowlist intentionally remains empty, so the booking form stays disabled. `functions/index.js` hard-codes `ram-clinics-f55dd` as the approved target; a conflicting `RAM_CLINICS_APPROVED_PROJECT_ID` override fails closed, and the runtime project must match the approved target. No Cloud Functions are deployed and Firestore on `ram-clinics-f55dd` remains deny-all. The branch guards are not production protection until this reviewed source is deployed.
6. The current production Pages site was previously found to serve legacy HTML configured for `ram-care-security-test`. A successful branch preview/check is not proof that production serves the reviewed routes or has a working backend.

## Verified dashboard dependency — D1-only public writes are insufficient

The reviewed `public/index.html` dashboard reads and manages bookings through the existing Firestore collection `ram_care_bookings` (`cols.bookings`). Its booking list, pending-booking count, confirmation/cancellation actions, and patient-account linking operate on `state.bookings` loaded through the Firestore client path.

Therefore, adding only a public `POST /api/bookings` endpoint that inserts into Cloudflare D1 would create a split system: public requests would be saved in D1, while reception would continue looking in Firestore and would not see those requests. It would not be a working booking feature.

Before implementing a D1 adapter, choose and test one complete approach:
- **Preferred for a minimal prototype:** D1 stores only synthetic booking fixtures; do not accept real public submissions or claim reception integration.
- **Full migration:** implement staff-authenticated list/update endpoints and deliberately adapt the dashboard's booking read, confirm/cancel, and patient-linking flows to that API. Verify Firebase ID tokens and role authority server-side; never trust a role sent by the browser. Keep patient linking and booking status changes within the same audited authorization boundary.
- **Alternative:** keep the existing Firestore booking store and resolve the Cloud Functions billing requirement with the clinic owner before deployment; do not make Firestore rules public.

Do not enable the public form merely because a D1 insert succeeds. The release test must demonstrate the same synthetic request appears in the real receptionist workflow, that status changes persist, and that anonymous callers cannot list or modify bookings. No D1 database, staff adapter, or production setting has been created or changed as part of this finding.

## Candidate no-new-Firebase-billing design

Keep Firebase Authentication and Firestore as the identity/data services, but implement a separate, explicitly HTTP-based backend for Pages. This is only a candidate design; it is not implemented here.

- Verify each Firebase ID token server-side using Google's published Secure Token signing keys. Validate signature, issuer, audience/project ID, expiry, issue time, subject, and relevant email verification state; never accept role claims from request JSON.
- Use a carefully scoped server identity for privileged Firestore/Auth REST operations. Store credentials only as encrypted deployment secrets or use an approved short-lived workload-identity approach; never commit a service-account key to GitHub or put it in client HTML.
- Reimplement the existing server operations as explicit HTTP routes. Preserve current-manager revalidation, role allowlists, one-patient-per-account linking, assignment boundaries, email-verification checks, race-safe manager grant/revoke, and the no-clinical-fields patient response.
- Public booking must validate and normalize input on the server, enforce a request-size limit and rate controls, return no booking document ID, and never expose read/list access to the bookings collection.
- Any server-side access using a Google OAuth/service-account token bypasses Firestore Security Rules and is authorized by IAM instead. Every such route therefore needs its own explicit authorization and input validation; the deny-all rules must not be loosened to make the form work.
- Adapt the browser's callable-function client contract deliberately (including errors and auth state). Do not leave some paths pointed at Firebase Functions and others at Pages by accident.

## Required feasibility prototype before a migration

1. Build one non-sensitive health/configuration route and one emulator/fake-data route on a separate review branch. No real service-account secret, real user, or live Firestore mutation is used.
2. Test token verification with valid, expired, wrong-audience, wrong-issuer, malformed, and revoked/disabled-account cases. Document revocation semantics rather than assuming a JWT signature alone detects revocation.
3. Test the chosen Firestore REST client against the emulator or a dedicated disposable test environment for document reads/writes, queries, atomic batches/transactions, timestamps, and missing-document/subcollection edge cases required by the current handlers.
4. Port and test manager initialization, grant/revoke, patient/staff account linking, assigned-session restrictions, and public booking before pointing the UI to the new routes.
5. Run the existing unit tests plus additional Pages-runtime tests. Validate CORS/CSRF assumptions, rate limiting, project/environment separation, secret rotation, logs without medical or personal data, and fail-closed behavior when any expected secret/project ID is missing.
6. Only after independent review, reconcile the exact Cloudflare Pages root/output configuration and production source; then run `npm run release:verify-pages -- --base-url "https://ram-clinics-ui.pages.dev/" --expected-project-id "ram-clinics-f55dd"`. This HTML/configuration check is necessary but does not prove server authorization is correct.

## Costs and operational caveats

Cloudflare's current Free Workers plan documents a combined limit of 100,000 Worker/Pages Function requests per day and a 10 ms CPU limit per HTTP invocation; static asset requests are free and unlimited. These are quotas, not an unconditional availability guarantee. Firestore/Auth usage, Google API enablement, and any other connected service remain subject to their own quotas and terms. Do not add a billing account or upgrade a plan as part of this research.

## Release gate

Until the prototype and full security tests pass, do **not**:

- merge this draft PR;
- enable the public-booking allowlist or any data-access path before the matching backend and Firestore rules are deployed and verified;
- deploy or loosen Firestore rules;
- run manager bootstrap against any real project;
- create the buyer's manager account on the live site; or
- use real clinic/patient records.

The safer immediate state remains: synthetic data only, Firestore rules closed, the booking allowlist empty, reviewed client allowlists present only on the draft branch, and no production deployment.
 
## Official references

- Cloudflare Pages Functions layout: https://developers.cloudflare.com/pages/functions/get-started/
- Cloudflare Pages build/root/output configuration: https://developers.cloudflare.com/pages/configuration/build-configuration/
- Cloudflare Workers Node.js compatibility: https://developers.cloudflare.com/workers/runtime-apis/nodejs/
- Cloudflare Workers/Pages Functions limits: https://developers.cloudflare.com/workers/platform/limits/
- Firebase Admin SDK requirements: https://firebase.google.com/docs/admin/setup/
- Firestore REST API auth and IAM vs Security Rules: https://firebase.google.com/docs/firestore/use-rest-api
- Firebase billing-plan features and quotas: https://firebase.google.com/docs/projects/billing/firebase-pricing-plans
