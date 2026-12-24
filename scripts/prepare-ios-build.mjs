import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const publicRoot = resolve(repositoryRoot, "public");
const mobileRoot = resolve(repositoryRoot, "mobile/ios-shell");
const webOutput = resolve(mobileRoot, "www");
const excludedCloudflareFiles = new Set(["_worker.js", "_headers", "_redirects", "_routes.json", "ram-clinics-api.js"]);

const config = JSON.parse(await readFile(resolve(mobileRoot, "capacitor.config.json"), "utf8"));
if (config.appId !== "com.ramclinics.app" || config.appName !== "RAM CLINICS") {
  throw new Error("iOS shell identity must remain com.ramclinics.app / RAM CLINICS.");
}
if (config.server?.url !== "https://ram-clinics-ui.pages.dev") {
  throw new Error("The preview shell must target the approved RAM CLINICS Pages hostname.");
}

await rm(webOutput, { recursive: true, force: true });
await cp(publicRoot, webOutput, {
  recursive: true,
  filter(sourcePath) {
    if (sourcePath === publicRoot) return true;
    return !excludedCloudflareFiles.has(basename(sourcePath));
  },
});

const requiredFiles = [
  "index.html",
  "patient.html",
  "staff-request.html",
  "manager-signup.html",
  "ram-clinics-phone-utils.mjs",
  "manifest.json",
];
for (const relativePath of requiredFiles) {
  try {
    await readFile(resolve(webOutput, relativePath));
  } catch {
    throw new Error("iOS web payload is missing required file: " + relativePath);
  }
}
const assetsOutput = resolve(mobileRoot, "assets");
await mkdir(assetsOutput, { recursive: true });
await cp(resolve(publicRoot, "icon.svg"), resolve(assetsOutput, "icon.svg"));

const mainHtml = await readFile(resolve(webOutput, "index.html"), "utf8");
if (!mainHtml.includes('projectId: "ram-clinics-f55dd"')) {
  throw new Error("Refusing to package a client entrypoint that does not target the approved Firebase project.");
}
if (await fileExists(resolve(webOutput, "_worker.js"))
  || await fileExists(resolve(webOutput, "ram-clinics-api.js"))) {
  throw new Error("Cloudflare Worker and backend implementation files must not be copied into the iOS web payload.");
}

async function fileExists(path) {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

console.log("Prepared RAM CLINICS iOS web payload; native preview opens https://ram-clinics-ui.pages.dev.");
console.log("This is an unsigned simulator preview build, not a device-installable IPA or App Store release.");
