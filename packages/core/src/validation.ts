import {
  ALLOWED_LICENSES,
  ISSUE_CHANNELS,
  PACK_IDS,
  SIGN_LANGUAGE_BY_CODE,
  VOTE_VERDICTS,
  type AttributionRecord,
  type ConsentRecord,
  type CreateSessionInput,
  type CreateSubmissionInput,
  type FaceGroupName,
  type FaceLayout,
  type IssueChannel,
  type PackId,
  type PackedPoseFrame,
  type PoseClip,
  type RequestWordInput,
  type SignLanguageCode,
  type SpdxLicense,
  type SubmissionStatus,
  type UpdateSignsInput,
  type VoteCounts,
  type VoteInput,
  type VoteVerdict,
} from "./types.js";

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

const FORBIDDEN_MEDIA_KEYS = new Set([
  "video",
  "videoBase64",
  "videoBlob",
  "videoData",
  "rawVideo",
  "image",
  "imageBase64",
  "thumbs",
  "frameImages",
]);

const FACE_GROUP_NAMES: readonly FaceGroupName[] = [
  "oval",
  "browL",
  "browR",
  "eyeL",
  "eyeR",
  "lipsOuter",
  "lipsInner",
  "nose",
];

const MAX_FRAMES = 360;
const MIN_FRAMES = 5;
const BODY_FLOATS = 27;
const HAND_FLOATS = 63;
const MAX_FACE_POINTS = 100;
const COORD_BOUND = 10000;

export function normalizeWord(word: string): string {
  return word.trim().normalize("NFC").toLowerCase().replace(/\s+/g, " ");
}

export function foldWordForSearch(word: string): string {
  return word
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ");
}

export function isSignLanguageCode(value: unknown): value is SignLanguageCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SIGN_LANGUAGE_BY_CODE, value);
}

export function isPackId(value: unknown): value is PackId {
  return typeof value === "string" && (PACK_IDS as readonly string[]).includes(value);
}

export function isSpdxLicense(value: unknown): value is SpdxLicense {
  return typeof value === "string" && (ALLOWED_LICENSES as readonly string[]).includes(value);
}

export function computeSubmissionStatus(
  current: SubmissionStatus,
  counts: VoteCounts,
): SubmissionStatus {
  if (current === "withdrawn") return "withdrawn";
  const negative = counts.trackingIssue + counts.wrongSign;
  if (counts.valid >= 2 && counts.valid > negative) return "verified";
  if (negative >= 2 && negative > counts.valid) return "flagged";
  return "pending";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findForbiddenMediaKey(value: unknown, depth = 0): string | null {
  if (depth > 4 || !isRecord(value)) return null;
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_MEDIA_KEYS.has(key)) return key;
    if (typeof nested === "string" && nested.startsWith("data:video/")) return key;
    if (typeof nested === "string" && nested.startsWith("data:image/")) return key;
    const deeper = findForbiddenMediaKey(nested, depth + 1);
    if (deeper) return deeper;
  }
  return null;
}

function isFiniteIntArray(value: unknown, expectedLength?: number): value is number[] {
  if (!Array.isArray(value)) return false;
  if (expectedLength !== undefined && value.length !== expectedLength) return false;
  for (const item of value) {
    if (typeof item !== "number" || !Number.isFinite(item) || Math.abs(item) > COORD_BOUND) return false;
  }
  return true;
}

function parseFaceLayout(raw: unknown): ValidationResult<{ layout: FaceLayout; totalFloats: number }> {
  if (!isRecord(raw)) return { ok: false, error: "clip.faceLayout must be an object." };
  const layout = {} as Record<FaceGroupName, [number, number]>;
  let maxEnd = 0;
  for (const name of FACE_GROUP_NAMES) {
    const entry = raw[name];
    if (!Array.isArray(entry) || entry.length !== 2) {
      return { ok: false, error: `clip.faceLayout.${name} must be [start, count].` };
    }
    const [start, count] = entry;
    if (
      typeof start !== "number" ||
      typeof count !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(count) ||
      start < 0 ||
      count <= 0 ||
      start + count > MAX_FACE_POINTS
    ) {
      return { ok: false, error: `clip.faceLayout.${name} has invalid bounds.` };
    }
    layout[name] = [start, count];
    maxEnd = Math.max(maxEnd, start + count);
  }
  return { ok: true, value: { layout, totalFloats: maxEnd * 3 } };
}

