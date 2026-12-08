# Agent Handoff — Palma

Palma is an open, multi-sign-language pose dictionary. Raw video stays in the contributor's browser; MediaPipe Holistic extracts body, hand, and face landmarks locally, and only compact pose JSON is published.

Read [DESIGN.md](/home/binoui/Projects/palma/DESIGN.md) for the Editorial Lexicon theme tokens, domain model, state machine, and route spec.

## Workspace layout

- `packages/core` (`@palma/core`): domain types, boundary parsers, three-way vote state machine, TypeScript port of `clean.py` (`cleanRawCapture`), and canvas avatar renderer (`drawFigure`).
- `packages/server` (`@palma/server`): Node 22 HTTP + `node:sqlite` REST API (`data/palma.sqlite`), idempotent starter-pack + CC0 Lingua Libre seed (`src/seed.ts`), PopSign ASL CC-BY-4.0 import helpers (`src/popsign.ts`), Bearer session auth, self-declared signer gate on validation (`/api/account`), anti-self-vote, withdrawal, and consent-stripped JSON/NDJSON bundle exports.
- `packages/web` (`@palma/web`): Vite mobile-first Editorial Lexicon web app (Light, Dark, and System themes; `#F6F3EC` paper avatar stage; Wikipedia-style `/` homepage and `/dict/:lang/:word` word pages (e.g. `/dict/LSF/avion`); Rapid Record `/contribute`; signer-only three-way `/vote` review queue; `/open-db`; `/about` statement of intent).
- `scripts/import-popsign.ts` (+ `scripts/popsign-harness/`): streams PopSign ASL v1.0 clips from signdata.cc.gatech.edu into headless Chromium, runs the web app's own extractor, and seeds ASL submissions with CC-BY-4.0 attribution. Idempotent; video stays in memory.
- `scripts/verify-e2e.ts`: Playwright E2E harness covering mobile `390x844` and desktop `1280x800`, light/dark theme checks, missing-word request flow, in-browser MediaPipe extraction, pose-only network boundary, anti-self-vote, withdrawal, and export checks.

## Commands

```bash
npm run build
npm test
npm run seed
npm run import:popsign   # -- --signs hello,book --per-sign 3 --split test | --signs all
npm run verify:e2e
node packages/server/dist/index.js
```

Requires Node 22.5+ (`node:sqlite`).

## Rules

- Keep raw video local in the browser. Never upload, store, or log raw video or image frames.
- Never include ELIX-site content or non-open-licensed dictionary scrapes. Seed data comes only from openly licensed sources: CC0 Lingua Libre (LSF) and CC-BY-4.0 PopSign ASL v1.0 (Georgia Tech & DPAN). Never add NC/ND or scraped datasets (WLASL, MS-ASL, How2Sign, ASL-LEX, Signbanks, Spread the Sign).
- Never include private consent records or withdrawn clips in public exports.
- Leave `/home/binoui/Projects/insigne` and `/home/binoui/Projects/insigne-pose-lab` untouched unless explicitly asked.
- Do not commit unless the owner asks.

## Preview deployment

Tailnet-only preview runs on `alfred` as user service `palma.service` on `127.0.0.1:3410`, proxied at `https://alfred.tail026bc8.ts.net:8445` via Tailscale Serve.
