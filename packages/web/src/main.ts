import "./styles.css";
import {
  ALLOWED_LICENSES,
  dictPath,
  ISSUE_CHANNELS,
  PACK_IDS,
  PACK_LABELS,
  parseDictPath,
  SIGN_LANGUAGE_BY_CODE,
  SIGN_LANGUAGES,
  type AccountSession,
  type DictLanguage,
  type DictLocation,
  type EntryDetail,
  type EntrySummary,
  type IssueChannel,
  type PackId,
  type PackStats,
  type PromptItem,
  type PublicSubmissionRecord,
  type ReviewQueueItem,
  type SignLanguageCode,
  type SpdxLicense,
  type VoteVerdict,
} from "@palma/core";
import { ApiError, api, getSavedSession, saveSession, type LanguageSummary } from "./api.js";
import type { BrowserExtractionOutput } from "./extractor.js";
import { mountAvatarPlayer, type AvatarPlayerHandle } from "./player.js";

type PageKind = "home" | "entry" | "submit" | "review" | "export" | "about";
type ThemeChoice = "system" | "light" | "dark";
type ContributeMode = "queue" | "free";
type ToastKind = "ok" | "error" | "info";

const THEME_KEY = "palma-theme";
const SETUP_KEY = "palma-record-setup";
const MAX_RECORD_MS = 8000;
/** Mirrors computeSubmissionStatus: a clip is verified once at least two signers confirm it. */
const VERIFY_QUORUM = 2;

const ISSUE_LABELS: Record<IssueChannel, string> = {
  handshape: "Handshape",
  orientation: "Orientation",
  location: "Location",
  movement: "Movement",
  face: "Face",
};

const VERDICT_LABELS: Record<VoteVerdict, string> = {
  valid: "Valid sign",
  tracking_issue: "Avatar glitch",
  wrong_sign: "Wrong sign",
};

const THEME_LABELS: Record<ThemeChoice, string> = { system: "System", light: "Light", dark: "Dark" };

const REGION_EXAMPLES: Record<SignLanguageCode, string> = {
  fsl: "Paris, Toulouse",
  ase: "New York, Texas",
  bfi: "London, Glasgow",
  gsg: "Berlin, Bayern",
  sfb: "Bruxelles, Liège",
  ssr: "Genève, Lausanne",
  fcs: "Montréal, Québec",
  ssp: "Madrid, Sevilla",
  ise: "Roma, Milano",
  jsl: "Tokyo, Osaka",
};

const CHEVRON = `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const CLOSE_ICON = `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;

function readStorage(store: () => Storage, key: string): string | null {
  try {
    return store().getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(store: () => Storage, key: string, value: string) {
  try {
    store().setItem(key, value);
  } catch {
    // Storage blocked: the preference lasts for this page only.
  }
}

function loadTheme(): ThemeChoice {
  const saved = readStorage(() => localStorage, THEME_KEY);
  return saved === "light" || saved === "dark" || saved === "system" ? saved : "system";
}

function applyTheme(choice: ThemeChoice) {
  writeStorage(() => localStorage, THEME_KEY, choice);
  if (choice === "system") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", choice);
  }
  // The browser bar follows the in-app choice, not just the OS scheme its media queries describe.
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
    const scheme = choice === "system" ? (meta.media.includes("dark") ? "dark" : "light") : choice;
    meta.content = scheme === "dark" ? "#0B0F14" : "#F6F3EC";
  });
}

interface RecordSetup {
  language: SignLanguageCode;
  region: string;
  license: SpdxLicense;
  mode: ContributeMode;
  confirmedAdult: boolean;
  understandsPoseNotAnonymous: boolean;
  acceptedOpenLicense: boolean;
}

/** The setup card promises "remembered until you close this tab", so it lives in sessionStorage. */
function loadSetup(): Partial<RecordSetup> {
  try {
    const parsed = JSON.parse(readStorage(() => sessionStorage, SETUP_KEY) ?? "{}") as Partial<RecordSetup>;
    const out: Partial<RecordSetup> = {};
    if (parsed.language && parsed.language in SIGN_LANGUAGE_BY_CODE) out.language = parsed.language;
    if (typeof parsed.region === "string") out.region = parsed.region;
    if (parsed.license && (ALLOWED_LICENSES as readonly string[]).includes(parsed.license)) out.license = parsed.license;
    if (parsed.mode === "queue" || parsed.mode === "free") out.mode = parsed.mode;
    out.confirmedAdult = parsed.confirmedAdult === true;
    out.understandsPoseNotAnonymous = parsed.understandsPoseNotAnonymous === true;
    out.acceptedOpenLicense = parsed.acceptedOpenLicense === true;
    return out;
  } catch {
    return {};
  }
}

const savedSetup = loadSetup();

const appState = {
  page: "home" as PageKind,
  theme: loadTheme(),
  session: getSavedSession() as AccountSession | null,
  authModalOpen: false,
  authDraftHandle: "",
  authError: null as string | null,
  langFilter: "fsl" as DictLanguage,
  packFilter: "all" as PackId | "all",
  query: "",
  languages: [] as LanguageSummary[],
  packs: [] as PackStats[],
  entries: [] as EntrySummary[],
  currentEntry: null as EntryDetail | null,
  relatedEntries: [] as EntrySummary[],
  selectedSubmissionIndex: 0,
  withdrawConfirm: false,
  reviewQueue: [] as ReviewQueueItem[],
  reviewIndex: 0,
  reviewFocusClip: null as string | null,
  reviewGlitchOpen: false,
  reviewIssues: new Set<IssueChannel>(),
  editingSigns: false,
  signsDraft: new Set<SignLanguageCode>(),
  submit: {
    mode: (savedSetup.mode ?? "queue") as ContributeMode,
    language: (savedSetup.language ?? "fsl") as SignLanguageCode,
    region: savedSetup.region ?? "",
    license: (savedSetup.license ?? "CC0-1.0") as SpdxLicense,
    confirmedAdult: savedSetup.confirmedAdult ?? false,
    understandsPoseNotAnonymous: savedSetup.understandsPoseNotAnonymous ?? false,
    acceptedOpenLicense: savedSetup.acceptedOpenLicense ?? false,
    setupOpen: !(savedSetup.confirmedAdult && savedSetup.understandsPoseNotAnonymous && savedSetup.acceptedOpenLicense),
    prompts: [] as PromptItem[],
    promptIndex: 0,
    word: "",
    sense: "",
    pack: "" as PackId | "",
    recording: false,
    recordElapsedMs: 0,
    extracting: false,
    progressPct: 0,
    progressLabel: "",
    localVideoUrl: null as string | null,
    extracted: null as BrowserExtractionOutput | null,
    submitting: false,
  },
};

applyTheme(appState.theme);

function persistSetup() {
  const s = appState.submit;
  const setup: RecordSetup = {
    language: s.language,
    region: s.region,
    license: s.license,
    mode: s.mode,
    confirmedAdult: s.confirmedAdult,
    understandsPoseNotAnonymous: s.understandsPoseNotAnonymous,
    acceptedOpenLicense: s.acceptedOpenLicense,
  };
  writeStorage(() => sessionStorage, SETUP_KEY, JSON.stringify(setup));
}

function setupComplete(): boolean {
  const s = appState.submit;
  return s.confirmedAdult && s.understandsPoseNotAnonymous && s.acceptedOpenLicense;
}

let activePlayers: AvatarPlayerHandle[] = [];
let activeStream: MediaStream | null = null;
let activeRecorder: MediaRecorder | null = null;
let activeRecordTimer = 0;

