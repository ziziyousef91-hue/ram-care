# Native preview build gate

This branch is a review-only validation point for the current RAM CLINICS web/PWA source plus the Capacitor wrapper.

- CI may build a debug-key-signed Android preview APK and an unsigned iOS Simulator app for smoke testing only.
- The pages require `window.RAM_CLINICS_NATIVE_RELEASE === true` before a native localhost WebView can initialize production Firebase. This branch does not set or inject that marker, so preview builds must remain blocked from production Firebase Auth and clinic data.
- Do not manually inject the marker into preview builds. A clinic-approved signed-release process must be reviewed separately, after app identifiers, backend/rules, owner handoff, account deletion, and store requirements are complete.
- These artifacts are not release-signed store deliverables. No store publishing, Cloudflare deployment, Firebase deployment, billing change, secret change, role claim, or manager bootstrap is part of this workflow.
