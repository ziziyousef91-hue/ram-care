# RAM Clinics — patient and booking data migration plan

## Status and safety boundary

This is a migration design and test checklist only. It does not connect to Firebase, read live patient records, migrate anything, publish rules, or deploy the app. The proposed role-aware rules remain in `firestore.roles-proposed.rules`. The review branch adds a new admin-only baseline at `firestore.rules`; `main` did not previously contain that file, and it has not been published to Firebase. The product display name is **RAM Clinics**. Firebase collection and repository identifiers retain their legacy technical names for compatibility.

## Why the split is required

The current admin workflow stores contact details, clinical history, workflow details and financial values together in `ram_care_patients`. Firestore rules authorize documents, not hidden form fields, so staff must never receive access to that combined legacy collection.

## Target collections and minimum fields

| Collection | Minimum permitted fields | Intended access in the proposal |
| --- | --- | --- |
| `ram_care_patient_contacts` | `name`, `phone` only | Admin manages; reception creates/updates; approved staff can read |
| `ram_care_bookings` | `name`, `phone`, `branch`, `visitType`, `date`, `time`, `status`, `arrived`, `updatedAt`; document ID stays outside the body | Admin/reception manage; doctor/nursing read |
| `ram_care_patient_medical` | `history`, `diagnosis`, `clinicalNotes`, update metadata | Admin/doctor only |
| `ram_care_patient_treatment` | `medicationPlan`, `treatmentPlan`, `sessionsPlan`, update metadata | Admin/doctor manage; doctor/nursing read |
| `ram_care_patient_reception_notes` | Reviewed operational-only notes | Admin-only until content review and explicit policy |
| `ram_care_patient_finance` (future) | Exam/medication fees and billing fields | Admin-only until finance permissions are designed and tested |
| `ram_care_users` | Admin-managed `role` and `active` | Admin manages; staff may read only their own valid profile |

Unmapped fields such as address, age, job, specialty/type, assigned doctor, stage, exam fee and medication cost remain admin-only until an approved destination and role policy exist. Do not copy these fields into reception-readable contact records.

## Proposed mappings

- Preserve the source record ID as the document ID in each split collection, not as a field in the document body.
- `name` and `phone` → `ram_care_patient_contacts/{patientId}`.
- `history`, `diagnosis` → `ram_care_patient_medical/{patientId}`.
- `treatment`, `sessionsPlan` → `ram_care_patient_treatment/{patientId}`, after validating the legacy fields.
- `receptionNotes` → admin-only manual-review output. Free text can contain clinical or other sensitive information.
- Financial amounts and session/subscription payment totals remain admin-only.
- Existing patient fields such as `branch`, `type`, `doctor`, and `stage` do not automatically establish appointments. Review them manually before mapping into bookings.
- Booking records are included in the local preview only when IDs, dates, times and allowlisted fields validate. Invalid or duplicate bookings are blocked for manual review.

## Migration safety checklist (not yet executed)

1. Create an independent encrypted backup outside GitHub. Never commit real patient data, exports, or credentials.
2. Run the local splitter against a synthetic backup first; it produces local preview files only and does not write to Firebase.
3. Choose a new dedicated output directory. Existing directories are not overwritten; output permissions are restricted where supported.
4. Review duplicate patient/booking IDs, invalid IDs, unknown fields, missing contacts, invalid amounts, malformed bookings, repeated phone candidates, free-text notes, and all manual-review outputs. Repeated phones are never merged automatically.
5. In a separate Firebase test project, migrate only synthetic records and reconcile IDs/counts/field sets for every target collection.
6. Verify direct document reads and collection queries using active, inactive, malformed and wrong-role accounts. Legacy combined records must remain admin-only.
7. Run role-specific real-browser tests. The extended isolated Chromium suite passed on head `0edb239ffa5af3b8c2c688d96b1809fe75d14008` in runs [48249275226](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48249275226) and [48249282963](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48249282963). Coverage includes doctor clinical access, nursing treatment-only access, intern denial pending policy review, hostile document-ID HTML-injection checks, reception offline create/reconnect and booking delete/reconnect, profile/readiness revocation, cache clearing/sign-out, cross-tab sign-out, account-switch queue isolation, tampered-queue rejection, and valid/invalid synthetic backup import/sync.
8. Obtain an approved migration and rollback plan before any production migration or rules deployment.

