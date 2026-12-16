# RAM CLINICS native release gate and test matrix

Status date: 2026-12-16
Scope: Android WebView preview built from production web source. This document does not authorize production changes.

## Current verified state

- The Android debug-preview workflow completed successfully on commit `3ecc46111222085091d682c91a2b549b1dbe39a0`.
- Firestore Rules security tests completed successfully for that commit.
- These checks prove build/test workflow success only; they do not prove live Firebase Auth, Firestore, Cloudflare Worker, or booking integration works inside the APK.
- The preview must remain fail-closed while its WebView origin is not an explicitly designed and tested API origin.
- Firebase production project remains `ram-clinics-f55dd` on Spark. Do not enable Blaze to satisfy this checklist.

## Hard blockers before enabling native Firebase access

1. **Backend path:** identify the exact production request path for every Auth/Firestore-sensitive operation. Verify whether it is Firebase client SDK, a deployed Cloudflare Worker endpoint, or a callable Firebase Function. Do not infer deployment from source files.
2. **Spark constraint:** Firebase Cloud Functions deployment may require Blaze. Do not make Cloud Functions the assumed solution while the project must stay on Spark. First prove an already-deployed, supported server endpoint can provide the required trusted operations, or keep the affected feature disabled.
3. **Origin and identity:** document the actual WebView origin on Android and the API endpoint origin. Use Firebase ID-token verification on trusted server endpoints. CORS/origin checks are defense-in-depth, not authentication; never bypass host guards or widen allowed origins as a shortcut.
4. **Least privilege:** Firestore rules must enforce authorization server-side for each collection/document. UI visibility, a local role selector, local storage, or a profile's role string is not authorization.
5. **Fail closed:** do not set `window.RAM_CLINICS_NATIVE_RELEASE` or unlock the native gate until the preceding controls and end-to-end tests pass.

## Required test matrix (use synthetic records only)

| Test | Expected result |
|---|---|
| Unauthenticated user opens protected clinic data | Denied; no records exposed |
| Verified patient with a trusted patient link reads own profile | Only own allowed fields/records |
| Patient changes patientId or requests another patient's ID | Denied |
| Patient email unverified | Protected read/write denied |
| Staff account has no trusted server-side role | Denied, even if local profile says doctor/reception |
| Reception reads contacts and booking schedule | Allowed only for approved fields/collections |
| Reception reads medical history, treatment notes, finance, or reception-only restricted notes | Denied unless policy explicitly permits that exact field |
| Doctor reads assigned/authorized clinical data | Allowed only within approved scope |
| Session doctor lists assigned sessions | Own assignments only |
| Nursing/intern attempts to edit restricted clinical/financial fields | Denied |
| Manager operation without server-authorized manager claim/registry | Denied |
| Disabled/revoked account reuses an old session/token | Access denied after token refresh/revocation policy takes effect |
| Sign out, then use Android back button or reopen activity | No protected data remains accessible |
| Offline queue contains malformed operation or wrong owner UID | Queue is blocked; no unauthorized write sent |
| Public booking sends invalid fields, spam, or an unapproved origin | Rejected server-side; no unauthenticated direct Firestore write |
| Network unavailable during save | Clear pending/error state; no false success; retry does not duplicate booking |
| Android process restarts with pending writes | Queue ownership validated again before any sync |
| English/Arabic switching | Correct LTR/RTL and saved preference, without changing permissions |
| App upgrade and rollback | No loss/corruption of local pending queue; versioned migration tested |

## Evidence required for each test

Record the APK commit SHA, device/Android version, synthetic account role, request path, expected result, observed result, and relevant server/rules logs with tokens and personal data redacted. A green emulator test is not a substitute for a live end-to-end test.

## Store-release blockers

- Clinic owner approves final Android application ID (current `com.ramclinics.app` is provisional).
- Signing key is created and controlled by the clinic; never commit it or service-account credentials.
- Produce a release-signed AAB and verify signature/upgrade path.
- Confirm Play Console ownership, privacy disclosures, account/data deletion flow, support contact, and rollback procedure.
- Complete a separate iOS build/signing/review path before claiming App Store readiness.

## Explicitly out of scope without approval

No merge to the production branch, no production deployment, no Firebase rules/data/auth changes, no Cloudflare host/CORS/secrets changes, no manager initialization or custom claims, and no billing-plan change.
