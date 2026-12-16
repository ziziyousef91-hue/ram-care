# Production Backend Path Audit — 2026-12-16

## Scope and method

Read-only source review of the production branch `ram-care-security-launch-2026-12-09` at commit `144b11f273a93ffcd316dd98581157a722fe68fa`. This is a repository-source audit only; it does not prove what is currently deployed in Cloudflare or Firebase.

## Confirmed from source

- `public/index.html` initializes Firebase project `ram-clinics-f55dd` and contains the approved Pages hostname guard for `ram-clinics-ui.pages.dev`.
- The main dashboard routes privileged callable operations to the same-origin path `/api/ram-clinics/callable/<name>`.
- `public/booking.html` targets `/api/ram-clinics/public-booking` and `/api/ram-clinics/health`; its UI blocks submissions unless the host and project checks pass.
- `functions/index.js` defines Firebase Functions v2 callable handlers and an HTTPS public-booking handler. The source code alone does not prove those functions are deployed.
- The production branch's `public/_worker.js` header describes it as an isolated diagnostic prototype with no Firebase, clinic data, secrets, role integration, or booking writes. Its implemented route set is prototype-oriented; no production-capable `/api/ram-clinics/callable/*` adapter was found in that file.
- The repository documentation `docs/CLOUDFLARE-SPARK-BACKEND.md` describes a separate Worker backend implementation branch as not merged/deployed and says the Worker is disabled by default. That design requires a service-account secret and explicit enablement; neither is authorized by this audit.

## Release-blocking gap

There is a source-level contract mismatch between the current client API paths and the production branch's diagnostic Worker implementation. Until the exact deployed Pages routing and backend implementation are verified, the source does not establish that manager, patient/staff linking, session operations, or public booking can work end-to-end through the intended backend.

Do not infer that the deployed Cloudflare Worker is identical to the repository file, or that a Firebase Function is deployed, without checking the actual deployed environment read-only.

## Safe next checks

1. Read the current Cloudflare Pages production deployment commit and build settings without changing them.
2. Verify, read-only, whether the deployed site serves the expected API routes and inspect only non-sensitive health/configuration responses.
3. Check the deployed Firebase Functions inventory read-only; do not deploy functions or enable billing.
4. If the actual route is missing, keep release blocked and compare the separate Spark Worker branch with the current UI contract, including token verification, live account state, role checks, and every direct Firestore operation.
5. Run the complete synthetic/emulator test suite against the chosen implementation before requesting separate approval for any production change.

## Explicit non-actions

No merge, pull request, deployment, Firebase mutation, Firestore rule change, manager-registry initialization, custom-claim change, Cloudflare setting/secret change, or billing-plan change was made as part of this audit.


## Follow-up: live Pages read-only check

Checked the public production URLs on 2026-12-16 with GET-only requests; no forms were submitted and no data was changed.

- `https://ram-clinics-ui.pages.dev/` returned the RAM CLINICS dashboard text. The page still contains copy stating that connection is stopped pending review of Firestore rules and Cloud Functions.
- `https://ram-clinics-ui.pages.dev/api/ram-clinics/health` returned JSON with `mode: "worker-backend"`, `projectId: "ram-clinics-f55dd"`, `readinessScope: "configuration-only"`, and `ready: true`. It reported configuration booleans for backend enablement and service-account parsing/matching as true. No secret value was retrieved.
- `https://ram-clinics-ui.pages.dev/api/ram-clinics/public-booking` returned HTTP 403 to the read-only fetch. Since the check used GET and no authentication/browser context, this does not establish whether a valid POST request would work; it is not evidence that booking succeeds or fails for a real user.

## Updated interpretation

The live Pages health response does not match the production branch's checked-in diagnostic-only Worker source. This may mean the live deployment is built from another commit/branch or has different routing/configuration. The actual deployed source/commit and Firebase Functions inventory are not exposed by these public GET checks. Therefore the health endpoint is evidence only of configuration diagnostics, not successful Firebase Auth/Firestore operations, valid role enforcement, booking persistence, or native app readiness.

Next read-only verification should establish the Cloudflare deployment's source commit and production branch, then check Firebase Functions inventory through an authorized read-only Firebase console/CLI session. Do not use the health booleans as a substitute for those checks. Avoid exposing this diagnostic endpoint publicly if its detailed configuration booleans are not required; review that separately without changing production during this audit.


## Correction after deeper source tracing (2026-12-16)

The initial source finding above was incomplete: `public/_worker.js` imports `./ram-clinics-api.js`, and that module **does implement** the `/api/ram-clinics/*` adapter. The production branch contains `public/ram-clinics-api.js` (blob `f1421ff383358b54968b21b7464abd9ab5ec0af0`), including Firebase ID-token signature/claim verification, disabled-account lookup, explicit callable dispatch, and origin checks. The earlier statement that no production-capable adapter was found in the Worker file should not be read as proof the route is missing; the adapter lives in a separate imported module.

Live read-only deployment metadata from `/api/prototype/build-info` reports:
- branch: `ram-care-security-launch-2026-12-09`
- commit: `144b11f273a93ffcd316dd98581157a722fe68fa`
- preview deployment URL: `https://5330c63f.ram-clinics-ui.pages.dev`

This matches the production branch head inspected in GitHub. The live `/api/ram-clinics/health` route reported `readinessScope: "configuration-only"`, `ready: true`, `bookingReady: true`, and diagnostic booleans true for backend enablement and service-account configuration. This establishes only that the deployment reports its required configuration as present; it does not prove Auth token verification against real sessions, successful authorized Firestore operations, booking persistence, role isolation, or safe owner initialization.

The live GET request to `/api/ram-clinics/public-booking` returned 403 because the handler requires the approved Origin for non-health routes and then requires POST for operations. This unauthenticated, originless GET is not a valid booking test and must not be interpreted as a failed valid booking POST.

## Revised release status

- **Source routing:** confirmed in repository source; Worker imports the production API module.
- **Deployment identity:** live public build metadata matches the production branch head.
- **Configuration diagnostics:** live health endpoint reports required configuration as present, but scope is explicitly configuration-only.
- **End-to-end behavior:** not yet verified by these read-only requests. Need review of test coverage and existing CI logs for API token verification, role-specific operations, and synthetic booking writes; no production mutation is appropriate for this check.
- **Firebase Functions inventory:** not required to establish that the Pages Worker adapter exists, but should be checked read-only only if determining whether any separate callable functions are deployed. Do not infer deployed Functions from source declarations.

No production settings, secrets, Firestore rules, accounts, manager registry, billing, merge, or deployment were changed.


## CI evidence checked

GitHub Actions run `49666463155` for production commit `144b11f273a93ffcd316dd98581157a722fe68fa` completed successfully on 2026-12-15:
https://github.com/ziziyousef91-hue/ram-care/actions/runs/49666463155

The workflow includes Worker backend tests, Pages route/static guard tests, Firestore rules tests in the local emulator, Cloud Functions tests, first-manager bootstrap integration tests against isolated Auth/Firestore emulators, and browser end-to-end checks against local emulators. The run's overall job conclusion is success. This is useful source/CI evidence, but these tests use repository code and isolated emulators; they are not proof that a real production account or real booking was exercised end-to-end.
