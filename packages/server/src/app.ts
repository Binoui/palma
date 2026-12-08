import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  isPackId,
  isSignLanguageCode,
  parseCreateSessionInput,
  parseCreateSubmission,
  parseRequestWordInput,
  parseUpdateSignsInput,
  parseVoteInput,
  SIGN_LANGUAGE_BY_CODE,
  type PackId,
  type SignLanguageCode,
} from "@palma/core";
import type { AuthAccount, PalmaDb } from "./db.js";

const MAX_BODY_BYTES = 2 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream",
  ".webmanifest": "application/manifest+json",
};

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type,authorization",
};

function sendJson(res: http.ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...CORS_HEADERS,
    ...extraHeaders,
  });
  res.end(payload);
}

function readBearerAccount(req: http.IncomingMessage, db: PalmaDb): AuthAccount | null {
  const raw = req.headers.authorization;
  if (!raw || typeof raw !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  if (!match) return null;
  return db.authenticateToken(match[1]!.trim());
}

async function readJsonBody(
  req: http.IncomingMessage,
): Promise<{ ok: true; value: unknown } | { ok: false; status: number; error: string }> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      return { ok: false, status: 413, error: "Request body exceeds 2 MB pose-only limit." };
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: "Request body must be valid JSON." };
  }
}

function serveStaticFile(res: http.ServerResponse, filePath: string, headOnly = false): boolean {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) return false;
  const ext = path.extname(filePath);
  res.writeHead(200, {
    "content-type": MIME_BY_EXT[ext] ?? "application/octet-stream",
    "content-length": String(stat.size),
    "access-control-allow-origin": "*",
  });
  if (headOnly) {
    res.end();
  } else {
    fs.createReadStream(filePath).pipe(res);
  }
  return true;
}

function parseLangQuery(
  url: URL,
  res: http.ServerResponse,
): { ok: true; lang: SignLanguageCode | undefined } | { ok: false } {
  const langParam = url.searchParams.get("lang");
  if (!langParam || langParam === "all") return { ok: true, lang: undefined };
  if (!isSignLanguageCode(langParam)) {
    sendJson(res, 400, { error: `Unsupported sign language: ${langParam}` });
    return { ok: false };
  }
  return { ok: true, lang: langParam };
}

function parsePackQuery(
  url: URL,
  res: http.ServerResponse,
): { ok: true; pack: PackId | undefined } | { ok: false } {
  const packParam = url.searchParams.get("pack");
  if (!packParam || packParam === "all") return { ok: true, pack: undefined };
  if (!isPackId(packParam)) {
    sendJson(res, 400, { error: `Unsupported pack: ${packParam}` });
    return { ok: false };
  }
  return { ok: true, pack: packParam };
}

export interface ServerOptions {
  staticDir?: string;
  wasmDir?: string;
  modelsDir?: string;
}

