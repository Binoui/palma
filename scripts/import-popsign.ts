// Seed ASL clips from PopSign ASL v1.0 (Georgia Tech & DPAN, CC-BY-4.0).
//
//   npm run import:popsign                         # ASL starter words PopSign covers, 3 clips each
//   npm run import:popsign -- --signs hello,book --per-sign 5 --split val
//   npm run import:popsign -- --signs all          # all 250 PopSign signs
//
// Videos are streamed straight from the per-sign tar into headless Chromium memory and run
// through Palma's own browser extractor. Only pose JSON reaches the database; no video
// bytes are written to disk. Re-running is idempotent (keyed on the source file name).
// Set PALMA_CHROMIUM / PALMA_CHROMIUM_ARGS to override the browser binary or GPU flags.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import type { AccountId, PoseClip } from "@palma/core";
import { PalmaDb } from "../packages/server/src/db.js";
import { STARTER_CONCEPTS } from "../packages/server/src/seed.js";
import {
  POPSIGN_BASE_URL,
  POPSIGN_DATASET,
  POPSIGN_SPLITS,
  buildPopSignSubmission,
  handCoverage,
  popSignSourceKey,
  popSignTarUrl,
  popSignWord,
  readTarEntries,
  type PopSignSplit,
} from "../packages/server/src/popsign.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const CONTRIBUTOR = "seed_popsign" as AccountId;

const { values: args } = parseArgs({
  options: {
    signs: { type: "string", default: "starter" },
    "per-sign": { type: "string", default: "3" },
    split: { type: "string", default: "test" },
    "min-hands": { type: "string", default: "0.5" },
    "max-tries": { type: "string", default: "4" },
    db: { type: "string" },
    "dry-run": { type: "boolean", default: false },
  },
});

const perSign = Number(args["per-sign"]);
const minHands = Number(args["min-hands"]);
const maxTries = Number(args["max-tries"]);
const split = args.split as PopSignSplit;
if (!POPSIGN_SPLITS.includes(split)) throw new Error(`--split must be one of ${POPSIGN_SPLITS.join(", ")}`);
if (!(perSign >= 1) || !(minHands >= 0 && minHands <= 1) || !(maxTries >= 1)) {
  throw new Error("--per-sign and --max-tries must be >= 1, --min-hands in [0, 1]");
}
const dbPath = args.db ?? process.env.PALMA_DB ?? path.join(ROOT, "data", "palma.sqlite");

function findChromium(): string {
  for (const c of [
    process.env.PALMA_CHROMIUM,
    path.join(process.env.HOME ?? "", ".cache/ms-playwright/chromium-1228/chrome-linux64/chrome"),
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]) {
    if (c && fs.existsSync(c)) return c;
  }
  throw new Error("No Chromium found. Set PALMA_CHROMIUM to a Chrome/Chromium binary.");
}

