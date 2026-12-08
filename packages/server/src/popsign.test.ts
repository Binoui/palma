import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { DEFAULT_FACE_LAYOUT, type PoseClip } from "@palma/core";
import { PalmaDb } from "./db.js";
import {
  buildPopSignSubmission,
  handCoverage,
  popSignWord,
  readTarEntries,
  recordedAtFromFileName,
} from "./popsign.js";

const FILE = "hello/gtsignstudy4a.8037-hello-2023_01_25_17_31_25.739-0.mp4";

function clip(hands: boolean[]): PoseClip {
  return {
    format: "palma-pose/1",
    fps: 25,
    first: 0,
    span: [0, hands.length - 1],
    faceLayout: DEFAULT_FACE_LAYOUT,
    frames: hands.map((h) => ({ b: new Array<number>(27).fill(0), l: null, r: h ? new Array<number>(63).fill(1) : null, f: null })),
  };
}

function tarHeader(name: string, size: number, type = "0"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (s: string, off: number) => h.set(new TextEncoder().encode(s), off);
  put(name, 0);
  put(size.toString(8).padStart(11, "0") + "\0", 124);
  put(type, 156);
  return h;
}

function tarBytes(files: { name: string; body: string; type?: string }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const f of files) {
    const body = new TextEncoder().encode(f.body);
    parts.push(tarHeader(f.name, body.length, f.type), body, new Uint8Array((512 - (body.length % 512)) % 512));
  }
  parts.push(new Uint8Array(1024));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

async function* chunked(bytes: Uint8Array, size: number) {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}

test("popSignWord splits run-together glosses and leaves the rest alone", () => {
  assert.equal(popSignWord("thankyou"), "thank you");
  assert.equal(popSignWord("callonphone"), "call on phone");
  assert.equal(popSignWord("Hello"), "hello");
});

test("recordedAtFromFileName parses PopSign capture timestamps", () => {
  assert.equal(recordedAtFromFileName(FILE), "2023-01-25T17:31:25.739Z");
  assert.equal(recordedAtFromFileName("nope.mp4"), null);
});

test("handCoverage counts span frames with any tracked hand", () => {
  assert.equal(handCoverage(clip([true, false, true, false])), 0.5);
  assert.equal(handCoverage(clip([false, false])), 0);
});

test("readTarEntries yields regular files across odd chunk boundaries and skips directories", async () => {
  const bytes = tarBytes([
    { name: "hello/", body: "", type: "5" },
    { name: "hello/a.mp4", body: "x".repeat(700) },
    { name: "hello/b.mp4", body: "yy" },
  ]);
  const got: { name: string; len: number }[] = [];
  for await (const e of readTarEntries(chunked(bytes, 333))) got.push({ name: e.name, len: e.data.length });
  assert.deepEqual(got, [
    { name: "hello/a.mp4", len: 700 },
    { name: "hello/b.mp4", len: 2 },
  ]);
});

test("readTarEntries stops cleanly on a truncated archive and lets callers break early", async () => {
  const bytes = tarBytes([{ name: "a.mp4", body: "a" }, { name: "b.mp4", body: "b".repeat(2000) }]);
  const names: string[] = [];
  for await (const e of readTarEntries(chunked(bytes.subarray(0, 1024 + 512 + 100), 4096))) names.push(e.name);
  assert.deepEqual(names, ["a.mp4"]);

  let cancelled = false;
  async function* source() {
    try {
      yield* chunked(bytes, 64);
    } finally {
      cancelled = true;
    }
  }
  for await (const _ of readTarEntries(source())) break;
  assert.ok(cancelled, "breaking out must cancel the download");
});

test("buildPopSignSubmission produces a CC-BY-4.0 ASL submission that seeds idempotently", () => {
  const { input, sourceKey } = buildPopSignSubmission({
    gloss: "thankyou",
    split: "test",
    fileName: FILE,
    extractor: "@mediapipe/tasks-vision@1.3.0 (CPU)",
    clip: clip([true, true, true, true, true, true]),
    sense: "Expression of gratitude",
    pack: "greetings",
  });
  assert.equal(input.language, "ase");
  assert.equal(input.word, "thank you");
  assert.equal(input.license, "CC-BY-4.0");
  assert.match(input.attribution.author, /PopSign/);
  assert.equal(input.attribution.sourceRevision, "gtsignstudy4a.8037-hello-2023_01_25_17_31_25.739-0.mp4");
  assert.match(input.attribution.sourceUrl ?? "", /^https:\/\/signdata\.cc\.gatech\.edu\/data\/popsign_v1_0\/game\/test\/thankyou\.tar#/);
  assert.equal(input.consent.recordedAt, "2023-01-25T17:31:25.739Z");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "palma-popsign-"));
  const db = new PalmaDb(path.join(dir, "t.sqlite"));
  try {
    const opts = { contributorId: "seed_popsign" as never, sourceKey };
    assert.equal(db.createSubmission(input, opts).created, true);
    assert.equal(db.createSubmission(input, opts).created, false);
    const entry = db.listEntries({}).find((e) => e.word === "thank you");
    assert.ok(entry, "entry created under the readable word");
    assert.equal(entry.language, "ase");
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
