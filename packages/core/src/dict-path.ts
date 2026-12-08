import { SIGN_LANGUAGES, SIGN_LANGUAGE_BY_CODE, type SignLanguageCode } from "./types.js";
import { normalizeWord } from "./validation.js";

export type DictLanguage = SignLanguageCode | "all";

export type DictLocation =
  | { language: "all"; word: null }
  | { language: SignLanguageCode; word: string | null };

const CODE_BY_SHORT_NAME: ReadonlyMap<string, SignLanguageCode> = new Map(
  SIGN_LANGUAGES.map((lang) => [lang.shortName.toLowerCase(), lang.code]),
);

// `_` stands for a space, and `(` `)` are reserved for a future homonym qualifier
// (`/dict/LSF/avocat_(fruit)`), so literal occurrences inside a word are percent-encoded.
function encodeWord(word: string): string {
  return encodeURIComponent(normalizeWord(word))
    .replace(/[_()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "_");
}

function decodeWord(segment: string): string | null {
  try {
    const word = normalizeWord(decodeURIComponent(segment.replace(/_/g, " ")));
    return word || null;
  } catch {
    return null;
  }
}

export function dictPath(location: DictLocation): string {
  if (location.language === "all") return "/dict";
  const base = `/dict/${SIGN_LANGUAGE_BY_CODE[location.language].shortName}`;
  return location.word === null ? base : `${base}/${encodeWord(location.word)}`;
}

export function parseDictPath(pathname: string): DictLocation | null {
  const parts = pathname.replace(/\/+$/, "").split("/");
  if (parts[1] !== "dict" || parts.length > 4) return null;
  if (parts.length === 2) return { language: "all", word: null };
  const language = CODE_BY_SHORT_NAME.get(parts[2]!.toLowerCase());
  if (!language) return null;
  if (parts.length === 3) return { language, word: null };
  const word = decodeWord(parts[3]!);
  return word ? { language, word } : null;
}
