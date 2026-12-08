# RAM Care patient-data split — migration design only

## Status and safety boundary

This document is a design and test checklist. It does not connect to Firebase, read live patient records, migrate anything, change the published app, or publish Firestore rules. The proposed multi-role rules remain in `firestore.roles-proposed.rules`; the deploy-safe `firestore.rules` intentionally remains admin-only.

## Why the split is required

The current `ram_care_patients` record includes personal/contact details, appointment/workflow fields, finances, clinical history, diagnosis, treatment, and reception notes in one document. Firestore rules grant access at the document level, not by hiding individual fields on read. Hiding diagnosis inputs in HTML is not a security boundary. Staff must not be granted access to the combined legacy document.

## Target collections and minimum fields

| Collection | Minimum permitted fields | Intended access in the proposal |
| --- | --- | --- |
| `ram_care_patient_contacts` | `name`, `phone` only | Admin can manage; reception can create/update; approved staff can read |
| `ram_care_bookings` | `name`, `phone`, `branch`, `visitType`, `date`, `time`, `status`, `arrived`, `updatedAt`; document ID is separate from fields | Admin/reception manage; doctor/nursing read |
| `ram_care_patient_medical` | `history`, `diagnosis`, `clinicalNotes`, update metadata | Admin/doctor only |
| `ram_care_patient_treatment` | `medicationPlan`, `treatmentPlan`, `sessionsPlan`, update metadata | Admin/doctor manage; doctor/nursing read |
| `ram_care_patient_reception_notes` | Operational notes only, with reviewed field schema | Admin-only until operational content is separated and reviewed |
| `ram_care_patient_finance` (future) | Exam/medication fees and other patient-billing fields | Admin only until finance permissions are explicitly designed and tested |
| `ram_care_users` | Admin-managed `role` and `active` | Admin manages; staff may read only their own valid profile |

Unmapped fields from the current combined record — including address, age, job, specialty/type, assigned doctor, stage, exam fee, and medication cost — remain in the admin-only legacy collection until there is an approved destination and role policy. Do not copy those fields into the reception-readable contact record.

## Proposed mapping from the existing record

- Preserve the original patient ID as the document ID in each split record so references can be checked.
- `name` and `phone` → `ram_care_patient_contacts/{patientId}`.
- `history`, `diagnosis` → `ram_care_patient_medical/{patientId}`.
- `treatment`, `sessionsPlan` → `ram_care_patient_treatment/{patientId}`; separately map medication instructions only after field review.
- `receptionNotes` → admin-only manual-review output only. Proposed rules keep free-text notes admin-only because existing note text may contain clinical or other sensitive details.
- `examFee`, `medsCost`, session prices, provider percentages/shares, and subscription/payment totals remain admin-only financial data.
- `branch`, `type`, `doctor`, and `stage` require explicit review before mapping into bookings or workflow records. Never infer an appointment from a patient field automatically.

## Migration safety checklist (not yet executed)

1. Make an independent, encrypted export backup outside GitHub. Never add real patient data, exports, or credentials to this repository.
2. Run the dry-run transformer against a synthetic fixture first. It produces local JSON only and never writes to Firebase.
3. Use a new, dedicated output directory for preview files. The script refuses to overwrite an existing directory and restricts output permissions where supported. It generates `bookings.preview.json` with an allowlist-only booking payload and keeps the document ID out of the document body.
4. Review duplicate patient and booking IDs, invalid document IDs, unknown fields, missing contacts, invalid amounts, malformed bookings, repeated-phone candidates, and all manual-review fields. Repeated phone numbers are not auto-merged; match patients manually.
5. On a separate Firebase test project, compare source IDs to target IDs and check duplicates, missing names/phones, unexpected fields, and counts per collection.
6. Verify that every migrated patient has the intended contact record and appropriate medical/treatment records, including intentional empty records.
7. Test proposed Firestore rules with direct document reads and collection queries, including inactive/contaminated profiles and forged client-side roles.
8. Test the application against test data for online/offline edits, pending queues, reconnects, deletes, logout cache clearing, and cross-tab updates for every role. Legacy documents must remain admin-only throughout.
9. Only after a reviewed reconciliation report and explicit approval, prepare a separately backed-up migration/deployment plan. Do not publish these rules or migrate production data as part of this design task.

## Outstanding implementation blockers

- The admin path still uses combined legacy patient records. Staff paths in the review branch now route through separate contact, booking, medical, and treatment collections, but migration reconciliation and browser end-to-end tests have not been completed.
- UID-bound queues and payload allowlists exist on the review branch, but the app and all listeners/writes remain admin-only until the role-separated model is implemented and browser-tested.
- The proposed rules are a test artifact, not production rules. The baseline `firestore.rules` stays admin-only.
