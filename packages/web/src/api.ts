import type {
  AccountSession,
  CreateSubmissionInput,
  EntryDetail,
  EntrySummary,
  IssueChannel,
  PackId,
  PackStats,
  PromptItem,
  PublicSubmissionRecord,
  RequestWordInput,
  ReviewQueueItem,
  SignLanguageCode,
  VoteVerdict,
} from "@palma/core";

export interface LanguageSummary {
  code: SignLanguageCode;
  name: string;
  shortName: string;
  spokenLocale: string;
  entryCount: number;
  promptCount: number;
  submissionCount: number;
  verifiedCount: number;
}

const SESSION_KEY = "palma-session";

export function getSavedSession(): AccountSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AccountSession>;
    if (typeof parsed.accountId === "string" && typeof parsed.handle === "string" && typeof parsed.token === "string") {
      // Sessions saved before the signer flag existed have no `signs`; treat them as "not declared yet".
      return { ...(parsed as AccountSession), signs: Array.isArray(parsed.signs) ? parsed.signs : [] };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveSession(session: AccountSession | null): void {
  try {
    if (!session) localStorage.removeItem(SESSION_KEY);
    else localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage blocked (private mode): the session lasts for this page only.
  }
}

/** HTTP status travels with the message so callers can tell "signed out" from "refused". */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const session = getSavedSession();
  if (session?.token) {
    headers.authorization = `Bearer ${session.token}`;
  }
  return headers;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError("Can't reach Palma right now. Check your connection and try again.", 0);
  }
  let data: { error?: unknown } | null = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message =
      typeof data?.error === "string"
        ? data.error
        : res.status >= 500
          ? "Palma had a problem on its side. Try again in a moment."
          : `Something went wrong (error ${res.status}). Try again.`;
    throw new ApiError(message, res.status);
  }
  return data as T;
}

export const api = {
  createSession: (handle: string) =>
    fetchJson<{ session: AccountSession }>("/api/auth/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle }),
    }).then((r) => {
      saveSession(r.session);
      return r.session;
    }),

  account: () =>
    fetchJson<{ account: { accountId: string; handle: string; signs: SignLanguageCode[] } }>("/api/account", {
      headers: authHeaders(),
    }).then((r) => r.account),

  updateSigns: (signs: SignLanguageCode[]) =>
    fetchJson<{ account: { signs: SignLanguageCode[] } }>("/api/account", {
      method: "PUT",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ signs }),
    }).then((r) => {
      const current = getSavedSession();
      if (current) saveSession({ ...current, signs: r.account.signs });
      return r.account.signs;
    }),

  languages: () => fetchJson<{ languages: LanguageSummary[] }>("/api/languages").then((r) => r.languages),

  packs: (lang?: string) => {
    const qs = lang && lang !== "all" ? `?lang=${encodeURIComponent(lang)}` : "";
    return fetchJson<{ packs: PackStats[] }>(`/api/packs${qs}`).then((r) => r.packs);
  },

  entries: (opts: { lang?: string; q?: string; pack?: string; status?: string }) => {
    const params = new URLSearchParams();
    if (opts.lang && opts.lang !== "all") params.set("lang", opts.lang);
    if (opts.q?.trim()) params.set("q", opts.q.trim());
    if (opts.pack && opts.pack !== "all") params.set("pack", opts.pack);
    if (opts.status && opts.status !== "all") params.set("status", opts.status);
    const qs = params.toString();
    return fetchJson<{ entries: EntrySummary[] }>(`/api/entries${qs ? `?${qs}` : ""}`).then((r) => r.entries);
  },

  entryDetail: (language: SignLanguageCode, word: string) =>
    fetchJson<{ entry: EntryDetail }>(`/api/entries/${language}/${encodeURIComponent(word)}`).then((r) => r.entry),

  requestWord: (payload: RequestWordInput) =>
    fetchJson<{ prompt: PromptItem }>("/api/requests", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).then((r) => r.prompt),

  prompts: (opts: { lang?: string; pack?: PackId | "all"; limit?: number }) => {
    const params = new URLSearchParams();
    if (opts.lang && opts.lang !== "all") params.set("lang", opts.lang);
    if (opts.pack && opts.pack !== "all") params.set("pack", opts.pack);
    if (opts.limit) params.set("limit", String(opts.limit));
    const qs = params.toString();
    return fetchJson<{ prompts: PromptItem[] }>(`/api/prompts${qs ? `?${qs}` : ""}`).then((r) => r.prompts);
  },

  reviewQueue: (opts: { lang?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (opts.lang && opts.lang !== "all") params.set("lang", opts.lang);
    if (opts.limit) params.set("limit", String(opts.limit));
    const qs = params.toString();
    return fetchJson<{ submissions: ReviewQueueItem[] }>(`/api/review-queue${qs ? `?${qs}` : ""}`, {
      headers: authHeaders(),
    }).then((r) => r.submissions);
  },

  submit: (payload: CreateSubmissionInput) =>
    fetchJson<{ submission: PublicSubmissionRecord }>("/api/submissions", {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(payload),
    }).then((r) => r.submission),

  vote: (submissionId: string, verdict: VoteVerdict, issues: IssueChannel[] = []) =>
    fetchJson<{ submission: PublicSubmissionRecord }>(
      `/api/submissions/${encodeURIComponent(submissionId)}/vote`,
      {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ verdict, issues }),
      },
    ).then((r) => r.submission),

  withdraw: (submissionId: string) =>
    fetchJson<{ submission: PublicSubmissionRecord }>(
      `/api/submissions/${encodeURIComponent(submissionId)}/withdraw`,
      {
        method: "POST",
        headers: authHeaders(),
      },
    ).then((r) => r.submission),
};
