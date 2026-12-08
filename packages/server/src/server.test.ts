import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { DEFAULT_FACE_LAYOUT, type AccountSession } from "@palma/core";
import { createAppServer } from "./app.js";
import { PalmaDb } from "./db.js";
import { seedCc0LinguaLibre } from "./seed.js";

function samplePayload(overrides: Record<string, unknown> = {}) {
  const frames = Array.from({ length: 10 }, () => ({
    b: new Array<number>(27).fill(0),
    l: new Array<number>(63).fill(15),
    r: null,
    f: null,
  }));
  return {
    language: "ase",
    word: "Hello",
    sense: "Common greeting",
    pack: "greetings",
    region: "US-West",
    license: "CC0-1.0",
    attribution: {
      author: "signer_one",
      sourceUrl: null,
      sourceRevision: null,
      extractor: "@mediapipe/tasks-vision@1.3.0",
    },
    consent: {
      confirmedAdult: true,
      understandsPoseNotAnonymous: true,
      acceptedOpenLicense: true,
      recordedAt: "2026-12-07T19:30:00.000Z",
    },
    clip: {
      format: "palma-pose/1",
      fps: 30,
      first: 0,
      span: [0, 9],
      faceLayout: DEFAULT_FACE_LAYOUT,
      frames,
    },
    ...overrides,
  };
}

