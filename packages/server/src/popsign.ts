// PopSign ASL v1.0 (Georgia Tech + DPAN, CC-BY-4.0) seed helpers.
// The browser extraction lives in scripts/import-popsign.ts; everything here is pure and testable.
import {
  parseCreateSubmission,
  type CreateSubmissionInput,
  type PackId,
  type PoseClip,
} from "@palma/core";

export const POPSIGN_DATASET = "popsign_v1_0";
export const POPSIGN_BASE_URL = "https://signdata.cc.gatech.edu/data";
export const POPSIGN_CARD_URL = "https://signdata.cc.gatech.edu/view/datasets/popsign_v1_0/index.html";
export const POPSIGN_AUTHOR = "PopSign ASL v1.0 (Georgia Tech & Deaf Professional Arts Network)";
export const POPSIGN_SPLITS = ["train", "val", "test"] as const;
export type PopSignSplit = (typeof POPSIGN_SPLITS)[number];

/** PopSign glosses that are run-together compounds; everything else is used as-is. */
const GLOSS_WORDS: Readonly<Record<string, string>> = {
  callonphone: "call on phone",
  frenchfries: "french fries",
  glasswindow: "glass window",
  haveto: "have to",
  hesheit: "he/she/it",
  icecream: "ice cream",
  minemy: "mine/my",
  thankyou: "thank you",
  weus: "we/us",
};

export function popSignWord(gloss: string): string {
  const g = gloss.trim().toLowerCase();
  return GLOSS_WORDS[g] ?? g;
}

export function popSignTarUrl(split: PopSignSplit, gloss: string): string {
  return `${POPSIGN_BASE_URL}/${POPSIGN_DATASET}/game/${split}/${gloss}.tar`;
}

/** Fraction of frames inside the sign span where at least one hand was tracked. */
export function handCoverage(clip: PoseClip): number {
  let total = 0;
  let tracked = 0;
  for (let t = clip.span[0]; t <= clip.span[1]; t++) {
    const fr = clip.frames[t - clip.first];
    if (!fr) continue;
    total++;
    if (fr.l || fr.r) tracked++;
  }
  return total === 0 ? 0 : tracked / total;
}

/** `gtsignstudy4a.8037-hello-2023_01_25_17_31_25.739-0.mp4` -> `2023-01-25T17:31:25.739Z`. */
export function recordedAtFromFileName(fileName: string): string | null {
  const m = /(\d{4})_(\d{2})_(\d{2})_(\d{2})_(\d{2})_(\d{2})(?:\.(\d{1,3}))?/.exec(fileName);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, ms = "0"] = m;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}.${ms.padEnd(3, "0")}Z`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

export interface PopSignClipSource {
  gloss: string;
  split: PopSignSplit;
  fileName: string;
  extractor: string;
  clip: PoseClip;
  sense?: string;
  pack?: PackId | null;
}

/** Builds a validated ASL submission plus the idempotency key used by `PalmaDb.createSubmission`. */
export function buildPopSignSubmission(src: PopSignClipSource): { input: CreateSubmissionInput; sourceKey: string } {
  const baseName = src.fileName.split("/").pop()!;
  const parsed = parseCreateSubmission({
    language: "ase",
    word: popSignWord(src.gloss),
    sense: src.sense ?? "",
    pack: src.pack ?? null,
    region: null,
    license: "CC-BY-4.0",
    attribution: {
      author: POPSIGN_AUTHOR,
      sourceUrl: `${popSignTarUrl(src.split, src.gloss)}#${encodeURIComponent(baseName)}`,
      sourceRevision: baseName,
      extractor: src.extractor,
    },
    // Signers consented to PopSign's public CC-BY-4.0 release; consent stays internal and is stripped from exports.
    consent: {
      confirmedAdult: true,
      understandsPoseNotAnonymous: true,
      acceptedOpenLicense: true,
      recordedAt: recordedAtFromFileName(baseName) ?? new Date().toISOString(),
    },
    clip: src.clip,
  });
  if (!parsed.ok) throw new Error(`PopSign clip ${baseName} failed validation: ${parsed.error}`);
  return { input: parsed.value, sourceKey: popSignSourceKey(src.split, baseName) };
}

export function popSignSourceKey(split: PopSignSplit, fileName: string): string {
  return `popsign:${POPSIGN_DATASET}/game/${split}/${fileName.split("/").pop()}`;
}

export interface TarEntry {
  name: string;
  data: Uint8Array;
}

/**
 * Streams regular files out of an uncompressed tar. Breaking out of the loop cancels the
 * underlying stream, so a caller can take the first few clips of a multi-GB archive.
 */
export async function* readTarEntries(stream: AsyncIterable<Uint8Array>): AsyncGenerator<TarEntry> {
  let buf: Uint8Array = new Uint8Array(0);
  const it = stream[Symbol.asyncIterator]();
  let done = false;
  const fill = async (n: number): Promise<boolean> => {
    if (buf.length >= n) return true;
    const chunks = [buf];
    let len = buf.length;
    while (len < n && !done) {
      const next = await it.next();
      if (next.done) done = true;
      else {
        chunks.push(next.value);
        len += next.value.length;
      }
    }
    buf = new Uint8Array(len);
    let off = 0;
    for (const c of chunks) {
      buf.set(c, off);
      off += c.length;
    }
    return len >= n;
  };
  const text = (b: Uint8Array) => new TextDecoder().decode(b).replace(/\0.*$/s, "");

  try {
    while (await fill(512)) {
      const header = buf.subarray(0, 512);
      if (header.every((x) => x === 0)) return;
      const name = text(header.subarray(0, 100));
      const prefix = text(header.subarray(345, 500));
      const size = parseInt(text(header.subarray(124, 136)).trim() || "0", 8);
      const type = String.fromCharCode(header[156]!);
      const padded = Math.ceil(size / 512) * 512;
      if (!(await fill(512 + padded))) return; // truncated archive
      const data = buf.slice(512, 512 + size);
      buf = buf.slice(512 + padded);
      if (type === "0" || type === "\0") yield { name: prefix ? `${prefix}/${name}` : name, data };
    }
  } finally {
    await it.return?.();
  }
}