async function listGlosses(): Promise<string[]> {
  const res = await fetch(`${POPSIGN_BASE_URL}/${POPSIGN_DATASET}/game/${split}/`);
  if (!res.ok) throw new Error(`PopSign listing failed: HTTP ${res.status}`);
  return [...(await res.text()).matchAll(/href="([a-z]+)\.tar/g)].map((m) => m[1]!);
}

async function resolveSigns(): Promise<string[]> {
  const available = await listGlosses();
  if (args.signs === "all") return available;
  if (args.signs === "starter") {
    const starter = new Set(STARTER_CONCEPTS.filter((c) => c.language === "ase").map((c) => c.word));
    return available.filter((g) => starter.has(popSignWord(g)));
  }
  const wanted = args.signs!.split(",").map((s) => s.trim().toLowerCase().replace(/\s+/g, "")).filter(Boolean);
  const missing = wanted.filter((g) => !available.includes(g));
  if (missing.length) throw new Error(`Not in PopSign ${split}: ${missing.join(", ")}`);
  return wanted;
}

async function main() {
  const signs = await resolveSigns();
  console.log(`PopSign ${split}: ${signs.length} sign(s), up to ${perSign} clip(s) each -> ${args["dry-run"] ? "(dry run)" : dbPath}`);

  const vite = await createServer({
    configFile: false,
    root: path.join(ROOT, "scripts", "popsign-harness"),
    publicDir: path.join(ROOT, "packages", "web", "public"),
    resolve: { alias: { "@palma/core": path.join(ROOT, "packages", "core", "src", "index.ts") } },
    server: { host: "127.0.0.1", port: 0, fs: { allow: [ROOT] } },
    logLevel: "warn",
  });
  await vite.listen();
  const baseUrl = vite.resolvedUrls!.local[0]!;

  const browser = await chromium.launch({
    executablePath: findChromium(),
    headless: true,
    // Hardware Vulkan is ~5x faster than SwiftShader; Chromium falls back to software if unavailable.
    args: (process.env.PALMA_CHROMIUM_ARGS ?? "--no-sandbox --enable-gpu --use-angle=vulkan --enable-features=Vulkan")
      .split(" ")
      .filter(Boolean),
  });
  const db = args["dry-run"] ? null : new PalmaDb(dbPath);
  const totals = { inserted: 0, existing: 0, lowHands: 0, failed: 0 };

  try {
    const page = await browser.newPage();
    const pending = new Map<string, Uint8Array>();
    await page.route("**/__popsign/*", async (route) => {
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()!);
      const body = pending.get(id);
      pending.delete(id);
      await (body ? route.fulfill({ status: 200, contentType: "video/mp4", body: Buffer.from(body) }) : route.abort());
    });
    await page.goto(baseUrl);
    await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 30000 });

    for (const gloss of signs) {
      const concept = STARTER_CONCEPTS.find((c) => c.language === "ase" && c.word === popSignWord(gloss));
      const res = await fetch(popSignTarUrl(split, gloss));
      if (!res.ok || !res.body) {
        console.warn(`  ${gloss}: download failed (HTTP ${res.status})`);
        totals.failed++;
        continue;
      }
      let accepted = 0;
      let tried = 0;
      // Node fetch bodies are async-iterable web streams; DOM typings just do not say so.
      for await (const entry of readTarEntries(res.body as unknown as AsyncIterable<Uint8Array>)) {
        if (!entry.name.endsWith(".mp4")) continue;
        const fileName = entry.name.split("/").pop()!;
        if (db?.hasSourceKey(popSignSourceKey(split, fileName))) {
          accepted++;
          totals.existing++;
          console.log(`  ${gloss}: already had ${fileName}`);
          if (accepted >= perSign) break;
          continue;
        }
        tried++;
        try {
          pending.set(fileName, entry.data);
          const out = (await page.evaluate((u) => (window as unknown as { extractClip: (u: string) => Promise<unknown> }).extractClip(u), `/__popsign/${encodeURIComponent(fileName)}`)) as {
            clip: PoseClip;
            extractor: string;
            timing: { delegate: string; msPerFrame: number; totalMs: number };
          };
          const coverage = handCoverage(out.clip);
          if (coverage < minHands) {
            console.log(`  ${gloss}: skip ${fileName} (hands tracked in ${Math.round(coverage * 100)}% of sign)`);
            totals.lowHands++;
          } else {
            const { input, sourceKey } = buildPopSignSubmission({
              gloss,
              split,
              fileName,
              extractor: out.extractor,
              clip: out.clip,
              sense: concept?.sense,
              pack: concept?.pack,
            });
            const created = db ? db.createSubmission(input, { contributorId: CONTRIBUTOR, sourceKey }).created : true;
            accepted++;
            if (created) totals.inserted++;
            else totals.existing++;
            const verb = !db ? "would add" : created ? "added" : "already had";
            console.log(`  ${gloss}: ${verb} ${fileName} (${out.clip.frames.length} frames, hands ${Math.round(coverage * 100)}%, ${(out.timing.totalMs / 1000).toFixed(1)}s ${out.timing.delegate})`);
          }
        } catch (err) {
          pending.delete(fileName);
          totals.failed++;
          console.warn(`  ${gloss}: failed ${fileName}: ${(err as Error).message.split("\n")[0]}`);
        }
        if (accepted >= perSign || tried >= perSign * maxTries) break; // cancels the rest of the tar download
      }
      if (accepted < perSign) console.warn(`  ${gloss}: only ${accepted}/${perSign} usable clip(s) in first ${tried}`);
    }
  } finally {
    await browser.close();
    await vite.close();
    db?.close();
  }

  console.log(
    `Done: ${totals.inserted} ${db ? "added" : "would be added"}, ${totals.existing} already present, ${totals.lowHands} skipped for weak hand tracking, ${totals.failed} failed.`,
  );
}

await main();
