# RAM CLINICS — iOS build and release gates

## Current build path

The `RAM CLINICS iOS Simulator Build` workflow creates the Capacitor iOS project on a macOS runner, compiles it with Xcode, and uploads two artifacts:

- `RAM-CLINICS-iOS-Simulator.app.zip` — an unsigned app for the iOS Simulator.
- `RAM-CLINICS-iOS-Native-Project.zip` — the generated Xcode project and bundled web files for inspection.

The current bundle ID is `com.ramclinics.app` and the displayed name is exactly `RAM CLINICS`. The isolated iOS preview shell pins Capacitor 8 and `@capacitor-firebase/messaging` 8.7.0, so it can build on the standard GitHub-hosted `macos-26-intel` runner with Node.js 22 and Xcode 26. The main Android release shell remains on Capacitor 9 and Firebase Messaging 9.0.0; the shared notification module selects the compatible plugin version by native platform. The workflow generates preview icon/splash assets from the existing `public/icon.svg` brand mark using the pinned Capacitor asset generator. The iOS shell uses Firebase Messaging presentation options `banner`, `list`, `badge`, and `sound` for current iOS foreground notifications.

The native build preparation now adds the Firebase Messaging AppDelegate bridge and Push Notifications capability. Debug and Release configurations use separate APNs entitlement files. The build accepts the iOS Firebase configuration through the optional GitHub Actions secret `RAM_CLINICS_IOS_GOOGLE_SERVICE_INFO_PLIST_BASE64`. The value must be the base64-encoded contents of the Firebase-generated `GoogleService-Info.plist` for bundle ID `com.ramclinics.app` and project `ram-clinics-f55dd`. The workflow validates both identifiers and adds the file to the Xcode app resources. If that secret is absent, the simulator build still compiles but emits a warning; native FCM token registration is not ready.

## Important limitation: preview, not App Store release

This first iOS build intentionally mirrors the existing Android preview shell: its Capacitor configuration points to `https://ram-clinics-ui.pages.dev`. The web payload is copied into the generated native project, but the preview launches the canonical hosted website. Server-side `_worker.js` and `ram-clinics-api.js` files are excluded from the embedded payload. It is not an independently bundled/offline production app.

The simulator artifact is not a signed iPhone IPA, cannot be installed directly on a physical iPhone, and must not be submitted to the App Store. The workflow does not use Apple signing credentials or publish anything to Apple.

## Required before a physical-device or App Store build

1. Create/confirm the clinic-owned Apple Developer team and confirm that `com.ramclinics.app` is available and controlled by the clinic.
2. Register the iOS app in Firebase project `ram-clinics-f55dd` using bundle ID `com.ramclinics.app`, download its `GoogleService-Info.plist`, base64-encode it, and add it as the repository secret `RAM_CLINICS_IOS_GOOGLE_SERVICE_INFO_PLIST_BASE64`. Keep the original plist and encoded value out of Git and chat.
3. Create an Apple APNs authentication key for the clinic-owned Apple Developer team and upload it to Firebase Cloud Messaging with its Key ID and Team ID. Enable Push Notifications for the App ID. The entitlement files in this repo express development for Debug and production for Release; Apple provisioning must authorize the corresponding APNs environment.
4. Decide and implement the final native hosting model. Do not ship the preview's remote `server.url` configuration as the final App Store configuration; move the web assets to the native bundle, make API URLs explicit, and review the required backend origin/CORS allowlist without weakening authorization.
5. Review and approve the generated preview icon/splash for the store listing; prepare the final App Store icon set, launch assets, privacy disclosures, and any platform permission text required by the final features.
6. Configure a protected GitHub environment for iOS distribution signing with clinic-owned certificate, provisioning profile, and Apple team details. Keep those values in GitHub Secrets only, never in this repository or chat.
7. Test sign-in (email and SMS), patient/staff flows, push notifications, deep links, safe-area/layout, and logout on a real iPhone. Verify clinic-owner permissions and backend gates before distribution.
8. Export a signed IPA and verify the archive in App Store Connect. Store submission remains a separate, owner-approved action.

The preview uses Capacitor 8 and the standard `macos-26-intel` runner to try a separate hosted-runner pool after the ARM64 and macOS 15 Intel queues remained unassigned. This is an isolated iOS shell only; it does not downgrade or change the Android app.

## How to get the build artifact

Open **GitHub → Actions → RAM CLINICS iOS Simulator Build**, select the successful run for `ram-care-security-launch-2026-12-09`, and download **RAM-CLINICS-iOS-Simulator-Preview** under Artifacts.

The workflow only compiles and uploads artifacts; it does not deploy the website, change Firebase, alter Cloudflare secrets, sign a release, or submit to a store.