function parsePoseClip(raw: unknown): ValidationResult<PoseClip> {
  if (!isRecord(raw)) return { ok: false, error: "clip must be an object." };
  if (raw.format !== "palma-pose/1") {
    return { ok: false, error: "clip.format must be palma-pose/1." };
  }
  if (typeof raw.fps !== "number" || !Number.isFinite(raw.fps) || raw.fps < 5 || raw.fps > 120) {
    return { ok: false, error: "clip.fps must be between 5 and 120." };
  }
  if (typeof raw.first !== "number" || !Number.isInteger(raw.first) || raw.first < 0) {
    return { ok: false, error: "clip.first must be a non-negative integer." };
  }
  if (
    !Array.isArray(raw.span) ||
    raw.span.length !== 2 ||
    typeof raw.span[0] !== "number" ||
    typeof raw.span[1] !== "number" ||
    !Number.isInteger(raw.span[0]) ||
    !Number.isInteger(raw.span[1]) ||
    raw.span[0] < 0 ||
    raw.span[1] < raw.span[0]
  ) {
    return { ok: false, error: "clip.span must be [start, end] integers." };
  }

  const faceParsed = parseFaceLayout(raw.faceLayout);
  if (!faceParsed.ok) return faceParsed;

  if (!Array.isArray(raw.frames) || raw.frames.length < MIN_FRAMES || raw.frames.length > MAX_FRAMES) {
    return { ok: false, error: `clip.frames must contain between ${MIN_FRAMES} and ${MAX_FRAMES} frames.` };
  }

  const frames: PackedPoseFrame[] = [];
  for (let i = 0; i < raw.frames.length; i++) {
    const f = raw.frames[i];
    if (!isRecord(f)) return { ok: false, error: `clip.frames[${i}] must be an object.` };
    if (!isFiniteIntArray(f.b, BODY_FLOATS)) {
      return { ok: false, error: `clip.frames[${i}].b must have ${BODY_FLOATS} numbers.` };
    }
    if (f.l !== null && !isFiniteIntArray(f.l, HAND_FLOATS)) {
      return { ok: false, error: `clip.frames[${i}].l must be null or ${HAND_FLOATS} numbers.` };
    }
    if (f.r !== null && !isFiniteIntArray(f.r, HAND_FLOATS)) {
      return { ok: false, error: `clip.frames[${i}].r must be null or ${HAND_FLOATS} numbers.` };
    }
    if (f.f !== null && !isFiniteIntArray(f.f, faceParsed.value.totalFloats)) {
      return {
        ok: false,
        error: `clip.frames[${i}].f must be null or ${faceParsed.value.totalFloats} numbers.`,
      };
    }
    frames.push({
      b: f.b.map((n) => Math.round(n)),
      l: f.l ? f.l.map((n) => Math.round(n)) : null,
      r: f.r ? f.r.map((n) => Math.round(n)) : null,
      f: f.f ? f.f.map((n) => Math.round(n)) : null,
    });
  }

  return {
    ok: true,
    value: {
      format: "palma-pose/1",
      fps: Math.round(raw.fps * 100) / 100,
      first: raw.first,
      span: [raw.span[0], raw.span[1]],
      faceLayout: faceParsed.value.layout,
      frames,
    },
  };
}

