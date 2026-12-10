import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const publicRoot = resolve(fileURLToPath(new URL("../../public", import.meta.url)));
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function startPublicServer() {
  const server = createServer((request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url || "/", "http://127.0.0.1").pathname);
    } catch {
      response.writeHead(400).end("Bad request");
      return;
    }
    if (pathname === "/") pathname = "/index.html";
    const filePath = resolve(publicRoot, "." + pathname);
    if (filePath !== publicRoot && !filePath.startsWith(publicRoot + sep)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    if (!existsSync(filePath)) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }
    response.writeHead(200, {
      "content-type": mimeTypes[extname(filePath)] || "application/octet-stream",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(readFileSync(filePath));
  });
  return server;
}

async function run() {
  const server = startPublicServer();
  let browser;
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address === "object" && address.port);

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ serviceWorkers: "block" });
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));

    await page.goto("http://127.0.0.1:" + address.port + "/", { waitUntil: "domcontentloaded" });
    await page.locator("#ramLoginMessage").waitFor({ state: "visible", timeout: 15000 });
    await page.waitForFunction(
      () => document.querySelector("#ramLoginMessage")?.textContent?.includes("نسخة معاينة غير متصلة ببيانات العيادة الحقيقية"),
      undefined,
      { timeout: 15000 }
    );

    assert.match(await page.title(), /^RAM CLINICS\s*\|/i, "Pages entrypoint should identify RAM CLINICS");
    assert.equal(await page.locator("#ramLoginSubmit").isDisabled(), true,
      "an unapproved Pages preview host must not allow production sign-in");
    assert.match(await page.locator("#ramLoginMessage").innerText(),
      /لا تستخدمي بيانات دخول حقيقية هنا/,
      "preview should explicitly warn against entering real credentials");

    const drawerButton = page.locator(".hamburger-btn").first();
    if (await drawerButton.count()) {
      await drawerButton.click();
      await page.locator("#tabSettings").waitFor({ state: "visible", timeout: 5000 });
      assert.ok(await page.locator("#tabSettings").isVisible(),
        "settings navigation must exist in the reviewed Pages entrypoint");
    } else {
      throw new Error("Pages entrypoint is missing the main navigation control.");
    }

    assert.ok(pageErrors.every(message => message.includes("Blocked Firebase production initialization on unapproved hostname: 127.0.0.1")),
      "the only browser module error should be the expected production-Firebase host guard");
    console.log("Public Pages browser smoke passed: correct app title, settings navigation, and production Firebase sign-in blocked on an unapproved preview host.");
  } finally {
    try { await browser?.close(); } catch {}
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
