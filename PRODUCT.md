# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Mobile-first web app (`packages/web`, Vite + TypeScript, no UI framework). Verified at 390×844 and 1280×800.

## Users

**Primary: hearing learners.** People learning a sign language who look up a word, usually on a phone, and need to see it signed clearly enough to reproduce it: handshape, orientation, location, movement, and facial expression.

**Supporting audiences (confirmed, not primary):**
- Deaf and fluent signers who record clips and vote on them. The dictionary only grows and stays correct because of them, and they are the authority on what a sign is.
- Researchers and developers who download the open pose dataset (JSON/NDJSON bundles, REST API).

## Product Purpose

Palma is an open, multi-sign-language pose dictionary. A learner searches a word, gets a page for it, and watches an ink-drawn robot avatar sign it at adjustable speed and angle, with regional variants side by side. Contributors record signs in their browser; MediaPipe Holistic extracts body, hand, and face landmarks locally, and only compact pose JSON is published under an open license.

Success: a learner finds the word, understands the sign well enough to reproduce it, and trusts that it was checked by signers. Missing words turn into requests that contributors can fill.

## Positioning

Privacy-preserving open pose data is the mechanism; community validation is how quality is kept.

- Raw video never leaves the contributor's browser. Only pose landmarks are published, so contributors aren't exposed by face video and the dataset is free to reuse.
- Every clip carries an SPDX license (CC0, CC-BY, CC-BY-SA) and attribution, and public exports exclude withdrawn clips and private consent records.
- Signers vote on every clip (valid / avatar glitch / wrong sign). Regional variants coexist as peers. The question is "is this valid for this sense and region", never "which single sign wins".

Video dictionaries can't claim the first two, and editorially curated dictionaries can't claim the third.

## Operating Context

- **Lookup:** homepage search with a language selector, Wikipedia-style `/dict/:lang/:word` word pages (e.g. `/dict/LSF/avion`), A–Z index, starter packs (greetings, everyday, food, places, questions).
- **Contribute:** Rapid Record on `/contribute`. Set language, region, license, and consent once per session, then record clips of up to 8 s (or pick a local video file), review locally, and publish pose only.
- **Validate:** a single-card queue on `/vote` that skips your own clips and clips you already voted on.
- **Data:** `/open-db` shows counts and pack progress, bundle downloads, and API examples.
- Lightweight passwordless handle accounts (Bearer token) exist to block self-voting, not to build profiles.
- **Validation is for signers.** Decided 2026-12-07: accounts carry a self-declared "I sign <language> fluently" flag, asked once and without gatekeeping. Only self-declared signers see the review queue and cast validity votes. Word pages are for learning and never show a voting booth or live vote counts.

## Capabilities and Constraints

- Ten sign languages are modeled: LSF, ASL, BSL, DGS, LSFB, LSF-CH, LSQ, LSE, LIS, JSL. The current seed is LSF-first, with ASL clips imported from PopSign.
- Clip status machine: `pending` → `verified` / `flagged`. `withdrawn` is terminal. Contributors can withdraw their own clips.
- Never upload, store, or log raw video or image frames.
- Never include content from non-openly-licensed dictionaries. Seed clips come only from CC0 Lingua Libre and CC-BY-4.0 PopSign ASL v1.0.
- Missing-word searches increment a request count without adding unplayable entries to the dictionary.
- The avatar stage is a canvas renderer (`drawFigure` in `@palma/core`), not video. It draws a quiet stone-toned ink robot on a paper stage, with landmark-driven eyebrows, eyes, and mouth and high-contrast gloves so handshape and orientation stay readable.
- Open decision: interface localization (see Accessibility & Inclusion). The UI is currently single-language.

## Brand Commitments

- Name: **Palma**.
- **Deaf-led framing.** Sign languages are full languages, not aids or gestures. Deaf signers are the authority on correctness. Copy never casts Deaf people as a "help" audience or sign language as a disability accommodation.
- Licensing and attribution are shown for every clip. Credit is part of the product, not fine print.

## Evidence on Hand

- Starter-pack concepts and CC0 Lingua Libre seed clips (`packages/server/src/seed.ts`).
- CC-BY-4.0 PopSign ASL v1.0 seed clips (`npm run import:popsign`, `scripts/import-popsign.ts`).
- Real pose data and live extraction in the browser (`packages/web/src/extractor.ts`).
- No user counts, testimonials, partner organizations, press, or accuracy benchmarks exist. Future work must not invent them.

## Product Principles

1. **The sign is the content.** Every lookup surface exists to get a learner to a legible, replayable sign fast.
2. **Privacy is structural, not a setting.** Designs never imply that video is uploaded or kept, and never add flows that would require it.
3. **Signers decide.** Validation, variants, and corrections defer to the community. Uncertainty (pending, flagged) is shown honestly, not hidden.
4. **Open by default, credited always.** Data access and attribution are first-class, not buried.
5. **Works on the phone in your hand.** Low- and mid-range mobile devices are the baseline for both learning and recording.

## Accessibility & Inclusion

- **WCAG 2.2 AA** across the app, in both light and dark themes. 44 px minimum touch targets.
- **Low-end phones are first-class.** Recording, extraction, and playback must stay usable on mid/low-end mobile hardware. 390 px layouts are primary, not a fallback.
- **Multilingual UI is a commitment.** The interface must be localizable to the spoken languages paired with the supported sign languages (fr, en, de, es, it, ja). Avoid layouts and copy that break with longer strings, and keep text out of images.
- Sign language content must never depend on audio.
