import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright-core";
import { createAppServer } from "../packages/server/src/app.js";
import { PalmaDb } from "../packages/server/src/db.js";
import { seedCc0LinguaLibre } from "../packages/server/src/seed.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const TEST_VIDEO = "/home/binoui/Projects/insigne-pose-lab/clips/accueil.webm";

function findChromiumExecutable(): string {
  const candidates = [
    "/home/binoui/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error("No Chromium binary found on this machine.");
}

async function main() {
  assert.ok(fs.existsSync(TEST_VIDEO), `Missing test video at ${TEST_VIDEO}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "palma-e2e-"));
  const dbPath = path.join(tmpDir, "e2e.sqlite");
  const db = new PalmaDb(dbPath);
  const seedRes = seedCc0LinguaLibre(db);
  assert.equal(seedRes.inserted, 18, "Expected 18 seeded CC0 clips");

  const server = createAppServer(db, {
    staticDir: path.join(ROOT, "packages", "web", "dist"),
    wasmDir: path.join(ROOT, "node_modules", "@mediapipe", "tasks-vision", "wasm"),
    modelsDir: path.join(ROOT, "packages", "web", "public", "models"),
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`E2E server listening at ${baseUrl}`);

  const browser = await chromium.launch({
    executablePath: findChromiumExecutable(),
    headless: true,
    args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader"],
  });

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const allPosts: { url: string; bytes: number; text: string }[] = [];

  try {
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await mobileCtx.newPage();

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(`[mobile] ${msg.text()}`);
    });
    page.on("pageerror", (err) => pageErrors.push(`[mobile] ${err.message}`));
    page.on("request", (req) => {
      if (req.method() !== "GET" && req.method() !== "HEAD" && req.method() !== "OPTIONS") {
        const text = req.postData() ?? "";
        allPosts.push({ url: req.url(), bytes: Buffer.byteLength(text, "utf8"), text });
      }
    });

    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector(".word-link");
    const initialEntries = await page.locator(".word-link").count();
    assert.equal(initialEntries, 18, "Homepage should list 18 playable LSF entries");

    await page.locator(".word-link").first().click();
    await page.waitForSelector("#dict-player canvas");
    assert.match(page.url(), /\/dict\/LSF\/[^/]+$/, "Clicking a word must navigate to /dict/LSF/<word>");

    const nonTransparentPixels = await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>("#dict-player canvas");
      if (!c || c.width === 0 || c.height === 0) return 0;
      const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let count = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) count++;
      return count;
    });
    assert.ok(nonTransparentPixels > 500, `Avatar canvas should draw visible pixels, got ${nonTransparentPixels}`);

    // Learner word page carries no voting booth; it shows a review status instead.
    assert.equal(await page.locator("#btn-vote-valid").count(), 0, "Word page must not show vote buttons");
    assert.equal(await page.locator(".trust-line").count(), 1, "Word page must show the review status line");
    const extractorText = await page.locator(".infobox").innerText();
    assert.ok(!extractorText.includes("[object Object]"), "Attribution must not show [object Object]");

    await page.locator(".back-link").click();
    await page.waitForSelector(".word-link");
    assert.equal(new URL(page.url()).pathname, "/dict/LSF", "Word page back link must lead to /dict/LSF");

    await page.selectOption("#home-lang", "all");
    await page.waitForURL((u) => u.pathname === "/dict");
    await page.goBack();
    await page.waitForURL((u) => u.pathname === "/dict/LSF");
    assert.equal(await page.locator("#home-lang").inputValue(), "fsl", "Back button must restore the LSF filter");

    await page.goto(`${baseUrl}/dict/lsf/Au_Revoir`, { waitUntil: "networkidle" });
    await page.waitForSelector("#dict-player canvas");
    assert.equal(new URL(page.url()).pathname, "/dict/LSF/au_revoir", "Non-canonical dict URLs must canonicalize");
    assert.equal((await page.locator("#page-title").innerText()).toLowerCase(), "au revoir");

    // Theme menu: System -> Light -> Dark while avatar stage stays #F6F3EC.
    await page.click("#menu-toggle");
    await page.click('[data-theme-choice="light"]');
    const lightColors = await page.evaluate(() => ({
      bodyBg: getComputedStyle(document.body).backgroundColor,
      stageBg: getComputedStyle(document.querySelector(".avatar-stage")!).backgroundColor,
      stored: localStorage.getItem("palma-theme"),
    }));
    assert.equal(lightColors.stored, "light");
    assert.equal(lightColors.bodyBg, "rgb(246, 243, 236)", "Light mode body must be #F6F3EC");
    assert.equal(lightColors.stageBg, "rgb(246, 243, 236)", "Avatar stage must stay #F6F3EC in light mode");

    await page.click('[data-theme-choice="dark"]');
    await page.keyboard.press("Escape");
    const darkColors = await page.evaluate(() => ({
      bodyBg: getComputedStyle(document.body).backgroundColor,
      stageBg: getComputedStyle(document.querySelector(".avatar-stage")!).backgroundColor,
      stored: localStorage.getItem("palma-theme"),
    }));
    assert.equal(darkColors.stored, "dark");
    assert.equal(darkColors.bodyBg, "rgb(11, 15, 20)", "Dark mode body must be #0B0F14");
    assert.equal(darkColors.stageBg, "rgb(246, 243, 236)", "Avatar stage must stay #F6F3EC in dark mode");

    await page.click(".back-link");
    await page.waitForSelector("#dict-search");
    assert.equal(new URL(page.url()).pathname, "/dict/LSF", "Back link must return to the LSF index");

    // Missing-word search + Request flow.
    await page.fill("#dict-search", "avocat");
    await page.waitForSelector("#btn-request-sign");
    await page.click("#btn-request-sign");
    await page.waitForSelector(".toast.ok");
    const reqNotice = await page.locator(".toast.ok").innerText();
    assert.match(reqNotice, /avocat/i);

    // Sign in as contributor A.
    await page.click("#btn-open-auth");
    await page.fill("#auth-handle", "e2e_signer");
    await page.click("#btn-auth-submit");
    await page.waitForSelector('#menu-toggle:has-text("@e2e_signer")');

    // Navigate to Contribute (Prompt Queue) and confirm "avocat" surfaced at the top.
    await page.locator('.bottom-nav [data-route="/contribute"]').click();
    await page.waitForSelector("#active-prompt");
    const topPromptText = await page.locator("#active-prompt").innerText();
    assert.match(topPromptText, /Avocat/i, "Requested word avocat must surface at top of Prompt Queue");

    // Configure session consent & region, extract real video locally in browser.
    await page.fill("#sub-region", "Toulouse");
    await page.check("#chk-adult");
    await page.check("#chk-privacy");
    await page.check("#chk-license");

    const t0 = Date.now();
    await page.setInputFiles("#sub-file", TEST_VIDEO);
    await page.waitForSelector("#extract-metrics", { timeout: 60000 });
    const wallMs = Date.now() - t0;
    const metricsText = (await page.locator("#extract-metrics").innerText()).trim();
    console.log(`Browser MediaPipe metrics (${wallMs} ms wall): ${metricsText}`);
    assert.match(metricsText, /Hand tracking while in view: right hand (\d+%|not in view)/);

    const subRespPromise = page.waitForResponse((r) => r.url().endsWith("/api/submissions") && r.status() === 201);
    await page.click("#btn-publish");
    const subResp = await subRespPromise;
    const createdSub = ((await subResp.json()) as { submission: { id: string; word: string } }).submission;
    assert.equal(createdSub.word.toLowerCase(), "avocat");

    await page.waitForSelector(".toast.ok");

    // Assert zero video bytes across ALL outbound mutation requests.
    const subPosts = allPosts.filter((p) => p.url.endsWith("/api/submissions"));
    assert.equal(subPosts.length, 1, "Expected exactly 1 POST /api/submissions");
    for (const req of allPosts) {
      assert.ok(req.bytes < 250 * 1024, `Outbound payload too large: ${req.bytes} bytes to ${req.url}`);
      assert.ok(!req.text.includes("data:video"), `Found data:video in ${req.url}`);
      assert.ok(!req.text.includes("videoBase64"), `Found videoBase64 in ${req.url}`);
    }
    console.log(`Uploaded pose payload size: ${(subPosts[0]!.bytes / 1024).toFixed(1)} KB`);

    // Verify self-vote is hidden in UI on the dedicated word page and rejected with 403 at API boundary.
    await page.locator('.bottom-nav [data-route="/"]').click();
    await page.fill("#dict-search", "avocat");
    await page.waitForSelector(".word-link");
    await page.locator(".word-link").first().click();
    await page.waitForSelector("#btn-withdraw-sub");
    assert.equal(await page.locator(".trust-link").count(), 0, "Own submission must not invite a review");

    const contributorToken = await page.evaluate(() => {
      const raw = localStorage.getItem("palma-session");
      return raw ? (JSON.parse(raw) as { token: string }).token : "";
    });
    const selfVoteRes = await fetch(`${baseUrl}/api/submissions/${createdSub.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${contributorToken}` },
      body: JSON.stringify({ verdict: "valid" }),
    });
    assert.equal(selfVoteRes.status, 403, "API must reject self-vote with 403");

    // Second browser context at desktop 1280x800 as reviewer B.
    const desktopCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const desktopPage = await desktopCtx.newPage();
    desktopPage.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(`[desktop] ${msg.text()}`);
    });
    desktopPage.on("pageerror", (err) => pageErrors.push(`[desktop] ${err.message}`));

    await desktopPage.goto(baseUrl, { waitUntil: "networkidle" });
    await desktopPage.waitForSelector(".desktop-nav");
    assert.equal(await desktopPage.locator(".desktop-nav").isVisible(), true, "Desktop nav must be visible at 1280x800");

    await desktopPage.click("#btn-open-auth");
    await desktopPage.fill("#auth-handle", "e2e_reviewer");
    await desktopPage.click("#btn-auth-submit");
    await desktopPage.waitForSelector('#menu-toggle:has-text("@e2e_reviewer")');

    // Reviewing is for self-declared signers: a fresh account is asked first.
    await desktopPage.locator('.desktop-nav [data-route="/vote"]').click();
    await desktopPage.waitForSelector("#btn-save-signs");
    assert.equal(await desktopPage.locator("#rev-valid").count(), 0, "Non-signers must not see verdict buttons");
    await desktopPage.click('[data-sign-lang="fsl"]');
    await desktopPage.click("#btn-save-signs");
    await desktopPage.waitForSelector("#rev-valid");
    const voteRespPromise = desktopPage.waitForResponse((r) => r.url().includes("/vote") && r.status() === 200);
    await desktopPage.click("#rev-valid");
    const voteResp = await voteRespPromise;
    const votedBody = (await voteResp.json()) as { submission: { votes: { valid: number } } };
    assert.equal(votedBody.submission.votes.valid, 1, "3-way valid vote must persist");

    await desktopPage.locator('.desktop-nav [data-route="/open-db"]').click();
    await desktopPage.waitForSelector(".code-block");
    await desktopCtx.close();

    // Contributor A withdraws their submission -> redirected to homepage, removed from public export.
    const withdrawRespPromise = page.waitForResponse((r) => r.url().includes("/withdraw") && r.status() === 200);
    await page.click("#btn-withdraw-sub");
    await page.click("#btn-withdraw-confirm");
    await withdrawRespPromise;
    await page.waitForSelector("#dict-search");

    const bundleRes = await fetch(`${baseUrl}/api/export/bundle.json?status=all`);
    assert.equal(bundleRes.status, 200);
    const bundle = (await bundleRes.json()) as {
      format: string;
      counts: { entries: number; submissions: number };
      entries: { word: string; submissions: Record<string, unknown>[] }[];
    };
    assert.equal(bundle.format, "palma-bundle/1");
    assert.equal(bundle.counts.entries, 18, "Withdrawn clip must not appear in public export");
    assert.equal(
      bundle.entries.some((e) => e.word.toLowerCase() === "avocat"),
      false,
      "Withdrawn avocat clip must be excluded from export",
    );
    for (const entry of bundle.entries) {
      for (const sub of entry.submissions) {
        assert.equal("consent" in sub, false, "Public export must strip private consent records");
      }
    }

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join("; ")}`);
    console.log(
      `E2E PASSED (mobile 390x844 + desktop 1280x800): light/dark themes verified with #F6F3EC stage, missing-word request surfaced in Prompt Queue, local MediaPipe extracted (${nonTransparentPixels} px), 0 video bytes uploaded, self-vote blocked (403), reviewer B declared LSF and 3-way vote persisted, withdraw removed clip from export, consent stripped, 0 console errors.`,
    );
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