## Latest verification update — 2026-12-09

The latest tested code head `d51a83fa105d0dc56b0403f5888d9b8fb13274fd` passed both GitHub Actions push run [48268062538](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48268062538) and pull-request run [48268072476](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48268072476). Both completed successfully, including the Firestore emulator/Node test step and the full Chromium staff browser end-to-end suite.

The added `tests/migration-emulator.test.mjs` runs a synthetic legacy backup through the local splitter; reconciles input/accepted counts, IDs and field allowlists; seeds only synthetic split payloads into a dedicated local Firestore Emulator test project; and verifies reception, doctor, nursing and intern access boundaries against the proposed rules. This is local-emulator verification and does not replace the separate `ram-care-security-test` Firebase project rehearsal.

## Latest isolated access-control regression — 2026-12-09

Commit `0fdc24cb4498ab2cb77cc388d61d0307a9a376af` adds explicit booking write-boundary checks: reception may create a booking with allowlisted scheduling/contact fields, clinical fields such as `diagnosis` are rejected from bookings, doctor booking writes are denied, and reception cannot modify the admin-controlled staff-readiness marker. GitHub Actions run [48361859396](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48361859396) completed successfully, including local Firestore emulator rules tests and Chromium staff browser end-to-end checks.

The previous access-control regression at commit `8147b11c76df10d764c6b735323920283e9df246` also passed in run [48361453326](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48361453326), covering own-profile-only reads, attempted staff role escalation, and admin-controlled readiness-gate closure/reopening. Both runs use local emulators and synthetic data only; neither is a live Firebase cloud rehearsal.

## Outstanding blockers

- The review branch's doctor, nursing and intern UI journeys plus role rules have passed local-emulator and Chromium checks. They have not yet been validated against a migrated synthetic dataset in the separate `ram-care-security-test` Firebase project; this remains a release blocker.
- The admin workflow still uses combined legacy patient records.
- Operational notes and finance have no staff-enabled path. Do not broaden roles or publish proposed rules before those decisions, tests and migration rehearsal are complete.

## Financial reconciliation guardrail — 2026-12-09

- The legacy UI labels `examFee` as a fee already paid, while the report adds `examFee` and `medsCost` into its displayed “collected” total. The medication field is not proof of a payment, and the old `balance` field has no verified, consistent meaning across historical records.
- Therefore, the payment-ledger writer appends the stable-ID payment record only. It must not overwrite the legacy `balance` field or recalculate it from assumed charges.
- `summarizePatientFinance()` is a read-only diagnostic helper for explicitly reviewed finance records. It reports charges (currently modeled as exam fee + medication cost), recorded payments, calculated balance and whether the recorded balance matches. A mismatch is a review signal, not permission to auto-correct historical data.
- Before wiring ledger entries into revenue reports, define and test separate meanings for billed/charged amounts and cash actually received, plus the effective date and category of each charge/payment. Existing legacy report totals must remain unchanged until a reviewed reconciliation and migration policy exists.
- Required regression coverage: concurrent payment retries append once; conflicting IDs are rejected; legacy balance remains unchanged; reconciliation does not mutate its input; missing balances remain missing; and emulator/browser tests pass. All such tests use synthetic records only.
- No production data, Firebase rules, deployment configuration or live payment history is changed by this guardrail.
- Latest regression run for the finance-label/dashboard clarification: [GitHub Actions run 48353306442](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48353306442) passed on 2026-12-09, including Firestore emulator rules tests and staff Chromium browser end-to-end checks. This confirms only the isolated test suite; migration and production readiness remain unapproved.

