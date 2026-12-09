# RAM Clinics primary application architecture

## Decision
The new role-separated patient model is the only target architecture for the primary app. Do not bring the new UI or role-aware workflows back to the legacy combined patient collection for compatibility.

## Runtime rules
- The primary app must not read from or write to `ram_care_patients`.
- Patient information is composed from purpose-specific collections by the same stable patient document ID.
- `ram_care_patient_contacts` contains only fields safe for reception-visible contact workflows (currently name and phone).
- `ram_care_patient_medical` contains medical history, diagnosis, and approved clinical notes; doctor access only, plus admin.
- `ram_care_patient_treatment` contains medication/treatment/session plans; doctor edits, doctor and nursing read, plus admin.
- Create explicit admin-only collections for demographics/workflow fields that are not safe to expose to all reception staff, and for finance. Do not squeeze those fields into the contact collection.
- `ram_care_patient_reception_notes` stays admin-only until an operational-only schema is implemented and tested.
- Bookings, sessions, subscriptions, and inventory must each have their own reviewed schema and role policy. Do not assume they are safe just because the patient model is split.
- Staff permissions are derived only from the authenticated UID and the admin-managed `ram_care_users/{uid}` profile. Client-side role selectors never grant access.
- The readiness marker is a release gate, not proof of data correctness. Enable it only after schema validation and reconciliation in a test environment.

## Legacy retirement
- Stop using the legacy combined patient collection in app code and in all normal save/load paths.
- Do not write new records to legacy patient collections.
- Do not delete legacy Firestore records as part of this code change. Existing records are left untouched and inaccessible to staff; if they are confirmed disposable, cleanup is a separate, explicitly approved operation after backup.
- Do not copy data back into the legacy model.
- Local legacy cache migration must not silently repopulate the retired collection or become the source of truth.

## Release gates
1. The app's admin and staff views read/write only the new separated patient model.
2. All fields used by the UI have a documented destination; unknown or unmapped fields are rejected rather than silently dropped.
3. Create/edit/reload flows preserve all allowed fields for each role.
4. Rules tests cover allowed and denied reads/writes, direct gets and list queries, inactive users, malformed profiles, and readiness-gate behavior.
5. Browser end-to-end tests cover admin, reception, doctor, nursing, and intern workflows using synthetic data only.
6. Backup/restore, offline queue, account switching, and logout do not replay operations into retired collections.
7. Separate Firebase test-project rehearsal and rollback plan are complete.
8. Production rules and deployment are changed only after explicit release approval.

## Safety boundary
All work on this branch is review/test work. It must not publish Firestore rules, modify production records, or deploy the production site automatically.
