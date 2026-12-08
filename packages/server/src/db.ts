import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  computeSubmissionStatus,
  foldWordForSearch,
  LICENSE_URLS,
  normalizeWord,
  PACK_IDS,
  SIGN_LANGUAGES,
  type AccountId,
  type AccountSession,
  type AttributionRecord,
  type CreateSubmissionInput,
  type DistributionBundle,
  type EntryDetail,
  type EntryId,
  type EntrySummary,
  type IssueChannel,
  type PackId,
  type PackStats,
  type PoseClip,
  type PromptItem,
  type PublicSubmissionRecord,
  type ReviewQueueItem,
  type RequestWordInput,
  type SignLanguageCode,
  type SpdxLicense,
  type SubmissionId,
  type SubmissionStatus,
  type VoteInput,
  type VoteSummary,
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

export interface AuthAccount {
  accountId: AccountId;
  handle: string;
  signs: SignLanguageCode[];
}

/** Seed clips were stored with the raw extractor object stringified; this is the value every seed file carries. */
const SEED_EXTRACTOR_LABEL = "mediapipe-holistic-tasks@1.3.0";

function parseSigns(raw: string | null | undefined): SignLanguageCode[] {
  try {
    const parsed = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((c): c is SignLanguageCode => typeof c === "string") : [];
  } catch {
    return [];
  }
}

interface EntryRow {
  id: string;
  language: string;
  word: string;
  normalized_word: string;
  sense: string;
  pack: string | null;
  tier: number;
  request_count: number;
  updated_at: string;
}

interface SubmissionRow {
  id: string;
  entry_id: string;
  language: string;
  word: string;
  region: string | null;
  contributor_id: string;
  status: string;
  license: string;
  license_url: string;
  attribution_json: string;
  clip_json: string;
  created_at: string;
}

interface VoteRow {
  submission_id: string;
  verdict: string;
  issues_json: string;
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function emptyVoteSummary(): VoteSummary {
  return {
    valid: 0,
    trackingIssue: 0,
    wrongSign: 0,
    total: 0,
    score: 0,
    issueCounts: {},
  };
}

export class PalmaDb {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        token_hash TEXT UNIQUE NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY,
        language TEXT NOT NULL,
        word TEXT NOT NULL,
        normalized_word TEXT NOT NULL,
        sense TEXT NOT NULL DEFAULT '',
        pack TEXT,
        tier INTEGER NOT NULL DEFAULT 2,
        request_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(language, normalized_word)
      );