## Latest isolated role-query regression — 2026-12-09

Commit `caa138672a2f2f7ef73f837626418c80e5447ff9` adds coverage that the legacy combined `ram_care_patients` collection remains admin-only for both direct document reads and collection queries, including staff and inactive/malformed/unapproved role profiles. GitHub Actions run [48356249295](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48356249295) completed successfully: Firestore rules tests in the local emulator and staff browser end-to-end checks against local emulators both passed. This is not the separate Firebase project rehearsal and does not authorize production rules publication, migration, or deployment.

## Rules Playground observations — 2026-12-09

- The user additionally reported that a simulated authenticated `get` operation on `ram_care_security_probe/test-only` returned `DENIED`. This is also only a Rules Playground simulation; it is consistent with the reported deny-all rules and is not evidence of a live authenticated Firestore request.

- In the Firebase Console Rules Playground for the separate `ram-care-security-test` project, the user reported a simulated unauthenticated document-read operation returning `DENIED`.
- The user then reported a simulated unauthenticated `create` operation on the same probe path returning `DENIED`.
- These are user-reported Rules Playground simulation results only. They are not live Firestore requests, do not verify the deployed rules independently, and do not count as the separate test-project synthetic-data migration/rehearsal.
- The current rules text observed by the user is a deny-all baseline (`allow read, write: if false;`). No Publish action or rules edit was performed as part of these checks.
- Production project `ram-care-clinic-7496f`, production deployments, live patient records and payment history remain out of scope and unchanged.

## Separate Firebase test-project rehearsal runbook — blocked, not executed

### Current state

The separate project `ram-care-security-test` currently has the deny-all rules observed by the operator:

```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
```

The reported Rules Playground `DENIED` results are simulations, not live cloud requests. Keep these rules unchanged until there is explicit approval to change **only** the test project. Do not perform this rehearsal against `ram-care-clinic-7496f` or any production endpoint.

### Required preflight before any cloud write

1. In Firebase Console, confirm the project ID is exactly `ram-care-security-test`; stop if it is anything else.
2. Keep all fixtures synthetic. Do not upload an export, a real patient name, phone number, medical note, payment record, or production backup.
3. The proposed rules file has an `isAdmin()` check tied to a fixed UID. Do not assume that UID is the admin in the separate test project. Create/use a dedicated test-only admin identity and review a temporary test-project rules copy that uses that project's verified test-admin UID. Never copy test identifiers or test rules into production.
4. The current splitter (`scripts/split-patient-backup.mjs`) generates local preview JSON only. It has no Firebase writer, so it cannot itself perform a cloud rehearsal. Before importing, a separate reviewed seed utility must hard-check the exact project ID, reject any non-synthetic fixture, validate collection/field allowlists, and print a count-only reconciliation report. Do not use an ad hoc script with ambient credentials.

### Execution sequence — only after explicit approval to change test-project rules

- Save a copy of the deny-all rules and document the change window.
- Publish the reviewed, test-UID-adjusted candidate rules to `ram-care-security-test` only. Re-check the project ID immediately before the Publish action. This is a future gated step and has **not** been done.
- Seed a tiny named synthetic fixture set into the five proposed split collections and the legacy combined collection; record expected IDs, counts, and field names before writing.
- Test direct document reads **and** collection queries as admin, reception, doctor, nursing, intern, inactive staff, malformed profile, and wrong-role user. Verify reception cannot read medical/treatment/finance/notes; nursing cannot read medical/finance; non-admin staff cannot access the legacy combined patient collection; intern and invalid profiles are denied; and booking writes cannot smuggle clinical fields.
- Reconcile each collection's document IDs, record counts, and exact field sets against the local splitter report. Any mismatch, unexpected permission grant, or unexpected denial blocks the rehearsal.
- Capture only synthetic test evidence, then delete synthetic documents and test identities as appropriate. Confirm the deny-all baseline is restored if the project is not being kept as a dedicated test environment.
- Record the operator, date, project ID, rules version/hash, test fixture counts, results, and cleanup confirmation. Do not mark this runbook complete until cloud-side execution and cleanup have actually been verified.