function parseAttribution(raw: unknown): ValidationResult<AttributionRecord> {
  if (!isRecord(raw)) return { ok: false, error: "attribution must be an object." };
  const author = typeof raw.author === "string" ? raw.author.trim() : "";
  if (author.length < 1 || author.length > 120) {
    return { ok: false, error: "attribution.author must be 1 to 120 characters." };
  }
  const extractor = typeof raw.extractor === "string" ? raw.extractor.trim() : "";
  if (extractor.length < 1 || extractor.length > 120) {
    return { ok: false, error: "attribution.extractor must be 1 to 120 characters." };
  }
  let sourceUrl: string | null = null;
  if (raw.sourceUrl !== undefined && raw.sourceUrl !== null && raw.sourceUrl !== "") {
    if (typeof raw.sourceUrl !== "string" || raw.sourceUrl.length > 500) {
      return { ok: false, error: "attribution.sourceUrl must be a short URL string or null." };
    }
    try {
      const parsed = new URL(raw.sourceUrl);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return { ok: false, error: "attribution.sourceUrl must use http or https." };
      }
      sourceUrl = parsed.toString();
    } catch {
      return { ok: false, error: "attribution.sourceUrl is not a valid URL." };
    }
  }
  let sourceRevision: string | null = null;
  if (raw.sourceRevision !== undefined && raw.sourceRevision !== null && raw.sourceRevision !== "") {
    if (typeof raw.sourceRevision !== "string" || raw.sourceRevision.length > 120) {
      return { ok: false, error: "attribution.sourceRevision must be up to 120 characters or null." };
    }
    sourceRevision = raw.sourceRevision.trim();
  }
  return { ok: true, value: { author, sourceUrl, sourceRevision, extractor } };
}

function parseConsent(raw: unknown): ValidationResult<ConsentRecord> {
  if (!isRecord(raw)) return { ok: false, error: "consent must be an object." };
  if (raw.confirmedAdult !== true) {
    return { ok: false, error: "Contributor must confirm they are an adult." };
  }
  if (raw.understandsPoseNotAnonymous !== true) {
    return { ok: false, error: "Contributor must acknowledge that pose reduces exposure without guaranteeing anonymity." };
  }
  if (raw.acceptedOpenLicense !== true) {
    return { ok: false, error: "Contributor must accept the selected open license." };
  }
  const recordedAt =
    typeof raw.recordedAt === "string" && !Number.isNaN(Date.parse(raw.recordedAt))
      ? new Date(raw.recordedAt).toISOString()
      : new Date().toISOString();
  return {
    ok: true,
    value: {
      confirmedAdult: true,
      understandsPoseNotAnonymous: true,
      acceptedOpenLicense: true,
      recordedAt,
    },
  };
}

function parseOptionalPack(raw: unknown): ValidationResult<PackId | null> {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (!isPackId(raw)) {
    return { ok: false, error: `pack must be one of: ${PACK_IDS.join(", ")}.` };
  }
  return { ok: true, value: raw };
}

export function parseCreateSessionInput(raw: unknown): ValidationResult<CreateSessionInput> {
  if (!isRecord(raw)) return { ok: false, error: "Session body must be a JSON object." };
  const handle = typeof raw.handle === "string" ? raw.handle.trim() : "";
  if (handle.length < 2 || handle.length > 40 || !/^[\p{L}\p{N}_ .-]+$/u.test(handle)) {
    return { ok: false, error: "handle must be 2 to 40 letters, digits, spaces, dots, dashes, or underscores." };
  }
  return { ok: true, value: { handle } };
}

export function parseUpdateSignsInput(raw: unknown): ValidationResult<UpdateSignsInput> {
  if (!isRecord(raw) || !Array.isArray(raw.signs)) {
    return { ok: false, error: "Body must be a JSON object with a signs array." };
  }
  const signs: SignLanguageCode[] = [];
  for (const code of raw.signs) {
    if (!isSignLanguageCode(code)) {
      return { ok: false, error: "signs must only contain supported ISO 639-3 sign language codes." };
    }
    if (!signs.includes(code)) signs.push(code);
  }
  return { ok: true, value: { signs } };
}

