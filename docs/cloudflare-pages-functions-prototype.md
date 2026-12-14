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

**Selected review-branch layout experiment (not yet verified on Cloudflare):** this branch adds `public/_worker.js` using Pages Advanced Mode. Because `public` is the configured output directory, this places the module entrypoint at the output root and avoids asking Cloudflare to interpret the repository-root `functions/` directory that contains Firebase Functions source. Advanced Mode intentionally replaces the `/functions` routing system, so this Worker implements only safe prototype diagnostics and forwards all other requests to `env.ASSETS.fetch(request)`. It does not connect to Firebase or clinic data. This is a code-only experiment; no Cloudflare settings, secrets, billing, Firebase rules, or production branch were changed. A branch preview must confirm that the Worker is recognized and the static assets still load before this layout can be accepted.

On preview hostnames, Firebase-dependent signup and booking actions are expected to remain disabled. Do not bypass those host/project approval guards merely to make a preview form submit. The static `/review-build.json` file is a generic non-production safety marker; it does not identify a Git commit. Use `/api/prototype/build-info` to confirm the exact deployed branch, commit SHA, and Pages URL. That route returns only validated public metadata fields and never serializes the environment object. Both endpoints remain prototype-only and are not a release approval.

## Tests

Run:

```sh
node --test tests/cloudflare-pages-functions.test.mjs tests/cloudflare-pages-static-pages.test.mjs tests/cloudflare-pages-advanced-worker.test.mjs
```

The tests cover the file-based prototype handlers plus the new Advanced Mode Worker entrypoint, safe build metadata, synthetic fixtures, static-asset forwarding, published main-page and booking-page checks through the asset binding, including default-disabled markup, visibly disabled CSS, and safety parity between `/booking.html` and `/booking`, static page routing links, fail-closed approval guards, and the PWA cache rotation required after changing the booking markup. The public service worker cache was advanced to `ram-care-cache-v18` so updated users receive the revised fail-closed booking page. The preview must confirm Cloudflare recognizes `public/_worker.js` as the Advanced Mode entrypoint, keeps all normal static routes intact, and responds safely at `/api/prototype/health` and `/api/prototype/static-check`. The preview deployment succeeded, but direct read-only checks returned `login_required` due to Cloudflare Access, so live route behavior remains unverified. The old file-based Functions routes are intentionally not required in this layout; Advanced Mode ignores the repository-root `/functions` directory.

## Not implemented

This prototype does **not** verify Firebase ID tokens, manage accounts or roles, write appointments, read clinic records, provide a production booking endpoint, or replace Firebase Cloud Functions. Never connect the main UI to these fixture endpoints. Production remains blocked until a separately reviewed backend and release verification are complete.