### Release gate

This runbook is preparation only. The separate Firebase cloud rehearsal remains **not run**. Local emulator success does not prove cloud-project behavior, and Rules Playground simulations are not substitutes for requests made by the role-specific test identities. Production rules, deployments, and patient/payment data remain untouched.


## Latest isolated regression verification — 2026-12-09 (19:34 +0200)

GitHub Actions run [48362483076](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48362483076) completed successfully on the experimental branch. The job passed both the Firestore rules tests against the **local emulator** and the staff browser end-to-end checks against **local emulators**. This verifies the current isolated test suite only; it is not a live request to `ram-care-security-test`, not a cloud migration rehearsal, and not production validation.

No Firebase rules were published or changed during this verification. The deny-all baseline in `ram-care-security-test` remains a reported operator-observed state; the separate cloud rehearsal remains blocked pending explicit approval to change test-project rules and a reviewed test-only seed utility. Production project `ram-care-clinic-7496f`, live patient/payment data, and deployments remain out of scope.

## Operator handoff — test-project rehearsal remains gated

As of 2026-12-09, the automated test run [48362483076](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48362483076) is green for local emulators. The next step is **not** another local test: it is a controlled cloud rehearsal in `ram-care-security-test`, which cannot be performed by the repository's preview splitter and has not been run.

### Exact stop/go checklist

- [ ] Operator explicitly approves changing Firestore rules in `ram-care-security-test` only. Without this approval, do not press Publish and keep the deny-all rules unchanged.
- [ ] Verify the Firebase Console project ID visibly reads `ram-care-security-test`; if not, stop.
- [ ] Verify the test-only admin UID used in the candidate rules belongs to the isolated test project. The fixed UID in the proposed rules must not be assumed valid for that project.
- [ ] Review a temporary candidate rules file and a dedicated seed utility before any cloud write. The seed utility must hard-code an allowlist of target project ID and collections, reject production-looking/non-synthetic fixtures, validate each field allowlist, use explicit project selection (never ambient default), and print a count-only preview before write.
- [ ] Keep fixtures artificial and visibly labelled synthetic; never use a patient export, real phone number, clinical note, payment or production backup.
- [ ] Run role checks for direct reads, collection queries and denied writes; reconcile IDs/counts/field sets; then remove synthetic records/test identities and verify cleanup.
- [ ] Capture the project ID, candidate rules hash, fixture counts and results. Do not mark this rehearsal complete until the cloud requests and cleanup have been observed.

**Current decision:** blocked pending explicit approval for the test-project-only rules change. This does not request or authorize any production action. The production Firebase project, production deployments, and live patient/payment data remain out of scope.


## Admin identity design review — 2026-12-09

The proposed rules no longer bind admin access to a hard-coded UID. They require the Firebase Authentication custom claim `admin: true`, which must be assigned only by a trusted server using the Firebase Admin SDK after verifying the operator. A user's editable `ram_care_users/{uid}` profile, including `role: "doctor"`, must never grant admin capability by itself. This supports the clinic owner also working as a doctor without granting every doctor admin access.

The emulator suite models this trusted claim only in its synthetic admin context. It does **not** assign a claim to any real Firebase account, prove the test project's account has that claim, or authorize a cloud rules publish. Before any test-project cloud rehearsal, review and run a separately controlled claim-assignment procedure in `ram-care-security-test`, then verify doctor-manager access and reception denials using real requests with synthetic data. No production account, rules, or data were changed by this repository update.
