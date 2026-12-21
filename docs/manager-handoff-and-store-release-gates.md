# RAM CLINICS — Manager handoff and mobile store release gates

## Current production status — 2026-12-21 (supersedes earlier pre-Worker statements below)

The production branch `ram-care-security-launch-2026-12-09` is currently at commit `0d8394389132b5d193bfd1da4d3bbae51233e1f6`. The live Pages Worker handles `/api/ram-clinics/*` through `public/ram-clinics-api.js`; this is the active production backend path, not the older Firebase Functions deployment described in earlier checklist passages. The Worker uses a service-account binding held only in Cloudflare environment configuration and calls the approved Firebase project `ram-clinics-f55dd`.

A cache-busted, read-only production health request on 2026-12-21 returned HTTP 200 with `mode=worker-backend`, `readinessScope=live`, `liveFirestoreVerified=true`, `ready=true`, `ownerBootstrapConfigured=true`, and `bookingReady=false`. This proves that the Worker backend is enabled, its service-account configuration matches the approved project, and a read-only live Firestore metadata probe succeeds. **It does not prove that Firestore is empty, that the owner's Auth account is verified, that the owner registry is initialized, that staff/session readiness markers are approved, or that a store release is complete.**

**Important Firestore rules distinction:** the live health probe uses the Worker’s server-side service-account credentials against the Firestore API. Server credentials bypass client Firestore Security Rules. Therefore `liveFirestoreVerified=true` is only a server-credential connectivity/metadata check; it does **not** prove that the production project has the reviewed `firestore.rules` deployed. The current GitHub Actions run proves those rules pass against local emulators, not that the production rules release has occurred. Treat production rules deployment and post-deployment role tests as an outstanding gate until the clinic-authorized operator verifies the actual deployed rules. Do not loosen or replace live rules just to make a client test pass.

The first-owner endpoint is deployed in the Worker. It requires the exact approved project ID, the verified owner email `ramclinics8080@gmail.com`, explicit confirmation, the configured one-time bootstrap secret, no existing manager registry or admin claims, no conflicting profile/marker/candidate records, and a completely empty Firestore database. It fails closed when any check is uncertain and attempts to close access if the Auth claim update fails. The bootstrap secret is a separate Cloudflare secret; it is **not** contained in the Google Service Account JSON. Never put either secret or a private key in chat, source code, tickets, or a repository. Deliver the one-time secret to the verified clinic owner only through a secure out-of-band channel.

**Handoff is not yet complete:** do not infer an owner account exists or is email-verified from the health check. The clinic owner must create and control their own account, verify their email, then personally submit the one-time first-owner form. Do not initialize the manager registry or grant any role from the seller's account. Do not revoke temporary infrastructure or repository access as part of in-app manager setup; cloud-project, Cloudflare, GitHub, domain, signing-key, and store ownership are separate transfers.

**Staff and booking gates:** public booking remains disabled while `bookingReady=false`. Keep the booking gate closed until the clinic explicitly authorizes it and a separately reviewed booking launch is completed. Staff collections and session-doctor access have distinct server-side readiness audits; those audits write access markers and must be run only by the clinic's authorized first manager after the relevant data and role setup has been reviewed. A clean infrastructure health check is not permission to open those gates.

**Mobile-store status:** this backend/CI verification is not evidence of Google Play or Apple App Store publication, signing-key ownership, or a production mobile build. Track those as separate release tasks and ensure the clinic controls the store publisher accounts and signing assets before handoff.

### Android and iOS build evidence — 2026-12-21

The pull-request workflow run `50805236938` completed successfully on commit `02c82872be4bbf24c1bf7fff91ae62e1d8f4c927` and uploaded a debug-signed preview APK. The artifact contains only `app-debug.apk` (7,393,538 bytes); its SHA-256 is `e9c12ae2262a307444c9f971ae70bdf9457e142ff3821e604de03ed2961018e8`. This is a device/UI smoke-test build, **not a release-signed artifact and not a Play Store submission**. It is a Capacitor shell configured with the official HTTPS Pages URL, so the app loads the live website rather than bundling an independently hosted offline web application. The CI success is a build result, not evidence of a manual real-device workflow test or of clinic-owner handoff.