export function createAppServer(db: PalmaDb, opts: ServerOptions = {}): http.Server {
  return http.createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;

    if (method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    try {
      if (method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, { ok: true, service: "palma" });
        return;
      }

      if (method === "POST" && pathname === "/api/auth/session") {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error });
          return;
        }
        const parsed = parseCreateSessionInput(body.value);
        if (!parsed.ok) {
          sendJson(res, 400, { error: parsed.error });
          return;
        }
        const session = db.createOrGetSession(parsed.value.handle);
        sendJson(res, 201, { session });
        return;
      }

      if (pathname === "/api/account") {
        const auth = readBearerAccount(req, db);
        if (!auth) {
          sendJson(res, 401, { error: "Sign in with a handle first." });
          return;
        }
        if (method === "GET") {
          sendJson(res, 200, { account: { accountId: auth.accountId, handle: auth.handle, signs: auth.signs } });
          return;
        }
        if (method === "PUT") {
          const body = await readJsonBody(req);
          if (!body.ok) {
            sendJson(res, body.status, { error: body.error });
            return;
          }
          const parsed = parseUpdateSignsInput(body.value);
          if (!parsed.ok) {
            sendJson(res, 400, { error: parsed.error });
            return;
          }
          const signs = db.updateSigns(auth.accountId, parsed.value.signs);
          sendJson(res, 200, { account: { accountId: auth.accountId, handle: auth.handle, signs } });
          return;
        }
      }

      if (method === "GET" && pathname === "/api/languages") {
        sendJson(res, 200, { languages: db.listLanguages() });
        return;
      }

      if (method === "GET" && pathname === "/api/packs") {
        const langQ = parseLangQuery(url, res);
        if (!langQ.ok) return;
        sendJson(res, 200, { packs: db.listPackStats(langQ.lang) });
        return;
      }

      if (method === "GET" && pathname === "/api/entries") {
        const langQ = parseLangQuery(url, res);
        if (!langQ.ok) return;
        const packQ = parsePackQuery(url, res);
        if (!packQ.ok) return;

        const statusParam = url.searchParams.get("status");
        const status =
          statusParam === "verified" || statusParam === "pending" || statusParam === "flagged"
            ? statusParam
            : "all";
        const q = url.searchParams.get("q") ?? undefined;
        sendJson(res, 200, { entries: db.listEntries({ lang: langQ.lang, q, pack: packQ.pack, status }) });
        return;
      }

      const entryMatch = /^\/api\/entries\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (method === "GET" && entryMatch) {
        const lang = entryMatch[1]!;
        if (!isSignLanguageCode(lang)) {
          sendJson(res, 400, { error: "Unknown sign language." });
          return;
        }
        let word: string;
        try {
          word = decodeURIComponent(entryMatch[2]!);
        } catch {
          sendJson(res, 400, { error: "Malformed word." });
          return;
        }
        const detail = db.findEntryDetail(lang, word);
        if (!detail) {
          sendJson(res, 404, { error: "Entry not found." });
          return;
        }
        sendJson(res, 200, { entry: detail });
        return;
      }

      if (method === "POST" && pathname === "/api/requests") {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error });
          return;
        }
        const parsed = parseRequestWordInput(body.value);
        if (!parsed.ok) {
          sendJson(res, 400, { error: parsed.error });
          return;
        }
        const prompt = db.requestWord(parsed.value);
        sendJson(res, 201, { prompt });
        return;
      }

      if (method === "GET" && pathname === "/api/prompts") {
        const langQ = parseLangQuery(url, res);
        if (!langQ.ok) return;
        const packQ = parsePackQuery(url, res);
        if (!packQ.ok) return;
        const limitRaw = Number(url.searchParams.get("limit") ?? "40");
        const limit = Number.isFinite(limitRaw) ? limitRaw : 40;
        sendJson(res, 200, { prompts: db.getPromptQueue({ lang: langQ.lang, pack: packQ.pack, limit }) });
        return;
      }

      if (method === "GET" && pathname === "/api/review-queue") {
        const langQ = parseLangQuery(url, res);
        if (!langQ.ok) return;
        const auth = readBearerAccount(req, db);
        const limitRaw = Number(url.searchParams.get("limit") ?? "20");
        const limit = Number.isFinite(limitRaw) ? limitRaw : 20;
        sendJson(res, 200, {
          submissions: db.getReviewQueue({ lang: langQ.lang, accountId: auth?.accountId, signs: auth?.signs, limit }),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/submissions") {
        const auth = readBearerAccount(req, db);
        if (!auth) {
          sendJson(res, 401, { error: "Sign in with a handle to publish a sign." });
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error });
          return;
        }
        const parsed = parseCreateSubmission(body.value);
        if (!parsed.ok) {
          sendJson(res, 400, { error: parsed.error });
          return;
        }
        const { submission } = db.createSubmission(parsed.value, { contributorId: auth.accountId });
        sendJson(res, 201, { submission });
        return;
      }

      const voteMatch = /^\/api\/submissions\/([^/]+)\/vote$/.exec(pathname);
      if (method === "POST" && voteMatch) {
        const auth = readBearerAccount(req, db);
        if (!auth) {
          sendJson(res, 401, { error: "Sign in with a handle to vote." });
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error });
          return;
        }
        const parsed = parseVoteInput(body.value);
        if (!parsed.ok) {
          sendJson(res, 400, { error: parsed.error });
          return;
        }
        const result = db.upsertVote(decodeURIComponent(voteMatch[1]!), auth.accountId, parsed.value, auth.signs);
        if (!result.ok) {
          if (result.code === "NOT_FOUND") {
            sendJson(res, 404, { error: "Submission not found." });
          } else if (result.code === "SELF_VOTE_FORBIDDEN") {
            sendJson(res, 403, { error: "You cannot vote on your own submission." });
          } else if (result.code === "NOT_SIGNER") {
            const name = result.language ? SIGN_LANGUAGE_BY_CODE[result.language].shortName : "this language";
            sendJson(res, 403, {
              error: `Only people who sign ${name} fluently can verify ${name} clips. Add ${name} to the languages you sign to review it.`,
            });
          } else {
            sendJson(res, 409, { error: "Cannot vote on a withdrawn submission." });
          }
          return;
        }
        sendJson(res, 200, { submission: result.submission });
        return;
      }

      const withdrawMatch = /^\/api\/submissions\/([^/]+)\/withdraw$/.exec(pathname);
      if (method === "POST" && withdrawMatch) {
        const auth = readBearerAccount(req, db);
        if (!auth) {
          sendJson(res, 401, { error: "Sign in with a handle to withdraw a submission." });
          return;
        }
        const result = db.withdrawSubmission(decodeURIComponent(withdrawMatch[1]!), auth.accountId);
        if (!result.ok) {
          if (result.code === "NOT_FOUND") {
            sendJson(res, 404, { error: "Submission not found." });
          } else {
            sendJson(res, 403, { error: "Only the original contributor can withdraw this submission." });
          }
          return;
        }
        sendJson(res, 200, { submission: result.submission });
        return;
      }

      if (method === "GET" && (pathname === "/api/export/bundle.json" || pathname === "/api/export/bundle.ndjson")) {
        const langQ = parseLangQuery(url, res);
        if (!langQ.ok) return;
        const status = url.searchParams.get("status") === "verified" ? "verified" : "all";
        const bundle = db.exportBundle({ lang: langQ.lang, status });

        if (pathname.endsWith(".ndjson")) {
          const lines = [
            JSON.stringify({
              type: "manifest",
              format: bundle.format,
              generatedAt: bundle.generatedAt,
              manifestLicense: bundle.manifestLicense,
              itemLicenseNote: bundle.itemLicenseNote,
              counts: bundle.counts,
            }),
            ...bundle.entries.map((entry) => JSON.stringify({ type: "entry", ...entry })),
          ];
          res.writeHead(200, {
            "content-type": "application/x-ndjson; charset=utf-8",
            "content-disposition": `attachment; filename="palma-${langQ.lang ?? "all"}-${status}.ndjson"`,
            ...CORS_HEADERS,
          });
          res.end(lines.join("\n") + "\n");
          return;
        }

        sendJson(res, 200, bundle, {
          "content-disposition": `attachment; filename="palma-${langQ.lang ?? "all"}-${status}.json"`,
        });
        return;
      }

      const isRead = method === "GET" || method === "HEAD";
      const headOnly = method === "HEAD";

      if (isRead && opts.wasmDir && pathname.startsWith("/mediapipe-wasm/")) {
        const rel = path.basename(pathname);
        if (serveStaticFile(res, path.join(opts.wasmDir, rel), headOnly)) return;
      }

      if (isRead && opts.modelsDir && pathname.startsWith("/models/")) {
        const rel = path.basename(pathname);
        if (serveStaticFile(res, path.join(opts.modelsDir, rel), headOnly)) return;
      }

      if (isRead && opts.staticDir) {
        const safeRel = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
        const candidate = path.join(opts.staticDir, safeRel === "/" ? "index.html" : safeRel);
        if (serveStaticFile(res, candidate, headOnly)) return;
        if (!pathname.startsWith("/api/") && serveStaticFile(res, path.join(opts.staticDir, "index.html"), headOnly)) return;
      }

      sendJson(res, 404, { error: "Not found." });
    } catch {
      sendJson(res, 500, { error: "Internal server error." });
    }
  });
}
