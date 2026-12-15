# RAM CLINICS — Firebase Spark backend on Cloudflare Pages

## Status

This is an implementation branch only:
\`feature/ram-clinics-spark-worker-backend-2026-12-15\`

It is **not merged or deployed**. Production Firebase rules were not changed. Firebase remains on the approved project \`ram-clinics-f55dd\` and the intended Spark/no-cost plan.

The Worker backend is intentionally **disabled by default**. Do not set the enable flag to \`true\` until the complete review and test suite pass and the clinic owner explicitly approves enabling it.

## What the feature adds

- \`public/ram-clinics-api.js\`: server-side REST adapter for the existing trusted Firebase Auth and Firestore workflows.
- \`public/_worker.js\`: routes \`/api/ram-clinics/*\` to that module while leaving existing static pages and \`/api/prototype/*\` routes in place.
- \`public/index.html\` and \`public/patient.html\`: route the previously used Firebase callable operations through same-origin Worker endpoints.
- \`public/manager-signup.html\`: adds an explicit one-time first-owner form. It requires a verified account, the exact project ID, re-entered owner email, and a confirmation checkbox. Creating or verifying an account alone does not grant a role.
- \`tests/ram-clinics-worker-backend.test.mjs\`: verifies that the Worker stays closed by default and rejects unapproved origins.

The service account is only read from a Cloudflare Secret at runtime. No service-account credential is included in the repository.

## Cloudflare configuration — do not enable yet

In Cloudflare Dashboard, open **Workers & Pages → RAM CLINICS (\`ram-clinics-ui\`) → Settings → Variables and Secrets**. Cloudflare documents encrypted secrets here:
https://developers.cloudflare.com/pages/functions/bindings/

Required production settings after code review:

1. Secret name: \`RAM_CLINICS_SERVICE_ACCOUNT_JSON\`
   - Value: the full JSON key of a **dedicated service account** created specifically for Firebase project \`ram-clinics-f55dd\`.
   - Never commit it to GitHub, paste it into ChatGPT, add it as a normal plaintext variable, or reuse a personal user's credentials.
2. Variable name: \`RAM_CLINICS_WORKER_BACKEND_ENABLED\`
   - Leave absent or set to \`false\` until the code, rules, service-account IAM permissions, and production release are explicitly approved.
   - Only the clinic owner should approve changing this to \`true\`.

Cloudflare notes that updated variables/secrets take effect with a subsequent deployment. Adding a secret does not deploy the code.

## Dedicated Google service account and IAM

Use a dedicated, project-scoped identity rather than a personal account. The Worker currently uses Google OAuth scopes for Firestore and Identity Toolkit REST endpoints.

The backend requires Firestore read/write capability for the narrowly defined server operations and these Firebase Authentication capabilities:
- \`firebaseauth.users.get\` for account lookup;
- \`firebaseauth.users.update\` for updating custom claims and invalidating tokens;
- account listing/query for the one-time empty-project guard.

Prefer a custom IAM role with only required permissions after testing, instead of granting broad project roles. Confirm the exact IAM permissions in the Google documentation before assigning them:
- Identity Platform account lookup: https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/projects.accounts/lookup
- Identity Platform account query: https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/projects.accounts/query
- Identity Platform account update / custom attributes: https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/accounts/update
- Firestore REST API and service authorization: https://firebase.google.com/docs/firestore/reference/rest/

The service account has privileged access that is independent of client Firestore Security Rules. Therefore each Worker route must validate the Firebase ID token, resolve the live account state, and enforce a strict server-side permission check before any data read or write. Do not expose arbitrary document paths, generic Firestore queries, secrets, or service-account responses to clients.

If an appropriate least-privilege identity cannot be configured, keep the backend disabled and use no broad fallback permissions.

## Firestore rules and browser data access

The user-provided production rules currently deny every read and write. They must remain closed until the role-aware rules are reviewed against the current client queries and the test suite. Publishing client rules and enabling the Worker are separate actions.

The main app still uses the Firebase client SDK directly for its normal role-specific database reads/writes; the Worker module in this branch replaces the existing callable operations, not every direct Firestore operation. Therefore deploying this Worker alone does **not** make the full app production-ready. The role-aware Firestore rules must be reviewed and separately approved; the rules must not permit public access or let a user create their own role or manager marker.

The patient portal must only receive a projection of the linked patient's own appointment data. Manager handoff should remain explicit and the seller's access must be removable after buyer acceptance.

## First-owner bootstrap guardrails

The one-time endpoint refuses to proceed unless:
- the Firebase ID token is valid for \`ram-clinics-f55dd\`;
- the email is verified and matches the current account;
- the user explicitly confirms the project ID and owner email;
- the manager registry and the owner profile/marker/candidate do not already exist;
- no Auth user has an existing \`admin: true\` claim;
- Firestore contains no existing collection data (the endpoint fails closed if it cannot verify emptiness);
- the one-time Firestore writes and claim update complete successfully.

Do not use this workflow to claim an existing populated clinic project or to reactivate an existing administrator. Existing-manager handoff and first-owner setup are different workflows.

## Required release checklist

- [ ] Confirm the service account belongs only to \`ram-clinics-f55dd\` and its IAM permissions are minimal.
- [ ] Keep \`RAM_CLINICS_WORKER_BACKEND_ENABLED\` off during testing.
- [ ] Pass the new Worker fail-closed and booking-validation tests and the existing Pages, Firestore emulator, server, and browser tests.
- [ ] Review Auth REST API behavior and account-list pagination against a non-production emulator/test project.
- [ ] Review Firestore REST read/write shapes and preconditions using synthetic data only.
- [ ] Reconcile the role-aware Firestore rules with every direct Firestore operation in the current UI.
- [ ] Test owner initialization on a separate empty test project; never run a bootstrap against production as a rehearsal.
- [ ] Review backup, rollback, token revocation, and logging; logs must not include patient data, tokens, or secrets.
- [ ] Obtain explicit owner approval before adding production secrets, enabling the Worker, publishing Firestore rules, merging, or deploying.

## Cost boundary

This path keeps Firebase on Spark and avoids Firebase Cloud Functions. Cloudflare Pages/Workers and Google API usage still have their own limits and conditions; verify current Cloudflare limits and Firebase Spark quotas before launch. Do not add Firebase billing or change the project plan as part of this work.

References:
- Firebase pricing / Spark and Blaze: https://firebase.google.com/pricing
- Cloudflare Pages variables and encrypted secrets: https://developers.cloudflare.com/pages/functions/bindings/
- Firestore \`listCollectionIds\` used by the empty-database guard: https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases.documents/listCollectionIds