      CREATE TABLE IF NOT EXISTS submissions (
        id TEXT PRIMARY KEY,
        entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
        language TEXT NOT NULL,
        word TEXT NOT NULL,
        region TEXT,
        contributor_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        license TEXT NOT NULL,
        license_url TEXT NOT NULL,
        attribution_json TEXT NOT NULL,
        consent_json TEXT NOT NULL,
        clip_json TEXT NOT NULL,
        source_key TEXT UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS votes (
        submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
        account_id TEXT NOT NULL,
        verdict TEXT NOT NULL,
        issues_json TEXT NOT NULL DEFAULT '[]',
        region_note TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (submission_id, account_id)
      );

      CREATE INDEX IF NOT EXISTS idx_entries_lang_norm ON entries(language, normalized_word);
      CREATE INDEX IF NOT EXISTS idx_entries_lang_pack ON entries(language, pack);
      CREATE INDEX IF NOT EXISTS idx_submissions_entry ON submissions(entry_id);
      CREATE INDEX IF NOT EXISTS idx_submissions_lang_status ON submissions(language, status);
      CREATE INDEX IF NOT EXISTS idx_submissions_contributor ON submissions(contributor_id);
    `);
    this.migrate();
  }

  /** Idempotent, additive migrations for databases created by earlier versions. */
  private migrate(): void {
    const accountCols = this.db.prepare("PRAGMA table_info(accounts)").all() as unknown as { name: string }[];
    if (!accountCols.some((c) => c.name === "signs_json")) {
      this.db.exec("ALTER TABLE accounts ADD COLUMN signs_json TEXT NOT NULL DEFAULT '[]'");
    }
    this.db
      .prepare(
        `UPDATE submissions
            SET attribution_json = json_set(attribution_json, '$.extractor', ?)
          WHERE json_extract(attribution_json, '$.extractor') = '[object Object]'`,
      )
      .run(SEED_EXTRACTOR_LABEL);
  }

  close(): void {
    this.db.close();
  }

  createOrGetSession(handle: string): AccountSession {
    const accountId = `acc_${crypto.randomBytes(6).toString("hex")}` as AccountId;
    const token = `sc_${crypto.randomBytes(24).toString("hex")}`;
    const tokenHash = sha256(token);
    const now = new Date().toISOString();

    this.db
      .prepare("INSERT INTO accounts (id, handle, token_hash, created_at) VALUES (?, ?, ?, ?)")
      .run(accountId, handle, tokenHash, now);

    return { accountId, handle, token, signs: [] };
  }

  authenticateToken(token: string): AuthAccount | null {
    if (!token) return null;
    const row = this.db
      .prepare("SELECT id, handle, signs_json FROM accounts WHERE token_hash = ?")
      .get(sha256(token)) as unknown as { id: string; handle: string; signs_json: string } | undefined;
    if (!row) return null;
    return { accountId: row.id as AccountId, handle: row.handle, signs: parseSigns(row.signs_json) };
  }

  updateSigns(accountId: AccountId, signs: SignLanguageCode[]): SignLanguageCode[] {
    this.db.prepare("UPDATE accounts SET signs_json = ? WHERE id = ?").run(JSON.stringify(signs), accountId);
    return signs;
  }

  seedPrompt(input: {
    language: SignLanguageCode;
    word: string;
    sense: string;
    pack: PackId;
    tier: 1 | 2;
  }): { created: boolean } {
    const now = new Date().toISOString();
    const norm = normalizeWord(input.word);
    const existing = this.db
      .prepare("SELECT id, sense, pack, tier FROM entries WHERE language = ? AND normalized_word = ?")
      .get(input.language, norm) as unknown as
      | { id: string; sense: string; pack: string | null; tier: number }
      | undefined;

    if (!existing) {
      const entryId = `ent_${crypto.randomBytes(6).toString("hex")}`;
      this.db
        .prepare(
          `INSERT INTO entries (id, language, word, normalized_word, sense, pack, tier, request_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(entryId, input.language, input.word, norm, input.sense, input.pack, input.tier, now, now);
      return { created: true };
    }

    const nextSense = existing.sense || input.sense;
    const nextPack = existing.pack ?? input.pack;
    const nextTier = Math.min(existing.tier, input.tier);
    if (nextSense !== existing.sense || nextPack !== existing.pack || nextTier !== existing.tier) {
      this.db
        .prepare("UPDATE entries SET sense = ?, pack = ?, tier = ?, updated_at = ? WHERE id = ?")
        .run(nextSense, nextPack, nextTier, now, existing.id);
    }
    return { created: false };
  }

  private voteMapForSubmissions(submissionIds: string[]): Map<string, VoteSummary> {
    const map = new Map<string, VoteSummary>();
    for (const id of submissionIds) {
      map.set(id, emptyVoteSummary());
    }
    if (submissionIds.length === 0) return map;

    const placeholders = submissionIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(`SELECT submission_id, verdict, issues_json FROM votes WHERE submission_id IN (${placeholders})`)
      .all(...submissionIds) as unknown as VoteRow[];

    for (const row of rows) {
      const summary = map.get(row.submission_id);
      if (!summary) continue;
      if (row.verdict === "valid") {
        summary.valid++;
      } else if (row.verdict === "tracking_issue") {
        summary.trackingIssue++;
        const issues = JSON.parse(row.issues_json) as IssueChannel[];
        for (const ch of issues) {
          summary.issueCounts[ch] = (summary.issueCounts[ch] ?? 0) + 1;
        }
      } else if (row.verdict === "wrong_sign") {
        summary.wrongSign++;
      }
      summary.total = summary.valid + summary.trackingIssue + summary.wrongSign;
      summary.score = summary.valid - (summary.trackingIssue + summary.wrongSign);
    }
    return map;
  }

