# RAM CLINICS — Store Release Checklist

> Status: preparation only. The current Cloudflare Pages site is not a Google Play or Apple App Store release. No AAB/IPA submission is recorded by this checklist.

## 1. Product and security gate

- [ ] Review and approve the role model: manager, reception, doctor, session/treatment staff (with explicitly agreed permissions), and patient.
- [ ] Create unique accounts; never hand staff the manager's login.
- [ ] Test patient signup, email verification, manager linking, deactivation, cross-patient isolation, and account deletion against Firebase emulators.
- [ ] Verify public booking, staff review/confirmation, duplicate time conflicts, rate limiting, and failure states on a deployed test project.
- [ ] Verify offline-cache isolation when switching users, sign-out, and account revocation.
- [ ] Confirm all app buttons work on real Android and iOS devices; fix any nonfunctional or placeholder screens.
- [ ] Confirm the application uses the intended production Firebase project only after a separate project-identity review. The current development branch references `ram-care-security-test`.
- [ ] Keep production patient data out of test fixtures and GitHub commits.
- [ ] Approve a rollback path and test the backup/restore procedure before production deployment.

## 2. App package and identity

- [ ] Choose the mobile distribution implementation and validate it with a technical spike. A PWA installation link is not an uploaded store package. A thin website wrapper by itself may not satisfy Apple's minimum-functionality guideline.
- [ ] Use the exact product name **RAM CLINICS** and the clinic-approved original R icon. The current repository icon must not be treated as the approved final icon without owner review.
- [ ] Define a permanent Android application ID and Apple bundle ID.
- [ ] Create signed Android App Bundle (.aab) and iOS archive/IPA builds with matching version numbers.
- [ ] Set Android target API to the current Play requirement. Google's current guidance says new apps and updates submitted from August 31, 2026 must target Android 16 / API 36 or higher: https://developer.android.com/google/play/requirements/target-sdk
- [ ] Test install, update, logout, password reset, account deletion, notifications (if implemented), accessibility, and poor-network behavior on real devices.
- [ ] Ensure review/demo accounts use synthetic records only and have enough role-specific data for reviewers to test.

## 3. Google Play

- [ ] Decide whether the clinic or a responsible individual owns the Play Console account. Prefer clinic-controlled ownership and recovery access.
- [ ] Register a Play Console developer account and complete identity/contact verification. Google currently lists a one-time US$25 registration fee: https://support.google.com/googleplay/android-developer/answer/6112435
- [ ] If the selected account is a new personal developer account created after November 13, 2023, plan for a closed test with at least 12 testers opted in continuously for at least 14 days before applying for production access. Organization accounts are not subject to that personal-account-specific test gate. Official details: https://support.google.com/googleplay/android-developer/answer/14151465
- [ ] Complete the Health apps declaration in Play Console: https://support.google.com/googleplay/android-developer/answer/14738291
- [ ] Complete Data safety, target audience/content rating, app access/reviewer instructions, ads declaration (if applicable), and all relevant policy forms.
- [ ] Publish a comprehensive public privacy policy URL and show a privacy link/text in the app. It must be available, non-geofenced, and not a PDF. Policy guidance: https://support.google.com/googleplay/android-developer/answer/10144311
- [ ] Submit account-deletion and data-retention behavior for policy review. Google requires an accessible account-deletion route for apps that create accounts; the clinic must legally approve how medical records are handled when login accounts are deleted.
- [ ] Prepare icon, screenshots for required device sizes, feature graphic, short and full descriptions, category, support contact, and review instructions.
- [ ] Upload AAB to internal testing, verify, then closed testing/production according to the account's applicable gate.

## 4. Apple App Store

- [ ] Prefer an organization-owned Apple Developer account if the clinic is a legally recognized entity and can meet Apple's requirements. Apple's enrollment requirements include a legal entity, D-U-N-S number (where required), authority to bind the organization, a domain-associated work email, and a public functioning website: https://developer.apple.com/help/account/membership/program-enrollment/
- [ ] Budget for Apple Developer Program membership (currently US$99 per year, with local pricing where available): https://developer.apple.com/programs/
- [ ] Decide the bundle ID, signing team, certificates/profiles, App Store Connect ownership, and recovery contacts.
- [ ] Do not submit merely a repackaged website. Apple guideline 4.2 requires utility/UI that goes beyond a repackaged site: https://developer.apple.com/app-store/review/guidelines/
- [ ] Provide App Review with a working demo account or demo mode and full access to every role-specific feature needed for review. Keep the review backend available while the review is underway.
- [ ] Complete App Privacy nutrition labels, medical/health disclosures, age rating, privacy policy, support URL, screenshots, description, and review notes.
- [ ] Confirm account deletion can be initiated in the app. If clinic records must be retained for legal or professional reasons, get the retention wording and process approved by the clinic before submission. Apple's account-management guidance: https://developer.apple.com/design/human-interface-guidelines/managing-accounts
- [ ] Build/sign/archive with Xcode on a supported macOS environment, upload through the supported Apple workflow, and test with TestFlight before App Review.

## 5. Privacy policy and owner sign-off

- [ ] Confirm the clinic's official contact details and the person responsible for privacy requests.
- [ ] Confirm which data are collected: contact details, booking requests, medical/treatment information, appointment details, and fees/payments, where enabled.
- [ ] Confirm which data are shared with authorized clinic roles and with infrastructure providers such as Firebase/Google.
- [ ] Have the clinic approve data-retention, correction, export, and deletion procedures before public release; this checklist is not legal advice.
- [ ] Ensure the published privacy policy accurately matches the app's real behavior, including account linking, pending/active access, support, and account deletion.

## 6. Release evidence

- [ ] Store listing metadata and screenshots reviewed by the clinic.
- [ ] Security/rules tests and role-specific browser tests pass on the reviewed commit.
- [ ] Android and iOS real-device test evidence recorded.
- [ ] Both stores' review credentials and synthetic demo records prepared.
- [ ] Version, commit, Android application ID, Apple bundle ID, privacy URL, and release date recorded.
- [ ] Manager confirms store-account ownership and explicitly approves submission.
- [ ] Only after approval: submit each store package for review and track the store's actual review result.

## Current known blockers

1. Patient role and patient-to-record mapping are being added on a review branch; the implementation is not yet merged or deployed.
2. No live function deployment or live public-booking verification is confirmed.
3. No signed AAB, iOS archive/IPA, Play Console listing, or App Store Connect submission is confirmed.
4. The clinic's official support/privacy contact details and legal-account ownership are not in the repository.
5. The final approved R icon and store screenshots still require owner approval.