function scrollBehavior(): ScrollBehavior {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

function clearPlayers() {
  for (const p of activePlayers) p.destroy();
  activePlayers = [];
}

function stopCamera() {
  window.clearInterval(activeRecordTimer);
  activeRecordTimer = 0;
  if (activeRecorder && activeRecorder.state !== "inactive") {
    try {
      activeRecorder.stop();
    } catch {
      // Recorder already stopped.
    }
  }
  activeRecorder = null;
  if (activeStream) {
    for (const t of activeStream.getTracks()) t.stop();
    activeStream = null;
  }
  appState.submit.recording = false;
  appState.submit.recordElapsedMs = 0;
}

function revokeLocalVideo() {
  if (appState.submit.localVideoUrl) {
    URL.revokeObjectURL(appState.submit.localVideoUrl);
    appState.submit.localVideoUrl = null;
  }
}

function esc(value: string): string {
  return value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function cap(word: string): string {
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : "";
}

function langShort(code: SignLanguageCode): string {
  return SIGN_LANGUAGE_BY_CODE[code]?.shortName ?? code;
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** Camera failures arrive as DOMExceptions with browser jargon; name the problem and the way out. */
function cameraErrorText(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Camera access is blocked. Allow the camera for this site in your browser settings, or choose a video file instead.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No camera was found on this device. Choose a video file instead.";
  }
  if (name === "NotReadableError") {
    return "Another app is using the camera. Close it and try again, or choose a video file instead.";
  }
  return errorText(err, "The camera could not start. Try again, or choose a video file instead.");
}

function activePrompt(): PromptItem | null {
  return appState.submit.prompts[appState.submit.promptIndex] ?? null;
}

function activeTargetWord(): { word: string; sense: string; pack: PackId | null } {
  if (appState.submit.mode === "queue") {
    const p = activePrompt();
    if (p) return { word: p.word, sense: p.sense, pack: p.pack };
  }
  return {
    word: appState.submit.word.trim(),
    sense: appState.submit.sense.trim(),
    pack: appState.submit.pack || null,
  };
}

function pickRecorderMimeType(): string | undefined {
  const candidates = ["video/mp4", "video/webm;codecs=vp8", "video/webm"];
  for (const mime of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return undefined;
}

function signsOf(session: AccountSession | null): SignLanguageCode[] {
  return session?.signs ?? [];
}

/* ---------- Toasts: one live region outside the re-rendered app, near the thumb ---------- */

let toastHost: HTMLElement | null = null;
let toastTimer = 0;

function ensureToastHost(): HTMLElement {
  if (!toastHost) {
    toastHost = document.createElement("div");
    toastHost.className = "toast-host";
    toastHost.setAttribute("aria-live", "polite");
    document.body.append(toastHost);
  }
  return toastHost;
}

let announcer: HTMLElement | null = null;

// Screen-reader-only announcements that never steal focus or show a toast.
function announce(text: string) {
  if (!announcer) {
    announcer = document.createElement("div");
    announcer.className = "sr-only";
    announcer.setAttribute("aria-live", "polite");
    document.body.append(announcer);
  }
  announcer.textContent = "";
  window.setTimeout(() => {
    if (announcer) announcer.textContent = text;
  }, 50);
}

function dismissToast() {
  window.clearTimeout(toastTimer);
  if (toastHost) toastHost.innerHTML = "";
}

function showToast(kind: ToastKind, text: string, action?: { label: string; run: () => void }) {
  const host = ensureToastHost();
  window.clearTimeout(toastTimer);
  host.innerHTML = "";
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  if (kind === "error") el.setAttribute("role", "alert");
  const msg = document.createElement("p");
  msg.textContent = text;
  el.append(msg);
  if (action) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toast-action";
    btn.textContent = action.label;
    btn.addEventListener("click", () => {
      dismissToast();
      action.run();
    });
    el.append(btn);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.className = "toast-close";
  close.setAttribute("aria-label", "Dismiss message");
  close.innerHTML = CLOSE_ICON;
  close.addEventListener("click", dismissToast);
  el.append(close);
  host.append(el);
  // A toast with an action (undo) stays until dismissed or replaced, so nobody has to race a timer.
  if (kind !== "error" && !action) toastTimer = window.setTimeout(dismissToast, 5500);
}

/* ---------- Focus: re-renders replace the DOM, so put focus back where it was ---------- */

const FOCUS_ATTRS = ["data-issue", "data-pack", "data-sub-index", "data-sign-lang", "data-theme-choice"];

function focusKeyOf(el: Element | null): string | null {
  if (!(el instanceof HTMLElement) || el === document.body) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  for (const attr of FOCUS_ATTRS) {
    const v = el.getAttribute(attr);
    if (v !== null) return `[${attr}="${CSS.escape(v)}"]`;
  }
  return null;
}

/* ---------- Data loading ---------- */

async function refreshHome() {
  const [languages, packs, entries] = await Promise.all([
    api.languages(),
    api.packs(appState.langFilter),
    api.entries({
      lang: appState.langFilter,
      q: appState.query,
      pack: appState.packFilter,
      status: "all",
    }),
  ]);
  appState.languages = languages;
  appState.packs = packs;
  appState.entries = entries;
}

async function loadEntryPage(language: SignLanguageCode, word: string) {
  appState.selectedSubmissionIndex = 0;
  appState.withdrawConfirm = false;
  try {
    const detail = await api.entryDetail(language, word);
    appState.currentEntry = detail;
    if (detail.pack) {
      const siblings = await api.entries({ lang: detail.language, pack: detail.pack, status: "all" });
      appState.relatedEntries = siblings.filter((e) => e.id !== detail.id).slice(0, 8);
    } else {
      appState.relatedEntries = [];
    }
  } catch {
    appState.currentEntry = null;
    appState.relatedEntries = [];
  }
}

function routeFromUrl(url: URL): { page: PageKind; dict?: DictLocation } {
  const dict = parseDictPath(url.pathname);
  if (dict) return { page: dict.word === null ? "home" : "entry", dict };
  if (url.pathname === "/contribute") return { page: "submit" };
  if (url.pathname === "/vote") return { page: "review" };
  if (url.pathname === "/open-db") return { page: "export" };
  if (url.pathname === "/about") return { page: "about" };
  return { page: "home" };
}

async function navigateTo(root: HTMLElement, urlPath: string, opts?: { replace?: boolean; keepFocus?: boolean }) {
  const url = new URL(urlPath, window.location.origin);
  if (url.pathname !== "/contribute") stopCamera();
  const route = routeFromUrl(url);
  const target = (route.dict ? dictPath(route.dict) : url.pathname) + url.search;
  if (window.location.pathname + window.location.search !== target) {
    if (opts?.replace) history.replaceState(null, "", target);
    else history.pushState(null, "", target);
  }
  appState.page = route.page;
  if (route.dict && route.dict.language !== appState.langFilter) {
    appState.langFilter = route.dict.language;
    appState.packFilter = "all";
  }
  try {
    if (route.page === "home" || route.page === "export") {
      await refreshHome();
    } else if (route.page === "entry" && route.dict && route.dict.language !== "all" && route.dict.word !== null) {
      await loadEntryPage(route.dict.language, route.dict.word);
    } else if (route.page === "submit") {
      await refreshPrompts();
    } else if (route.page === "review") {
      appState.reviewFocusClip = url.searchParams.get("clip");
      appState.editingSigns = false;
      await refreshReviewQueue();
    }
  } catch (err) {
    showToast("error", errorText(err, "This page could not load. Try again."));
  }
  window.scrollTo(0, 0);
  renderShell(root);
  if (!opts?.keepFocus) {
    root.querySelector<HTMLElement>("#page-title")?.focus({ preventScroll: true });
  }
}

async function refreshPrompts() {
  appState.submit.prompts = await api.prompts({ lang: appState.submit.language, limit: 40 });
  if (appState.submit.promptIndex >= appState.submit.prompts.length) {
    appState.submit.promptIndex = 0;
  }
}

async function refreshReviewQueue() {
  appState.reviewIndex = 0;
  appState.reviewGlitchOpen = false;
  appState.reviewIssues.clear();
  if (!appState.session || signsOf(appState.session).length === 0) {
    appState.reviewQueue = [];
    return;
  }
  const queue = await api.reviewQueue({ limit: 30 });
  const focusIdx = appState.reviewFocusClip ? queue.findIndex((q) => q.id === appState.reviewFocusClip) : -1;
  if (focusIdx > 0) queue.unshift(...queue.splice(focusIdx, 1));
  appState.reviewQueue = queue;
}

// The control that opened the dialog was re-rendered away, so land on its closest successor.
function focusAfterAuth(root: HTMLElement) {
  const target = root.querySelector<HTMLElement>("#btn-open-auth, #menu-toggle") ?? root.querySelector<HTMLElement>("#page-title");
  target?.focus();
}

function openAuth(root: HTMLElement) {
  appState.authModalOpen = true;
  appState.authError = null;
  renderShell(root);
}

/* ---------- Shell ---------- */

function renderShell(root: HTMLElement) {
  const focusKey = focusKeyOf(document.activeElement);
  clearPlayers();
  document.body.dataset.page = appState.page;
  const navItems: { page: PageKind; path: string; label: string }[] = [
    { page: "home", path: "/", label: "Dictionary" },
    { page: "submit", path: "/contribute", label: "Contribute" },
    { page: "review", path: "/vote", label: "Review" },
    { page: "export", path: "/open-db", label: "Open data" },
  ];
  const activeNav = appState.page === "entry" ? "home" : appState.page;
  const navLinks = navItems
    .map(
      (t) =>
        `<a class="nav-btn" href="${t.path}" data-route="${t.path}" ${
          activeNav === t.page ? 'aria-current="page"' : ""
        }>${t.label}</a>`,
    )
    .join("");
  const session = appState.session;
  const signs = signsOf(session);

  root.innerHTML = `
    <div class="shell" data-page="${appState.page}">
      <a class="skip-link" href="#tab-root">Skip to content</a>
      <header class="topbar">
        <a class="brand" href="/" data-route="/">
          <strong>Palma</strong>
          <span>Open sign language pose dictionary</span>
        </a>
        <nav class="desktop-nav" aria-label="Main">${navLinks}</nav>
        <div class="topbar-actions">
          ${session ? "" : `<button type="button" class="btn sm primary" id="btn-open-auth">Sign in</button>`}
          <details class="menu" id="account-menu">
            <summary class="btn sm" id="menu-toggle">
              <span>${session ? `@${esc(session.handle)}` : "Theme"}</span>${CHEVRON}
            </summary>
            <div class="menu-panel">
              <div class="menu-section" role="group" aria-labelledby="theme-label">
                <span class="control-label" id="theme-label">Theme</span>
                <div class="chip-group">
                  ${(["system", "light", "dark"] as ThemeChoice[])
                    .map(
                      (c) =>
                        `<button type="button" class="chip" data-theme-choice="${c}" aria-pressed="${
                          appState.theme === c
                        }">${THEME_LABELS[c]}</button>`,
                    )
                    .join("")}
                </div>
              </div>
              <div class="menu-section">
                <a class="menu-link" href="/about" data-route="/about">About Palma</a>
              </div>
              ${
                session
                  ? `<div class="menu-section">
                      <span class="control-label">Languages you sign</span>
                      <p class="menu-note">${
                        signs.length ? signs.map(langShort).join(", ") : "None yet. Add one to review clips."
                      }</p>
                      <a class="menu-link" href="/vote" data-route="/vote">${
                        signs.length ? "Review clips" : "I sign a language fluently"
                      }</a>
                    </div>
                    <div class="menu-section">
                      <button type="button" class="btn sm" id="btn-signout">Sign out</button>
                    </div>`
                  : ""
              }
            </div>
          </details>
        </div>
      </header>
      <main class="main" id="tab-root" tabindex="-1"></main>
      <nav class="bottom-nav" aria-label="Main">${navLinks}</nav>
    </div>
    ${
      appState.authModalOpen
        ? `<dialog class="modal-card" id="auth-modal" aria-labelledby="auth-title">
            <form class="stack" id="auth-form">
              <div class="row spread">
                <h2 id="auth-title" class="modal-title">Choose a handle</h2>
                <button type="button" class="btn sm ghost" id="btn-close-auth" aria-label="Close">${CLOSE_ICON}</button>
              </div>
              <p class="muted modal-copy">
                Your handle credits the clips you publish and keeps reviews fair: nobody can verify their own clip.
                No email or password.
              </p>
              ${appState.authError ? `<p class="field-error" role="alert">${esc(appState.authError)}</p>` : ""}
              <label class="field">
                <strong>Handle</strong>
                <input class="input" id="auth-handle" autocomplete="username" autocapitalize="off" spellcheck="false"
                  placeholder="e.g. camille_lsf" value="${esc(appState.authDraftHandle)}" required minlength="2" maxlength="40"
                  ${appState.authError ? 'aria-invalid="true"' : ""} />
              </label>
              <button type="submit" class="btn primary" id="btn-auth-submit">Continue</button>
            </form>
          </dialog>`
        : ""
    }
  `;

  const menu = root.querySelector<HTMLDetailsElement>("#account-menu");
  root.querySelectorAll<HTMLButtonElement>("[data-theme-choice]").forEach((btn) => {
    btn.addEventListener("click", () => {
      appState.theme = btn.dataset.themeChoice as ThemeChoice;
      applyTheme(appState.theme);
      root.querySelectorAll<HTMLButtonElement>("[data-theme-choice]").forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.themeChoice === appState.theme));
      });
    });
  });

  root.querySelector("#btn-open-auth")?.addEventListener("click", () => openAuth(root));

  root.querySelector("#btn-signout")?.addEventListener("click", async () => {
    saveSession(null);
    appState.session = null;
    if (menu) menu.open = false;
    if (appState.page === "review") await refreshReviewQueue();
    renderShell(root);
    showToast("info", "Signed out.");
  });

  const dialog = root.querySelector<HTMLDialogElement>("#auth-modal");
  if (dialog) {
    if (!dialog.open) dialog.showModal();
    dialog.addEventListener("close", () => {
      appState.authModalOpen = false;
      appState.authError = null;
      dialog.remove();
      focusAfterAuth(root);
    });
    dialog.addEventListener("click", (ev) => {
      if (ev.target === dialog) dialog.close();
    });
    root.querySelector("#btn-close-auth")?.addEventListener("click", () => dialog.close());
    root.querySelector<HTMLInputElement>("#auth-handle")?.focus();
  }

  root.querySelector<HTMLFormElement>("#auth-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const input = root.querySelector<HTMLInputElement>("#auth-handle");
    const handle = input?.value.trim() ?? "";
    appState.authDraftHandle = handle;
    const submitBtn = root.querySelector<HTMLButtonElement>("#btn-auth-submit");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Signing in…";
    }
    try {
      const session = await api.createSession(handle);
      appState.session = { ...session, signs: session.signs ?? [] };
      appState.authModalOpen = false;
      appState.authError = null;
      if (appState.page === "review") await refreshReviewQueue();
      renderShell(root);
      focusAfterAuth(root);
      showToast("ok", `Signed in as @${session.handle}.`);
    } catch (err) {
      appState.authError = errorText(err, "Could not sign in. Try again.");
      renderShell(root);
    }
  });

  const main = root.querySelector<HTMLElement>("#tab-root")!;
  if (appState.page === "home") renderHome(main, root);
  else if (appState.page === "entry") renderWordPage(main, root);
  else if (appState.page === "submit") renderSubmit(main, root);
  else if (appState.page === "review") renderReview(main, root);
  else if (appState.page === "about") renderAbout(main);
  else renderExport(main);

  if (focusKey && !dialog) {
    root.querySelector<HTMLElement>(focusKey)?.focus({ preventScroll: true });
  }
  syncNavHeight(root);
}

// Wrapped translations or large text make the bottom nav taller, so page padding and the verdict dock use its real height.
function syncNavHeight(root: HTMLElement) {
  const nav = root.querySelector<HTMLElement>(".bottom-nav");
  if (nav && nav.offsetHeight > 0) document.documentElement.style.setProperty("--nav-h", `${nav.offsetHeight}px`);
}

/* ---------- Home ---------- */

function activeLanguages(): LanguageSummary[] {
  return appState.languages.filter(
    (l) => l.entryCount > 0 || l.promptCount > 0 || l.code === "fsl" || l.code === "ase",
  );
}

function searchPlaceholder(): string {
  return appState.langFilter === "all"
    ? "Search every sign language"
    : `Search ${langShort(appState.langFilter as SignLanguageCode)} signs`;
}

function missingWordLanguage(main: HTMLElement): SignLanguageCode {
  if (appState.langFilter !== "all") return appState.langFilter as SignLanguageCode;
  return (main.querySelector<HTMLSelectElement>("#missing-lang")?.value ?? "fsl") as SignLanguageCode;
}

function renderHome(main: HTMLElement, root: HTMLElement) {
  const activeLangs = activeLanguages();
  main.innerHTML = `
    <div class="wiki-home">
      <section class="wiki-hero">
        <h1 id="page-title" tabindex="-1">Palma</h1>
        <p>Look up a word and watch it signed. Slow it down, turn it, mirror it.</p>
        <div class="search-combo" role="search">
          <label class="sr-only" for="home-lang">Sign language</label>
          <select class="select" id="home-lang">
            <option value="all" ${appState.langFilter === "all" ? "selected" : ""}>All</option>
            ${activeLangs
              .map(
                (l) =>
                  `<option value="${l.code}" ${appState.langFilter === l.code ? "selected" : ""}>${esc(
                    l.shortName,
                  )} (${l.entryCount})</option>`,
              )
              .join("")}
          </select>
          <label class="sr-only" for="dict-search">${esc(searchPlaceholder())}</label>
          <input class="input" type="search" id="dict-search" enterkeyhint="search" autocomplete="off"
            placeholder="${esc(searchPlaceholder())}" value="${esc(appState.query)}" />
        </div>
      </section>

      <div id="home-body" class="contents">${homeBodyHtml()}</div>

      <p class="home-foot">
        A non-commercial, open-source hobby project. <a href="/about" data-route="/about">About Palma</a>
      </p>
    </div>
  `;

  main.querySelector<HTMLSelectElement>("#home-lang")?.addEventListener("change", async (ev) => {
    const language = (ev.target as HTMLSelectElement).value as DictLanguage;
    await navigateTo(root, dictPath({ language, word: null }), { keepFocus: true });
  });

  bindHomeBody(main, root);

  // Typing refreshes only the results, never the input, so IME composition and the caret survive.
  const searchInput = main.querySelector<HTMLInputElement>("#dict-search")!;
  let searchTimer = 0;
  const scheduleSearch = () => {
    appState.query = searchInput.value;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(async () => {
      const query = appState.query;
      try {
        await refreshHome();
      } catch (err) {
        showToast("error", errorText(err, "Search failed. Try again."));
        return;
      }
      const body = main.querySelector<HTMLElement>("#home-body");
      if (query !== appState.query || !body) return;
      body.innerHTML = homeBodyHtml();
      bindHomeBody(main, root);
      const q = query.trim();
      const n = appState.entries.length;
      if (q) announce(n === 0 ? `No sign for ${q} yet.` : `${n} ${n === 1 ? "sign" : "signs"} found.`);
    }, 180);
  };
  searchInput.addEventListener("input", (ev) => {
    if (!(ev as InputEvent).isComposing) scheduleSearch();
  });
  searchInput.addEventListener("compositionend", scheduleSearch);
}

function homeBodyHtml(): string {
  const totalStarterPrompts = appState.packs.reduce((a, p) => a + p.totalPrompts, 0);
  const totalStarterRecorded = appState.packs.reduce((a, p) => a + p.recordedEntries, 0);
  const queryText = appState.query.trim();
  const hasUnverified = appState.entries.some((e) => e.verifiedCount === 0);
  const anyLanguage = appState.langFilter === "all";
  return `
      ${
        !queryText
          ? `<section class="stack tight" aria-labelledby="packs-title">
              <div class="row spread">
                <h2 class="section-title" id="packs-title">Starter packs</h2>
                <span class="muted">${totalStarterRecorded} of ${totalStarterPrompts} recorded</span>
              </div>
              <div class="pack-grid">
                ${appState.packs
                  .map((p) => {
                    const pct = p.totalPrompts > 0 ? Math.round((p.recordedEntries / p.totalPrompts) * 100) : 0;
                    return `<button type="button" class="pack-tile" data-pack="${p.pack}" aria-pressed="${
                      appState.packFilter === p.pack
                    }">
                      <strong>${PACK_LABELS[p.pack]}</strong>
                      <span>${p.recordedEntries} of ${p.totalPrompts} signs</span>
                      <span class="progress-bar" aria-hidden="true"><span style="width:${pct}%"></span></span>
                    </button>`;
                  })
                  .join("")}
              </div>
            </section>`
          : ""
      }

      <section class="stack" aria-labelledby="index-title">
        <div class="row spread">
          <h2 class="section-title" id="index-title">
            ${
              queryText
                ? `Results for “${esc(queryText)}”`
                : appState.packFilter === "all"
                  ? `Recorded signs <span class="count">${appState.entries.length}</span>`
                  : `${PACK_LABELS[appState.packFilter]} <span class="count">${appState.entries.length}</span>`
            }
          </h2>
          ${
            appState.packFilter !== "all" && !queryText
              ? `<button type="button" class="btn sm" id="btn-clear-pack">Show all packs</button>`
              : ""
          }
        </div>
        ${
          hasUnverified && appState.entries.length > 0
            ? `<p class="muted legend">Signs marked <span class="badge verified">Verified</span> were confirmed by at least two fluent signers. The others are still awaiting review.</p>`
            : ""
        }

        ${
          appState.entries.length === 0
            ? `<div class="card stack" id="missing-word-card">
                <p class="empty-title">${
                  !queryText
                    ? "No signs recorded in this pack yet."
                    : anyLanguage
                      ? `No sign for “${esc(queryText)}” yet.`
                      : `No ${esc(langShort(appState.langFilter as SignLanguageCode))} sign for “${esc(queryText)}” yet.`
                }</p>
                ${
                  queryText
                    ? `<p class="muted">Ask for it and contributors will see it near the top of their list, or record it yourself.</p>
                       ${
                         anyLanguage
                           ? `<label class="field">
                                <strong>In which sign language?</strong>
                                <select class="select" id="missing-lang">
                                  ${activeLanguages()
                                    .map((l) => `<option value="${l.code}">${esc(l.name)}</option>`)
                                    .join("")}
                                </select>
                              </label>`
                           : ""
                       }
                       <div class="row">
                         <button type="button" class="btn primary" id="btn-request-sign">Request this sign</button>
                         <button type="button" class="btn" id="btn-record-missing">Record it yourself</button>
                       </div>`
                    : ""
                }
              </div>`
            : `<div class="word-index" id="entry-list">
                ${appState.entries
                  .map(
                    (e) => `
                  <a class="word-link" href="${dictPath({ language: e.language, word: e.normalizedWord })}" data-route="${dictPath({ language: e.language, word: e.normalizedWord })}">
                    <span class="word-link-text">
                      <strong>${esc(cap(e.word))}</strong>
                      <span class="muted">${esc(e.sense || (e.pack ? PACK_LABELS[e.pack] : langShort(e.language)))}</span>
                    </span>
                    ${e.verifiedCount > 0 ? `<span class="badge verified">Verified</span>` : ""}
                  </a>`,
                  )
                  .join("")}
              </div>`
        }
      </section>
  `;
}

function bindHomeBody(main: HTMLElement, root: HTMLElement) {
  main.querySelectorAll<HTMLButtonElement>("[data-pack]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const next = btn.dataset.pack as PackId;
      appState.packFilter = appState.packFilter === next ? "all" : next;
      await refreshHome();
      renderShell(root);
    });
  });

  main.querySelector("#btn-clear-pack")?.addEventListener("click", async () => {
    appState.packFilter = "all";
    await refreshHome();
    renderShell(root);
  });

  main.querySelector<HTMLButtonElement>("#btn-request-sign")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    const word = appState.query.trim();
    if (!word) return;
    const language = missingWordLanguage(main);
    btn.disabled = true;
    try {
      const prompt = await api.requestWord({
        language,
        word,
        sense: "",
        pack: appState.packFilter === "all" ? null : appState.packFilter,
      });
      btn.textContent = "Requested";
      const n = prompt.requestCount;
      showToast(
        "ok",
        `Requested “${prompt.word}” in ${langShort(language)}. ${n} ${n === 1 ? "request" : "requests"} so far; contributors see it near the top of their list.`,
      );
    } catch (err) {
      btn.disabled = false;
      showToast("error", errorText(err, "The request didn't go through. Try again."));
    }
  });

  main.querySelector("#btn-record-missing")?.addEventListener("click", async () => {
    const word = appState.query.trim();
    const language = missingWordLanguage(main);
    appState.submit.mode = "free";
    appState.submit.language = language;
    appState.submit.word = word;
    appState.submit.sense = "";
    appState.submit.pack = appState.packFilter === "all" ? "" : appState.packFilter;
    persistSetup();
    await navigateTo(root, "/contribute");
  });
}

/* ---------- Word page: for learning, not judging ---------- */

function statusLabel(status: PublicSubmissionRecord["status"]): string {
  if (status === "verified") return "Verified";
  if (status === "flagged") return "Flagged";
  if (status === "withdrawn") return "Withdrawn";
  return "Awaiting review";
}

function trustText(sub: PublicSubmissionRecord): string {
  if (sub.status === "verified") {
    return `Confirmed by ${sub.votes.valid} fluent ${sub.votes.valid === 1 ? "signer" : "signers"}.`;
  }
  if (sub.status === "flagged") {
    return "Signers reported a tracking glitch or a different sign. Use this clip with care.";
  }
  const got = Math.min(sub.votes.valid, VERIFY_QUORUM);
  return `${got} of ${VERIFY_QUORUM} signer confirmations so far. Verified clips have been checked by fluent signers.`;
}

function variantLabels(subs: PublicSubmissionRecord[]): string[] {
  const seen = new Map<string, number>();
  return subs.map((v) => {
    const base = v.region ?? "General";
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n > 1 ? `${base} ${n}` : base;
  });
}

function renderWordPage(main: HTMLElement, root: HTMLElement) {
  const entry = appState.currentEntry;
  const sub = entry?.submissions[appState.selectedSubmissionIndex] ?? null;
  const isOwnSub = Boolean(sub && appState.session && sub.contributorId === appState.session.accountId);

  if (!entry || !sub) {
    main.innerHTML = `
      <div class="article-page">
        <a class="back-link" href="/" data-route="/">← Back to the dictionary</a>
        <div class="card stack">
          <h1 id="page-title" tabindex="-1" class="page-title">Sign not found</h1>
          <p class="muted">This sign may have been withdrawn by its contributor, or the link is wrong.</p>
        </div>
      </div>
    `;
    return;
  }

  const lang = SIGN_LANGUAGE_BY_CODE[entry.language];
  const labels = variantLabels(entry.submissions);
  const signs = signsOf(appState.session);

  main.innerHTML = `
    <article class="article-page" id="entry-detail">
      <div class="article-nav">
        <a class="back-link" href="${dictPath({ language: entry.language, word: null })}" data-route="${dictPath({ language: entry.language, word: null })}">← All ${esc(lang.shortName)} signs</a>
        <button type="button" class="btn sm" id="btn-add-variant">Record a variant</button>
      </div>

      <header class="article-header">
        <h1 class="entry-title" id="page-title" tabindex="-1">${esc(cap(entry.word))}</h1>
        ${entry.sense ? `<p class="entry-sense">${esc(entry.sense)}</p>` : ""}
        <p class="entry-lang">${esc(lang.name)}</p>
      </header>

      ${
        entry.submissions.length > 1
          ? `<div class="variant-tabs" role="group" aria-label="Regional variants">
              <span class="control-label">Variants</span>
              <div class="chip-group">
                ${entry.submissions
                  .map(
                    (v, i) =>
                      `<button type="button" class="chip" data-sub-index="${i}" aria-pressed="${
                        i === appState.selectedSubmissionIndex
                      }">${esc(labels[i]!)}${v.status === "verified" ? ' <span class="chip-note">· Verified</span>' : ""}</button>`,
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }

      <div class="hero-stage">
        <div id="dict-player"></div>
      </div>

      <section class="trust-line" aria-label="Review status">
        <span class="badge ${sub.status}">${statusLabel(sub.status)}</span>
        <p>${esc(trustText(sub))}</p>
        ${
          !isOwnSub && sub.status !== "verified"
            ? `<a class="trust-link" href="/vote?clip=${encodeURIComponent(sub.id)}" data-route="/vote?clip=${encodeURIComponent(
                sub.id,
              )}">${
                signs.includes(entry.language)
                  ? "Review this clip"
                  : `Do you sign ${esc(lang.shortName)} fluently? Help review it`
              }</a>`
            : ""
        }
      </section>

      ${
        isOwnSub
          ? `<section class="card stack own-clip" aria-labelledby="own-clip-title">
              <h2 class="section-title" id="own-clip-title">Your clip</h2>
              <p class="muted">Fluent signers review it in the Review queue. You can withdraw it at any time.</p>
              ${
                appState.withdrawConfirm
                  ? `<div class="confirm-box stack" role="group" aria-labelledby="withdraw-q">
                      <p id="withdraw-q"><strong>Withdraw this clip?</strong> It disappears from Palma and from future exports.
                      Copies already downloaded under ${esc(sub.license)} can't be recalled.</p>
                      <div class="row">
                        <button type="button" class="btn bad" id="btn-withdraw-confirm">Withdraw clip</button>
                        <button type="button" class="btn" id="btn-withdraw-cancel">Keep it</button>
                      </div>
                    </div>`
                  : `<div><button type="button" class="btn bad sm" id="btn-withdraw-sub">Withdraw…</button></div>`
              }
            </section>`
          : ""
      }

      <section aria-labelledby="about-title">
        <h2 class="section-title" id="about-title">About this clip</h2>
        <table class="infobox">
          <tbody>
            <tr><th scope="row">Language</th><td>${esc(lang.name)} (${esc(lang.shortName)})</td></tr>
            ${entry.pack ? `<tr><th scope="row">Starter pack</th><td>${PACK_LABELS[entry.pack]}</td></tr>` : ""}
            <tr><th scope="row">Region</th><td>${esc(sub.region ?? "General")}</td></tr>
            <tr><th scope="row">Contributor</th><td>${esc(sub.attribution.author)}</td></tr>
            <tr><th scope="row">License</th><td><a href="${esc(sub.licenseUrl)}" target="_blank" rel="noopener">${esc(sub.license)}</a></td></tr>
            ${
              sub.attribution.sourceUrl
                ? `<tr><th scope="row">Source</th><td><a href="${esc(sub.attribution.sourceUrl)}" target="_blank" rel="noopener">Original open clip</a></td></tr>`
                : ""
            }
            <tr><th scope="row">Pose extraction</th><td>${esc(sub.attribution.extractor)}</td></tr>
          </tbody>
        </table>
      </section>

      ${
        appState.relatedEntries.length > 0
          ? `<section class="stack tight" aria-labelledby="related-title">
              <h2 class="section-title" id="related-title">More in ${entry.pack ? PACK_LABELS[entry.pack] : "this language"}</h2>
              <div class="related-links">
                ${appState.relatedEntries
                  .map(
                    (rel) => {
                      const href = dictPath({ language: rel.language, word: rel.normalizedWord });
                      return `<a class="related-pill" href="${href}" data-route="${href}">${esc(cap(rel.word))}</a>`;
                    },
                  )
                  .join("")}
              </div>
            </section>`
          : ""
      }
    </article>
  `;

  const playerHost = main.querySelector<HTMLElement>("#dict-player")!;
  activePlayers.push(
    mountAvatarPlayer(playerHost, sub.clip, { label: `Avatar signing “${entry.word}”`, key: sub.id }),
  );

  main.querySelectorAll<HTMLButtonElement>("[data-sub-index]").forEach((btn) => {
    btn.addEventListener("click", () => {
      appState.selectedSubmissionIndex = Number(btn.dataset.subIndex);
      appState.withdrawConfirm = false;
      renderShell(root);
    });
  });

  main.querySelector("#btn-add-variant")?.addEventListener("click", async () => {
    appState.submit.mode = "free";
    appState.submit.language = entry.language;
    appState.submit.word = entry.word;
    appState.submit.sense = entry.sense;
    appState.submit.pack = entry.pack ?? "";
    persistSetup();
    await navigateTo(root, "/contribute");
  });

  main.querySelector("#btn-withdraw-sub")?.addEventListener("click", () => {
    appState.withdrawConfirm = true;
    renderShell(root);
    root.querySelector<HTMLElement>("#btn-withdraw-cancel")?.focus();
  });

  main.querySelector("#btn-withdraw-cancel")?.addEventListener("click", () => {
    appState.withdrawConfirm = false;
    renderShell(root);
    root.querySelector<HTMLElement>("#btn-withdraw-sub")?.focus();
  });

  main.querySelector<HTMLButtonElement>("#btn-withdraw-confirm")?.addEventListener("click", async (ev) => {
    (ev.currentTarget as HTMLButtonElement).disabled = true;
    try {
      await api.withdraw(sub.id);
      appState.withdrawConfirm = false;
      await navigateTo(root, "/");
      showToast("ok", `Withdrew your clip for “${sub.word}”. It's no longer public or in new exports.`);
    } catch (err) {
      showToast("error", errorText(err, "Withdrawing failed. Try again."));
      renderShell(root);
    }
  });
}

