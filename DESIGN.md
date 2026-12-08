# Palma design specification

This document is the reference specification for the Palma web application and backend in `/home/binoui/Projects/palma`.

## Visual direction and theme system

Palma uses the **Editorial Lexicon** layout. Pages present signs as a clear public reference dictionary with serif entry titles and clean sans-serif controls.

The app supports three theme choices persisted in `localStorage` under `palma-theme`: **System** (default), **Light**, and **Dark**. They sit as three pressed-state chips inside the top-bar menu (summary reads **Theme** when signed out, **@handle** when signed in), so the top bar stays one row on a phone.

### Color tokens

| Token | Light mode (archival paper) | Dark mode (Night Studio) | Role |
|---|---|---|---|
| `--bg` | `#F6F3EC` | `#0B0F14` | Page background |
| `--surface` | `#FFFFFF` | `#121923` | Cards, inputs, navigation bar |
| `--surface-2` | `#EDE8DC` | `#182230` | Secondary pills, progress tracks |
| `--border` | `rgba(22, 27, 34, 0.14)` | `rgba(244, 241, 234, 0.14)` | Hairlines and card borders |
| `--field-border` | `#857F72` | `#66717F` | Input and select outlines, at least 3:1 against every surface (WCAG 1.4.11) |
| `--text` | `#161B22` | `#F4F1EA` | Primary ink |
| `--muted` | `#5A6473` | `#96A3B5` | Secondary metadata and credits |
| `--accent` | `#0F6292` | `#26B5F0` | Active navigation, primary actions |
| `--accent-fg` | `#FFFFFF` | `#06121C` | Text on `--accent` |
| `--ok` | `#1D7A42` | `#6FD08C` | Valid sign verdict and verified badge |
| `--warn` | `#9A6B00` | `#F6D32D` | Avatar glitch verdict and channel chips |
| `--bad` | `#B83333` | `#F26B6B` | Wrong sign verdict and errors |
| `--ok-ink` / `--warn-ink` / `--bad-ink` | `#16633A` / `#7A5300` / `#A12B2B` | same as base hue | Text on tinted status fills (badges, verdict buttons, notices); each clears 4.5:1 on its tint |
| `--on-bad` | `#FFFFFF` | `#1A0505` | Text on solid `--bad-ink` (error toast) |
| `--focus` | `#0F6292` | `#26B5F0` | 2 px `:focus-visible` ring |
| `--stage-bg` | `#F6F3EC` | `#F6F3EC` | Avatar canvas frame in both themes |
| `--stage-line` | `rgba(22, 27, 34, 0.16)` | same | Stage outline (the stage is paper in both themes) |

The avatar stage always uses `#F6F3EC` paper in both light and dark modes so the ink-drawn stone robot and its white-palm, charcoal-back gloves keep constant legibility. Eyebrows, eyelid-aperture eyes, and the mouth are drawn in ink from the face landmarks so non-manual grammar stays readable.

### Typography

- Display headings and entry words use `Georgia, "Times New Roman", serif`.
- UI chrome, forms, controls, and metadata use `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`.
- Code and API endpoints use `ui-monospace, SFMono-Regular, Menlo, monospace`.
- Touch targets keep a minimum height of 44 px on mobile (`--tap`), including player chips, the scrubber, related-word pills, checkbox rows, and infobox links.
- Bottom-nav labels wrap rather than truncate, for longer translations. The page padding and the `/vote` verdict dock follow the nav's measured height (`--nav-h`, set from `syncNavHeight`).
- Placeholders use `--muted`, text selection is tinted from `--accent`, and `color-scheme` follows the active theme.

### Feedback and states

- Transient feedback is a single toast above the bottom navigation (above the verdict dock on `/vote`), rendered outside the re-rendered app in a polite live region; errors use `role="alert"` and stay until dismissed. Pages never print status banners at the top.
- Re-renders restore focus to the same control; route changes move focus to the page heading (`#page-title`).
- The sign-in modal is a native `<dialog>` (focus trap and Esc for free).
- Status vocabulary for learners: **Awaiting review**, **Verified**, **Flagged**. The homepage index shows only the Verified badge, with a one-line legend.

## Core domain model

Five domain types organize the database and API in `packages/core/src/types.ts`.

1. **Concept and Pack.** Curated starter concepts belong to named packs (`greetings`, `everyday`, `food`, `places`, `questions`) with a priority tier (`1` for Starter Core, `2` for Everyday).
2. **Lexeme (`entries` table).** Pairs a sign language (`SignLanguageCode`), canonical NFC lowercase `word`, short `sense` disambiguation, optional `pack`, and integer `requestCount`. Missing-word searches increment `requestCount` without polluting the playable dictionary list.
3. **SignClip (`submissions` table).** One normalized `palma-pose/1` animation attached to a Lexeme. Carries `region`, `contributorId`, `author`, `license` (`CC0-1.0`, `CC-BY-4.0`, `CC-BY-SA-4.0`), `licenseUrl`, `attribution`, `consent` (kept internal to the server), and a `status` state machine: `pending`, `verified`, `flagged`, or `withdrawn`.
4. **Vote (`votes` table).** Keyed by `(submission_id, account_id)`. Stores one of three verdicts: `valid`, `tracking_issue`, or `wrong_sign`, plus optional `issues` channels (`handshape`, `orientation`, `location`, `movement`, `face`) and optional `regionNote`. Self-voting on a submission whose `contributorId` matches the authenticated `account_id` is rejected with HTTP 403.
5. **Account (`accounts` table).** Lightweight passwordless session account (`POST /api/auth/session` with handle) issuing an HTTP Bearer token stored in `localStorage`. Prevents anonymous two-tab self-voting while keeping onboarding instant in the POC. Each account carries `signs` (`signs_json`), the sign languages its holder self-declares they sign fluently (`GET`/`PUT /api/account`). Validation is for signers: votes on a clip whose language is not in `signs` are rejected with HTTP 403, and the review queue only contains clips in those languages.