The production branch contains a manual Android release workflow. It checks the protected `android-release` environment, requires the four Android signing secrets, and builds/uploads a signed AAB (and installable release APK in the current branch workflow). It does not publish to Google Play. Secret presence/values and environment-approval configuration are not verified by the public build logs; the clinic must own and control the signing key and Play Console publisher account. Do not add the signing credentials to repository files or chat.

No iOS build/release workflow or iOS native project was present in the inspected production-branch workflow/mobile file inventory on 2026-12-21. App Store readiness must therefore remain open pending a separate iOS project, signing, device testing, privacy review, and store-submission path.



The remaining checklist sections below preserve the earlier pre-Worker release-gate baseline. Their statements that the production backend is unavailable or that the live Pages routes are not configured are superseded by the dated production-status addendum above. The still-open gates are owner handoff, explicit staff/session readiness approval, public-booking authorization, and separate mobile-store release and ownership checks.

## Product sale: separate clinic administration from developer access

The developer's current Firebase Auth account and its existing `admin: true` claim are temporary development access. They are **not** the clinic's permanent owner account, and their UID must not be hard-coded as the clinic manager.

**Prerequisite before live owner signup:** the clinic-owned project `ram-clinics-f55dd` and its Email/Password provider have been confirmed. The review-branch `public/manager-signup.html` now permits Auth-only owner identity creation and email verification against that exact project on the approved production hostname; it does not grant a role or access to clinic records. The reviewed static Pages routes are now deployed and verified on the canonical hostname, but do not use owner signup for handoff yet: the backend is not deployed and Firestore rules remain deny-all. Before publishing the reviewed source, deploy and test the backend and least-privilege Firestore rules, confirm the dashboard/patient/staff/owner client allowlists match `ram-clinics-f55dd`, and set the public-booking allowlist only after the booking handler is deployed and verified. The Functions source hard-codes the approved target and fails closed if the runtime project differs or a conflicting `RAM_CLINICS_APPROVED_PROJECT_ID` override is supplied. Then run the release gate and verify the served pages.

**Preferred path for a brand-new clinic-owned Firebase project with no existing admin claims:** the buyer controls the initial owner account, and a trusted operator uses the guarded first-owner bootstrap utility from this review branch. This avoids copying the seller's test UID or granting the seller a lasting role.

1. Create a new owner account through the buyer-controlled `public/manager-signup.html` flow and verify the email. The owner must control the mailbox; never create the account on their behalf or receive verification/reset links.
2. From `functions/`, run `npm ci` and set `RAM_CLINICS_APPROVED_PROJECT_ID` to the independently confirmed clinic-owned Firebase project ID. Use application-default credentials authorized for that same project. If a configured `GCLOUD_PROJECT`, `GCP_PROJECT`, or `GOOGLE_CLOUD_PROJECT` points elsewhere, stop and correct the environment rather than bypassing the guard.
3. Run the dry-run first: `npm run managers:bootstrap -- --project "<clinic-project-id>" --owner-email "<verified-owner-email>"`. Dry-run does not change Auth or Firestore.
4. Review the output and verify the project ID and owner identity independently. Only on a confirmed, empty clinic-owned project, run `npm run managers:bootstrap -- --project "<clinic-project-id>" --owner-email "<verified-owner-email>" --apply --confirm-project "<clinic-project-id>" --confirm-owner-email "<verified-owner-email>"`. This writes the initial trusted manager registry and active server marker for that verified owner and assigns their `admin: true` claim. The script preserves other custom claims, refuses the test-only project, and refuses pre-existing admin claims or manager registry/profile/marker/candidate records. Its empty-project preflight enumerates document references with Firestore `CollectionReference.listDocuments()` rather than only querying existing documents, so it detects missing parent-document references that still have nested subcollections; it fails closed if that enumeration is unsupported or errors. It rejects any document reference and fails closed on uncertain post-write state.
5. Have the owner sign in again or refresh the Auth token, verify manager access and essential workflows, and keep the project owner’s own privileged cloud access under the clinic’s control.

