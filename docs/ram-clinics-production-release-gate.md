# RAM CLINICS production release gate

This checklist is intentionally fail-closed. Passing GitHub tests does not prove that Firebase or Cloudflare production resources are configured.

## Current known blockers

- [ ] Confirm the Firebase Web App config is the intended `ram-clinics-f55dd` project. PR #25 proposes this change but is not merged or deployed.
- [ ] Inspect the live Firestore Rules tab in `ram-clinics-f55dd`; do not assume repository rules are deployed. Keep deny-all rules until reviewed rules are tested and explicitly deployed.
- [ ] Verify Firebase Authentication providers and authorized domains for `ram-clinics-ui.pages.dev`.
- [ ] Verify the callable Functions invoked by the UI actually exist in the production project. If absent, the affected UI must remain disabled.
- [ ] Do not enable billing or deploy Cloud Functions without explicit owner approval.
- [ ] Do not enable public booking until a real server endpoint exists, verifies Firebase ID tokens for staff-only operations, validates public submissions, rate-limits requests, and has passing integration tests.
- [ ] Do not create the first manager by trusting client-side state, an email address, or a Firestore profile. A reviewed one-time bootstrap must be server-controlled, bound to the intended project, and safely disabled after successful use.
- [ ] Confirm the purchasing clinic can take over the manager role without depending on the developer's personal account.
- [ ] Verify the Cloudflare Pages production domain and deployment commit after any approved release.

## Release sequence

1. Review PR #25 and verify its production-host guard before merging.
2. Verify Firebase Auth, live Firestore Rules, and production Functions directly in the intended project.
3. Keep booking, manager bootstrap, and any unavailable backend-dependent actions disabled until their server-side dependencies are deployed and tested.
4. Run automated tests, then perform smoke tests against a staging project with no real patient data.
5. Obtain explicit approval before any production merge or deployment.
6. After deployment, verify the exact production commit and test denied as well as permitted access paths.

## No-go conditions

Do not release if any item above is unknown, if the UI calls a missing backend function, if preview hosts can initialize production Firebase, or if any user can grant themselves manager privileges.
