# RAM Clinics

**RAM Clinics** is the clinic-management application for nutrition and physiotherapy workflows, patient files, appointments, sessions, subscriptions, inventory, and reporting.

## Security review status

Security work is being reviewed on `ram-care-primary-new-model-2026-12-09` in [draft PR #2](https://github.com/ziziyousef91-hue/ram-care/pull/2). The live app and published Firestore rules remain unchanged. Local emulator and browser tests passed in [GitHub Actions run 48378621636](https://github.com/ziziyousef91-hue/ram-care/actions/runs/48378621636); this is not cloud Firebase verification.

- [Security review pull request](https://github.com/ziziyousef91-hue/ram-care/pull/2)
- [Security and rollout plan](SECURITY_PLAN.md)
- [Offline and local-cache audit](docs/OFFLINE-SECURITY-AUDIT.md)
- [Patient and booking migration plan](docs/PATIENT-DATA-MIGRATION.md)

## Compatibility note

The visible product name is **RAM Clinics**. The repository name, Firebase project settings, collection IDs, local-storage keys, and cache prefix keep their existing `ram-care` / `ram_care` technical identifiers to avoid breaking compatibility.

Do not publish proposed Firestore rules, enable staff access in production, or migrate live patient data until the separate test-project rehearsal, record reconciliation, real-browser tests, and rollback review pass. Keep real patient backups and credentials out of GitHub.