export function parseRequestWordInput(raw: unknown): ValidationResult<RequestWordInput> {
  if (!isRecord(raw)) return { ok: false, error: "Request body must be a JSON object." };
  if (!isSignLanguageCode(raw.language)) {
    return { ok: false, error: "language must be a supported ISO 639-3 sign language code." };
  }
  const word = typeof raw.word === "string" ? raw.word.trim().normalize("NFC") : "";
  if (word.length < 1 || word.length > 80) {
    return { ok: false, error: "word must be 1 to 80 characters." };
  }
  const senseRaw = typeof raw.sense === "string" ? raw.sense : "";
  const sense = senseRaw.trim();
  if (sense.length > 400) {
    return { ok: false, error: "sense must be at most 400 characters." };
  }
  const pack = parseOptionalPack(raw.pack);
  if (!pack.ok) return pack;
  return { ok: true, value: { language: raw.language, word, sense, pack: pack.value } };
}

export function parseCreateSubmission(raw: unknown): ValidationResult<CreateSubmissionInput> {
  if (!isRecord(raw)) return { ok: false, error: "Request body must be a JSON object." };

  const forbidden = findForbiddenMediaKey(raw);
  if (forbidden) {
    return { ok: false, error: `Raw media field "${forbidden}" is forbidden. Submit pose landmarks only.` };
  }

  if (!isSignLanguageCode(raw.language)) {
    return { ok: false, error: "language must be a supported ISO 639-3 sign language code." };
  }

  const word = typeof raw.word === "string" ? raw.word.trim().normalize("NFC") : "";
  if (word.length < 1 || word.length > 80) {
    return { ok: false, error: "word must be 1 to 80 characters." };
  }

  const rawSense =
    typeof raw.sense === "string" ? raw.sense : typeof raw.definition === "string" ? raw.definition : "";
  const sense = rawSense.trim();
  if (sense.length > 400) {
    return { ok: false, error: "sense must be at most 400 characters." };
  }

  const pack = parseOptionalPack(raw.pack);
  if (!pack.ok) return pack;

  let region: string | null = null;
  if (raw.region !== undefined && raw.region !== null && raw.region !== "") {
    if (typeof raw.region !== "string" || raw.region.trim().length > 60) {
      return { ok: false, error: "region must be at most 60 characters." };
    }
    region = raw.region.trim();
  }

  if (!isSpdxLicense(raw.license)) {
    return { ok: false, error: `license must be one of: ${ALLOWED_LICENSES.join(", ")}.` };
  }

  const attribution = parseAttribution(raw.attribution);
  if (!attribution.ok) return attribution;

  const consent = parseConsent(raw.consent);
  if (!consent.ok) return consent;

  const clip = parsePoseClip(raw.clip);
  if (!clip.ok) return clip;

  return {
    ok: true,
    value: {
      language: raw.language,
      word,
      sense,
      pack: pack.value,
      region,
      license: raw.license,
      attribution: attribution.value,
      consent: consent.value,
      clip: clip.value,
    },
  };
}

export function parseVoteInput(raw: unknown): ValidationResult<VoteInput> {
  if (!isRecord(raw)) return { ok: false, error: "Vote body must be a JSON object." };

  if (typeof raw.verdict !== "string" || !(VOTE_VERDICTS as readonly string[]).includes(raw.verdict)) {
    return { ok: false, error: `verdict must be one of: ${VOTE_VERDICTS.join(", ")}.` };
  }
  const verdict = raw.verdict as VoteVerdict;

  const issues: IssueChannel[] = [];
  if (raw.issues !== undefined) {
    if (!Array.isArray(raw.issues)) return { ok: false, error: "issues must be an array." };
    for (const item of raw.issues) {
      if (typeof item !== "string" || !(ISSUE_CHANNELS as readonly string[]).includes(item)) {
        return { ok: false, error: `Unknown issue channel: ${String(item)}.` };
      }
      if (!issues.includes(item as IssueChannel)) {
        issues.push(item as IssueChannel);
      }
    }
  }

  let regionNote: string | null = null;
  if (raw.regionNote !== undefined && raw.regionNote !== null && raw.regionNote !== "") {
    if (typeof raw.regionNote !== "string" || raw.regionNote.trim().length > 60) {
      return { ok: false, error: "regionNote must be at most 60 characters." };
    }
    regionNote = raw.regionNote.trim();
  }

  return {
    ok: true,
    value: {
      verdict,
      issues: verdict === "tracking_issue" ? issues : [],
      regionNote,
    },
  };
}
