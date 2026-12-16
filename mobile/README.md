# RAM CLINICS Android preview shell

This directory is added on top of the production branch `ram-care-security-launch-2026-12-09`. It wraps the existing `../public` application; it does not replace the web app or change Firebase, Cloudflare, Firestore rules, service accounts, or billing.

## Current output

- CI builds a debug-signed Android APK for installation and UI smoke tests.
- The APK is not release-signed and must not be submitted to Google Play.
- `com.ramclinics.app` is the approved Android application ID for this launch.
- The Capacitor shell loads the reviewed HTTPS production host, keeping Firebase and API requests on the approved origin. It must not load an unapproved branch preview or HTTP origin.
- Release builds require a clinic-controlled signing key and protected GitHub Actions secrets.

## Release blockers to resolve before production use

1. Complete end-to-end verification for Firebase Auth, Firestore role permissions, bookings, sign-out, and revoked accounts in the Android shell.
2. Add tests proving unverified patients and staff cannot read records, including valid-looking linked profiles.
3. Make the application branch the repository default so GitHub can dispatch its release workflow.
4. Configure the GitHub Actions `android-release` environment with required owner approval and add `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` as environment secrets. Never commit signing keys or service-account credentials.
5. Verify account deletion, privacy disclosures, Play Console ownership, upgrade behavior, and a rollback procedure before any store submission.

The manual release workflow only signs from `ram-care-security-launch-2026-12-09`, waits for the protected environment approval, and uploads an AAB artifact. It does not publish to Google Play.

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
