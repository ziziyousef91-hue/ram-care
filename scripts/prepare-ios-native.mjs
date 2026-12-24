import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const appRoot = resolve(repositoryRoot, "mobile/ios-shell/ios/App/App");
const projectPath = resolve(repositoryRoot, "mobile/ios-shell/ios/App/App.xcodeproj/project.pbxproj");
const appDelegatePath = resolve(appRoot, "AppDelegate.swift");
const googlePlistPath = resolve(appRoot, "GoogleService-Info.plist");

const appDelegate = await readFile(appDelegatePath, "utf8");
let updatedDelegate = appDelegate;
// Messaging 8.7.0 receives remote notifications through a NotificationCenter
// bridge. It does not expose the static handler used by newer plugin releases.
updatedDelegate = updatedDelegate.replace(/^import FirebaseMessagingPlugin\r?\n/gm, "");
if (!updatedDelegate.includes("RAM CLINICS Firebase Messaging bridge")) {
  const classClose = updatedDelegate.lastIndexOf("}");
  if (classClose < 0) throw new Error("Could not locate the AppDelegate class closing brace.");
  const bridge = `
    // RAM CLINICS Firebase Messaging bridge (Capacitor Firebase Messaging 8.7.0).
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any], fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        NotificationCenter.default.post(
            name: Notification.Name.init("didReceiveRemoteNotification"),
            object: completionHandler,
            userInfo: userInfo
        )
    }
`;
  updatedDelegate = updatedDelegate.slice(0, classClose) + bridge + updatedDelegate.slice(classClose);
}
await writeFile(appDelegatePath, updatedDelegate, "utf8");

const debugEntitlements = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>aps-environment</key>
  <string>development</string>
</dict>
</plist>
`;
const releaseEntitlements = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>aps-environment</key>
  <string>production</string>
</dict>
</plist>
`;
await writeFile(resolve(appRoot, "App.Debug.entitlements"), debugEntitlements, "utf8");
await writeFile(resolve(appRoot, "App.Release.entitlements"), releaseEntitlements, "utf8");

let googlePlistPresent = false;
try {
  const googlePlist = await readFile(googlePlistPath, "utf8");
  const valueFor = key => {
    const match = googlePlist.match(new RegExp("<key>" + key + "</key>\\s*<string>([^<]+)</string>"));
    return match?.[1]?.trim() ?? null;
  };
  if (valueFor("BUNDLE_ID") !== "com.ramclinics.app") {
    throw new Error("GoogleService-Info.plist BUNDLE_ID must be com.ramclinics.app.");
  }
  if (valueFor("PROJECT_ID") !== "ram-clinics-f55dd") {
    throw new Error("GoogleService-Info.plist PROJECT_ID must be ram-clinics-f55dd.");
  }
  googlePlistPresent = true;
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}

let project = await readFile(projectPath, "utf8");
const ids = {
  debug: "A11CE0000000000000000001",
  release: "A11CE0000000000000000002",
  googleRef: "A11CE0000000000000000003",
  googleBuild: "A11CE0000000000000000004",
};

const buildFileEntries = googlePlistPresent
  ? `\t\t${ids.googleBuild} /* GoogleService-Info.plist in Resources */ = {isa = PBXBuildFile; fileRef = ${ids.googleRef} /* GoogleService-Info.plist */; };\n`
  : "";
project = project.replace("/* Begin PBXBuildFile section */\n", "/* Begin PBXBuildFile section */\n" + buildFileEntries);

const fileReferenceEntries =
  `\t\t${ids.debug} /* App.Debug.entitlements */ = {isa = PBXFileReference; lastKnownFileType = text.plist.entitlements; path = App.Debug.entitlements; sourceTree = "<group>"; };\n` +
  `\t\t${ids.release} /* App.Release.entitlements */ = {isa = PBXFileReference; lastKnownFileType = text.plist.entitlements; path = App.Release.entitlements; sourceTree = "<group>"; };\n` +
  (googlePlistPresent
    ? `\t\t${ids.googleRef} /* GoogleService-Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = "GoogleService-Info.plist"; sourceTree = "<group>"; };\n`
    : "");
project = project.replace("/* Begin PBXFileReference section */\n", "/* Begin PBXFileReference section */\n" + fileReferenceEntries);

const infoReference = "504EC3131FED79650016851F /* Info.plist */,";
if (!project.includes(infoReference)) throw new Error("Unexpected Xcode project: App group Info.plist reference was not found.");
const groupAdditions =
  `\t\t\t\t${ids.debug} /* App.Debug.entitlements */,\n` +
  `\t\t\t\t${ids.release} /* App.Release.entitlements */,\n` +
  (googlePlistPresent ? `\t\t\t\t${ids.googleRef} /* GoogleService-Info.plist */,\n` : "");
project = project.replace(infoReference, infoReference + "\n" + groupAdditions.trimEnd());

if (googlePlistPresent) {
  const resourcesStart = "504EC3021FED79650016851F /* Resources */ = {";
  const resourcesIndex = project.indexOf(resourcesStart);
  if (resourcesIndex < 0) throw new Error("Unexpected Xcode project: Resources build phase was not found.");
  const filesMarker = "files = (";
  const filesIndex = project.indexOf(filesMarker, resourcesIndex);
  if (filesIndex < 0) throw new Error("Unexpected Xcode project: Resources file list was not found.");
  const insertAt = filesIndex + filesMarker.length;
  project = project.slice(0, insertAt) +
    `\n\t\t\t\t${ids.googleBuild} /* GoogleService-Info.plist in Resources */,` +
    project.slice(insertAt);
}

const pushCapability = "SystemCapabilities = { com.apple.Push = { enabled = 1; }; };";
if (!project.includes("SystemCapabilities = { com.apple.Push")) {
  const provisioningStyle = "ProvisioningStyle = Automatic;";
  if (!project.includes(provisioningStyle)) throw new Error("Unexpected Xcode project: target provisioning settings were not found.");
  project = project.replace(provisioningStyle, provisioningStyle + "\n\t\t\t\t\t\t" + pushCapability);
}

const bundleIdentifierLine = "PRODUCT_BUNDLE_IDENTIFIER = com.ramclinics.app;";
const bundleIdentifierCount = project.split(bundleIdentifierLine).length - 1;
if (bundleIdentifierCount !== 2) {
  throw new Error("Expected exactly two RAM CLINICS app build configurations; found " + bundleIdentifierCount + ".");
}
const projectLines = project.split("\n");
let configuredBuildCount = 0;
for (let index = 0; index < projectLines.length; index += 1) {
  if (projectLines[index].trim() !== bundleIdentifierLine) continue;
  const entitlementPath = configuredBuildCount === 0
    ? "App/App.Debug.entitlements"
    : "App/App.Release.entitlements";
  projectLines[index] += "\n\t\t\t\tCODE_SIGN_ENTITLEMENTS = " + entitlementPath + ";";
  configuredBuildCount += 1;
}
if (configuredBuildCount !== 2) {
  throw new Error("Could not configure Debug and Release APNs entitlements.");
}
project = projectLines.join("\n");
await writeFile(projectPath, project, "utf8");

if (googlePlistPresent) {
  console.log("Configured the iOS Firebase plist for com.ramclinics.app / ram-clinics-f55dd.");
} else {
  console.warn("::warning::GoogleService-Info.plist is missing. iOS builds will compile, but Firebase Messaging cannot register until the RAM_CLINICS_IOS_GOOGLE_SERVICE_INFO_PLIST_BASE64 secret is configured.");
}
console.log("Configured the native Firebase Messaging AppDelegate bridge and Push Notifications capability.");
