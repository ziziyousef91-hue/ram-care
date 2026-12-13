# RAM CLINICS — Manager handoff and mobile store release gates

This is a release checklist, not evidence that a release has already happened. The role/session changes remain on a review branch until CI, Firebase test-project checks, and deployment reconciliation pass.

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

This inventory command is read-only: it lists enabled Firebase Authentication accounts with the strict `admin: true` custom claim and reports disabled admin-claim accounts separately. Review the returned UIDs and email-verification state inside Cloud Shell; do not paste full UIDs, emails, or setup links into chat or tickets. If permission is denied, stop and request only the missing read permission through the project owner; do not grant claims or change IAM to make the command pass.

Before invoking the UI's one-time initialization, verify that every intended, currently enabled manager UID is present in the list and that the signed-in current manager UID is included. The confirmation checkbox and dialog show the exact list to be saved. An enabled admin-claim account omitted from the list will lose manager access after initialization. The registry cannot be initialized a second time; do not submit the form until the candidate function deployment, current project, and complete list have been independently checked.

## Manager account handoff

1. Use an email account owned and controlled by the clinic, not an employee's personal address.
2. From the manager panel, create a candidate account. The new account is not an administrator yet.
3. Give the intended recipient the email-verification and password-reset links securely. Never publish these links in tickets, logs, or chat.
4. After the recipient verifies the email, grant manager access using the candidate UID.
5. Sign in as the new manager and verify access to the dashboard, patient linking, and account administration.
6. From the new manager's session, revoke the old manager UID. The server first closes the server-owned `ram_care_admin_access/{uid}` marker, so a stale token is denied by Firestore rules, then removes the Auth custom claim and attempts to revoke refresh tokens.
7. Never revoke the last active manager. Never revoke the current session's own UID. Keep a second manager active while performing the handoff.

The manager UID and setup links are sensitive. Treat the setup links as bearer credentials until used or expired.

## Session-doctor model

- Session-doctor accounts are separate from doctor/reception accounts.
- Session records must have a valid `doctorUid` referencing an active, verified `session_doctor` account.
- A trusted server-side audit writes `sessionDoctorAccessV1`; malformed or unlinked session records keep access closed.
- Client rules do not grant session doctors direct access to `ram_care_sessions`, because those documents contain amounts and compensation fields. Callable functions return only `id`, `patientName`, `type`, `date`, and `status`, and permit a status change only.
- Session-doctor actions are online-only; the offline queue must not replay these writes.

## Required before deploying role rules or functions

- All GitHub Actions jobs pass on the exact candidate commit.
- Firestore Rules Emulator tests prove stale-admin-token revocation, patient data isolation, session assignment isolation, and forbidden finance access.
- Cloud Functions unit tests pass for manager creation/grant/revoke, current-manager revalidation, patient/staff linking, session readiness, and status-only updates.
- In `ram-care-security-test`, use synthetic users/records to test manager, reception, doctor, nursing, session doctor, and patient boundaries, including reads of other users' records.
- Verify the public booking request appears in the authenticated clinic queue and remains unconfirmed until staff confirms it.
- Reconcile the exact Cloudflare Pages production commit, the served HTML, Firebase project IDs, and deployed Firestore rules. The existing Pages root previously showed a source mismatch, so do not promote it based only on CI.
- Keep production patient data untouched until the reviewed source and published rules are reconciled and a rollback path is documented.

## Google Play and Apple App Store

- Build and test a native Android package suitable for Play (including a signed Android App Bundle).
- Build and test an iOS archive suitable for App Store Connect, with signing and distribution configured.
- Confirm app identifiers, clinic-owned publisher/developer accounts, support contact, privacy policy, data-safety/privacy disclosures, screenshots, store descriptions, and the clinic-approved original R icon.
- Verify current store submission requirements at release time; platform policies and target SDK requirements can change.
- Test install, upgrade, login/logout, patient booking, role switching, and offline behavior on real Android and iOS devices.
- Upload builds for store review only after the role/security and live Firebase tests pass.

## Status at time of writing

No manager handoff was executed on a real account. No Firebase Functions or rules were deployed from this branch. No signed Android/iOS store packages or store submissions are included here.