async function createSession(base: string, handle: string): Promise<AccountSession> {
  const res = await fetch(`${base}/api/auth/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle }),
  });
  assert.equal(res.status, 201);
  return ((await res.json()) as { session: AccountSession }).session;
}

async function declareSigns(base: string, token: string, signs: string[]): Promise<Response> {
  return fetch(`${base}/api/account`, {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ signs }),
  });
}

test("server enforces auth, pose-only boundary, anti-self-vote, 3-way quorum, withdraw, and clean export", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "palma-test-"));
  const dbPath = path.join(tmpDir, "test.sqlite");
  const db = new PalmaDb(dbPath);
  const server = createAppServer(db);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const unauthSub = await fetch(`${base}/api/submissions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(samplePayload()),
    });
    assert.equal(unauthSub.status, 401);

    const contributor = await createSession(base, "alice_signer");
    const reviewer1 = await createSession(base, "bob_reviewer");
    const reviewer2 = await createSession(base, "carol_reviewer");

    const badRes = await fetch(`${base}/api/submissions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${contributor.token}`,
      },
      body: JSON.stringify(samplePayload({ videoBase64: "data:video/webm;base64,AAAA" })),
    });
    assert.equal(badRes.status, 400);

    const createRes = await fetch(`${base}/api/submissions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${contributor.token}`,
      },
      body: JSON.stringify(samplePayload()),
    });
    assert.equal(createRes.status, 201);
    const { submission } = (await createRes.json()) as {
      submission: { id: string; entryId: string; status: string; contributorId: string };
    };
    assert.equal(submission.status, "pending");
    assert.equal(submission.contributorId, contributor.accountId);

    const unauthVote = await fetch(`${base}/api/submissions/${submission.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ verdict: "valid" }),
    });
    assert.equal(unauthVote.status, 401);

    const selfVote = await fetch(`${base}/api/submissions/${submission.id}/vote`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${contributor.token}`,
      },
      body: JSON.stringify({ verdict: "valid" }),
    });
    assert.equal(selfVote.status, 403);

    const ownQueueRes = await fetch(`${base}/api/review-queue?lang=ase`, {
      headers: { authorization: `Bearer ${contributor.token}` },
    });
    const ownQueue = (await ownQueueRes.json()) as { submissions: { id: string }[] };
    assert.equal(ownQueue.submissions.length, 0);

    // Validation is for self-declared signers: a non-signer is refused and sees an empty queue.
    const learnerQueueRes = await fetch(`${base}/api/review-queue?lang=ase`, {
      headers: { authorization: `Bearer ${reviewer1.token}` },
    });
    assert.equal(((await learnerQueueRes.json()) as { submissions: unknown[] }).submissions.length, 0);
    const learnerVote = await fetch(`${base}/api/submissions/${submission.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${reviewer1.token}` },
      body: JSON.stringify({ verdict: "valid" }),
    });
    assert.equal(learnerVote.status, 403);
    const wrongLang = await declareSigns(base, reviewer1.token, ["fsl"]);
    assert.equal(wrongLang.status, 200);
    const wrongLangVote = await fetch(`${base}/api/submissions/${submission.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${reviewer1.token}` },
      body: JSON.stringify({ verdict: "valid" }),
    });
    assert.equal(wrongLangVote.status, 403);
    assert.equal((await declareSigns(base, reviewer1.token, ["nope"])).status, 400);
    assert.equal((await declareSigns(base, reviewer1.token, ["ase", "fsl"])).status, 200);
    assert.equal((await declareSigns(base, reviewer2.token, ["ase"])).status, 200);
    const me = await fetch(`${base}/api/account`, { headers: { authorization: `Bearer ${reviewer1.token}` } });
    assert.deepEqual(((await me.json()) as { account: { signs: string[] } }).account.signs, ["ase", "fsl"]);
    const signerQueueRes = await fetch(`${base}/api/review-queue?lang=ase`, {
      headers: { authorization: `Bearer ${reviewer1.token}` },
    });
    const signerQueue = (await signerQueueRes.json()) as { submissions: { id: string; sense: string }[] };
    assert.equal(signerQueue.submissions[0]?.id, submission.id);
    assert.equal(signerQueue.submissions[0]?.sense, "Common greeting");

    const v1 = await fetch(`${base}/api/submissions/${submission.id}/vote`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${reviewer1.token}`,
      },
      body: JSON.stringify({ verdict: "valid" }),
    });
    assert.equal(v1.status, 200);
    assert.equal(((await v1.json()) as { submission: { status: string } }).submission.status, "pending");

    const v2 = await fetch(`${base}/api/submissions/${submission.id}/vote`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${reviewer2.token}`,
      },
      body: JSON.stringify({ verdict: "valid" }),
    });
    const v2Data = (await v2.json()) as { submission: { status: string; votes: { valid: number } } };
    assert.equal(v2Data.submission.status, "verified");
    assert.equal(v2Data.submission.votes.valid, 2);

    const bundleRes = await fetch(`${base}/api/export/bundle.json?lang=ase&status=verified`);
    assert.equal(bundleRes.status, 200);
    const bundle = (await bundleRes.json()) as {
      counts: { entries: number; submissions: number };
      entries: { word: string; submissions: Record<string, unknown>[] }[];
    };
    assert.equal(bundle.counts.entries, 1);
    assert.equal(bundle.counts.submissions, 1);
    assert.equal(bundle.entries[0]?.word, "Hello");
    assert.equal("consent" in (bundle.entries[0]?.submissions[0] ?? {}), false);

    const ndjsonRes = await fetch(`${base}/api/export/bundle.ndjson?lang=ase&status=verified`);
    assert.equal(ndjsonRes.status, 200);
    const lines = (await ndjsonRes.text()).trim().split("\n");
    assert.equal(lines.length, 2);

    // Flagging via tracking_issue + wrong_sign
    await fetch(`${base}/api/submissions/${submission.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${reviewer1.token}` },
      body: JSON.stringify({ verdict: "tracking_issue", issues: ["handshape"] }),
    });
    const flagRes = await fetch(`${base}/api/submissions/${submission.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${reviewer2.token}` },
      body: JSON.stringify({ verdict: "wrong_sign" }),
    });
    const flagData = (await flagRes.json()) as {
      submission: { status: string; votes: { trackingIssue: number; wrongSign: number; issueCounts: { handshape?: number } } };
    };
    assert.equal(flagData.submission.status, "flagged");
    assert.equal(flagData.submission.votes.trackingIssue, 1);
    assert.equal(flagData.submission.votes.wrongSign, 1);
    assert.equal(flagData.submission.votes.issueCounts.handshape, 1);

    // Non-owner cannot withdraw
    const badWithdraw = await fetch(`${base}/api/submissions/${submission.id}/withdraw`, {
      method: "POST",
      headers: { authorization: `Bearer ${reviewer1.token}` },
    });
    assert.equal(badWithdraw.status, 403);

    // Owner withdraws -> disappears from playable dictionary and export
    const goodWithdraw = await fetch(`${base}/api/submissions/${submission.id}/withdraw`, {
      method: "POST",
      headers: { authorization: `Bearer ${contributor.token}` },
    });
    assert.equal(goodWithdraw.status, 200);
    assert.equal(((await goodWithdraw.json()) as { submission: { status: string } }).submission.status, "withdrawn");

    const dictAfter = (await (await fetch(`${base}/api/entries?lang=ase`)).json()) as { entries: unknown[] };
    assert.equal(dictAfter.entries.length, 0);

    const exportAfter = (await (await fetch(`${base}/api/export/bundle.json?lang=ase&status=all`)).json()) as {
      counts: { entries: number; submissions: number };
    };
    assert.equal(exportAfter.counts.entries, 0);
    assert.equal(exportAfter.counts.submissions, 0);

    // Missing-word request promotes prompt queue without polluting playable dictionary
    const req1 = await fetch(`${base}/api/requests`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ language: "fsl", word: "avocat", sense: "fruit", pack: "food" }),
    });
    assert.equal(req1.status, 201);
    const req2 = await fetch(`${base}/api/requests`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ language: "fsl", word: "avocat" }),
    });
    const req2Data = (await req2.json()) as { prompt: { requestCount: number } };
    assert.equal(req2Data.prompt.requestCount, 2);

    const promptsRes = await fetch(`${base}/api/prompts?lang=fsl&limit=5`);
    const promptsData = (await promptsRes.json()) as { prompts: { word: string; requestCount: number }[] };
    assert.equal(promptsData.prompts[0]?.word, "avocat");
    assert.equal(promptsData.prompts[0]?.requestCount, 2);

    const fslDict = (await (await fetch(`${base}/api/entries?lang=fsl`)).json()) as { entries: unknown[] };
    assert.equal(fslDict.entries.length, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("starter pack + CC0 Lingua Libre seed is idempotent and separates playable entries from prompts", () => {
  const db = new PalmaDb(":memory:");
  const r1 = seedCc0LinguaLibre(db);
  const playable1 = db.listEntries({ lang: "fsl" }).length;
  const r2 = seedCc0LinguaLibre(db);
  const playable2 = db.listEntries({ lang: "fsl" }).length;

  assert.equal(r1.inserted, 18);
  assert.equal(r1.existing, 0);
  assert.equal(r2.inserted, 0);
  assert.equal(r2.existing, 18);
  assert.equal(playable1, 18);
  assert.equal(playable2, 18);

  const seededEntry = db.getEntryDetail(db.listEntries({ lang: "fsl" })[0]!.id)!;
  assert.equal(seededEntry.submissions[0]!.attribution.extractor, "mediapipe-holistic-tasks@1.3.0");

  const fslPacks = db.listPackStats("fsl");
  const totalFslPrompts = fslPacks.reduce((acc, p) => acc + p.totalPrompts, 0);
  const totalFslRecorded = fslPacks.reduce((acc, p) => acc + p.recordedEntries, 0);
  assert.equal(totalFslPrompts, 40);
  assert.equal(totalFslRecorded, 18);

  const bundle = db.exportBundle({ lang: "fsl", status: "all" });
  for (const entry of bundle.entries) {
    assert.notEqual(entry.word.toLowerCase(), "light 2x spots + no sun");
    for (const sub of entry.submissions) {
      assert.equal(sub.license, "CC0-1.0");
      assert.equal("consent" in sub, false);
    }
  }
  db.close();
});

test("GET /api/entries/:lang/:word finds an entry by its natural key", async () => {
  const db = new PalmaDb(":memory:");
  seedCc0LinguaLibre(db);
  const server = createAppServer(db);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const hit = await fetch(`${base}/api/entries/fsl/${encodeURIComponent("Au Revoir")}`);
    assert.equal(hit.status, 200);
    const { entry } = (await hit.json()) as { entry: { language: string; normalizedWord: string; submissions: unknown[] } };
    assert.equal(entry.language, "fsl");
    assert.equal(entry.normalizedWord, "au revoir");
    assert.ok(entry.submissions.length > 0, "seeded entry carries its clips");

    assert.equal((await fetch(`${base}/api/entries/fsl/zzzz-not-a-word`)).status, 404);
    assert.equal((await fetch(`${base}/api/entries/ase/${encodeURIComponent("au revoir")}`)).status, 404);
    assert.equal((await fetch(`${base}/api/entries/LSF/bonjour`)).status, 400);
    assert.equal((await fetch(`${base}/api/entries/fsl/%E0`)).status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
