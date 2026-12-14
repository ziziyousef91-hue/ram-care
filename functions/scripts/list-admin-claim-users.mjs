import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const EXPECTED_PROJECT_ID = "ram-care-security-test";

export function selectEligibleManagerAccounts(users) {
  const adminClaimUsers = users.filter(user => user?.customClaims?.admin === true);
  const enabled = adminClaimUsers
    .filter(user => user.disabled !== true)
    .map(user => ({
      uid: user.uid,
      email: typeof user.email === "string" ? user.email : null,
      emailVerified: user.emailVerified === true,
    }))
    .sort((a, b) => a.uid.localeCompare(b.uid));

  return {
    eligibleManagers: enabled,
    enabledAdminClaimCount: enabled.length,
    disabledAdminClaimCount: adminClaimUsers.filter(user => user.disabled === true).length,
  };
}

async function listAllUsers(auth) {
  const users = [];
  let pageToken;
  let pagesRead = 0;
  do {
    if (pagesRead >= 100) {
      throw new Error("Stopped after 100 pages; verify the account directory size before continuing.");
    }
    const page = await auth.listUsers(1000, pageToken);
    users.push(...page.users);
    pageToken = page.pageToken;
    pagesRead += 1;
  } while (pageToken);
  return { users, pagesRead };
}

async function main() {
  const activeProjectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  const confirmedProjectId = process.env.CONFIRM_PROJECT_ID;
  if (activeProjectId !== EXPECTED_PROJECT_ID) {
    throw new Error("Refusing to continue: GCLOUD_PROJECT/GOOGLE_CLOUD_PROJECT must be ram-care-security-test.");
  }
  if (confirmedProjectId !== EXPECTED_PROJECT_ID) {
    throw new Error("Refusing to continue: CONFIRM_PROJECT_ID must exactly match ram-care-security-test.");
  }

  const app = initializeApp({
    credential: applicationDefault(),
    projectId: EXPECTED_PROJECT_ID,
  }, "ram-clinics-manager-account-readonly-audit");
  const auth = getAuth(app);
  const { users, pagesRead } = await listAllUsers(auth);
  const report = selectEligibleManagerAccounts(users);

  console.log(JSON.stringify({
    projectId: EXPECTED_PROJECT_ID,
    readOnly: true,
    pagesRead,
    enabledAdminClaimCount: report.enabledAdminClaimCount,
    disabledAdminClaimCount: report.disabledAdminClaimCount,
    eligibleManagers: report.eligibleManagers,
    note: "Read-only inventory only; no account or access changed. Registry bootstrap must include the currently signed-in enabled admin-claim UID and every other enabled admin-claim UID. The emailVerified field is reported for review; this inventory does not verify email or send messages. A new clinic manager candidate must verify the clinic-controlled email before manager access is granted. Do not include disabled accounts.",
  }, null, 2));
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main().catch(error => {
    console.error("Read-only manager-account audit failed:", error?.code || error?.message || "unknown error");
    process.exitCode = 1;
  });
}