/* ---------- Contribute ---------- */

function publishBlockers(): string[] {
  const s = appState.submit;
  const out: string[] = [];
  if (!appState.session) out.push("Sign in with a handle");
  if (!setupComplete()) out.push("Confirm the three statements in “Before you record”");
  if (!activeTargetWord().word) out.push("Enter the word you signed");
  if (!s.extracted) out.push("Record or choose a clip");
  return out;
}

/**
 * Learner-facing tracking quality: of the frames where a hand is in view, how many got a confident
 * detection. Rest frames with hands out of shot don't count against the clip.
 */
function trackingSummary(x: BrowserExtractionOutput): { text: string; weak: boolean } {
  const side = (s: { trusted: number; visibleFrames: number }) =>
    s.visibleFrames > 0 ? Math.round((100 * Math.min(s.trusted, s.visibleFrames)) / s.visibleFrames) : null;
  const right = side(x.stats.right);
  const left = side(x.stats.left);
  if (right === null && left === null) {
    return { text: "No hands were detected in this clip.", weak: true };
  }
  const parts = [
    right === null ? "right hand not in view" : `right hand ${right}%`,
    left === null ? "left hand not in view" : `left hand ${left}%`,
  ];
  return {
    text: `Hand tracking while in view: ${parts.join(", ")}.`,
    weak: Math.max(right ?? 0, left ?? 0) < 60,
  };
}