  private hydratePublicSubmissions(rows: SubmissionRow[]): PublicSubmissionRecord[] {
    const votesBySub = this.voteMapForSubmissions(rows.map((r) => r.id));
    return rows.map((row) => ({
      id: row.id as SubmissionId,
      entryId: row.entry_id as EntryId,
      language: row.language as SignLanguageCode,
      word: row.word,
      region: row.region,
      contributorId: row.contributor_id as AccountId,
      status: row.status as SubmissionStatus,
      license: row.license as SpdxLicense,
      licenseUrl: row.license_url,
      attribution: JSON.parse(row.attribution_json) as AttributionRecord,
      clip: JSON.parse(row.clip_json) as PoseClip,
      votes: votesBySub.get(row.id) ?? emptyVoteSummary(),
      createdAt: row.created_at,
    }));
  }

  listLanguages(): LanguageSummary[] {
    const promptCounts = new Map<string, number>();
    const playableCounts = new Map<string, number>();
    const subCounts = new Map<string, { total: number; verified: number }>();

    for (const row of this.db
      .prepare("SELECT language, COUNT(*) AS c FROM entries GROUP BY language")
      .all() as unknown as { language: string; c: number }[]) {
      promptCounts.set(row.language, Number(row.c));
    }

    for (const row of this.db
      .prepare(
        `SELECT language, COUNT(DISTINCT entry_id) AS entries,
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'verified' THEN 1 ELSE 0 END) AS verified
         FROM submissions
         WHERE status != 'withdrawn'
         GROUP BY language`,
      )
      .all() as unknown as { language: string; entries: number; total: number; verified: number }[]) {
      playableCounts.set(row.language, Number(row.entries));
      subCounts.set(row.language, { total: Number(row.total), verified: Number(row.verified ?? 0) });
    }

    return SIGN_LANGUAGES.map((lang) => {
      const sub = subCounts.get(lang.code) ?? { total: 0, verified: 0 };
      return {
        ...lang,
        entryCount: playableCounts.get(lang.code) ?? 0,
        promptCount: promptCounts.get(lang.code) ?? 0,
        submissionCount: sub.total,
        verifiedCount: sub.verified,
      };
    });
  }

  listPackStats(lang?: SignLanguageCode): PackStats[] {
    const where = lang ? "WHERE e.language = ? AND e.pack IS NOT NULL" : "WHERE e.pack IS NOT NULL";
    const params = lang ? [lang] : [];
    const rows = this.db
      .prepare(
        `SELECT e.pack AS pack,
                COUNT(DISTINCT e.id) AS total_prompts,
                COUNT(DISTINCT CASE WHEN s.id IS NOT NULL THEN e.id END) AS recorded_entries
         FROM entries e
         LEFT JOIN submissions s ON s.entry_id = e.id AND s.status != 'withdrawn'
         ${where}
         GROUP BY e.pack`,
      )
      .all(...params) as unknown as { pack: string; total_prompts: number; recorded_entries: number }[];

    const byPack = new Map(
      rows.map((r) => [r.pack, { totalPrompts: Number(r.total_prompts), recordedEntries: Number(r.recorded_entries) }]),
    );

    return PACK_IDS.map((pack) => ({
      pack,
      totalPrompts: byPack.get(pack)?.totalPrompts ?? 0,
      recordedEntries: byPack.get(pack)?.recordedEntries ?? 0,
    }));
  }

  listEntries(opts: {
    lang?: SignLanguageCode;
    q?: string;
    pack?: PackId;
    status?: "all" | "verified" | "pending" | "flagged";
  }): EntrySummary[] {
    const where: string[] = [
      "EXISTS (SELECT 1 FROM submissions s WHERE s.entry_id = e.id AND s.status != 'withdrawn')",
    ];
    const params: string[] = [];
    if (opts.lang) {
      where.push("e.language = ?");
      params.push(opts.lang);
    }
    if (opts.pack) {
      where.push("e.pack = ?");
      params.push(opts.pack);
    }

    const sql = `SELECT e.id, e.language, e.word, e.normalized_word, e.sense, e.pack, e.tier, e.request_count, e.updated_at
                 FROM entries e
                 WHERE ${where.join(" AND ")}
                 ORDER BY e.normalized_word ASC`;
    let entries = this.db.prepare(sql).all(...params) as unknown as EntryRow[];

    if (opts.q && opts.q.trim()) {
      const folded = foldWordForSearch(opts.q);
      entries = entries.filter(
        (e) =>
          foldWordForSearch(e.word).includes(folded) || foldWordForSearch(e.sense).includes(folded),
      );
    }

    return this.attachEntrySummaries(entries, opts.status);
  }