This utility is available only on the review branch and has not been run against the new Firebase project. The project `ram-clinics-f55dd` has been created and its Email/Password provider and Pages authorized domain were confirmed in the console, but production readiness is still incomplete: Firestore remains deny-all and Cloud Functions have not been deployed. The static Pages routes are now deployed from the reviewed source, but backend/security release gates remain open. The isolated emulator workflow has passed CI; do not run the bootstrap against the real project until the reviewed rules/functions are deployed, live source is reconciled, and the buyer-controlled owner account is verified.

**Alternate path only when a project already has an existing trusted manager:** use the controlled migration/handoff flow below. Do not use first-owner bootstrap if any Auth account has an `admin: true` claim; the utility intentionally refuses that state rather than silently omitting or demoting an existing manager.

1. Keep the existing trusted admin only long enough to perform the controlled handoff.
2. The clinic owner must create their own account through a buyer-controlled sign-up/identity flow and verify their own email.
3. The current manager nominates the already-existing, enabled, email-verified account using the secure server callable. Nomination does not grant manager access.
4. Grant access only after Firebase Authentication reports `emailVerified: true`, the nomination matches that verified email, and the account has no staff/patient profile.
5. Have the clinic manager sign in with their own account and verify the manager dashboard and required account-management workflows.
6. From the clinic manager's own session, revoke the temporary developer/seller manager UID. This removes the in-app manager claim and closes the server-owned access marker; do not revoke the old account until the clinic manager has successfully signed in and tested the handoff.

**Current release blockers (not yet complete):** on the review branch, all auth pages use the Firebase config for `ram-clinics-f55dd`, and `public/booking.html` points to that project's Cloud Functions endpoint. The dashboard, patient portal, staff-request page, and owner-signup page explicitly allowlist `ram-clinics-f55dd` on this review branch. Owner signup allows Auth-only identity creation/email verification; it grants no manager role or data access. The public-booking allowlist intentionally remains blank. The Functions source hard-codes `ram-clinics-f55dd` as its approved target; a conflicting `RAM_CLINICS_APPROVED_PROJECT_ID` override fails closed, and the runtime project must match that target. Firestore rules in the new Firebase project remain deny-all, and the Functions have not been deployed. The reviewed static Pages routes now serve distinct owner-signup and booking pages on the canonical hostname. The Firebase backend remains unavailable and the booking form stays disabled. Do not publish/use the new signup page as a buyer handoff until the reviewed Functions and Firestore rules are deployed to `ram-clinics-f55dd`, the reviewed client allowlists are verified against that exact ID, the booking allowlist is enabled only after its backend passes review, and the Functions runtime project is confirmed to match the approved ID, the production Pages source is reconciled and release-verified, and owner/account handoff tests pass.

The new `public/manager-signup.html` page lets the owner create their own Auth identity and receive their own email-verification message. It deliberately assigns no role and never displays verification/reset links to the seller. The manager panel in `public/index.html` nominates an existing verified account and gates nomination/grant/revoke operations behind server-verified registry membership. This is implemented in source but has not been exercised against a clinic-owned production Firebase project.

