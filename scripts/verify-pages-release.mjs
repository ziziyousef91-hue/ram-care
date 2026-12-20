import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const TEST_ONLY_PROJECT_ID = "ram-care-security-test";
const PRODUCTION_PAGES_HOST = "ram-clinics-ui.pages.dev";

const ROUTES = [
  {
    path: "/",
    name: "clinic app",
    required: ['id="ramLoginForm"', "approvedProductionFirebaseProjectId", 'href="./account-deletion.html"'],
    projectAllowlist: "approvedProductionFirebaseProjectId",
    initializeSnippet: "const app = initializeApp(firebaseConfig);",
    hostGuard: "if (!approvedProductionHosts.has(location.hostname) && !isApprovedNativeShell) {",
    nativeReleaseGuard: "window.RAM_CLINICS_NATIVE_RELEASE === true",
    testProjectGuard: 'if ((approvedProductionHosts.has(location.hostname) || isApprovedNativeShell)\n      && firebaseConfig.projectId === "ram-care-security-test") {',
    projectGuard: 'if ((approvedProductionHosts.has(location.hostname) || isApprovedNativeShell)\n      && (!approvedProductionFirebaseProjectId || firebaseConfig.projectId !== approvedProductionFirebaseProjectId)) {',
  },
  {
    path: "/manager-signup.html",
    name: "buyer-owned manager signup",
    required: ['id="ownerSignupForm"', "approvedFirebaseProjectId", 'href="./account-deletion.html"'],
    projectAllowlist: "approvedFirebaseProjectId",
    initializeSnippet: 'const app = initializeApp(firebaseConfig, "ramClinicsOwnerSignupPortal");',
    hostGuard: "if (!allowedHost) {",
    nativeReleaseGuard: "window.RAM_CLINICS_NATIVE_RELEASE === true",
    testProjectGuard: 'else if (firebaseConfig.projectId === "ram-care-security-test") {',
    projectGuard: "else if (!approvedFirebaseProjectId || firebaseConfig.projectId !== approvedFirebaseProjectId) {",
  },
  {
    path: "/patient.html",
    name: "patient portal",
    required: ['id="loginButton"', "approvedFirebaseProjectId", 'href="./account-deletion.html"'],
    projectAllowlist: "approvedFirebaseProjectId",
    initializeSnippet: 'const app = initializeApp(firebaseConfig, "ramClinicsPatientPortal");',
    hostGuard: "if (!allowedHost) {",
    nativeReleaseGuard: "window.RAM_CLINICS_NATIVE_RELEASE === true",
    testProjectGuard: 'else if (firebaseConfig.projectId === "ram-care-security-test") {',
    projectGuard: "else if (!approvedFirebaseProjectId || firebaseConfig.projectId !== approvedFirebaseProjectId) {",
  },
  {
    path: "/staff-request.html",
    name: "staff account request",
    required: ['id="staffRegisterButton"', "approvedFirebaseProjectId", 'href="./account-deletion.html"'],
    projectAllowlist: "approvedFirebaseProjectId",
    initializeSnippet: 'const app = initializeApp(firebaseConfig, "ramClinicsStaffRequestPortal");',
    hostGuard: "if (!allowedHost) {",
    nativeReleaseGuard: "window.RAM_CLINICS_NATIVE_RELEASE === true",
    testProjectGuard: 'else if (firebaseConfig.projectId === "ram-care-security-test") {',
    projectGuard: "else if (!approvedFirebaseProjectId || firebaseConfig.projectId !== approvedFirebaseProjectId) {",
  },
];

function readArg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function extractStringConstant(html, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(new RegExp("const\\s+" + escapedName + "\\s*=\\s*[\"']([^\"']*)[\"']"));
  return match?.[1];
}

function extractClientProjectId(html) {
  return html.match(/projectId\s*:\s*["']([^"']+)["']/)?.[1] || "";
}

function addError(errors, route, message) {
  errors.push({ route, message });
}

