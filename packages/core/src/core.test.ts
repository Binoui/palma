import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import {
  cleanRawCapture,
  computeSubmissionStatus,
  DEFAULT_FACE_LAYOUT,
  dictPath,
  foldWordForSearch,
  normalizeWord,
  packInsignePoseV2,
  parseCreateSessionInput,
  parseCreateSubmission,
  parseRequestWordInput,
  parseDictPath,
  parseVoteInput,
  SIGN_LANGUAGES,
  type RawCapture,
} from "./index.js";

function sampleValidSubmission() {
  const frames = Array.from({ length: 12 }, () => ({
    b: new Array<number>(27).fill(0),
    l: new Array<number>(63).fill(10),
    r: null,
    f: null,
  }));
  return {
    language: "fsl",
    word: "Bonjour",
    sense: "Standard daytime greeting",
    pack: "greetings",
    region: "Paris",
    license: "CC0-1.0",
    attribution: {
      author: "tester",
      sourceUrl: null,
      sourceRevision: null,
      extractor: "@mediapipe/tasks-vision@1.3.0",
    },
    consent: {
      confirmedAdult: true,
      understandsPoseNotAnonymous: true,
      acceptedOpenLicense: true,
      recordedAt: "2026-12-07T19:00:00.000Z",
    },
    clip: {
      format: "palma-pose/1",
      fps: 30,
      first: 0,
      span: [0, 11],
      faceLayout: DEFAULT_FACE_LAYOUT,
      frames,
    },
  };
}

test("normalizeWord preserves meaningful diacritics in NFC while foldWordForSearch folds them", () => {
  assert.notEqual(normalizeWord("año"), normalizeWord("ano"));
  assert.notEqual(normalizeWord("がっこう"), normalizeWord("かっこう"));
  assert.equal(normalizeWord("e\u0301cole"), normalizeWord("école"));
  assert.equal(normalizeWord("  Bibliothèque  "), "bibliothèque");
  assert.equal(foldWordForSearch("  Bibliothèque  "), "bibliotheque");
  assert.equal(foldWordForSearch("S'il   vous plaît"), "s'il vous plait");
});

test("computeSubmissionStatus evaluates 3-way counts and keeps withdrawn terminal", () => {
  assert.equal(computeSubmissionStatus("pending", { valid: 1, trackingIssue: 0, wrongSign: 0 }), "pending");
  assert.equal(computeSubmissionStatus("pending", { valid: 2, trackingIssue: 0, wrongSign: 0 }), "verified");
  assert.equal(computeSubmissionStatus("verified", { valid: 2, trackingIssue: 1, wrongSign: 1 }), "pending");
  assert.equal(computeSubmissionStatus("pending", { valid: 0, trackingIssue: 2, wrongSign: 0 }), "flagged");
  assert.equal(computeSubmissionStatus("pending", { valid: 1, trackingIssue: 1, wrongSign: 1 }), "flagged");
  assert.equal(computeSubmissionStatus("pending", { valid: 0, trackingIssue: 0, wrongSign: 2 }), "flagged");
  assert.equal(computeSubmissionStatus("withdrawn", { valid: 10, trackingIssue: 0, wrongSign: 0 }), "withdrawn");
});

test("parseCreateSubmission accepts valid pose-only input and rejects raw media", () => {
  const ok = parseCreateSubmission(sampleValidSubmission());
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.sense, "Standard daytime greeting");
    assert.equal(ok.value.pack, "greetings");
  }

  const withVideo = { ...sampleValidSubmission(), videoBase64: "data:video/webm;base64,AAAA" };
  const badVideo = parseCreateSubmission(withVideo);
  assert.equal(badVideo.ok, false);
  assert.match(badVideo.error, /forbidden/i);

  const withDataUri = {
    ...sampleValidSubmission(),
    attribution: { ...sampleValidSubmission().attribution, sourceRevision: "data:image/jpeg;base64,abc" },
  };
  const badDataUri = parseCreateSubmission(withDataUri);
  assert.equal(badDataUri.ok, false);

  const noConsent = {
    ...sampleValidSubmission(),
    consent: { ...sampleValidSubmission().consent, understandsPoseNotAnonymous: false },
  };
  const badConsent = parseCreateSubmission(noConsent);
  assert.equal(badConsent.ok, false);
});

test("parseVoteInput keeps issue channels only on tracking_issue verdict", () => {
  const valid = parseVoteInput({ verdict: "valid", issues: ["handshape"] });
  assert.equal(valid.ok, true);
  if (valid.ok) assert.deepEqual(valid.value.issues, []);

  const wrong = parseVoteInput({ verdict: "wrong_sign", issues: ["handshape"] });
  assert.equal(wrong.ok, true);
  if (wrong.ok) assert.deepEqual(wrong.value.issues, []);

  const glitch = parseVoteInput({
    verdict: "tracking_issue",
    issues: ["handshape", "face", "handshape"],
  });
  assert.equal(glitch.ok, true);
  if (glitch.ok) assert.deepEqual(glitch.value.issues, ["handshape", "face"]);

  const badChannel = parseVoteInput({
    verdict: "tracking_issue",
    issues: ["wrong_sign"],
  });
  assert.equal(badChannel.ok, false);
});