function renderSubmit(main: HTMLElement, root: HTMLElement) {
  const s = appState.submit;
  const prompt = activePrompt();
  const target = activeTargetWord();
  const blockers = publishBlockers();
  const canPublish = blockers.length === 0 && !s.submitting;
  const lang = SIGN_LANGUAGE_BY_CODE[s.language];
  const complete = setupComplete();

  main.innerHTML = `
    <div class="stack page-narrow">
      <header class="page-head">
        <h1 class="page-title" id="page-title" tabindex="-1">Record a sign</h1>
        <p class="muted">Your video stays on this device. Palma extracts the pose here and publishes only that.</p>
      </header>

      ${
        !appState.session
          ? `<div class="card row spread">
              <p class="muted">Sign in with a handle to publish signs and manage withdrawals.</p>
              <button type="button" class="btn primary" id="btn-submit-signin">Sign in</button>
            </div>`
          : ""
      }

      ${
        complete && !s.setupOpen
          ? `<section class="card setup-summary row spread" aria-label="Recording setup">
              <p><strong>${esc(lang.shortName)}</strong> · ${esc(s.region.trim() || "General")} · ${esc(s.license)} ·
                statements confirmed</p>
              <button type="button" class="btn sm" id="btn-edit-setup">Change</button>
            </section>`
          : `<section class="card stack" aria-labelledby="setup-title">
              <div class="row spread">
                <h2 class="section-title" id="setup-title">Before you record</h2>
                <span class="muted">Remembered until you close this tab</span>
              </div>

              <div class="form-grid">
                <label class="field">
                  <strong>Sign language</strong>
                  <select class="select" id="sub-lang">
                    ${SIGN_LANGUAGES.map(
                      (l) =>
                        `<option value="${l.code}" ${l.code === s.language ? "selected" : ""}>${esc(l.shortName)} · ${esc(
                          l.name,
                        )}</option>`,
                    ).join("")}
                  </select>
                </label>
                <label class="field">
                  <strong>Regional variant <span class="optional">(optional)</span></strong>
                  <input class="input" id="sub-region" placeholder="e.g. ${esc(REGION_EXAMPLES[s.language])}" value="${esc(s.region)}" />
                </label>
                <label class="field">
                  <strong>Open license</strong>
                  <select class="select" id="sub-license">
                    ${ALLOWED_LICENSES.map(
                      (lic) => `<option value="${lic}" ${s.license === lic ? "selected" : ""}>${lic}</option>`,
                    ).join("")}
                  </select>
                </label>
              </div>

              <fieldset class="statements">
                <legend class="control-label">Please confirm</legend>
                <label class="checkbox-row">
                  <input type="checkbox" id="chk-adult" ${s.confirmedAdult ? "checked" : ""} />
                  <span>I'm an adult recording my own signing, not someone else's clip.</span>
                </label>
                <label class="checkbox-row">
                  <input type="checkbox" id="chk-privacy" ${s.understandsPoseNotAnonymous ? "checked" : ""} />
                  <span>I understand my video stays on this device, but my pose motion can still be recognizable.</span>
                </label>
                <label class="checkbox-row">
                  <input type="checkbox" id="chk-license" ${s.acceptedOpenLicense ? "checked" : ""} />
                  <span>I release the poses I publish this session under ${esc(s.license)}, and I understand open copies can't be recalled.</span>
                </label>
              </fieldset>
              ${complete ? `<div><button type="button" class="btn sm" id="btn-setup-done">Done</button></div>` : ""}
            </section>`
      }

      <section class="card stack" aria-labelledby="word-title">
        <div class="row spread">
          <h2 class="section-title" id="word-title">What to sign</h2>
          <div class="chip-group" role="group" aria-label="Word source">
            <button type="button" class="chip" id="mode-queue" aria-pressed="${s.mode === "queue"}">Suggested words</button>
            <button type="button" class="chip" id="mode-free" aria-pressed="${s.mode === "free"}">Your own word</button>
          </div>
        </div>

        ${
          s.mode === "queue"
            ? prompt
              ? `<div class="prompt-hero" id="active-prompt">
                  <div>
                    <p class="prompt-word">${esc(cap(prompt.word))}</p>
                    <p class="muted">${esc(prompt.sense || "General sense")}</p>
                  </div>
                  <div class="row prompt-meta">
                    ${prompt.pack ? `<span class="badge">${PACK_LABELS[prompt.pack]}</span>` : ""}
                    ${prompt.requestCount > 0 ? `<span class="badge requested">${prompt.requestCount} requested</span>` : ""}
                    <span class="badge">${prompt.submissionCount} recorded</span>
                    ${
                      s.prompts.length > 1
                        ? `<button type="button" class="btn sm" id="btn-skip-prompt">Next word</button>`
                        : ""
                    }
                  </div>
                </div>`
              : `<p class="muted">No suggested words for ${esc(lang.shortName)} yet. Choose “Your own word” to add any word.</p>`
            : `<div class="form-grid">
                <label class="field">
                  <strong>Word</strong>
                  <input class="input" id="sub-word" placeholder="e.g. bonjour" value="${esc(s.word)}" />
                </label>
                <label class="field">
                  <strong>Meaning <span class="optional">(optional)</span></strong>
                  <input class="input" id="sub-sense" placeholder="Tells apart words with two meanings" value="${esc(s.sense)}" />
                </label>
                <label class="field">
                  <strong>Pack <span class="optional">(optional)</span></strong>
                  <select class="select" id="sub-pack">
                    <option value="">None</option>
                    ${PACK_IDS.map(
                      (p) => `<option value="${p}" ${s.pack === p ? "selected" : ""}>${PACK_LABELS[p]}</option>`,
                    ).join("")}
                  </select>
                </label>
              </div>`
        }

        <p class="capture-tip">Frame yourself from the waist up with both hands in view, in good light.</p>

        <div class="row">
          <button type="button" class="btn ${s.recording ? "bad" : "primary"}" id="btn-record" ${
            s.extracting ? "disabled" : ""
          }>
            ${s.recording ? `Stop recording (${(s.recordElapsedMs / 1000).toFixed(1)} s of 8)` : "Record (up to 8 s)"}
          </button>
          <label class="btn file-btn ${s.extracting || s.recording ? "is-disabled" : ""}">
            Choose a video file
            <input type="file" id="sub-file" accept="video/*" class="sr-only" ${s.extracting || s.recording ? "disabled" : ""} />
          </label>
        </div>

        <video id="camera-preview" class="local-video" muted playsinline ${s.recording ? "" : "hidden"}></video>

        ${
          s.extracting
            ? `<div class="stack tight">
                <div class="progress-bar" aria-hidden="true"><span style="width:${s.progressPct}%"></span></div>
                <span class="muted" id="extract-label">${esc(s.progressLabel)}</span>
              </div>`
            : ""
        }
      </section>

      ${
        s.extracted
          ? (() => {
              const tracking = trackingSummary(s.extracted);
              return `<section class="card stack" aria-labelledby="review-pose-title">
              <div class="row spread">
                <h2 class="section-title" id="review-pose-title">Check the pose for “${esc(cap(target.word) || "your sign")}”</h2>
                <span class="badge verified">Video stays on this device</span>
              </div>
              <p class="${tracking.weak ? "notice warn" : "muted"}" id="extract-metrics">${esc(tracking.text)}${
                tracking.weak ? " Tracking was weak: better light or a plainer background usually helps. Consider retaking." : ""
              }</p>
              <div class="compare-grid">
                <figure class="stack tight">
                  <video id="local-review-video" class="local-video" src="${
                    s.localVideoUrl ?? ""
                  }" muted playsinline loop autoplay controls></video>
                  <figcaption class="muted">Your video (never uploaded)</figcaption>
                </figure>
                <figure class="stack tight">
                  <div id="submit-avatar-preview"></div>
                  <figcaption class="muted">The pose that will be published</figcaption>
                </figure>
              </div>
              <details class="tech-details">
                <summary>Technical details</summary>
                <p class="muted">${s.extracted.timing.frameCount} frames on ${esc(s.extracted.timing.delegate)} in
                ${s.extracted.timing.totalMs} ms (${s.extracted.timing.msPerFrame} ms per frame, cleanup ${s.extracted.timing.cleanMs} ms).
                Trusted hand frames: left ${s.extracted.stats.left.trusted}, right ${s.extracted.stats.right.trusted}.</p>
              </details>
              <div class="row">
                <button type="button" class="btn primary" id="btn-publish" ${canPublish ? "" : "disabled"}
                  ${blockers.length ? 'aria-describedby="publish-blockers"' : ""}>
                  ${s.submitting ? "Publishing pose…" : s.mode === "queue" ? "Publish and go to next word" : "Publish pose"}
                </button>
                <button type="button" class="btn" id="btn-discard">Retake</button>
              </div>
              <ul class="blockers" id="publish-blockers" ${blockers.length ? "" : "hidden"}>
                ${blockers.map((b) => `<li>${esc(b)}</li>`).join("")}
              </ul>
            </section>`;
            })()
          : ""
      }
    </div>
  `;

  if (s.extracted) {
    const extractedClip = s.extracted.clip;
    const previewHost = main.querySelector<HTMLElement>("#submit-avatar-preview")!;
    const localVideo = main.querySelector<HTMLVideoElement>("#local-review-video");
    activePlayers.push(
      mountAvatarPlayer(previewHost, extractedClip, {
        compact: true,
        label: "Preview of the extracted pose",
        clock: localVideo
          ? () => extractedClip.first + localVideo.currentTime * extractedClip.fps
          : undefined,
      }),
    );
  }

  main.querySelector("#btn-submit-signin")?.addEventListener("click", () => openAuth(root));

  main.querySelector("#btn-edit-setup")?.addEventListener("click", () => {
    s.setupOpen = true;
    renderShell(root);
    root.querySelector<HTMLElement>("#sub-lang")?.focus();
  });
  main.querySelector("#btn-setup-done")?.addEventListener("click", () => {
    s.setupOpen = false;
    renderShell(root);
    root.querySelector<HTMLElement>("#btn-edit-setup")?.focus();
  });

  main.querySelector<HTMLSelectElement>("#sub-lang")?.addEventListener("change", async (ev) => {
    s.language = (ev.target as HTMLSelectElement).value as SignLanguageCode;
    s.promptIndex = 0;
    persistSetup();
    try {
      await refreshPrompts();
    } catch (err) {
      showToast("error", errorText(err, "Couldn't load suggested words."));
    }
    renderShell(root);
  });

  main.querySelector<HTMLInputElement>("#sub-region")?.addEventListener("input", (ev) => {
    s.region = (ev.target as HTMLInputElement).value;
    persistSetup();
  });

  main.querySelector<HTMLSelectElement>("#sub-license")?.addEventListener("change", (ev) => {
    s.license = (ev.target as HTMLSelectElement).value as SpdxLicense;
    // The license statement names the license, so a new license needs a fresh confirmation.
    s.acceptedOpenLicense = false;
    persistSetup();
    renderShell(root);
  });

  const bindCheck = (id: string, key: "confirmedAdult" | "understandsPoseNotAnonymous" | "acceptedOpenLicense") => {
    main.querySelector<HTMLInputElement>(id)?.addEventListener("change", (ev) => {
      s[key] = (ev.target as HTMLInputElement).checked;
      persistSetup();
      // Re-render so "Done" appears once all three are confirmed; focus returns to this checkbox.
      renderShell(root);
    });
  };
  bindCheck("#chk-adult", "confirmedAdult");
  bindCheck("#chk-privacy", "understandsPoseNotAnonymous");
  bindCheck("#chk-license", "acceptedOpenLicense");

  main.querySelector("#mode-queue")?.addEventListener("click", async () => {
    s.mode = "queue";
    persistSetup();
    await refreshPrompts();
    renderShell(root);
  });
  main.querySelector("#mode-free")?.addEventListener("click", () => {
    s.mode = "free";
    persistSetup();
    renderShell(root);
  });
  main.querySelector("#btn-skip-prompt")?.addEventListener("click", () => {
    if (s.prompts.length > 0) {
      s.promptIndex = (s.promptIndex + 1) % s.prompts.length;
      renderShell(root);
    }
  });

  main.querySelector<HTMLInputElement>("#sub-word")?.addEventListener("input", (ev) => {
    s.word = (ev.target as HTMLInputElement).value;
    syncPublishButton(main);
  });
  main.querySelector<HTMLInputElement>("#sub-sense")?.addEventListener("input", (ev) => {
    s.sense = (ev.target as HTMLInputElement).value;
  });
  // MediaPipe's loader is only fetched here, never on the learner pages; start it before the first recording.
  void import("./extractor.js");

  // Re-renders replace the <video>, so hand the live stream to the new one.
  const preview = main.querySelector<HTMLVideoElement>("#camera-preview");
  if (preview && activeStream && s.recording) {
    preview.srcObject = activeStream;
    void preview.play().catch(() => {});
  }

  main.querySelector<HTMLSelectElement>("#sub-pack")?.addEventListener("change", (ev) => {
    s.pack = (ev.target as HTMLSelectElement).value as PackId | "";
  });

  async function processBlob(blob: Blob) {
    revokeLocalVideo();
    s.localVideoUrl = URL.createObjectURL(blob);
    s.extracted = null;
    s.extracting = true;
    s.progressPct = 5;
    s.progressLabel = "Starting pose extraction on this device…";
    renderShell(root);
    announce("Extracting the pose on this device.");
    let announcedStep = 0;

    try {
      const { extractPoseFromVideoBlob } = await import("./extractor.js");
      const result = await extractPoseFromVideoBlob(blob, {
        maxDurationSec: 8,
        onProgress(pct, label) {
          s.progressPct = pct;
          s.progressLabel = label;
          const bar = root.querySelector<HTMLElement>(".progress-bar > span");
          if (bar) bar.style.width = `${pct}%`;
          const text = root.querySelector<HTMLElement>("#extract-label");
          if (text) text.textContent = label;
          // Announce quarters, not every frame, so screen readers are not flooded.
          const step = Math.floor(pct / 25);
          if (step > announcedStep && step < 4) {
            announcedStep = step;
            announce(`${step * 25}% extracted.`);
          }
        },
      });
      s.extracted = result;
      s.extracting = false;
      renderShell(root);
      announce("Pose ready. Check it before you publish.");
      root.querySelector<HTMLElement>("#review-pose-title")?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
    } catch (err) {
      s.extracting = false;
      renderShell(root);
      showToast(
        "error",
        `${errorText(err, "Pose extraction failed.")} Try a shorter clip with your hands clearly in view.`,
      );
    }
  }

  main.querySelector<HTMLInputElement>("#sub-file")?.addEventListener("change", async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    await processBlob(file);
  });

  main.querySelector("#btn-record")?.addEventListener("click", async () => {
    if (s.recording && activeRecorder && activeRecorder.state === "recording") {
      activeRecorder.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      activeStream = stream;
      s.recording = true;
      s.recordElapsedMs = 0;
      renderShell(root);

      const chunks: Blob[] = [];
      const mimeType = pickRecorderMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      activeRecorder = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      const startedAt = Date.now();
      activeRecordTimer = window.setInterval(() => {
        s.recordElapsedMs = Math.min(MAX_RECORD_MS, Date.now() - startedAt);
        const btn = root.querySelector<HTMLButtonElement>("#btn-record");
        if (btn) btn.textContent = `Stop recording (${(s.recordElapsedMs / 1000).toFixed(1)} s of 8)`;
        if (s.recordElapsedMs >= MAX_RECORD_MS && recorder.state === "recording") {
          recorder.stop();
        }
      }, 150);

      const done = new Promise<Blob>((resolve) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType ?? "video/webm" }));
      });
      recorder.start();
      const recordedBlob = await done;
      // stopCamera() from navigation clears activeRecorder first: that partial clip is discarded, not extracted.
      const abandoned = activeRecorder !== recorder;
      stopCamera();
      if (abandoned) return;
      await processBlob(recordedBlob);
    } catch (err) {
      stopCamera();
      renderShell(root);
      showToast("error", cameraErrorText(err));
    }
  });

  main.querySelector("#btn-discard")?.addEventListener("click", () => {
    revokeLocalVideo();
    s.extracted = null;
    renderShell(root);
    root.querySelector<HTMLElement>("#btn-record")?.focus();
  });

  main.querySelector("#btn-publish")?.addEventListener("click", async () => {
    if (!s.extracted || !appState.session) return;
    const active = activeTargetWord();
    if (!active.word) return;
    s.submitting = true;
    renderShell(root);
    try {
      const submission = await api.submit({
        language: s.language,
        word: active.word,
        sense: active.sense,
        pack: active.pack,
        region: s.region.trim() || null,
        license: s.license,
        attribution: {
          author: appState.session.handle,
          sourceUrl: null,
          sourceRevision: null,
          extractor: s.extracted.extractorVersion,
        },
        consent: {
          confirmedAdult: true,
          understandsPoseNotAnonymous: true,
          acceptedOpenLicense: true,
          recordedAt: new Date().toISOString(),
        },
        clip: s.extracted.clip,
      });

      revokeLocalVideo();
      s.extracted = null;
      s.submitting = false;

      if (s.mode === "queue") {
        await refreshPrompts();
      } else {
        s.word = "";
        s.sense = "";
      }
      renderShell(root);
      root.querySelector<HTMLElement>("#word-title")?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
      root.querySelector<HTMLElement>("#btn-record")?.focus({ preventScroll: true });
      showToast("ok", `Published the pose for “${submission.word}”. Your video never left this device.`);
    } catch (err) {
      s.submitting = false;
      renderShell(root);
      showToast("error", errorText(err, "Publishing failed. Your recording is still here; try again."));
    }
  });
}

