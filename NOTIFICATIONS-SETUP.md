# RAM CLINICS notifications — owner setup checklist

This document is for the clinic owner/operator. It does not enable production. Keep PR #66 in draft until every gate below is reviewed.

## 1. Confirm the Android package ID first

The owner approved `com.ramclinics.app` as the final Android package ID on 17 December 2026. Keep this exact ID when registering the Android app in Firebase and creating the Play Console listing; changing it later requires re-registering the Android app and rebuilding.

For the signed store workflow, the owner must also create a GitHub Actions **Variable** (not a secret) named `ANDROID_PACKAGE_ID_OWNER_APPROVED` with value exactly `com.ramclinics.app` to record that explicit owner approval. Until that variable is set to the configured package ID, the release checker stops before signing/building the store bundle. This variable is not needed for debug-preview builds.

## 2. Register Android with the clinic-owned Firebase project

1. Open Firebase Console and select project `ram-clinics-f55dd` (project number `571061190162`).
2. Open **Project settings → General → Your apps**. Add an Android app with the approved package ID.
3. Download the generated `google-services.json`.
4. Check that `project_info.project_id` is `ram-clinics-f55dd`, `project_info.project_number` is `571061190162`, and an Android client matches the approved package ID.
5. Do **not** commit that file to GitHub or paste it into chat. The release workflow consumes a Base64 representation from a protected GitHub Actions secret named `GOOGLE_SERVICES_JSON_BASE64`.
   - In a private Cloud Shell session, with the file in the current directory, generate the secret value with `base64 -w0 google-services.json`.
   - Copy that output directly into **GitHub → Settings → Secrets and variables → Actions → New repository secret**.
   - Do not share the Base64 output in an issue, pull-request comment, or source file.

The signed store-release workflow now fails closed if this secret is absent or invalid; it will not produce a release AAB without the approved native Firebase Messaging configuration. The separate debug preview may still build without FCM and is only a build smoke test.

### Compatibility note: keep the current FCM token mode

The current native client intentionally uses the plugin's legacy FCM registration-token API (`getToken()`, `deleteToken()`, and `tokenReceived`), and the Worker sends to `message.token`. With this implementation, **do not enable Firebase Installation IDs** by adding `firebase_messaging_installation_id_enabled=true` to the Android manifest.

The plugin's v9 documentation states that enabling Firebase Installation IDs makes `getToken()`/`deleteToken()` reject and stops the `tokenReceived` event. A future migration must change both ends together: the client to `register()`/`unregister()` and `registered`/`unregistered`, and the Worker to the documented FID target. That migration needs separate end-to-end validation before changing this setting. See the [plugin's official API documentation](https://github.com/capawesome-team/capacitor-firebase/blob/main/packages/messaging/README.md#enable-firebase-installation-ids).

## 3. Prepare a separate FCM sender identity

The existing Worker service account supports other backend operations and should not automatically receive additional permissions for push.

1. In Google Cloud IAM for `ram-clinics-f55dd`, create a dedicated service account for sending notifications.
2. Enable the Firebase Cloud Messaging API for the project.
3. Grant the dedicated service account the narrow **Firebase Cloud Messaging API Admin** role, rather than Owner, Editor, or broad Firebase Admin.
4. Store this service account's JSON only as the encrypted Cloudflare Worker secret `RAM_CLINICS_FCM_SERVICE_ACCOUNT_JSON`. Do not add it to GitHub source, a PR comment, a mobile app, or a public file. The Worker validates that the JSON names the approved Firebase project and requests only the `firebase.messaging` OAuth scope for sending.
5. Plan to rotate the service-account key and prefer a Cloudflare/GCP workload-identity federation setup when it is available and validated for this Worker.

If the JSON key cannot be protected and rotated, do not enable push sending yet.

## 4. Keep the Worker closed until the full backend is reviewed

The Worker currently fails closed unless `RAM_CLINICS_WORKER_BACKEND_ENABLED` is exactly `true`. Enabling this flag does more than turn on push: it opens the existing trusted backend routes, including booking and manager-related operations, so it must not be changed as a notification-only toggle.

Before enabling it, the owner/operator must verify the existing `RAM_CLINICS_SERVICE_ACCOUNT_JSON`, the booking rate-limit secret `RAM_CLINICS_RATE_LIMIT_HASH_SECRET`, and the first-owner bootstrap controls. Set/rotate secrets only from the Cloudflare dashboard under the `ram-care` Worker **Settings → Variables and Secrets**; use Secret type for sensitive values, not plain variables. After secret changes Cloudflare requires a deployment for the new version to use them.

Do not initialize the manager registry, grant admin claims, or make live Firestore-rule changes as part of notification setup.

## 5. Test after an explicitly approved staging/production deployment

1. Build a new Android preview with the verified Firebase config.
2. Install the APK on a test device that has Google Play services. Sign in with a specifically approved, email-verified manager test account.
3. Open the notification bell, grant notification permission, and tap **تفعيل إشعارات شاشة الموبايل**.
4. Verify that only the signed-in user's device registration is created in `ram_care_push_tokens/{uid}/devices`.
5. Tap **إرسال إشعار اختبار**. This route is manager-only, takes a saved device ID (never a client-supplied FCM token), and targets only the authenticated manager's own registered device.
6. Confirm the generic notification appears while the app is backgrounded/closed, then sign out and verify the device token registration is removed.
7. Separately test a synthetic booking request and a synthetic session assignment. Do not use patient-identifying details in push notifications.
8. Only then consider closing PR #66 and merging through the owner's normal release process.

## Current implementation boundaries

- The inbox stores generic summaries; patient names, diagnoses and treatment plans must not be included in the lock-screen payload.
- Native Android setup is prepared; the current release workflow does not configure iOS. iOS additionally needs the app target, `GoogleService-Info.plist`, and APNs setup.
- PR #66 has no permission to merge or deploy automatically. The production Worker flag, production Firestore rules, billing plan, secrets, account claims and manager registry remain unchanged.
