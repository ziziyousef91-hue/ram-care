# Route-handler implementation plan (not deployed)

This file records the implementation boundary before a route is added. It is deliberately not a route and cannot accept or store requests.

## Dependency-injected route requirements

A future `createBookingApi(deps)` handler must fail closed unless all server dependencies are present:
- `verifyFirebaseIdToken(token)`: verifies signature, issuer, audience/project ID, expiry, and subject with a trusted server-side verifier.
- `resolveActiveRole(subject)`: reads the trusted staff registry; browser input and unverified custom claims are never role sources.
- `consumeRateLimit(key)`: server-side abuse control; missing/failed limiter means deny.
- `verifyAbuseChallenge(request)`: server-side challenge verification; missing/failed verifier means deny.
- `db`: D1 binding used only after explicit feature enablement and all dependency checks.
- `expectedOrigin`: canonical HTTPS origin supplied by server configuration.
- `bookingEnabled`: defaults to `false`.

## Route rules

- Public `POST /api/bookings`: return a non-success disabled response by default. When explicitly enabled, check origin, rate limit, challenge, content type/body size, schema, and consent before any write. Use server-generated identifiers and timestamps. Return a generic acknowledgement only after the insert succeeds.
- Staff `GET /api/staff/bookings`: require verified bearer token and active `reception` or `manager` role from the trusted registry before reading D1.
- Staff `PATCH /api/staff/bookings/:id/status`: same authorization; accept only a narrowly allowlisted status update; use an atomic conditional update plus audit insert. Never trust a supplied staff ID or role.
- Every route returns a generic unavailable response if a required dependency is absent. No insecure fallback authentication, in-memory rate limit, or client-provided role is allowed.
- Tests must inject synthetic verifiers, role resolvers, limiters, challenge checkers, and a fake database. Tests do not connect to production Firebase, D1, or real patient data.

## Release boundary

No route is implemented by this plan. No D1 database or binding is created. No Cloudflare deployment, Firebase rule change, production data write, or billing change is authorized by this document. The public booking form must remain fail-closed until independent security review and end-to-end synthetic testing pass.
