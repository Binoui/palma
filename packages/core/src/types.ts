export const SIGN_LANGUAGES = [
  { code: "fsl", name: "Langue des signes française", shortName: "LSF", spokenLocale: "fr" },
  { code: "ase", name: "American Sign Language", shortName: "ASL", spokenLocale: "en" },
  { code: "bfi", name: "British Sign Language", shortName: "BSL", spokenLocale: "en" },
  { code: "gsg", name: "Deutsche Gebärdensprache", shortName: "DGS", spokenLocale: "de" },
  { code: "sfb", name: "Langue des signes de Belgique francophone", shortName: "LSFB", spokenLocale: "fr" },
  { code: "ssr", name: "Langue des signes suisse romande", shortName: "LSF-CH", spokenLocale: "fr" },
  { code: "fcs", name: "Langue des signes québécoise", shortName: "LSQ", spokenLocale: "fr" },
  { code: "ssp", name: "Lengua de signos española", shortName: "LSE", spokenLocale: "es" },
  { code: "ise", name: "Lingua dei segni italiana", shortName: "LIS", spokenLocale: "it" },
  { code: "jsl", name: "Japanese Sign Language", shortName: "JSL", spokenLocale: "ja" },
] as const;

export type SignLanguageCode = (typeof SIGN_LANGUAGES)[number]["code"];

export const SIGN_LANGUAGE_BY_CODE: Readonly<Record<SignLanguageCode, (typeof SIGN_LANGUAGES)[number]>> =
  Object.fromEntries(SIGN_LANGUAGES.map((lang) => [lang.code, lang])) as Record<
    SignLanguageCode,
    (typeof SIGN_LANGUAGES)[number]
  >;

export const PACK_IDS = ["greetings", "everyday", "food", "places", "questions"] as const;
export type PackId = (typeof PACK_IDS)[number];

export const PACK_LABELS: Readonly<Record<PackId, string>> = {
  greetings: "Greetings",
  everyday: "Everyday",
  food: "Food",
  places: "Places",
  questions: "Questions",
};

export const ALLOWED_LICENSES = ["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0"] as const;
export type SpdxLicense = (typeof ALLOWED_LICENSES)[number];

export const LICENSE_URLS: Readonly<Record<SpdxLicense, string>> = {
  "CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
  "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
  "CC-BY-SA-4.0": "https://creativecommons.org/licenses/by-sa/4.0/",
};

export const SUBMISSION_STATUSES = ["pending", "verified", "flagged", "withdrawn"] as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

export const VOTE_VERDICTS = ["valid", "tracking_issue", "wrong_sign"] as const;
export type VoteVerdict = (typeof VOTE_VERDICTS)[number];

export const ISSUE_CHANNELS = [
  "handshape",
  "orientation",
  "location",
  "movement",
  "face",
] as const;
export type IssueChannel = (typeof ISSUE_CHANNELS)[number];

export type EntryId = string & { readonly __brand: "EntryId" };
export type SubmissionId = string & { readonly __brand: "SubmissionId" };
export type AccountId = string & { readonly __brand: "AccountId" };

export type FaceGroupName = "oval" | "browL" | "browR" | "eyeL" | "eyeR" | "lipsOuter" | "lipsInner" | "nose";
export type FaceLayout = Record<FaceGroupName, readonly [number, number]>;

export interface PackedPoseFrame {
  b: number[];
  l: number[] | null;
  r: number[] | null;
  f: number[] | null;
}

export interface PoseClip {
  format: "palma-pose/1";
  fps: number;
  first: number;
  span: [number, number];
  faceLayout: FaceLayout;
  frames: PackedPoseFrame[];
}

export interface AttributionRecord {
  author: string;
  sourceUrl: string | null;
  sourceRevision: string | null;
  extractor: string;
}

export interface ConsentRecord {
  confirmedAdult: true;
  understandsPoseNotAnonymous: true;
  acceptedOpenLicense: true;
  recordedAt: string;
}

export interface AccountSession {
  accountId: AccountId;
  handle: string;
  token: string;
  /** Sign languages the account holder self-declares they sign fluently. Gates validation votes. */
  signs: SignLanguageCode[];
}

export interface UpdateSignsInput {
  signs: SignLanguageCode[];
}

export interface CreateSessionInput {
  handle: string;
}

export interface RequestWordInput {
  language: SignLanguageCode;
  word: string;
  sense: string;
  pack: PackId | null;
}

export interface CreateSubmissionInput {
  language: SignLanguageCode;
  word: string;
  sense: string;
  pack: PackId | null;
  region: string | null;
  license: SpdxLicense;
  attribution: AttributionRecord;
  consent: ConsentRecord;
  clip: PoseClip;
}

export interface VoteInput {
  verdict: VoteVerdict;
  issues: IssueChannel[];
  regionNote: string | null;
}

export interface VoteCounts {
  valid: number;
  trackingIssue: number;
  wrongSign: number;
}

export interface VoteSummary extends VoteCounts {
  total: number;
  score: number;
  issueCounts: Partial<Record<IssueChannel, number>>;
}

export interface SubmissionRecord {
  id: SubmissionId;
  entryId: EntryId;
  language: SignLanguageCode;
  word: string;
  region: string | null;
  contributorId: AccountId;
  status: SubmissionStatus;
  license: SpdxLicense;
  licenseUrl: string;
  attribution: AttributionRecord;
  consent: ConsentRecord;
  clip: PoseClip;
  votes: VoteSummary;
  createdAt: string;
}

export type PublicSubmissionRecord = Omit<SubmissionRecord, "consent">;

/** A review-queue card carries the entry's sense, because voters judge validity for that sense. */
export type ReviewQueueItem = PublicSubmissionRecord & { sense: string };

export interface EntrySummary {
  id: EntryId;
  language: SignLanguageCode;
  word: string;
  normalizedWord: string;
  sense: string;
  pack: PackId | null;
  requestCount: number;
  submissionCount: number;
  verifiedCount: number;
  topScore: number;
  regions: string[];
  updatedAt: string;
}

export interface EntryDetail extends EntrySummary {
  submissions: PublicSubmissionRecord[];
}

export interface PromptItem {
  entryId: EntryId;
  language: SignLanguageCode;
  word: string;
  sense: string;
  pack: PackId | null;
  requestCount: number;
  submissionCount: number;
}

export interface PackStats {
  pack: PackId;
  totalPrompts: number;
  recordedEntries: number;
}

export interface DistributionBundle {
  format: "palma-bundle/1";
  generatedAt: string;
  manifestLicense: "CC0-1.0";
  itemLicenseNote: string;
  counts: {
    languages: number;
    entries: number;
    submissions: number;
  };
  entries: EntryDetail[];
}