function syncPublishButton(main: HTMLElement) {
  const btn = main.querySelector<HTMLButtonElement>("#btn-publish");
  const list = main.querySelector<HTMLElement>("#publish-blockers");
  if (!btn) return;
  const blockers = publishBlockers();
  btn.disabled = blockers.length > 0 || appState.submit.submitting;
  if (list) {
    list.hidden = blockers.length === 0;
    list.innerHTML = blockers.map((b) => `<li>${esc(b)}</li>`).join("");
  }
  if (blockers.length) btn.setAttribute("aria-describedby", "publish-blockers");
  else btn.removeAttribute("aria-describedby");
}

/* ---------- Review: signers verify, one clip at a time, verdicts in the thumb zone ---------- */

function renderSignerPicker(current: SignLanguageCode[]): string {
  return `
    <fieldset class="signer-picker">
      <legend class="control-label">Sign languages you sign fluently</legend>
      <div class="chip-group">
        ${SIGN_LANGUAGES.map(
          (l) =>
            `<button type="button" class="chip" data-sign-lang="${l.code}" aria-pressed="${appState.signsDraft.has(l.code)}"
              title="${esc(l.name)}">${esc(l.shortName)}</button>`,
        ).join("")}
      </div>
    </fieldset>
    <div class="row">
      <button type="button" class="btn primary" id="btn-save-signs" ${appState.signsDraft.size === 0 && current.length === 0 ? "disabled" : ""}>
        ${current.length ? "Save languages" : "Start reviewing"}
      </button>
      ${
        current.length
          ? `<button type="button" class="btn" id="btn-cancel-signs">Cancel</button>`
          : `<a class="btn ghost" href="/" data-route="/">I'm still learning</a>`
      }
    </div>`;
}

function renderReview(main: HTMLElement, root: HTMLElement) {
  const session = appState.session;
  const signs = signsOf(session);
  const item = appState.reviewQueue[appState.reviewIndex] ?? null;
  const remaining = Math.max(0, appState.reviewQueue.length - appState.reviewIndex);
  const pickingSigns = Boolean(session) && (signs.length === 0 || appState.editingSigns);

  let body = "";
  if (!session) {
    body = `
      <section class="card stack" aria-labelledby="page-title">
        <h1 class="page-title" id="page-title" tabindex="-1">Review signs</h1>
        <p>Fluent signers decide which clips learners can trust. You watch each avatar and say whether it shows a
        valid sign for its word and meaning.</p>
        <p class="muted">Sign in with a handle to start. No email or password.</p>
        <div><button type="button" class="btn primary" id="btn-review-signin">Sign in</button></div>
      </section>`;
  } else if (pickingSigns) {
    body = `
      <section class="card stack" aria-labelledby="page-title">
        <h1 class="page-title" id="page-title" tabindex="-1">${signs.length ? "Languages you sign" : "Do you sign fluently?"}</h1>
        <p>Reviewing is for people who sign fluently. Choose the languages you sign and you'll review clips in
        those languages. Palma takes your word for it.</p>
        ${renderSignerPicker(signs)}
      </section>`;
  } else {
    const header = `
      <header class="review-top">
        <h1 class="page-title" id="page-title" tabindex="-1">Review signs</h1>
        <p class="muted review-meta">
          <span>${remaining} to review</span> ·
          <span>Signing ${signs.map(langShort).join(", ")}</span>
          <button type="button" class="link-btn" id="btn-edit-signs">Change</button>
        </p>
      </header>`;
    if (!item) {
      body = `${header}
        <section class="card stack empty-state">
          <p class="empty-title">You're all caught up.</p>
          <p class="muted">No clips in ${signs.map(langShort).join(" or ")} need your review right now. New clips arrive as people record them.</p>
          <div class="row">
            <button type="button" class="btn" id="btn-reload-queue">Check again</button>
            <a class="btn ghost" href="/contribute" data-route="/contribute">Record a sign</a>
          </div>
        </section>`;
    } else {
      const lang = SIGN_LANGUAGE_BY_CODE[item.language];
      body = `${header}
        <section class="review-card" aria-labelledby="review-word">
          <div class="review-head">
            <h2 class="review-word" id="review-word" tabindex="-1">${esc(cap(item.word))}</h2>
            <p class="review-sense">${esc(item.sense || "General sense")}</p>
            <p class="muted">${esc(lang.shortName)} · ${esc(item.region ?? "General")} · ${esc(item.license)}</p>
          </div>
          <div id="review-player"></div>
          ${
            appState.reviewGlitchOpen
              ? `<div class="glitch-panel stack tight" id="glitch-panel" role="group" aria-labelledby="glitch-q">
                  <p id="glitch-q"><strong>Which part looks broken?</strong> <span class="muted">Optional</span></p>
                  <div class="chip-group">
                    ${ISSUE_CHANNELS.map(
                      (ch) =>
                        `<button type="button" class="chip" data-issue="${ch}" aria-pressed="${appState.reviewIssues.has(
                          ch,
                        )}">${ISSUE_LABELS[ch]}</button>`,
                    ).join("")}
                  </div>
                  <div class="row">
                    <button type="button" class="btn warn" id="rev-confirm-glitch">Send glitch report</button>
                    <button type="button" class="btn" id="rev-cancel-glitch">Cancel</button>
                  </div>
                </div>`
              : ""
          }
          <details class="verdict-help">
            <summary>What do the answers mean?</summary>
            <dl>
              <dt>Valid sign</dt><dd>A correct ${esc(lang.shortName)} sign for this word and meaning, in this region.</dd>
              <dt>Avatar glitch</dt><dd>The sign looks right, but the tracking broke: a hand, the face or a movement is wrong.</dd>
              <dt>Wrong sign</dt><dd>A different sign, or a different meaning.</dd>
              <dt>Not sure</dt><dd>Skip it. Nothing is recorded.</dd>
            </dl>
            <p class="muted">On a keyboard, keys 1 to 4 answer while the clip or the answer buttons have focus.</p>
          </details>
        </section>
        <div class="verdict-dock" role="group" aria-label="Your verdict for ${esc(cap(item.word))}">
          <button type="button" class="btn good" id="rev-valid"><kbd>1</kbd>Valid sign</button>
          <button type="button" class="btn warn" id="rev-glitch" aria-expanded="${appState.reviewGlitchOpen}" aria-controls="glitch-panel"><kbd>2</kbd>Avatar glitch</button>
          <button type="button" class="btn bad" id="rev-wrong"><kbd>3</kbd>Wrong sign</button>
          <button type="button" class="btn" id="rev-skip"><kbd>4</kbd>Not sure</button>
        </div>`;
    }
  }

  main.innerHTML = `<div class="stack page-narrow review-page">${body}</div>`;

  if (item && !pickingSigns && session) {
    const host = main.querySelector<HTMLElement>("#review-player")!;
    activePlayers.push(mountAvatarPlayer(host, item.clip, { label: `Avatar signing “${item.word}”`, key: item.id }));
  }

  main.querySelector("#btn-review-signin")?.addEventListener("click", () => openAuth(root));

  main.querySelectorAll<HTMLButtonElement>("[data-sign-lang]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.dataset.signLang as SignLanguageCode;
      if (appState.signsDraft.has(code)) appState.signsDraft.delete(code);
      else appState.signsDraft.add(code);
      btn.setAttribute("aria-pressed", String(appState.signsDraft.has(code)));
      const save = main.querySelector<HTMLButtonElement>("#btn-save-signs");
      if (save) save.disabled = appState.signsDraft.size === 0 && signs.length === 0;
    });
  });

  main.querySelector<HTMLButtonElement>("#btn-save-signs")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    try {
      const next = await api.updateSigns([...appState.signsDraft]);
      if (appState.session) appState.session = { ...appState.session, signs: next };
      appState.editingSigns = false;
      await refreshReviewQueue();
      renderShell(root);
      root.querySelector<HTMLElement>("#page-title")?.focus({ preventScroll: true });
      showToast(
        "ok",
        next.length ? `You'll review clips in ${next.map(langShort).join(", ")}.` : "You won't receive clips to review.",
      );
    } catch (err) {
      btn.disabled = false;
      showToast("error", errorText(err, "Couldn't save your languages. Try again."));
    }
  });

  main.querySelector("#btn-edit-signs")?.addEventListener("click", () => {
    appState.editingSigns = true;
    appState.signsDraft = new Set(signs);
    renderShell(root);
    root.querySelector<HTMLElement>("[data-sign-lang]")?.focus();
  });
  main.querySelector("#btn-cancel-signs")?.addEventListener("click", () => {
    appState.editingSigns = false;
    renderShell(root);
  });

  main.querySelector("#btn-reload-queue")?.addEventListener("click", async () => {
    try {
      await refreshReviewQueue();
    } catch (err) {
      showToast("error", errorText(err, "Couldn't load the queue. Try again."));
    }
    renderShell(root);
  });

  function advance() {
    appState.reviewIndex++;
    appState.reviewGlitchOpen = false;
    appState.reviewIssues.clear();
    renderShell(root);
    window.scrollTo({ top: 0 });
    root.querySelector<HTMLElement>("#review-word")?.focus({ preventScroll: true });
  }

  async function submitReviewVote(verdict: VoteVerdict, issues: IssueChannel[] = []) {
    if (!item) return;
    const dock = main.querySelector<HTMLElement>(".verdict-dock");
    dock?.querySelectorAll("button").forEach((b) => (b.disabled = true));
    try {
      await api.vote(item.id, verdict, issues);
      const votedIndex = appState.reviewIndex;
      advance();
      showToast("ok", `Saved “${VERDICT_LABELS[verdict]}” for ${cap(item.word)}.`, {
        label: "Change",
        run: () => {
          appState.reviewIndex = votedIndex;
          appState.reviewGlitchOpen = false;
          appState.reviewIssues.clear();
          renderShell(root);
          window.scrollTo({ top: 0 });
          root.querySelector<HTMLElement>("#review-word")?.focus({ preventScroll: true });
        },
      });
    } catch (err) {
      dock?.querySelectorAll("button").forEach((b) => (b.disabled = false));
      if (err instanceof ApiError && err.status === 401) {
        saveSession(null);
        appState.session = null;
        renderShell(root);
      }
      showToast("error", errorText(err, "Your verdict wasn't saved. Try again."));
    }
  }

  main.querySelector("#rev-valid")?.addEventListener("click", () => submitReviewVote("valid"));
  main.querySelector("#rev-wrong")?.addEventListener("click", () => submitReviewVote("wrong_sign"));
  main.querySelector("#rev-skip")?.addEventListener("click", advance);
  main.querySelector("#rev-glitch")?.addEventListener("click", () => {
    appState.reviewGlitchOpen = !appState.reviewGlitchOpen;
    renderShell(root);
    if (appState.reviewGlitchOpen) {
      root.querySelector<HTMLElement>("#glitch-panel")?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
    }
  });
  main.querySelector("#rev-cancel-glitch")?.addEventListener("click", () => {
    appState.reviewGlitchOpen = false;
    appState.reviewIssues.clear();
    renderShell(root);
    root.querySelector<HTMLElement>("#rev-glitch")?.focus();
  });
  main.querySelectorAll<HTMLButtonElement>("[data-issue]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ch = btn.dataset.issue as IssueChannel;
      if (appState.reviewIssues.has(ch)) appState.reviewIssues.delete(ch);
      else appState.reviewIssues.add(ch);
      btn.setAttribute("aria-pressed", String(appState.reviewIssues.has(ch)));
    });
  });
  main.querySelector("#rev-confirm-glitch")?.addEventListener("click", () =>
    submitReviewVote("tracking_issue", [...appState.reviewIssues]),
  );
}