  private attachEntrySummaries(
    entries: EntryRow[],
    statusFilter?: "all" | "verified" | "pending" | "flagged",
  ): EntrySummary[] {
    if (entries.length === 0) return [];

    const entryIds = entries.map((e) => e.id);
    const placeholders = entryIds.map(() => "?").join(",");
    const subs = this.db
      .prepare(
        `SELECT id, entry_id, region, status FROM submissions WHERE entry_id IN (${placeholders}) AND status != 'withdrawn'`,
      )
      .all(...entryIds) as unknown as { id: string; entry_id: string; region: string | null; status: string }[];

    const votesBySub = this.voteMapForSubmissions(subs.map((s) => s.id));
    const byEntry = new Map<string, typeof subs>();
    for (const s of subs) {
      const list = byEntry.get(s.entry_id) ?? [];
      list.push(s);
      byEntry.set(s.entry_id, list);
    }

    const results: EntrySummary[] = [];
    for (const e of entries) {
      const list = byEntry.get(e.id) ?? [];
      if (list.length === 0) continue;

      const verifiedCount = list.filter((s) => s.status === "verified").length;
      const pendingCount = list.filter((s) => s.status === "pending").length;
      const flaggedCount = list.filter((s) => s.status === "flagged").length;
      if (statusFilter === "verified" && verifiedCount === 0) continue;
      if (statusFilter === "pending" && pendingCount === 0) continue;
      if (statusFilter === "flagged" && flaggedCount === 0) continue;

      let topScore = Number.NEGATIVE_INFINITY;
      const regions = new Set<string>();
      for (const s of list) {
        const sc = votesBySub.get(s.id)?.score ?? 0;
        if (sc > topScore) topScore = sc;
        if (s.region) regions.add(s.region);
      }

      results.push({
        id: e.id as EntryId,
        language: e.language as SignLanguageCode,
        word: e.word,
        normalizedWord: e.normalized_word,
        sense: e.sense,
        pack: (e.pack as PackId | null) ?? null,
        requestCount: Number(e.request_count),
        submissionCount: list.length,
        verifiedCount,
        topScore: list.length ? topScore : 0,
        regions: [...regions].sort(),
        updatedAt: e.updated_at,
      });
    }

    return results;
  }

  getEntryDetail(entryId: string): EntryDetail | null {
    const row = this.db
      .prepare(
        "SELECT id, language, word, normalized_word, sense, pack, tier, request_count, updated_at FROM entries WHERE id = ?",
      )
      .get(entryId) as unknown as EntryRow | undefined;
    if (!row) return null;

    const subRows = this.db
      .prepare(
        `SELECT id, entry_id, language, word, region, contributor_id, status, license, license_url,
                attribution_json, clip_json, created_at
         FROM submissions WHERE entry_id = ? AND status != 'withdrawn'`,
      )
      .all(entryId) as unknown as SubmissionRow[];

    const submissions = this.hydratePublicSubmissions(subRows).sort((a, b) => {
      const rank = (s: SubmissionStatus) => (s === "verified" ? 0 : s === "pending" ? 1 : 2);
      return rank(a.status) - rank(b.status) || b.votes.score - a.votes.score || b.createdAt.localeCompare(a.createdAt);
    });

    const regions = [...new Set(submissions.map((s) => s.region).filter((r): r is string => Boolean(r)))].sort();
    return {
      id: row.id as EntryId,
      language: row.language as SignLanguageCode,
      word: row.word,
      normalizedWord: row.normalized_word,
      sense: row.sense,
      pack: (row.pack as PackId | null) ?? null,
      requestCount: Number(row.request_count),
      submissionCount: submissions.length,
      verifiedCount: submissions.filter((s) => s.status === "verified").length,
      topScore: submissions.length ? Math.max(...submissions.map((s) => s.votes.score)) : 0,
      regions,
      updatedAt: row.updated_at,
      submissions,
    };
  }

  findEntryDetail(language: SignLanguageCode, word: string): EntryDetail | null {
    const row = this.db
      .prepare("SELECT id FROM entries WHERE language = ? AND normalized_word = ?")
      .get(language, normalizeWord(word)) as unknown as { id: string } | undefined;
    return row ? this.getEntryDetail(row.id) : null;
  }

