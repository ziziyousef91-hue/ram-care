# RAM CLINICS Android preview shell

This directory is added on top of the production branch `ram-care-security-launch-2026-12-09`. It wraps the existing `../public` application; it does not replace the web app or change Firebase, Cloudflare, Firestore rules, service accounts, or billing.

## Current output

- CI builds a debug-signed Android APK for installation and UI smoke tests.
- The APK is not release-signed and must not be submitted to Google Play.
- `com.ramclinics.app` is provisional. The clinic owner must approve the final application ID before store setup and signing.
- The preview workflow deliberately does not set `window.RAM_CLINICS_NATIVE_RELEASE`. The production page's Firebase host guard therefore remains fail-closed in the preview WebView.

## Release blockers to resolve before production use

1. Design and test a secure native-to-Worker API origin strategy. The production Worker currently approves the Cloudflare Pages origin; do not broaden CORS or bypass origin checks to make a WebView work.
2. Complete end-to-end verification for Firebase Auth, Firestore role permissions, bookings, sign-out, and revoked accounts in the native shell.
3. Add tests proving unverified patients and staff cannot read records, including valid-looking linked profiles.
4. Obtain the clinic owner's approval for the final Android application ID and use a clinic-controlled signing key. Never commit signing keys or service-account credentials.
5. Verify account deletion, privacy disclosures, Play Console ownership, upgrade behavior, and a rollback procedure before any store submission.

## Run locally

Use Node.js 24 and Java 21. From this directory:

```sh
npm install --no-audit --no-fund
npx cap add android
npx cap sync android
npx @capawesome/capacitor-assets generate --android --iconBackgroundColor '#003c3b' --splashBackgroundColor '#003c3b'
cd android
./gradlew assembleDebug --no-daemon
```

The workflow only uploads a short-lived debug APK artifact. It does not publish to Google Play, Firebase, or Cloudflare Pages.
