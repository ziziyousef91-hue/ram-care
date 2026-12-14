# RAM CLINICS — Cloudflare Pages Functions prototype

Status: isolated routing/test prototype only. Not a production backend and not an approval to merge or deploy to production.

## Routes added on this review branch

- `GET /api/prototype/health` — confirms the Pages Functions route can run. The response explicitly reports `prototype-only`, `productionReady: false`, and `clinicDataAccess: disabled`.
- `GET /api/prototype/synthetic-appointments` — returns two fixed fictional appointment fixtures. It does not read or write Firebase, Firestore, or real clinic records.
- `GET /api/prototype/build-info` — returns allowlisted Cloudflare Pages branch, commit SHA, and deployment URL metadata, when available. It never serializes environment variables and explicitly remains prototype-only.
- `GET /api/prototype/static-check` — uses the Pages runtime's `context.next()` pipeline to inspect the actual published `/index.html`, `/booking.html`, and extensionless `/booking` assets and returns only boolean checks for the title, default-disabled staff login and booking buttons, locked dashboard/drawer markup, the booking fail-safe submit interceptor, visibly disabled styling, and booking host/project guard ordering. It never returns the HTML itself.

All prototype routes return HTTP 405 for non-GET methods. They do not accept credentials. The build-info route returns only three validated public deployment metadata fields and never returns the full environment object.

## Correct preview URL paths

The Cloudflare Pages build output directory is configured as `public`, so that directory is the website root in a deployment. Open the main UI at `/` or `/index.html`; open standalone pages at `/booking.html`, `/patient.html`, `/staff-request.html`, `/manager-signup.html`, and `/privacy.html`. Do **not** prefix deployed URLs with `/public/`; that is a repository path, not a path in the published site.

**Layout blocker:** the current Pages configuration uses the repository root with `public` as the output directory, while the repository-root `functions/` directory also contains Firebase Functions source (`functions/index.js`, which imports `firebase-admin`). The prototype handlers share that directory. Their presence in the Git branch is not proof Cloudflare can build or route them safely. Do not change Pages settings or deploy this prototype until a separate layout is selected and a Cloudflare preview confirms the routes are discovered without treating Firebase `functions/index.js` as a Pages route. The feasibility note documents the candidate layouts; no Pages settings were changed.

On preview hostnames, Firebase-dependent signup and booking actions are expected to remain disabled. Do not bypass those host/project approval guards merely to make a preview form submit. The static `/review-build.json` file is a generic non-production safety marker; it does not identify a Git commit. Use `/api/prototype/build-info` to confirm the exact deployed branch, commit SHA, and Pages URL. That route returns only validated public metadata fields and never serializes the environment object. Both endpoints remain prototype-only and are not a release approval.

## Tests

Run:

```sh
node --test tests/cloudflare-pages-functions.test.mjs tests/cloudflare-pages-static-pages.test.mjs
```

The tests cover prototype API responses, safe build metadata, published main-page and booking-page checks through `context.next()`, including default-disabled markup, visibly disabled CSS, and safety parity between `/booking.html` and `/booking`, static page routing links, fail-closed approval guards, and the PWA cache rotation required after changing the booking markup. The public service worker cache was advanced to `ram-care-cache-v18` so updated users receive the revised fail-closed booking page. Cloudflare's preview build must also show that Functions routes are discovered rather than logging “No routes found when building Functions directory”. Preview access remains controlled by Cloudflare Access.

## Not implemented

This prototype does **not** verify Firebase ID tokens, manage accounts or roles, write appointments, read clinic records, provide a production booking endpoint, or replace Firebase Cloud Functions. Never connect the main UI to these fixture endpoints. Production remains blocked until a separately reviewed backend and release verification are complete.