/* ---------- Open data ---------- */

function renderExport(main: HTMLElement) {
  const totalPlayable = appState.languages.reduce((a, l) => a + l.entryCount, 0);
  const totalSubs = appState.languages.reduce((a, l) => a + l.submissionCount, 0);
  const totalVerified = appState.languages.reduce((a, l) => a + l.verifiedCount, 0);
  const origin = window.location.origin;
  const apiLines = [
    `GET  ${origin}/api/languages`,
    `GET  ${origin}/api/packs?lang=fsl`,
    `GET  ${origin}/api/entries?lang=fsl&pack=greetings`,
    `GET  ${origin}/api/prompts?lang=fsl`,
    `POST ${origin}/api/requests`,
    `POST ${origin}/api/auth/session`,
    `GET  ${origin}/api/export/bundle.json?lang=fsl&status=all`,
    `GET  ${origin}/api/export/bundle.ndjson?lang=fsl&status=verified`,
  ];

  main.innerHTML = `
    <div class="stack page-wide">
      <section class="card stack" aria-labelledby="page-title">
        <h1 class="page-title" id="page-title" tabindex="-1">Open pose database</h1>
        <p class="muted measure">
          Every clip in Palma is a pose-only JSON animation with an SPDX license and attribution. Downloads include
          verified clips and clips awaiting review. Flagged and withdrawn clips are left out, and private consent
          records are never exported.
        </p>

        <dl class="stat-row">
          <div><dt>Signs with a clip</dt><dd>${totalPlayable}</dd></div>
          <div><dt>Published clips</dt><dd>${totalSubs}</dd></div>
          <div><dt>Verified by signers</dt><dd>${totalVerified}</dd></div>
        </dl>

        <div class="row">
          <a class="btn primary" href="/api/export/bundle.json?status=all" download>Download JSON</a>
          <a class="btn" href="/api/export/bundle.ndjson?status=all" download>Download NDJSON</a>
          <a class="btn" href="/api/export/bundle.json?status=verified" download>JSON, verified only</a>
        </div>
      </section>

      <section class="card stack" aria-labelledby="langs-title">
        <h2 class="section-title" id="langs-title">Languages and starter pack progress</h2>
        <ul class="plain-list">
          ${appState.languages
            .filter((l) => l.promptCount > 0 || l.submissionCount > 0)
            .map(
              (l) => `
              <li class="row spread">
                <span><strong>${esc(l.shortName)}</strong> <span class="muted">${esc(l.name)}</span></span>
                <span class="muted">${l.entryCount} of ${l.promptCount} words recorded · ${l.verifiedCount} verified</span>
              </li>`,
            )
            .join("")}
        </ul>
      </section>

      <section class="card stack" aria-labelledby="api-title">
        <div class="row spread">
          <h2 class="section-title" id="api-title">Public HTTP API</h2>
          <button type="button" class="btn sm" id="btn-copy-api">Copy</button>
        </div>
        <pre class="code-block" tabindex="0" aria-label="API endpoints"><code>${esc(apiLines.join("\n"))}</code></pre>
      </section>
    </div>
  `;

  main.querySelector("#btn-copy-api")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(apiLines.join("\n"));
      showToast("ok", "API endpoints copied.");
    } catch {
      showToast("error", "Copying isn't allowed here. Select the text and copy it instead.");
    }
  });
}

