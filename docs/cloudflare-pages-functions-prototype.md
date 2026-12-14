# RAM CLINICS — Cloudflare Pages Functions prototype

Status: isolated routing/test prototype only. Not a production backend and not an approval to merge or deploy to production.

## Routes added on this review branch

- `GET /api/prototype/health` — confirms the Pages Functions route can run. The response explicitly reports `prototype-only`, `productionReady: false`, and `clinicDataAccess: disabled`.
- `GET /api/prototype/synthetic-appointments` — returns two fixed fictional appointment fixtures. It does not read or write Firebase, Firestore, or real clinic records.

Both routes return HTTP 405 for non-GET methods. These routes do not accept credentials and do not use secrets.

## Test

Run `node --test tests/cloudflare-pages-functions.test.mjs`.

Cloudflare's preview build must also show that Functions routes are discovered rather than logging “No routes found when building Functions directory”. Preview access remains controlled by Cloudflare Access.

## Not implemented

This prototype does **not** verify Firebase ID tokens, manage accounts or roles, write appointments, read clinic records, provide a production booking endpoint, or replace Firebase Cloud Functions. Never connect the main UI to these fixture endpoints. Production remains blocked until a separately reviewed backend and release verification are complete.