The repository-root `index.html` is a minimal redirect to `public/index.html`; it no longer initializes Firebase or embeds manager identity logic. The root-scoped `sw.js` retires the legacy worker, removes only the obsolete v1–v6 root caches, and unregisters itself without deleting the current public PWA cache. Root manifest/privacy metadata use the RAM CLINICS identity. **Preferred deployment:** configure Cloudflare Pages to publish `public/` so the standalone routes and their relative assets are served directly. As a fallback for a deployment that publishes the repository root, the new root `_redirects` file rewrites `/manager-signup.html`, `/patient.html`, `/staff-request.html`, and `/booking.html` to their reviewed `public/` files rather than letting the Pages SPA fallback serve `public/index.html` for each unknown path, and routes `/privacy.html` to the complete public privacy policy. That root-level file is outside the deployed output when `public/` is the output directory, so direct route handling remains unchanged in the preferred configuration. This is a routing compatibility measure only; it does not approve Firebase or make the current live deployment safe.

**Historical finding (checked 2026-12-14, before the routing fix):** fresh raw-HTML requests to the root and four standalone routes returned the same old dashboard HTML. This was corrected in deployment `3325d8b0-430c-46f7-b3f4-6f26e32466a7` from commit `ef2652e1494cd1891de363cd64173a0bfa541d31`: the repository-root `_redirects` file was removed because Cloudflare publishes `public/` directly, and the route regression test now checks standalone documents inside `public/`. Cache-busted live requests confirmed the homepage and all five standalone routes now return their expected distinct content; Cloudflare normalizes `.html` links to clean URLs. This resolves the static routing/source mismatch only. Do not enter real clinic/patient data or treat this as a buyer-ready handoff: Firebase Functions remain undeployed, Firestore rules remain deny-all, booking is disabled, and manager handoff has not been tested against a live clinic project.

The in-app `initializeManagerRegistry` callable (for a clinic-approved project only) is a migration of existing enabled admin-claim accounts into the trusted registry; it is not the first-owner provisioning utility and it is not the act of appointing the buyer. The callable requires every UID in the submitted manager list to belong to an enabled account that already has the strict `admin: true` claim and `emailVerified === true`. Because the signed-in admin must be included in that list, an unverified current admin also makes this migration fail closed. The read-only inventory reports email-verification state but does not send verification messages or modify accounts. If any listed account is unverified, stop and complete that account's normal email-verification flow, then rerun the read-only inventory before considering bootstrap; do not bypass the check by changing claims or submitting an incomplete UID list. Granting a new clinic manager separately requires a verified candidate account matching the nomination.

**In-app manager access is not cloud-project ownership.** Revoking the developer UID from the RAM CLINICS manager registry does not remove that person's Google Cloud/Firebase IAM access, project ownership, billing access, Cloudflare account access, GitHub repository access, domain/DNS control, signing keys, or store-publisher access. If the clinic is buying an independently operated installation, its cloud project, billing, hosting, domain, and store ownership must be transferred or created under clinic-controlled accounts as separate release tasks. If the product is operated as a vendor-hosted service, the vendor remains infrastructure operator by design and must keep clinic data isolated.

The current data model and global manager registry are for a single clinic installation; do not place multiple unrelated clinics in one shared Firebase project until tenant isolation is implemented and tested across every collection, callable function, query, cache, backup, and rules boundary. Use a separate Firebase project per clinic for independent installations. `ram-care-security-test` is a test project only and must not become a buyer's production project.

## Read-only manager inventory — test project only

Do not initialize the trusted manager registry or run the first-owner bootstrap utility in `ram-care-security-test`. The reviewed manager mutation handlers and project guard intentionally reject this test-only project. The commands below are for read-only inventory only; no bootstrap was or will be run against the test project as part of this review, and the confirmed target project `ram-clinics-f55dd` is not yet production-ready (its deployed rules and backend are not configured).

To inventory existing manager claims without changing them, use a separate checkout so the working repository and its untracked files remain untouched:

```bash
cd ~
git clone --single-branch --branch feature/ram-clinics-manager-registry-2026-12-13 https://github.com/ziziyousef91-hue/ram-care.git ram-clinics-manager-review
cd ~/ram-clinics-manager-review
npm --prefix functions install --no-audit --no-fund
gcloud config set project ram-care-security-test
GCLOUD_PROJECT=ram-care-security-test CONFIRM_PROJECT_ID=ram-care-security-test npm --prefix functions run managers:list
```

This inventory command is read-only: it lists enabled Firebase Authentication accounts with the strict `admin: true` custom claim and reports disabled admin-claim accounts separately. Review the returned UIDs and email-verification state inside Cloud Shell; do not paste full UIDs, emails, or setup links into chat or tickets. This inventory does not authorize initializing a registry in the test project. If permission is denied, stop and request only the missing read permission through the project owner; do not grant claims or change IAM to make the command pass.

Do not invoke the UI's one-time initialization in the test project. The intended clinic project `ram-clinics-f55dd` is confirmed, but bootstrap must wait until the reviewed backend and rules are deployed and verified, the client configuration and deployed Functions point to that same project, any configured `RAM_CLINICS_APPROVED_PROJECT_ID` matches the hard-coded approved target, and the complete enabled/verified manager UID list has been reviewed by the clinic owner. The registry is one-time only; omitted accounts lose manager access after initialization. Do not initialize a buyer's environment by copying the developer's test-project UID.

## Manager account handoff

1. The clinic owner creates their own account through `public/manager-signup.html` and verifies their own email. The page currently fails closed because the client config is test-only; do not complete this step until the approved clinic-owned project is configured and tested.
2. After the intended owner has a verified account, the trusted manager nominates the existing account by email. The nomination callable does not create accounts or send/return verification or password-reset links.
3. Confirm the nomination is pending and that the account has no existing staff/patient profile.
4. Grant manager access only after the account's verified email matches the nomination. The grant is a separate trusted action; nomination alone does not grant access.
5. Have the clinic owner sign in and verify manager access before revoking the temporary developer/seller manager account.
6. Complete the separate transfer of cloud project, billing, hosting, domain, repository, signing keys, and store-publisher ownership as applicable.
7. Never revoke the last active manager or the current session's own UID. Keep the clinic manager active while removing the previous manager.

The manager UID is sensitive operational information. Never generate or pass verification/password-reset links through the seller's session or place credentials in tickets, logs, or chat.

## Session-doctor model

- Session-doctor accounts are separate from doctor/reception accounts.
- Session records must have a valid `doctorUid` referencing an active, verified `session_doctor` account.
- A trusted server-side audit writes `sessionDoctorAccessV1`; malformed or unlinked session records keep access closed.
- Client rules do not grant session doctors direct access to `ram_care_sessions`, because those documents contain amounts and compensation fields. Callable functions return only `id`, `patientName`, `type`, `date`, and `status`, and permit a status change only.
- Session-doctor actions are online-only; the offline queue must not replay these writes.

## Required before deploying role rules or functions