test("parseRequestWordInput and parseCreateSessionInput validate boundaries", () => {
  const reqOk = parseRequestWordInput({ language: "fsl", word: "avocat", sense: "fruit", pack: "food" });
  assert.equal(reqOk.ok, true);
  if (reqOk.ok) {
    assert.equal(reqOk.value.word, "avocat");
    assert.equal(reqOk.value.pack, "food");
  }
  assert.equal(parseRequestWordInput({ language: "invalid", word: "x" }).ok, false);
  assert.equal(parseRequestWordInput({ language: "fsl", word: "x", pack: "unknown" }).ok, false);

  const sessOk = parseCreateSessionInput({ handle: "Alice_LSF" });
  assert.equal(sessOk.ok, true);
  assert.equal(parseCreateSessionInput({ handle: "a" }).ok, false);
});

test("cleanRawCapture matches Python clean.py output on real insigne-pose-lab clips", () => {
  const pairs = [
    [
      "/home/binoui/Projects/insigne-pose-lab/poses/accueil.raw.json.gz",
      "/home/binoui/Projects/insigne-pose-lab/poses/accueil.pose.json",
    ],
    [
      "/home/binoui/Projects/insigne-pose-lab/poses/acheter.raw.json.gz",
      "/home/binoui/Projects/insigne-pose-lab/poses/acheter.pose.json",
    ],
    [
      "/home/binoui/Projects/insigne-pose-lab/poses/seed/hugo-en-r-sidence--merci.raw.json.gz",
      "/home/binoui/Projects/insigne-pose-lab/poses/seed/hugo-en-r-sidence--merci.pose.json",
    ],
  ] as const;

  for (const [rawPath, pyPosePath] of pairs) {
    if (!fs.existsSync(rawPath) || !fs.existsSync(pyPosePath)) continue;
    const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(rawPath)).toString("utf8")) as RawCapture;
    const pyPose = JSON.parse(fs.readFileSync(pyPosePath, "utf8"));
    const expected = packInsignePoseV2(pyPose);
    const actual = cleanRawCapture(raw).clip;

    assert.deepEqual(actual.span, expected.span, `span mismatch for ${rawPath}`);
    assert.equal(actual.first, expected.first, `first mismatch for ${rawPath}`);
    assert.equal(actual.frames.length, expected.frames.length, `frame length mismatch for ${rawPath}`);

    let maxBodyDiff = 0;
    let maxHandDiff = 0;
    let maxFaceDiff = 0;
    for (let i = 0; i < actual.frames.length; i++) {
      const a = actual.frames[i]!;
      const e = expected.frames[i]!;
      for (let j = 0; j < a.b.length; j++) {
        maxBodyDiff = Math.max(maxBodyDiff, Math.abs(a.b[j]! - e.b[j]!));
      }
      for (const side of ["l", "r"] as const) {
        assert.equal(a[side] === null, e[side] === null, `null hand mismatch on ${side} frame ${i}`);
        if (a[side] && e[side]) {
          for (let j = 0; j < a[side]!.length; j++) {
            maxHandDiff = Math.max(maxHandDiff, Math.abs(a[side]![j]! - e[side]![j]!));
          }
        }
      }
      if (a.f && e.f) {
        for (let j = 0; j < a.f.length; j++) {
          maxFaceDiff = Math.max(maxFaceDiff, Math.abs(a.f[j]! - e.f[j]!));
        }
      }
    }

    assert.ok(maxBodyDiff <= 2, `body diff too large (${maxBodyDiff}) on ${rawPath}`);
    assert.ok(maxHandDiff <= 3, `hand diff too large (${maxHandDiff}) on ${rawPath}`);
    assert.ok(maxFaceDiff <= 2, `face diff too large (${maxFaceDiff}) on ${rawPath}`);
  }
});

test("dictPath and parseDictPath round-trip words in every script", () => {
  for (const word of ["avion", "au revoir", "école", "がっこう", "snake_case", "avocat (fruit)", "et/ou"]) {
    const path = dictPath({ language: "fsl", word });
    assert.ok(path.startsWith("/dict/LSF/"), path);
    assert.deepEqual(parseDictPath(path), { language: "fsl", word });
  }
});

test("dictPath writes spaces as underscores and keeps parentheses free for qualifiers", () => {
  assert.equal(dictPath({ language: "fsl", word: "Au Revoir" }), "/dict/LSF/au_revoir");
  assert.equal(dictPath({ language: "fsl", word: "snake_case" }), "/dict/LSF/snake%5Fcase");
  assert.equal(dictPath({ language: "fsl", word: "a(b)" }), "/dict/LSF/a%28b%29");
  assert.equal(dictPath({ language: "ase", word: null }), "/dict/ASL");
  assert.equal(dictPath({ language: "all", word: null }), "/dict");
});

test("parseDictPath matches language short names case-insensitively", () => {
  assert.deepEqual(parseDictPath("/dict/lsf/Avion"), { language: "fsl", word: "avion" });
  assert.deepEqual(parseDictPath("/dict/lsf-ch"), { language: "ssr", word: null });
  assert.deepEqual(parseDictPath("/dict/"), { language: "all", word: null });
  assert.equal(dictPath(parseDictPath("/dict/lsf/Avion")!), "/dict/LSF/avion");
});

test("parseDictPath rejects unknown languages, malformed escapes and other routes", () => {
  assert.equal(parseDictPath("/dict/XYZ/avion"), null);
  assert.equal(parseDictPath("/dict/LSF/%E0"), null);
  assert.equal(parseDictPath("/dict/LSF/_"), null);
  assert.equal(parseDictPath("/dict/LSF/a/b"), null);
  assert.equal(parseDictPath("/about"), null);
  assert.equal(parseDictPath("/"), null);
});

test("sign language short names are unique ignoring case", () => {
  const names = SIGN_LANGUAGES.map((l) => l.shortName.toLowerCase());
  assert.equal(new Set(names).size, names.length);
});