/* ---------- About ---------- */

function renderAbout(main: HTMLElement) {
  main.innerHTML = `
    <div class="stack page-wide">
      <section class="card stack" aria-labelledby="page-title">
        <h1 class="page-title" id="page-title" tabindex="-1">About Palma</h1>
        <p class="measure">
          Palma is a small, non-commercial hobby project. It is made by someone from outside the Deaf community who
          wanted an open place to look up signs across sign languages. All code and data are open source and openly
          licensed. Nothing here is sold, and there are no ads or tracking.
        </p>
      </section>

      <section class="card stack" aria-labelledby="about-avatar">
        <h2 class="section-title" id="about-avatar">What the avatar is, and isn't</h2>
        <p class="measure">
          The skeleton avatar is a reference for learners looking up single signs. It is not translation and does not
          replace Deaf signers or qualified interpreters. A pose skeleton also loses detail, especially facial
          expression and mouth shapes, which carry meaning in sign languages. When in doubt, learn from people.
        </p>
      </section>

      <section class="card stack" aria-labelledby="about-signers">
        <h2 class="section-title" id="about-signers">Signers decide</h2>
        <p class="measure">
          Only people who sign a language can review its clips. Regional and community variants sit side by side as
          equals: a review asks whether a sign is valid for its meaning and region, never which single sign is
          correct.
        </p>
      </section>

      <section class="card stack" aria-labelledby="about-privacy">
        <h2 class="section-title" id="about-privacy">Privacy</h2>
        <p class="measure">
          When you record, video never leaves your browser. Only body, hand, and face landmarks are published. That
          pose data is not anonymous: people who know you may recognize how you move. You can withdraw any clip you
          published.
        </p>
      </section>

      <section class="card stack" aria-labelledby="about-credits">
        <h2 class="section-title" id="about-credits">Data and thanks</h2>
        <ul class="plain-list">
          <li><span><strong>LSF clips</strong> <span class="muted">from
            <a href="https://lingualibre.org" rel="noopener">Lingua Libre</a> contributors, CC0</span></span></li>
          <li><span><strong>ASL clips</strong> <span class="muted">from
            <a href="https://signdata.cc.gatech.edu/view/datasets/popsign_v1_0/index.html" rel="noopener">PopSign ASL v1.0</a>
            (Georgia Tech &amp; DPAN), CC BY 4.0</span></span></li>
        </ul>
        <p class="measure muted">
          Inspired by community dictionaries such as <a href="https://signdict.org" rel="noopener">SignDict</a> and
          <a href="https://signbank.org" rel="noopener">SignPuddle</a>. Everything published here can be downloaded from
          <a href="/open-db" data-route="/open-db">Open data</a>.
        </p>
      </section>

      <section class="card stack" aria-labelledby="about-feedback">
        <h2 class="section-title" id="about-feedback">Tell us what feels wrong</h2>
        <p class="measure">
          If you are Deaf or a signer and something here feels off, from a clip to the whole idea, that feedback
          matters most.
        </p>
      </section>
    </div>
  `;
}

