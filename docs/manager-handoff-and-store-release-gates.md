# RAM CLINICS — Manager handoff and mobile store release gates

This is a release checklist, not evidence that a release has already happened. The role/session changes remain on a review branch until CI, Firebase test-project checks, and deployment reconciliation pass.

## Product sale: separate clinic administration from developer access

The developer's current Firebase Auth account and its existing `admin: true` claim are temporary development access. They are **not** the clinic's permanent owner account, and their UID must not be hard-coded as the clinic manager.

For a clinic sale/handoff, the required sequence is:
1. Keep the existing trusted admin only long enough to perform the controlled handoff.
2. The clinic owner must create their own account through a buyer-controlled sign-up/identity flow and verify their own email. The seller must never create the buyer's account or receive verification/reset links.
3. The current manager nominates the already-existing, enabled, email-verified account using the secure server callable. This nomination does not grant manager access.
4. Grant manager access only after Firebase Authentication reports the candidate's `emailVerified: true`, the nomination matches that verified email, and the account has no staff/patient profile.
5. Have the clinic manager sign in with their own account and verify the manager dashboard and required account-management workflows.
6. From the clinic manager's own session, revoke the temporary developer/seller manager UID. This removes the in-app manager claim and closes the server-owned access marker; do not revoke the old account until the clinic manager has successfully signed in and tested the handoff.

**Current release blockers (not yet complete):** the Pages deployment and public-browser tests use `public/index.html`. Its Firebase configuration currently points to `ram-care-security-test`, which is test-only; the reviewed entrypoint now fails closed if this test project is configured on the approved production hostname or trusted native shell. Do not remove that guard or release the app until a clinic-owned/approved production Firebase project is explicitly confirmed and configured. The clinic app still has no buyer-controlled manager sign-up and email-verification interface, so the owner must not be created by the seller or have setup links generated/returned to the seller. The manager panel now nominates an existing verified account and gates nomination/grant/revoke operations behind server-verified registry membership.

The repository-root `index.html` and root-level `manifest.json`/`privacy.html` are legacy copies and diverge from `public/index.html`; the root copy still points at `ram-care-clinic-7496f` and uses a hard-coded UID as manager authority. Do not switch the Pages build to the repository root or treat both entrypoints as interchangeable; reconcile or retire the legacy copy after the correct production project is agreed.

The one-time registry bootstrap is a migration of the existing enabled admin-claim accounts into the trusted registry; it is not the act of appointing the buyer. The bootstrap callable requires every UID in the submitted manager list to belong to an enabled account that already has the strict `admin: true` claim and `emailVerified === true`. Because the signed-in admin must be included in that list, an unverified current admin also makes bootstrap fail closed. The read-only inventory reports email-verification state but does not send verification messages or modify accounts. If any listed account is unverified, stop and complete that account's normal email-verification flow, then rerun the read-only inventory before considering bootstrap; do not bypass the check by changing claims or submitting an incomplete UID list. Granting a new clinic manager separately requires a verified candidate account matching the nomination.

**In-app manager access is not cloud-project ownership.** Revoking the developer UID from the RAM CLINICS manager registry does not remove that person's Google Cloud/Firebase IAM access, project ownership, billing access, Cloudflare account access, GitHub repository access, domain/DNS control, signing keys, or store-publisher access. If the clinic is buying an independently operated installation, its cloud project, billing, hosting, domain, and store ownership must be transferred or created under clinic-controlled accounts as separate release tasks. If the product is operated as a vendor-hosted service, the vendor remains infrastructure operator by design and must keep clinic data isolated.

The current data model and global manager registry are for a single clinic installation; do not place multiple unrelated clinics in one shared Firebase project until tenant isolation is implemented and tested across every collection, callable function, query, cache, backup, and rules boundary. Use a separate Firebase project per clinic for independent installations. `ram-care-security-test` is a test project only and must not become a buyer's production project.

## One-time manager-registry bootstrap — test project only

The trusted manager registry is not automatically created. The first bootstrap must be performed by a currently trusted administrator after the reviewed callable functions have been explicitly deployed to `ram-care-security-test`. This procedure has **not** been run against the live project.