### Status state machine

`computeSubmissionStatus(current, counts)` evaluates votes purely:

- `withdrawn` is terminal and stays `withdrawn`.
- If `valid >= 2` and `valid > trackingIssue + wrongSign`, status becomes `verified`.
- If `trackingIssue + wrongSign >= 2` and `trackingIssue + wrongSign > valid`, status becomes `flagged`.
- Otherwise status stays `pending`.

Multiple regional variants per Lexeme remain peer clips. Validation asks whether a clip is valid for that sense and region, not which single sign wins.

## Primary pages and routes

Palma follows a Wikipedia-style page-per-word layout with clean URLs: `/` for the homepage, `/dict` for every language, `/dict/LSF` for one dictionary, `/dict/LSF/au_revoir` for each word, then `/contribute`, `/vote`, `/open-db`, `/about`.

Dictionary URLs come only from `dictPath` and `parseDictPath` in `@palma/core`. The language segment is the short name (`LSF`, `ASL`), matched case-insensitively. The word segment is the normalized word, percent-encoded, with spaces written as `_`. Literal `_`, `(` and `)` in a word are percent-encoded. Non-canonical paths such as `/dict/lsf/Au_Revoir` are rewritten in place to the canonical form. The matching API lookup is `GET /api/entries/:lang/:word` with the ISO 639-3 code (`/api/entries/fsl/au%20revoir`).

**Homonyms (planned).** One written word can need two signs with different meanings (`avocat`, lawyer or fruit). When Palma supports this, `entries` gains a qualifier in its unique key. `/dict/LSF/avocat` becomes a page listing the senses, and each sense lives at `/dict/LSF/avocat_(fruit)`. Parentheses are already reserved in word segments, so existing URLs keep resolving.

1. **Homepage (`/`, `/dict`, `/dict/LSF`).** Centered serif wordmark, single search bar paired with a language selector, compact starter pack tiles with progress bars, and an A to Z index of playable signs. Changing the language selector moves to that dictionary's URL. Missing-word searches show a one-tap **Request this sign** button (`POST /api/requests`) and a shortcut to record it directly.
2. **Word Page (`/dict/LSF/:word`).** A page for learning, not judging. Back link, **Record a variant**, centered serif headword, italic serif sense, language name, regional variant chips (labelled by region), centered paper-staged avatar (`#F6F3EC` stage) with labelled control groups: **Speed** `1×`/`½×`/`¼×`, **Angle** Front/¾/Side plus drag-to-turn, **Show** Hand close-up/Motion trail/Mirror. Viewing preferences persist across clips; the canvas takes Space (play/pause) and ←/→ (step). A review-status line (badge plus "N of 2 signer confirmations") replaces any voting UI, with a link to `/vote?clip=<id>` for signers. No vote buttons or live counts appear here. Own clips show a **Withdraw…** control that asks for confirmation first. Then the "About this clip" metadata table (language, pack, region, contributor, SPDX license, source, pose extraction) and sibling words in the same pack.
3. **Contribute (`/contribute`, "Record a sign").** **Before you record** setup (language, optional region with a language-appropriate example, license, three plain-language statements) is kept in `sessionStorage` until the tab closes and collapses to a one-line summary once confirmed. **What to sign** toggles **Suggested words** and **Your own word**, shows a framing tip, then **Record (up to 8 s)** or **Choose a video file**. Local MediaPipe Holistic extraction, then side-by-side review (your video, never uploaded, next to the pose to publish) with a plain hand-tracking summary (technical timings under a disclosure). A disabled publish button lists what is still missing.
4. **Review (`/vote`).** Signed-out visitors get an explanation and **Sign in**; signed-in accounts without declared languages pick the languages they sign fluently ("Palma takes your word for it") or leave with **I'm still learning**. Signers get a single-card queue (`GET /api/review-queue`) restricted to their languages, skipping their own clips and clips they already judged. Each card shows word, sense, language, region and license above the stage. Verdicts (**Valid sign**, **Avatar glitch** with optional channel chips, **Wrong sign**, **Not sure**) sit in a sticky dock above the bottom navigation, with 1–4 keyboard shortcuts on pointer devices and a "What do the answers mean?" disclosure. After a verdict the next card scrolls into view with focus on its word, and a toast offers **Change**.
5. **Open data (`/open-db`).** Displays per-language counts as a divided stat row (no nested cards), pack completion as a plain list, one-click JSON and NDJSON bundle downloads (`GET /api/export/bundle.json` and `GET /api/export/bundle.ndjson`), and copyable API examples. Public exports exclude `withdrawn` clips and strip internal `consent` records while preserving SPDX license and attribution on every clip.
6. **About (`/about`).** A short, plain statement of intent linked from the menu and the homepage footer: a non-commercial open-source hobby project; the avatar is a learner's reference, not translation or a replacement for Deaf signers and interpreters; signers decide and variants are peers; video stays local but pose data is not anonymous; data credits (Lingua Libre CC0, PopSign CC BY 4.0) and a nod to SignDict and SignPuddle; an invitation for Deaf and signer feedback.
