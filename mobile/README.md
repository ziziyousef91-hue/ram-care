# RAM CLINICS native preview shell

This directory adds a **preview-only Capacitor wrapper** around the existing static web app in `../public`. It does not replace the web/PWA app, deploy Firebase resources, or create a signed store release.

## What CI builds

- Android: a debug APK signed automatically with Android's **debug key** for installation and smoke testing. This is **not release-signed** and is not suitable for Google Play.
- iOS: an unsigned iOS Simulator app for compile/smoke testing.
- The launcher icons and splash artwork are generated from the existing approved gold R mark in `mobile/assets/logo.svg`; the generated Capacitor placeholder icon is not intended for distribution.

The native projects are generated during CI from the pinned Capacitor toolchain; they are not yet committed as complete Android Studio/Xcode projects. These preview artifacts are not suitable for store submission.

## Important release gates

1. `com.ramclinics.app` is a **provisional package identifier**. The clinic owner must confirm the final Android application ID and iOS bundle identifier before creating store listings or signing a release. Do not treat this provisional ID as a final store identity.
2. The production Firebase hostname guard permits `localhost` only when Capacitor reports a native platform **and** `window.RAM_CLINICS_NATIVE_RELEASE === true`. The public app does not set that marker by default, and the preview workflow never injects it, so preview builds must fail closed before production Firebase initialization. A future signed release process must inject the marker only after the clinic owner approves the exact app identity and the production security/backend checks. This marker is defense-in-depth, not a substitute for server authorization.
3. The native shell packages the existing `public/` files; it does not make the backend operational. Firestore currently remains deny-all, the Worker backend and public booking remain disabled, and manager handoff is not complete.
4. The account-deletion page is still a request channel, not an automated deletion workflow. Implement and verify actual eligible-data deletion before any store submission.
5. Store releases require real-device testing, native signing, clinic-controlled Play Console and Apple Developer accounts, privacy/data-safety disclosures, and a reviewed rollback process. Do not commit keystores, certificates, provisioning profiles, private keys, service-account JSON, or any other credentials.
6. CI artifacts are preview builds only: the Android APK has the debug signature and the iOS Simulator app is unsigned. Neither is a store deliverable. No workflow here uploads to Google Play, App Store Connect, Firebase, or Cloudflare Pages.

Capacitor packages are pinned to 9.2.0 and the icon generator to 5.0.1 for repeatable direct dependency selection. The native build uses Node.js 24+, as required by the pinned Capacitor CLI. Re-check upstream platform requirements when preparing a real store release.