- All GitHub Actions jobs pass on the exact candidate commit.
- Do not deploy the legacy repository-root `index.html`; verify Pages serves `public/index.html`, where manager callables are wired and registry membership is checked. While the confirmed target project lacks deployed Functions and approved rules, exercise bootstrap/nomination/grant/revocation logic only in local emulators with synthetic accounts. Never initialize the trusted manager registry in `ram-care-security-test`; test the full handoff against `ram-clinics-f55dd` only after the backend, rules, client configuration, and deployment have been independently verified.
- Confirm the clinic-owned production Firebase project and authorized domains. The public page must use the same-origin `/api/ram-clinics/public-booking` Worker route, while the Worker must verify the approved Firebase project server-side. Then test `public/manager-signup.html` self-sign-up/email verification, public booking, and the complete manager handoff before enabling these pages in production.
- Firestore Rules Emulator tests prove stale-admin-token revocation, patient data isolation, session assignment isolation, and forbidden finance access.
- Cloud Functions unit tests pass for manager creation/grant/revoke, current-manager revalidation, patient/staff linking, session readiness, and status-only updates.
- Use the local Firebase emulators with synthetic users/records to test manager, reception, doctor, nursing, session doctor, and patient boundaries, including reads of other users' records. Remote `ram-care-security-test` may be used for read-only inventory and Firestore-rules-only rehearsal if needed, but do not invoke its manager mutation callables or initialize its trusted manager registry.
- Verify the public booking request appears in the authenticated clinic queue and remains unconfirmed until staff confirms it.
- Reconcile the exact Cloudflare Pages production commit, the served HTML, Firebase project IDs, and deployed Firestore rules. The existing Pages root previously showed a source mismatch, so do not promote it based only on CI.
- Confirm Cloudflare Pages serves `public/index.html` (not the legacy repository-root copy) and verify the client Firebase project is a clinic-owned/approved production project before enabling sign-in or manager handoff.
- Keep production patient data untouched until the reviewed source and published rules are reconciled and a rollback path is documented.
- Decide whether the buyer receives a separate clinic-owned cloud installation or uses a vendor-hosted service. Confirm IAM, billing, hosting, domain, repository, signing keys, and store-publisher ownership separately from in-app manager access.

## Post-deployment Pages source verification

After the clinic-owned Firebase project has been independently confirmed and its ID has been configured consistently in all four client entrypoints, the public-booking endpoint/allowlist, and the Functions environment, run the live Pages release gate:

`npm run release:verify-pages -- --base-url "https://ram-clinics-ui.pages.dev/" --expected-project-id "<clinic-owned-project-id>"`

The checker performs read-only, no-cache GET requests against the live root, manager signup, patient, staff-request, public-booking, and account-deletion pages. It also verifies that account deletion is visibly linked from the dashboard and account portals. It fails on a stale same-HTML fallback, a non-200 route, unexpected redirects/content types, missing page-specific markers, empty/mismatched client allowlists, a test-only Firebase client configuration, or a booking endpoint/allowlist mismatch. Run it only with the independently confirmed clinic-owned project ID; it deliberately refuses `ram-care-security-test`.

This check verifies served HTML/configuration only. It does **not** establish that Cloud Functions are deployed to the approved runtime project, that any configured `RAM_CLINICS_APPROVED_PROJECT_ID` override matches the hard-coded approved target, that Firestore rules are published, or that owner signup and manager handoff succeeded. Verify those separately before buyer handoff. The static route and page-marker portion of this gate has been checked live after the routing fix. Run the full release verifier only after the backend, project allowlists, and manager handoff are ready; do not use real clinic records before that.

## Google Play and Apple App Store

- Build and test a native Android package suitable for Play (including a signed Android App Bundle).
- Build and test an iOS archive suitable for App Store Connect, with signing and distribution configured.
- Confirm app identifiers, clinic-owned publisher/developer accounts, support contact, privacy policy, data-safety/privacy disclosures, screenshots, store descriptions, and the clinic-approved original R icon.
- Verify current store submission requirements at release time; platform policies and target SDK requirements can change.
- Test install, upgrade, login/logout, patient booking, role switching, and offline behavior on real Android and iOS devices.
- Upload builds for store review only after the role/security and live Firebase tests pass.

## Status at time of writing

No manager handoff was executed on a real account. No Firebase Functions or rules were deployed from this branch. No signed Android/iOS store packages or store submissions are included here.


## Status update — new Firebase project configuration (2026-12-14)