function validateClientPage({ route, html, expectedProjectId, errors }) {
  for (const marker of route.required) {
    if (!html.includes(marker)) {
      addError(errors, route.path, "Missing expected page/guard marker: " + marker);
    }
  }

  const configuredProjectId = extractClientProjectId(html);
  if (!configuredProjectId) {
    addError(errors, route.path, "Could not read the Firebase client project ID.");
  } else if (configuredProjectId !== expectedProjectId) {
    addError(errors, route.path, "Firebase client project does not match the approved project ID.");
  }

  const allowlistProjectId = extractStringConstant(html, route.projectAllowlist);
  if (!allowlistProjectId) {
    addError(errors, route.path, "The explicit project allowlist is empty or missing.");
  } else if (allowlistProjectId !== expectedProjectId) {
    addError(errors, route.path, "The explicit client project allowlist does not match the approved project ID.");
  }

  const nativeReleaseGuardIndex = html.indexOf(route.nativeReleaseGuard);
  const hostGuardIndex = html.indexOf(route.hostGuard);
  const testProjectGuardIndex = html.indexOf(route.testProjectGuard);
  const projectGuardIndex = html.indexOf(route.projectGuard);
  const initializeIndex = html.indexOf(route.initializeSnippet);
  if (nativeReleaseGuardIndex < 0 || nativeReleaseGuardIndex > hostGuardIndex) {
    addError(errors, route.path, "The explicit native-release opt-in is missing or runs after the host guard.");
  }
  if (initializeIndex < 0 || projectGuardIndex < 0 || projectGuardIndex > initializeIndex) {
    addError(errors, route.path, "Firebase initialization is not visibly preceded by the explicit project allowlist guard.");
  }
  if (testProjectGuardIndex < 0 || testProjectGuardIndex > initializeIndex) {
    addError(errors, route.path, "The test-only project guard is missing or runs after Firebase initialization.");
  }
  if (hostGuardIndex < 0 || hostGuardIndex > initializeIndex) {
    addError(errors, route.path, "The approved-host guard is missing or runs after Firebase initialization.");
  }
  if (nativeReleaseGuardIndex >= 0 && hostGuardIndex >= 0 && testProjectGuardIndex >= 0 && projectGuardIndex >= 0 && initializeIndex >= 0
    && !(nativeReleaseGuardIndex < hostGuardIndex
      && hostGuardIndex < testProjectGuardIndex
      && testProjectGuardIndex < projectGuardIndex
      && projectGuardIndex < initializeIndex)) {
    addError(errors, route.path, "Native-release, host, test-project, and project-allowlist guards must run in order before Firebase initialization.");
  }
}

