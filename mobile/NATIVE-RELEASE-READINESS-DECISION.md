# RAM CLINICS — Android Native Release Readiness Decision

Status date: 2026-12-16  
Base: production-derived Android preview commit `d84248870e73f5ae9ac74765e116359d555df1fe`  
Scope: planning and release gating only. This document does not authorize a merge, production deployment, Firebase changes, Cloudflare changes, owner bootstrap, or billing changes.

## Decision

**Do not create or distribute a store Release/AAB yet.** The debug APK is a successful build and the user reports that the preview opens and works for their smoke test. That is not evidence that live Firebase authentication, role enforcement, bookings, or protected data access work inside Android.

Keep `window.RAM_CLINICS_NATIVE_RELEASE` unset. Do not weaken the production host guard or add `localhost`/WebView origins to the trusted production web-origin allowlist as a workaround.

## Verified evidence

- Android debug-preview workflow passed on commit `d84248870e73f5ae9ac74765e116359d555df1fe`: https://github.com/ziziyousef91-hue/ram-care/actions/runs/49694226194
- Firestore Rules security workflow passed on the same commit: https://github.com/ziziyousef91-hue/ram-care/actions/runs/49694226181
- Capacitor app name is `RAM CLINICS`; `com.ramclinics.app` is explicitly provisional.
- The preview workflow uses `assembleDebug` and uploads a short-lived debug APK; it does not create a release AAB or publish to a store.
- The native gate check confirms that the release marker is not enabled by the preview workflow.
- User reported that the experimental app opens and works. Device model, Android version, tested screens, and live-auth evidence have not been recorded here.

## Release blockers and order of work

### Gate 1 — Confirm the exact production request path (read-only investigation)

For each operation, document the actual caller and endpoint from source and deployment evidence:
- Sign-in, email verification, token refresh, sign-out, and revoked/disabled-account handling.
- Patient self-profile and linked-profile reads.
- Staff role and assignment checks.
- Booking creation/read/update and any notification flow.
- Medical/treatment/finance/reception-only records.
- Owner bootstrap and manager registry operations.

Classify each as Firebase client SDK, a currently deployed Cloudflare Worker/API, or a callable Firebase Function. Source code alone does not prove a backend is deployed. Do not inspect or print secret values. Do not assume Cloud Functions are viable under the clinic's Spark-only constraint; verify a supported already-deployed endpoint first.

### Gate 2 — Document and test origin + identity

Record the Android WebView origin, API endpoint origin, token audience/issuer checks, and CORS behavior. The backend must verify Firebase ID tokens and enforce authorization on the server. CORS/origin checks are defense-in-depth, not identity proof. Do not bypass host guards, trust client-supplied role strings, or broaden allowed origins to make the preview work.

### Gate 3 — Security regression tests with synthetic accounts only

Require evidence for:
- Unauthenticated and unverified users are denied protected reads/writes.
- Patient A cannot read Patient B by changing an ID or linked-profile reference.
- Staff without a trusted server-side role is denied even if local UI/profile says doctor or reception.
- Reception sees only explicitly approved contact/booking fields and cannot read restricted clinical/financial notes.
- Doctor/session doctor reads stay within assigned scope.
- Manager operations without trusted claim/registry authorization are denied.
- Disabled/revoked users cannot continue accessing protected data after the documented token-revocation policy takes effect.
- Sign-out clears protected state; Android back/reopen cannot reveal it.
- Offline/pending writes revalidate UID, ownership, and authorization before sync; retries do not duplicate bookings.
- Arabic/English selection persists and changes RTL/LTR only, never permissions.
- Upgrade/reinstall behavior and pending local data are tested.

Use synthetic records only. Capture APK commit SHA, device/Android version, test role, expected and observed result, and redacted server/rules logs. Never include tokens, patient information, or secrets in the evidence.

### Gate 4 — Owner-controlled Android identity and signing

- Clinic owner explicitly approves the final application ID/package name before Play Console setup.
- Confirm display name, launcher icon, versioning, application links, and support/privacy contact.
- Generate and retain the signing key under clinic ownership; do not commit it, export it to logs, or place it in source control.
- Configure release signing through protected CI secrets only after owner approval; never expose the key or passwords in output.
- Build a release-signed AAB, verify its signature, and test install/upgrade using the same signing identity.
- Confirm Play Console account ownership and a documented rollback path.

### Gate 5 — Store policy and handoff

- Review privacy policy and in-app disclosures against actual data flows.
- Verify public account/data-deletion request process, identity checks, retention rules, and completion ownership with the clinic owner.
- Confirm support contact is the clinic-controlled address `ramclinics8080@gmail.com`, unless the owner changes it.
- Document transfer of Play Console ownership, signing-key custody, production project ownership, and removal of any temporary seller access only after the buyer has confirmed control.
- Assess iOS separately; Android readiness does not imply App Store readiness.

## Hard safety constraints

- Keep Firebase on Spark/free; do not enable Blaze or billing.
- Do not deploy Firebase Functions as an assumed fix; they may require a billing-plan change.
- Do not set `RAM_CLINICS_NATIVE_RELEASE=true`.
- Do not modify production Firestore rules/data/auth users/custom claims/manager registry.
- Do not change Cloudflare Pages, Worker secrets, CORS, or production host allowlists.
- Do not merge or deploy this branch without explicit user approval.
- Do not call the debug APK store-ready.

## Exit criteria

Release preparation can proceed only after Gates 1–3 have written evidence and pass, the clinic owner approves the package ID and signing ownership, and Gate 5 has a clinic-approved privacy/deletion/handoff process. If a safe, supported endpoint cannot be demonstrated while staying on Spark, keep native protected features locked and reassess the architecture rather than weakening the security boundary.