  requestWord(input: RequestWordInput): PromptItem {
    const now = new Date().toISOString();
    const norm = normalizeWord(input.word);

    let entry = this.db
      .prepare("SELECT id, word, sense, pack, request_count FROM entries WHERE language = ? AND normalized_word = ?")
      .get(input.language, norm) as unknown as
      | { id: string; word: string; sense: string; pack: string | null; request_count: number }
      | undefined;

    if (!entry) {
      const entryId = `ent_${crypto.randomBytes(6).toString("hex")}`;
      this.db
        .prepare(
          `INSERT INTO entries (id, language, word, normalized_word, sense, pack, tier, request_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 2, 1, ?, ?)`,
        )
        .run(entryId, input.language, input.word, norm, input.sense, input.pack, now, now);
      entry = { id: entryId, word: input.word, sense: input.sense, pack: input.pack, request_count: 1 };
    } else {
      const nextSense = entry.sense || input.sense;
      const nextPack = entry.pack ?? input.pack;
      const nextCount = Number(entry.request_count) + 1;
      this.db
        .prepare("UPDATE entries SET sense = ?, pack = ?, request_count = ?, updated_at = ? WHERE id = ?")
        .run(nextSense, nextPack, nextCount, now, entry.id);
      entry = { ...entry, sense: nextSense, pack: nextPack, request_count: nextCount };
    }

    const subCountRow = this.db
      .prepare("SELECT COUNT(*) AS c FROM submissions WHERE entry_id = ? AND status != 'withdrawn'")
      .get(entry.id) as unknown as { c: number };

    return {
      entryId: entry.id as EntryId,
      language: input.language,
      word: entry.word,
      sense: entry.sense,
      pack: (entry.pack as PackId | null) ?? null,
      requestCount: Number(entry.request_count),
      submissionCount: Number(subCountRow.c),
    };
  }

  getPromptQueue(opts: { lang?: SignLanguageCode; pack?: PackId; limit?: number }): PromptItem[] {
    const limit = Math.max(1, Math.min(100, opts.limit ?? 40));
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (opts.lang) {
      where.push("e.language = ?");
      params.push(opts.lang);
    }
    if (opts.pack) {
      where.push("e.pack = ?");
      params.push(opts.pack);
    }
    params.push(limit);

    const rows = this.db
      .prepare(
        `SELECT e.id AS entry_id, e.language, e.word, e.sense, e.pack, e.request_count,
                (SELECT COUNT(*) FROM submissions s WHERE s.entry_id = e.id AND s.status != 'withdrawn') AS submission_count
         FROM entries e
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY e.request_count DESC, submission_count ASC, e.tier ASC, e.normalized_word ASC
         LIMIT ?`,
      )
      .all(...params) as unknown as {
      entry_id: string;
      language: string;
      word: string;
      sense: string;
      pack: string | null;
      request_count: number;
      submission_count: number;
    }[];

    return rows.map((r) => ({
      entryId: r.entry_id as EntryId,
      language: r.language as SignLanguageCode,
      word: r.word,
      sense: r.sense,
      pack: (r.pack as PackId | null) ?? null,
      requestCount: Number(r.request_count),
      submissionCount: Number(r.submission_count),
    }));
  }

  getReviewQueue(opts: {
    lang?: SignLanguageCode;
    accountId?: AccountId;
    signs?: SignLanguageCode[];
    limit?: number;
  }): ReviewQueueItem[] {
    const limit = Math.max(1, Math.min(50, opts.limit ?? 20));
    const where: string[] = ["s.status IN ('pending', 'verified')"];
    const params: (string | number)[] = [];
    if (opts.lang) {
      where.push("s.language = ?");
      params.push(opts.lang);
    }
    if (opts.accountId) {
      where.push("s.contributor_id != ?");
      params.push(opts.accountId);
      where.push("NOT EXISTS (SELECT 1 FROM votes v WHERE v.submission_id = s.id AND v.account_id = ?)");
      params.push(opts.accountId);
    }
    if (opts.signs) {
      // Validation is for signers: only queue clips in languages the account signs.
      if (opts.signs.length === 0) return [];
      where.push(`s.language IN (${opts.signs.map(() => "?").join(", ")})`);
      params.push(...opts.signs);
    }
    params.push(limit);

    const rows = this.db
      .prepare(
        `SELECT s.id, s.entry_id, s.language, s.word, s.region, s.contributor_id, s.status, s.license, s.license_url,
                s.attribution_json, s.clip_json, s.created_at, e.sense AS sense
         FROM submissions s
         JOIN entries e ON e.id = s.entry_id
         WHERE ${where.join(" AND ")}
         ORDER BY CASE WHEN s.status = 'pending' THEN 0 ELSE 1 END,
                  (SELECT COUNT(*) FROM votes v WHERE v.submission_id = s.id) ASC,
                  s.created_at DESC
         LIMIT ?`,
      )
      .all(...params) as unknown as (SubmissionRow & { sense: string })[];

    const hydrated = this.hydratePublicSubmissions(rows);
    return hydrated.map((sub, i) => ({ ...sub, sense: rows[i]!.sense ?? "" }));
  }

