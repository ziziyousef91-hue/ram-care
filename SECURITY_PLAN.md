# RAM Care security review — staged plan

This branch is for review only. Nothing in this branch is deployed to GitHub Pages or Firebase.

## Current verified risks
- The current login flow authorizes only the admin UID.
- The role selector and `applyPermissions()` change the interface only; they are not an authorization boundary.
- Patient records currently combine contact details and medical information in `ram_care_patients`.
- Offline edits are queued locally and later written to Firestore. Role-based writes must not be added until queue operations are authorized and tested for each role.
- The existing logout flow clears sensitive local caches and attempts to sync queued changes first; preserve and regression-test this behavior.

## Safe implementation order
1. Keep the existing Firestore admin-only rule as the baseline. Do not publish rules from this branch.
2. Create a separate Firebase test project with synthetic data only.
3. Add server-enforced user profiles, e.g. `ram_care_users/{uid}`, with role and active status. Never trust a role chosen in the browser.
4. Split patient data into separate contact/booking records and medical records. Keep the existing combined collection admin-only until migration is verified.
5. Implement least-privilege Firestore rules and automated tests for admin, reception, doctor, nursing, and intern roles.
6. Update the app to load the authenticated user's server-authorized role; remove role-selector-based authorization.
7. Test online/offline queue behavior, reconnect, delete, logout cache clearing, and cross-tab synchronization for each role.
8. Only after all tests pass, prepare a reviewed migration and deployment plan. Do not change production rules until explicit approval.

## Initial rules file
`firestore.rules` intentionally preserves the current admin-only policy. It is a safety baseline, not the final multi-role policy.