To inventory existing manager claims without changing them, use a separate checkout so the working repository and its untracked files remain untouched:

```bash
cd ~
git clone --single-branch --branch feature/ram-clinics-manager-registry-2026-12-13 https://github.com/ziziyousef91-hue/ram-care.git ram-clinics-manager-review
cd ~/ram-clinics-manager-review
npm --prefix functions install --no-audit --no-fund
gcloud config set project ram-care-security-test
GCLOUD_PROJECT=ram-care-security-test CONFIRM_PROJECT_ID=ram-care-security-test npm --prefix functions run managers:list
```

This inventory command is read-only: it lists enabled Firebase Authentication accounts with the strict `admin: true` custom claim and reports disabled admin-claim accounts separately. Review the returned UIDs and email-verification state inside Cloud Shell; do not paste full UIDs, emails, or setup links into chat or tickets. The UID list for bootstrap must contain the currently signed-in enabled admin-claim account and every other enabled admin-claim account that should remain active immediately after bootstrap. If permission is denied, stop and request only the missing read permission through the project owner; do not grant claims or change IAM to make the command pass.

Before invoking the UI's one-time initialization, verify the Firebase project, the complete list of currently enabled admin-claim UIDs, and the deployment source. The confirmation checkbox and dialog show the exact list to be saved. An enabled admin-claim account omitted from the list will lose manager access after initialization. The registry cannot be initialized a second time; do not submit the form until the reviewed candidate functions and rules are deployed to the isolated test project and the full UID list has been independently checked. Do not initialize the buyer's production environment by copying the developer's test-project UID.

## Manager account handoff

1. The clinic owner creates their own account through a buyer-controlled sign-up flow and verifies their own email. The current UI does not implement that flow yet, so this checklist cannot be completed through the current UI.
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
- Replace the hard-coded `ADMIN_UID` manager gate in `index.html` with verified registry-backed manager recognition; wire and test the manager nomination, grant, and revoke callables from the UI.
- Implement buyer-controlled sign-up and email verification, then test the complete handoff in the confirmed Firebase project.
- Firestore Rules Emulator tests prove stale-admin-token revocation, patient data isolation, session assignment isolation, and forbidden finance access.
- Cloud Functions unit tests pass for manager creation/grant/revoke, current-manager revalidation, patient/staff linking, session readiness, and status-only updates.
- In `ram-care-security-test`, use synthetic users/records to test manager, reception, doctor, nursing, session doctor, and patient boundaries, including reads of other users' records.
- Verify the public booking request appears in the authenticated clinic queue and remains unconfirmed until staff confirms it.
- Reconcile the exact Cloudflare Pages production commit, the served HTML, Firebase project IDs, and deployed Firestore rules. The existing Pages root previously showed a source mismatch, so do not promote it based only on CI.
- Confirm Cloudflare Pages serves `public/index.html` (not the legacy repository-root copy) and verify the client Firebase project is a clinic-owned/approved production project before enabling sign-in or manager handoff.
- Keep production patient data untouched until the reviewed source and published rules are reconciled and a rollback path is documented.
- Decide whether the buyer receives a separate clinic-owned cloud installation or uses a vendor-hosted service. Confirm IAM, billing, hosting, domain, repository, signing keys, and store-publisher ownership separately from in-app manager access.

## Google Play and Apple App Store

- Build and test a native Android package suitable for Play (including a signed Android App Bundle).
- Build and test an iOS archive suitable for App Store Connect, with signing and distribution configured.
- Confirm app identifiers, clinic-owned publisher/developer accounts, support contact, privacy policy, data-safety/privacy disclosures, screenshots, store descriptions, and the clinic-approved original R icon.
- Verify current store submission requirements at release time; platform policies and target SDK requirements can change.
- Test install, upgrade, login/logout, patient booking, role switching, and offline behavior on real Android and iOS devices.
- Upload builds for store review only after the role/security and live Firebase tests pass.

## Status at time of writing

No manager handoff was executed on a real account. No Firebase Functions or rules were deployed from this branch. No signed Android/iOS store packages or store submissions are included here.