- The clinic's newly created Firebase project is `ram-clinics-f55dd` (web app ID `1:571061190162:web:4852879f37c6601861a2cb`). The domain `ram-clinics-ui.pages.dev` has been confirmed under Authentication → Authorized domains.
- The client Firebase configuration in `public/index.html`, `public/manager-signup.html`, `public/patient.html`, and `public/staff-request.html` now points to this new project on the review branch. The public-booking endpoint URL also names this project.
- **Fail-closed controls remain in place:** on this review branch, the dashboard, patient portal, staff-request, and owner-signup pages explicitly allowlist `ram-clinics-f55dd`. The public-booking allowlist remains blank, disabling submissions. The Functions source hard-codes the same approved target; any conflicting `RAM_CLINICS_APPROVED_PROJECT_ID` override fails closed, and the deployed runtime project must match. No Cloud Functions are deployed, and Firestore remains deny-all. Owner signup only creates an Auth identity and sends email verification; it grants no manager authority or data access. These branch settings are not live until a reviewed deployment is published.
- Firestore rules in the new project are still deny-all. No rules were opened, no manager bootstrap was run, no real clinic records were added, and no deployment was performed by this update.
- The static UI is now deployed on Cloudflare Pages from reviewed commit `ef2652e1494cd1891de363cd64173a0bfa541d31`; cache-busted route checks confirm distinct pages. This is not full production approval: no Cloud Functions are deployed, Firestore remains deny-all, booking is disabled, and manager handoff has not been exercised against the live clinic project.

## Store readiness audit — 2026-12-15

### Current repository status

- The published application source is a web/PWA application under `public/`. This repository currently has no `android/` or `ios/` native project, no signed Android App Bundle (`.aab`), and no signed iOS archive/`.ipa`. It is therefore **not ready for a Google Play or Apple App Store submission**.
- The public bilingual `public/account-deletion.html` page is linked from the app, patient portal, staff registration, owner signup, and privacy policy. It explains the email request channel and data-retention limits without asking users to send passwords or medical details.
- **The account-deletion page is a request channel, not an automated deletion processor.** Before store submission, implement and test a real deletion workflow that removes the Firebase Auth identity and eligible associated data, retains only records that must lawfully be retained, and clearly informs the user about retained records. The user must be able to initiate the workflow from inside the app and through the external web URL.
- Production Firestore rules remain deny-all, the Worker backend is disabled, public booking remains closed, and no clinic-owner bootstrap has been performed. Do not submit a store build that implies these live workflows are operational.

### Current policy checks before submission

- **Google Play account deletion:** apps that allow in-app account creation must provide a discoverable in-app deletion path and an external web resource for requesting deletion, complete the Data safety deletion questions, and delete associated account data when processing a valid request, subject only to clearly disclosed legitimate retention. See [Google Play account deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en).
- **Apple account deletion:** apps that support account creation must let users initiate account deletion within the app; if deletion cannot be performed directly in-app, Apple says to provide a direct, easy-to-find link to the webpage where users can do so. See [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) and [Managing accounts HIG](https://developer.apple.com/design/human-interface-guidelines/managing-accounts).
- **Google Play target API:** for new apps and app updates submitted from August 31, 2026, the documented requirement is Android 16 / API level 36 or higher (exceptions apply to some device categories). Verify the requirement again when the actual bundle is prepared. See [Target API level requirements](https://support.google.com/googleplay/android-developer/answer/11926878?hl=en-US).
- Use clinic-owned Play Console and Apple Developer accounts. The clinic should own the publisher identity, production Firebase/cloud/hosting projects, signing keys, and recovery methods. Do not publish under the seller's personal publisher account if the buyer is expected to take over.
- Prepare store screenshots, descriptions, support/privacy URLs, data-safety/privacy disclosures, reviewer instructions, a safe demo account or demo mode, and the approved original R icon. Do not use real patient information in screenshots or store-review examples.

### Release gate

A future store release must remain blocked until (1) native Android and iOS packages are built, signed, and tested on supported real devices; (2) account deletion is fully implemented and verified; (3) Firebase project configuration, backend service-account IAM, Worker secrets, Firestore rules and role-boundary tests are reviewed; (4) buyer-owned manager initialization and seller revocation are successfully tested without exposing patient data; and (5) all CI workflows pass on the exact release candidate. CI and a public web page alone are not proof that store release is ready.