/* ---------- Boot ---------- */

function isTypingTarget(el: EventTarget | null): boolean {
  return (
    el instanceof HTMLElement &&
    (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))
  );
}

async function boot() {
  const root = document.querySelector<HTMLElement>("#app")!;
  window.addEventListener("resize", () => syncNavHeight(root));
  window.addEventListener("popstate", () => {
    void navigateTo(root, window.location.pathname + window.location.search, { replace: true });
  });

  root.addEventListener("click", async (ev) => {
    const link = (ev.target as Element).closest<HTMLAnchorElement>("a[data-route]");
    // Let modified clicks open a new tab like any link.
    if (!link || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    ev.preventDefault();
    const menu = root.querySelector<HTMLDetailsElement>("#account-menu");
    if (menu) menu.open = false;
    await navigateTo(root, link.dataset.route!);
  });
  // Close the account menu on outside click or Escape, like a native menu.
  document.addEventListener("click", (ev) => {
    const menu = root.querySelector<HTMLDetailsElement>("#account-menu");
    if (menu?.open && !menu.contains(ev.target as Node)) menu.open = false;
  });
  document.addEventListener("keydown", (ev) => {
    const menu = root.querySelector<HTMLDetailsElement>("#account-menu");
    if (ev.key === "Escape" && menu?.open) {
      menu.open = false;
      root.querySelector<HTMLElement>("#menu-toggle")?.focus();
      return;
    }
    // Review shortcuts: 1–4 pick a verdict, only while focus is on the clip or the verdict buttons (WCAG 2.1.4).
    if (appState.page !== "review" || ev.metaKey || ev.ctrlKey || ev.altKey || isTypingTarget(ev.target)) return;
    if (!(ev.target instanceof Element) || !ev.target.closest(".review-card, .verdict-dock")) return;
    if (root.querySelector("dialog[open]")) return;
    const id = { "1": "#rev-valid", "2": "#rev-glitch", "3": "#rev-wrong", "4": "#rev-skip" }[ev.key];
    const btn = id ? root.querySelector<HTMLButtonElement>(id) : null;
    if (btn && !btn.disabled) {
      ev.preventDefault();
      btn.click();
    }
  });

  if (appState.session) {
    try {
      const account = await api.account();
      appState.session = { ...appState.session, signs: account.signs };
      saveSession(appState.session);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        saveSession(null);
        appState.session = null;
      }
    }
  }

  await navigateTo(root, window.location.pathname + window.location.search, { replace: true, keepFocus: true });
}

boot().catch((err) => {
  const root = document.querySelector<HTMLElement>("#app");
  if (root) {
    root.innerHTML = `<div class="main"><p class="notice error" role="alert">Palma couldn't start: ${esc(
      errorText(err, String(err)),
    )} Reload the page to try again.</p></div>`;
  }
});
