const TEST_ONLY_FIREBASE_PROJECT_ID = "ram-care-security-test";

export function getFirebaseProjectApprovalFailure(projectId, approvedProjectId) {
  const runtimeProjectId = projectId
    || process.env.GCLOUD_PROJECT
    || process.env.GCP_PROJECT
    || process.env.GOOGLE_CLOUD_PROJECT
    || "";
  const explicitlyApprovedProjectId = approvedProjectId
    || process.env.RAM_CLINICS_APPROVED_PROJECT_ID
    || "";

  if (!runtimeProjectId) {
    return "This Firebase operation is disabled because the runtime project ID could not be resolved.";
  }
  if (runtimeProjectId === TEST_ONLY_FIREBASE_PROJECT_ID) {
    return "This Firebase operation is disabled in the test-only project.";
  }
  if (!explicitlyApprovedProjectId) {
    return "This Firebase operation is disabled because no clinic-approved Firebase project ID is configured.";
  }
  if (runtimeProjectId !== explicitlyApprovedProjectId) {
    return "This Firebase operation is disabled because the runtime project is not the explicitly approved clinic project.";
  }
  return null;
}

export function assertApprovedFirebaseProject(HttpsError, projectId, approvedProjectId) {
  const message = getFirebaseProjectApprovalFailure(projectId, approvedProjectId);
  if (message) {
    throw new HttpsError("failed-precondition", message);
  }
}