  hasSourceKey(sourceKey: string): boolean {
    return this.db.prepare("SELECT 1 FROM submissions WHERE source_key = ?").get(sourceKey) !== undefined;
  }

  createSubmission(
    input: CreateSubmissionInput,
    opts: { contributorId: AccountId; sourceKey?: string },
  ): { submission: PublicSubmissionRecord; created: boolean } {
    const now = new Date().toISOString();
    const norm = normalizeWord(input.word);

    if (opts.sourceKey) {
      const existing = this.db
        .prepare(
          `SELECT id, entry_id, language, word, region, contributor_id, status, license, license_url,
                  attribution_json, clip_json, created_at
           FROM submissions WHERE source_key = ?`,
        )
        .get(opts.sourceKey) as unknown as SubmissionRow | undefined;
      if (existing) {
        return { submission: this.hydratePublicSubmissions([existing])[0]!, created: false };
      }
    }

    this.db.exec("BEGIN");
    try {
      let entry = this.db
        .prepare("SELECT id, sense, pack FROM entries WHERE language = ? AND normalized_word = ?")
        .get(input.language, norm) as unknown as { id: string; sense: string; pack: string | null } | undefined;

      if (!entry) {
        const entryId = `ent_${crypto.randomBytes(6).toString("hex")}`;
        this.db
          .prepare(
            `INSERT INTO entries (id, language, word, normalized_word, sense, pack, tier, request_count, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 2, 0, ?, ?)`,
          )
          .run(entryId, input.language, input.word, norm, input.sense, input.pack, now, now);
        entry = { id: entryId, sense: input.sense, pack: input.pack };
      } else {
        const nextSense = !entry.sense && input.sense ? input.sense : entry.sense;
        const nextPack = !entry.pack && input.pack ? input.pack : entry.pack;
        this.db
          .prepare("UPDATE entries SET sense = ?, pack = ?, updated_at = ? WHERE id = ?")
          .run(nextSense, nextPack, now, entry.id);
      }

      const subId = `sub_${crypto.randomBytes(6).toString("hex")}`;
      const licenseUrl = LICENSE_URLS[input.license];
      this.db
        .prepare(
          `INSERT INTO submissions (
            id, entry_id, language, word, region, contributor_id, status, license, license_url,
            attribution_json, consent_json, clip_json, source_key, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          subId,
          entry.id,
          input.language,
          input.word,
          input.region,
          opts.contributorId,
          input.license,
          licenseUrl,
          JSON.stringify(input.attribution),
          JSON.stringify(input.consent),
          JSON.stringify(input.clip),
          opts.sourceKey ?? null,
          now,
          now,
        );

      this.db.exec("COMMIT");

      const inserted = this.db
        .prepare(
          `SELECT id, entry_id, language, word, region, contributor_id, status, license, license_url,
                  attribution_json, clip_json, created_at
           FROM submissions WHERE id = ?`,
        )
        .get(subId) as unknown as SubmissionRow;

      return { submission: this.hydratePublicSubmissions([inserted])[0]!, created: true };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  upsertVote(
    submissionId: string,
    accountId: AccountId,
    vote: VoteInput,
    signs: SignLanguageCode[],
  ):
    | { ok: true; submission: PublicSubmissionRecord }
    | { ok: false; code: "NOT_FOUND" | "SELF_VOTE_FORBIDDEN" | "WITHDRAWN" | "NOT_SIGNER"; language?: SignLanguageCode } {
    const existing = this.db
      .prepare("SELECT id, contributor_id, status, language FROM submissions WHERE id = ?")
      .get(submissionId) as unknown as
      | { id: string; contributor_id: string; status: SubmissionStatus; language: SignLanguageCode }
      | undefined;
    if (!existing) return { ok: false, code: "NOT_FOUND" };
    if (existing.contributor_id === accountId) return { ok: false, code: "SELF_VOTE_FORBIDDEN" };
    if (!signs.includes(existing.language)) return { ok: false, code: "NOT_SIGNER", language: existing.language };
    if (existing.status === "withdrawn") return { ok: false, code: "WITHDRAWN" };

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO votes (submission_id, account_id, verdict, issues_json, region_note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(submission_id, account_id) DO UPDATE SET
           verdict = excluded.verdict,
           issues_json = excluded.issues_json,
           region_note = excluded.region_note,
           updated_at = excluded.updated_at`,
      )
      .run(submissionId, accountId, vote.verdict, JSON.stringify(vote.issues), vote.regionNote, now);

    const summary = this.voteMapForSubmissions([submissionId]).get(submissionId)!;
    const nextStatus = computeSubmissionStatus(existing.status, summary);
    this.db
      .prepare("UPDATE submissions SET status = ?, updated_at = ? WHERE id = ?")
      .run(nextStatus, now, submissionId);

    const row = this.db
      .prepare(
        `SELECT id, entry_id, language, word, region, contributor_id, status, license, license_url,
                attribution_json, clip_json, created_at
         FROM submissions WHERE id = ?`,
      )
      .get(submissionId) as unknown as SubmissionRow;

    return { ok: true, submission: this.hydratePublicSubmissions([row])[0]! };
  }

  withdrawSubmission(
    submissionId: string,
    accountId: AccountId,
  ): { ok: true; submission: PublicSubmissionRecord } | { ok: false; code: "NOT_FOUND" | "FORBIDDEN" } {
    const existing = this.db
      .prepare("SELECT id, contributor_id FROM submissions WHERE id = ?")
      .get(submissionId) as unknown as { id: string; contributor_id: string } | undefined;
    if (!existing) return { ok: false, code: "NOT_FOUND" };
    if (existing.contributor_id !== accountId) return { ok: false, code: "FORBIDDEN" };

    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE submissions SET status = 'withdrawn', updated_at = ? WHERE id = ?")
      .run(now, submissionId);

    const row = this.db
      .prepare(
        `SELECT id, entry_id, language, word, region, contributor_id, status, license, license_url,
                attribution_json, clip_json, created_at
         FROM submissions WHERE id = ?`,
      )
      .get(submissionId) as unknown as SubmissionRow;

    return { ok: true, submission: this.hydratePublicSubmissions([row])[0]! };
  }

  exportBundle(opts: { lang?: SignLanguageCode; status?: "verified" | "all" }): DistributionBundle {
    const summaries = this.listEntries({
      lang: opts.lang,
      status: opts.status === "verified" ? "verified" : "all",
    });

    const entries: EntryDetail[] = [];
    const languages = new Set<string>();
    let submissionCount = 0;

    for (const s of summaries) {
      const detail = this.getEntryDetail(s.id);
      if (!detail) continue;
      const filteredSubs =
        opts.status === "verified"
          ? detail.submissions.filter((sub) => sub.status === "verified")
          : detail.submissions.filter((sub) => sub.status !== "flagged" && sub.status !== "withdrawn");
      if (filteredSubs.length === 0) continue;
      languages.add(detail.language);
      submissionCount += filteredSubs.length;
      const regions = [
        ...new Set(filteredSubs.map((sub) => sub.region).filter((r): r is string => Boolean(r))),
      ].sort();
      entries.push({
        ...detail,
        submissions: filteredSubs,
        submissionCount: filteredSubs.length,
        verifiedCount: filteredSubs.filter((sub) => sub.status === "verified").length,
        topScore: Math.max(...filteredSubs.map((sub) => sub.votes.score)),
        regions,
      });
    }

    return {
      format: "palma-bundle/1",
      generatedAt: new Date().toISOString(),
      manifestLicense: "CC0-1.0",
      itemLicenseNote: "Each submission carries its own SPDX license and attribution record.",
      counts: {
        languages: languages.size,
        entries: entries.length,
        submissions: submissionCount,
      },
      entries,
    };
  }
}