export async function verifyDeployedPages({
  baseUrl,
  expectedProjectId,
  fetchImpl = globalThis.fetch,
}) {
  const errors = [];
  const checkedPages = [];
  let originUrl;

  if (typeof expectedProjectId !== "string" || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/i.test(expectedProjectId)) {
    addError(errors, "configuration", "Pass --expected-project-id with the exact clinic-owned Firebase project ID.");
  } else if (expectedProjectId === TEST_ONLY_PROJECT_ID) {
    addError(errors, "configuration", "The test-only Firebase project can never be approved for release.");
  }

  try {
    originUrl = new URL(baseUrl);
  } catch {
    addError(errors, "configuration", "The base URL is not a valid absolute URL.");
  }

  if (originUrl) {
    if (originUrl.protocol !== "https:") {
      addError(errors, "configuration", "Release verification requires HTTPS.");
    }
    if (originUrl.hostname !== PRODUCTION_PAGES_HOST) {
      addError(errors, "configuration", "Only the approved RAM CLINICS Pages hostname may pass the release gate.");
    }
    if (originUrl.pathname !== "/" || originUrl.search || originUrl.hash) {
      addError(errors, "configuration", "Supply only the Pages origin, without a path, query, or fragment.");
    }
    if (originUrl.username || originUrl.password) {
      addError(errors, "configuration", "Credentials are not allowed in the Pages URL.");
    }
  }

  if (errors.length > 0) {
    return { ok: false, checkedPages, errors };
  }
  if (typeof fetchImpl !== "function") {
    return {
      ok: false,
      checkedPages,
      errors: [{ route: "configuration", message: "A fetch implementation is not available in this Node runtime." }],
    };
  }

  const pages = await Promise.all([...ROUTES, {
    path: "/booking.html",
    name: "public booking",
    required: ['id="bookingSubmit"', "APPROVED_PUBLIC_BOOKING_PROJECT_ID"],
    booking: true,
  }, {
    path: "/account-deletion.html",
    name: "public account deletion request",
    required: ['id="arabic"', 'id="english"', 'href="mailto:ramclinics8080@gmail.com?subject=', "لا تنفّذ حذف الحساب أو السجلات تلقائيًا", "does not automatically delete accounts or records"],
    accountDeletion: true,
  }].map(async route => {
    const url = new URL(route.path, originUrl.origin).toString();
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        cache: "no-store",
        redirect: "follow",
        headers: { accept: "text/html" },
      });
      const finalUrl = response.url ? new URL(response.url) : new URL(url);
      if (!response.ok || response.status !== 200) {
        addError(errors, route.path, "Expected HTTP 200, received " + response.status + ".");
      }
      if (!/^text\/html(?:\s*;|$)/i.test(response.headers?.get?.("content-type") || "")) {
        addError(errors, route.path, "The response content type is not text/html.");
      }
      if (finalUrl.origin !== originUrl.origin) {
        addError(errors, route.path, "The route redirected away from the approved Pages origin.");
      }
      const html = await response.text();

      if (route.booking) {
        for (const marker of route.required) {
          if (!html.includes(marker)) addError(errors, route.path, "Missing expected booking marker: " + marker);
        }
        const endpoint = html.match(/const ENDPOINT\s*=\s*["']([^"']+)["']/)?.[1] || "";
        const approvedBookingProjectId = extractStringConstant(html, "APPROVED_PUBLIC_BOOKING_PROJECT_ID");
        const expectedEndpoint = "/api/ram-clinics/public-booking";
        if (endpoint !== expectedEndpoint) {
          addError(errors, route.path, "The public booking endpoint does not use the approved same-origin Worker route.");
        }
        if (!approvedBookingProjectId) {
          addError(errors, route.path, "The public booking endpoint project allowlist is empty or missing.");
        } else if (approvedBookingProjectId !== expectedProjectId) {
          addError(errors, route.path, "The public booking project allowlist does not match the approved project ID.");
        }
        const bookingGuardIndex = html.indexOf("if (!approvedHost || endpointIsTestOnly || !endpointMatchesApprovedProject)");
        const endpointRequestIndex = html.indexOf("fetch(ENDPOINT");
        if (bookingGuardIndex < 0 || endpointRequestIndex < 0 || bookingGuardIndex > endpointRequestIndex) {
          addError(errors, route.path, "The public booking host/project fail-closed guard is missing or runs after the endpoint request.");
        }
        if (!html.includes('const readinessResponse = await fetch("/api/ram-clinics/health"')
          || !html.includes('readinessBody.readinessScope !== "live"')
          || !html.includes("readinessBody.liveFirestoreVerified !== true")
          || !html.includes("readinessBody.bookingReady !== true")) {
          addError(errors, route.path, "Public booking does not require live Firestore verification; configuration-only health must not enable submissions.");
        }
      } else if (route.accountDeletion) {
        for (const marker of route.required) {
          if (!html.includes(marker)) {
            addError(errors, route.path, "Missing expected account deletion marker: " + marker);
          }
        }
      } else {
        validateClientPage({ route, html, expectedProjectId, errors });
      }

      return { path: route.path, name: route.name, status: response.status, contentType: response.headers?.get?.("content-type") || "" };
    } catch (error) {
      addError(errors, route.path, "Fetch failed: " + (error instanceof Error ? error.message : String(error)));
      return { path: route.path, name: route.name, status: null, contentType: "" };
    }
  }));

  checkedPages.push(...pages);
  return { ok: errors.length === 0, checkedPages, errors };
}

async function main() {
  const baseUrl = readArg("--base-url")
    || process.env.RAM_CLINICS_PAGES_BASE_URL
    || "https://ram-clinics-ui.pages.dev/";
  const expectedProjectId = readArg("--expected-project-id")
    || process.env.RAM_CLINICS_EXPECTED_PRODUCTION_PROJECT_ID
    || "";

  const result = await verifyDeployedPages({ baseUrl, expectedProjectId });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error("RAM CLINICS Pages release verification failed:", error);
    process.exitCode = 1;
  });
}
