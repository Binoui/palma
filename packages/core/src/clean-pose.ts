import type { FaceGroupName, FaceLayout, PackedPoseFrame, PoseClip } from "./types.js";

export type Vec3 = [number, number, number];
type Mat3 = [Vec3, Vec3, Vec3];
type Side = "left" | "right";

export interface RawHandCandidate {
  image: number[][];
  world: number[][];
  score?: number;
}

export interface RawLandmarkFrame {
  body: number[][] | null;
  bodyWorld: number[][] | null;
  left?: number[][] | null;
  leftWorld?: number[][] | null;
  right?: number[][] | null;
  rightWorld?: number[][] | null;
  crop?: { left?: RawHandCandidate | null; right?: RawHandCandidate | null } | null;
  face?: number[][] | null;
}

export interface RawCapture {
  width: number;
  height: number;
  fps: number;
  frames: RawLandmarkFrame[];
}

export interface CleanStatsSide {
  visibleFrames: number;
  trusted: number;
  carried: number;
  agree: number;
  single: number;
  rejected: number;
  none: number;
}

export interface CleanedPoseResult {
  clip: PoseClip;
  stats: Record<Side, CleanStatsSide>;
  frameCount: number;
}

const L_SHOULDER = 11;
const R_SHOULDER = 12;
const L_ELBOW = 13;
const R_ELBOW = 14;
const L_WRIST = 15;
const R_WRIST = 16;
const L_HIP = 23;
const R_HIP = 24;

const ARM: Record<Side, readonly [number, number, number]> = {
  left: [L_SHOULDER, L_ELBOW, L_WRIST],
  right: [R_SHOULDER, R_ELBOW, R_WRIST],
};
const SIDES: readonly Side[] = ["left", "right"];

const WRIST_GAP_MAX = 0.3;
const SIZE_MAX = 1.45;
const SIZE_MAX_CONTACT = 1.25;
const AGREE_MAX = 0.25;
const SLOW_MAX = 3.6;
const CONTACT_MAX = 1.5;
const MIN_TRUSTED = 3;
const FOREARM_RATIO = 0.82;
const BONE_SLACK = 1.08;
const PACK_PAD = 4;

const BODY_JOINTS = [0, 11, 12, 13, 14, 15, 16, 23, 24] as const;

export const FACE_INDICES: Record<FaceGroupName, readonly number[]> = {
  oval: [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152,
    148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
  ],
  browL: [336, 296, 334, 293, 300],
  browR: [70, 63, 105, 66, 107],
  eyeL: [362, 385, 387, 263, 373, 380],
  eyeR: [33, 160, 158, 133, 153, 144],
  lipsOuter: [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185],
  lipsInner: [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191],
  nose: [168, 4, 2],
};

const FACE_KEEP: Record<FaceGroupName, number> = {
  oval: 2,
  browL: 1,
  browR: 1,
  eyeL: 1,
  eyeR: 1,
  lipsOuter: 2,
  lipsInner: 2,
  nose: 1,
};

const FACE_ORDER: readonly FaceGroupName[] = [
  "oval",
  "browL",
  "browR",
  "eyeL",
  "eyeR",
  "lipsOuter",
  "lipsInner",
  "nose",
];

export const DEFAULT_FACE_LAYOUT: FaceLayout = (() => {
  const layout = {} as Record<FaceGroupName, [number, number]>;
  let start = 0;
  for (const name of FACE_ORDER) {
    const step = FACE_KEEP[name];
    const count = Math.ceil(FACE_INDICES[name].length / step);
    layout[name] = [start, count];
    start += count;
  }
  return layout;
})();

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function norm3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function unit(v: Vec3): Vec3 {
  const n = norm3(v);
  return n > 1e-9 ? [v[0] / n, v[1] / n, v[2] / n] : [v[0], v[1], v[2]];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function matMul(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i]![j] = a[i]![0] * b[0][j]! + a[i]![1] * b[1][j]! + a[i]![2] * b[2][j]!;
    }
  }
  return out;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

function palmLength(hand: Vec3[]): number {
  return norm3(sub(hand[9]!, hand[0]!));
}

function handPx(imagePts: number[][], worldPts: number[][], width: number, height: number): Vec3[] {
  const xy: [number, number][] = imagePts.map((p) => [p[0]! * width, p[1]! * height]);
  const x0 = xy[0]![0];
  const y0 = xy[0]![1];
  const wx0 = worldPts[0]![0]!;
  const wy0 = worldPts[0]![1]!;
  const wz0 = worldPts[0]![2]!;
  let num = 0;
  let den = 0;
  for (let i = 0; i < xy.length; i++) {
    const rx = xy[i]![0] - x0;
    const ry = xy[i]![1] - y0;
    const rwx = worldPts[i]![0]! - wx0;
    const rwy = worldPts[i]![1]! - wy0;
    num += rx * rwx + ry * rwy;
    den += rwx * rwx + rwy * rwy;
  }
  const scale = num / Math.max(1e-9, den);
  return xy.map(([x, y], i) => [x, y, (worldPts[i]![2]! - wz0) * scale]);
}

function candidates(frame: RawLandmarkFrame, side: Side, width: number, height: number): Record<string, Vec3[]> {
  const out: Record<string, Vec3[]> = {};
  const img = side === "left" ? frame.left : frame.right;
  const world = side === "left" ? frame.leftWorld : frame.rightWorld;
  if (img && world && img.length === 21 && world.length === 21) {
    out.holistic = handPx(img, world, width, height);
  }
  const crop = frame.crop?.[side];
  if (crop && crop.image.length === 21 && crop.world.length === 21) {
    out.crop = handPx(crop.image, crop.world, width, height);
  }
  return out;
}

function handFrame(points: Vec3[]): { axes: Mat3; length: number; local: Vec3[] } {
  const e1 = unit(sub(points[9]!, points[0]!));
  const e3 = unit(cross(e1, sub(points[17]!, points[5]!)));
  const e2 = cross(e3, e1);
  const axes: Mat3 = [
    [e1[0], e2[0], e3[0]],
    [e1[1], e2[1], e3[1]],
    [e1[2], e2[2], e3[2]],
  ];
  const length = norm3(sub(points[9]!, points[0]!)) || 1e-6;
  const p0 = points[0]!;
  const local: Vec3[] = points.map((p) => {
    const d = sub(p, p0);
    return [dot(d, e1) / length, dot(d, e2) / length, dot(d, e3) / length];
  });
  return { axes, length, local };
}

function shortestArc(a: Vec3, b: Vec3): Mat3 {
  const axis = cross(a, b);
  const s = norm3(axis);
  const c = dot(a, b);
  if (s < 1e-8) {
    return [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
  }
  const kx = axis[0] / s;
  const ky = axis[1] / s;
  const kz = axis[2] / s;
  const K: Mat3 = [
    [0, -kz, ky],
    [kz, 0, -kx],
    [-ky, kx, 0],
  ];
  const K2 = matMul(K, K);
  const I: Mat3 = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const out: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i]![j] = I[i]![j]! + s * K[i]![j]! + (1 - c) * K2[i]![j]!;
    }
  }
  return out;
}

function toQuat(m: Mat3): [number, number, number, number] {
  const t = m[0][0] + m[1][1] + m[2][2];
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    return [0.25 * s, (m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s];
  }
  const diag = [m[0][0], m[1][1], m[2][2]];
  let i = 0;
  if (diag[1]! > diag[i]!) i = 1;
  if (diag[2]! > diag[i]!) i = 2;
  const j = (i + 1) % 3;
  const k = (i + 2) % 3;
  const s = Math.sqrt(1 + m[i]![i]! - m[j]![j]! - m[k]![k]!) * 2;
  const q: [number, number, number, number] = [0, 0, 0, 0];
  q[0] = (m[k]![j]! - m[j]![k]!) / s;
  q[1 + i] = 0.25 * s;
  q[1 + j] = (m[j]![i]! + m[i]![j]!) / s;
  q[1 + k] = (m[k]![i]! + m[i]![k]!) / s;
  return q;
}

function fromQuat(q: [number, number, number, number]): Mat3 {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  const w = q[0] / l;
  const x = q[1] / l;
  const y = q[2] / l;
  const z = q[3] / l;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}

function slerp(m0: Mat3, m1: Mat3, t: number): Mat3 {
  const q0 = toQuat(m0);
  let q1 = toQuat(m1);
  let d = q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3];
  if (d < 0) {
    q1 = [-q1[0], -q1[1], -q1[2], -q1[3]];
    d = -d;
  }
  if (d > 0.9995) {
    return fromQuat([
      q0[0] + t * (q1[0] - q0[0]),
      q0[1] + t * (q1[1] - q0[1]),
      q0[2] + t * (q1[2] - q0[2]),
      q0[3] + t * (q1[3] - q0[3]),
    ]);
  }
  const theta = Math.acos(Math.min(1, Math.max(-1, d)));
  const sinT = Math.sin(theta);
  const a = Math.sin((1 - t) * theta) / sinT;
  const b = Math.sin(t * theta) / sinT;
  return fromQuat([
    a * q0[0] + b * q1[0],
    a * q0[1] + b * q1[1],
    a * q0[2] + b * q1[2],
    a * q0[3] + b * q1[3],
  ]);
}

function smooth1D(series: number[], window: 5 | 7): number[] {
  const n = series.length;
  if (n < window) return [...series];
  const coeffs = window === 5 ? [-3 / 35, 12 / 35, 17 / 35, 12 / 35, -3 / 35] : [-2 / 21, 3 / 21, 6 / 21, 7 / 21, 6 / 21, 3 / 21, -2 / 21];
  const half = (window - 1) / 2;
  const out = new Array<number>(n).fill(0);
  for (let t = 0; t < n; t++) {
    let acc = 0;
    for (let k = 0; k < window; k++) {
      const idx = Math.max(0, Math.min(n - 1, t + k - half));
      acc += coeffs[k]! * series[idx]!;
    }
    out[t] = acc;
  }
  return out;
}

function smoothJointSeries(frames: Vec3[][], axes: (0 | 1 | 2)[], window: 5 | 7): void {
  const n = frames.length;
  if (n < window || n === 0) return;
  const jointCount = frames[0]!.length;
  for (let j = 0; j < jointCount; j++) {
    for (const axis of axes) {
      const col = frames.map((f) => f[j]![axis]!);
      const sm = smooth1D(col, window);
      for (let t = 0; t < n; t++) {
        frames[t]![j]![axis] = sm[t]!;
      }
    }
  }
}

function runs(mask: boolean[]): [number, number][] {
  const out: [number, number][] = [];
  let start: number | null = null;
  for (let i = 0; i <= mask.length; i++) {
    const on = i < mask.length ? mask[i]! : false;
    if (on && start === null) start = i;
    else if (!on && start !== null) {
      out.push([start, i - 1]);
      start = null;
    }
  }
  return out;
}

function shoulderScale(frames: RawLandmarkFrame[], width: number, height: number): { shoulder: number; pxPerM: number } {
  const px: number[] = [];
  const metres: number[] = [];
  for (const f of frames) {
    if (!f.body || !f.bodyWorld) continue;
    const bL = f.body[L_SHOULDER]!;
    const bR = f.body[R_SHOULDER]!;
    px.push(Math.hypot((bL[0]! - bR[0]!) * width, (bL[1]! - bR[1]!) * height));
    const wL = f.bodyWorld[L_SHOULDER]!;
    const wR = f.bodyWorld[R_SHOULDER]!;
    metres.push(Math.hypot(wL[0]! - wR[0]!, wL[1]! - wR[1]!, wL[2]! - wR[2]!));
  }
  const shoulder = median(px) || width * 0.25;
  const medM = median(metres) || 0.35;
  return { shoulder, pxPerM: shoulder / medM };
}

function capArmDepth(body: Vec3[][], width: number, height: number): void {
  const n = body.length;
  const inside = (t: number, j: number) => {
    const p = body[t]![j]!;
    return p[0] > 0 && p[0] < width && p[1] > 0 && p[1] < height;
  };
  const seen: number[] = [];
  for (const side of SIDES) {
    const [s, e] = ARM[side];
    for (let t = 0; t < n; t++) {
      if (inside(t, s) && inside(t, e)) {
        seen.push(Math.hypot(body[t]![e]![0] - body[t]![s]![0], body[t]![e]![1] - body[t]![s]![1]));
      }
    }
  }
  if (seen.length === 0) return;
  const upper = BONE_SLACK * percentile(seen, 90);
  const rawZ = body.map((f) => f.map((p) => p[2]));

  for (const side of SIDES) {
    const [s, e, w] = ARM[side];
    const pairs: readonly [number, number, number][] = [
      [s, e, upper],
      [e, w, FOREARM_RATIO * upper],
    ];
    for (const [a, b, length] of pairs) {
      for (let t = 0; t < n; t++) {
        const flat = Math.hypot(body[t]![b]![0] - body[t]![a]![0], body[t]![b]![1] - body[t]![a]![1]);
        const room = Math.sqrt(Math.max(0, length * length - flat * flat));
        const dz = rawZ[t]![b]! - rawZ[t]![a]!;
        const clamped = Math.max(-room, Math.min(room, dz));
        body[t]![b]![2] = body[t]![a]![2] + clamped;
      }
    }
  }
  smoothJointSeries(body, [2], 7);
}

export function cleanRawCapture(raw: RawCapture): CleanedPoseResult {
  const validFrames = raw.frames.filter((f) => f.body && f.bodyWorld && f.body.length >= 25 && f.bodyWorld.length >= 25);
  if (validFrames.length < 2) {
    throw new Error("Capture needs at least 2 frames with body landmarks.");
  }

  const { width, height, fps } = raw;
  const n = validFrames.length;
  const { shoulder, pxPerM } = shoulderScale(validFrames, width, height);

  const body: Vec3[][] = new Array(n);
  for (let t = 0; t < n; t++) {
    const f = validFrames[t]!;
    const image = f.body!;
    const world = f.bodyWorld!;
    const midZ = (world[L_SHOULDER]![2]! + world[R_SHOULDER]![2]!) / 2;
    const joints: Vec3[] = new Array(33);
    for (let j = 0; j < 33; j++) {
      joints[j] = [
        image[j]![0]! * width,
        image[j]![1]! * height,
        (world[j]![2]! - midZ) * pxPerM,
      ];
    }
    body[t] = joints;
  }
  smoothJointSeries(body, [0, 1], 5);
  smoothJointSeries(body, [2], 7);
  capArmDepth(body, width, height);

  const perFrame = validFrames.map((f) => ({
    left: candidates(f, "left", width, height),
    right: candidates(f, "right", width, height),
  }));

  const allPalms: number[] = [];
  for (const cf of perFrame) {
    for (const side of SIDES) {
      for (const cand of Object.values(cf[side])) {
        allPalms.push(palmLength(cand));
      }
    }
  }
  const palmRef = allPalms.length > 0 ? median(allPalms) : 0.4 * shoulder;
  const wristsApart = body.map(
    (b) => Math.hypot(b[L_WRIST]![0] - b[R_WRIST]![0], b[L_WRIST]![1] - b[R_WRIST]![1]) / palmRef,
  );

  const hands: Record<Side, (Vec3[] | null)[]> = { left: new Array(n).fill(null), right: new Array(n).fill(null) };
  const quality: Record<Side, ("t" | "f" | null)[]> = { left: new Array(n).fill(null), right: new Array(n).fill(null) };
  const stats = {} as Record<Side, CleanStatsSide>;

  for (const side of SIDES) {
    const [, elbow, wrist] = ARM[side];
    const speed = new Array<number>(n).fill(0);
    for (let t = 1; t < n; t++) {
      speed[t] =
        (Math.hypot(body[t]![wrist]![0] - body[t - 1]![wrist]![0], body[t]![wrist]![1] - body[t - 1]![wrist]![1]) /
          shoulder) *
        fps;
    }
    const visible = body.map((b) => {
      const w = b[wrist]!;
      return w[0] >= 0 && w[0] <= width && w[1] >= 0 && w[1] <= height;
    });

    const passes = (c: Vec3[], t: number, sizeMax: number) => {
      const gap = Math.hypot(c[0]![0] - body[t]![wrist]![0], c[0]![1] - body[t]![wrist]![1]) / shoulder;
      return gap <= WRIST_GAP_MAX && palmLength(c) / palmRef <= sizeMax;
    };

    const trusted = new Map<number, Vec3[]>();
    let last: Vec3[] | null = null;
    const reasons = { agree: 0, single: 0, rejected: 0, none: 0 };

    for (let t = 0; t < n; t++) {
      const cs = perFrame[t]![side];
      const csEntries = Object.entries(cs);
      if (csEntries.length === 0 || !visible[t]) {
        if (visible[t]) reasons.none++;
        continue;
      }
      const contact = wristsApart[t]! < CONTACT_MAX;
      const sizeMax = contact ? SIZE_MAX_CONTACT : SIZE_MAX;
      const ok: Record<string, Vec3[]> = {};
      for (const [name, c] of csEntries) {
        if (passes(c, t, sizeMax)) ok[name] = c;
      }
      const okKeys = Object.keys(ok);
      let pick: Vec3[] | null = null;

      if (okKeys.length === 2 && ok.holistic && ok.crop) {
        let sumDist = 0;
        for (let i = 0; i < 21; i++) {
          sumDist += Math.hypot(ok.holistic[i]![0] - ok.crop[i]![0], ok.holistic[i]![1] - ok.crop[i]![1]);
        }
        const gap = sumDist / 21 / palmRef;
        if (gap <= AGREE_MAX) {
          pick = ok.holistic.map((p, i) => [
            (p[0] + ok.crop![i]![0]) / 2,
            (p[1] + ok.crop![i]![1]) / 2,
            (p[2] + ok.crop![i]![2]) / 2,
          ]);
          reasons.agree++;
        }
      }

      if (pick === null && okKeys.length > 0 && !contact && speed[t]! < SLOW_MAX) {
        if (last === null || okKeys.length === 1) {
          pick = ok.crop ?? ok[okKeys[0]!]!;
        } else {
          let bestC = ok[okKeys[0]!]!;
          let bestErr = Number.POSITIVE_INFINITY;
          for (const c of Object.values(ok)) {
            let err = 0;
            for (let i = 0; i < 21; i++) {
              const dc = sub(c[i]!, c[0]!);
              const dl = sub(last[i]!, last[0]!);
              err += norm3(sub(dc, dl));
            }
            if (err < bestErr) {
              bestErr = err;
              bestC = c;
            }
          }
          pick = bestC;
        }
        reasons.single++;
      }

      if (pick === null) {
        reasons.rejected++;
        continue;
      }

      const wz = body[t]![wrist]![2];
      const placed: Vec3[] = pick.map((p) => [p[0], p[1], p[2] + wz]);
      trusted.set(t, placed);
      last = pick;
    }

    const out: (Vec3[] | null)[] = new Array(n).fill(null);
    const flag: ("t" | "f" | null)[] = new Array(n).fill(null);
    const forearm: Vec3[] = body.map((b) => unit(sub(b[wrist]!, b[elbow]!)));

    for (const [first, final] of runs(visible)) {
      const keys = [...trusted.keys()].filter((k) => k >= first && k <= final).sort((a, b) => a - b);
      if (keys.length < MIN_TRUSTED) continue;

      const parts = new Map<number, { axes: Mat3; length: number; local: Vec3[] }>();
      const offset = new Map<number, Vec3>();
      for (const k of keys) {
        const hand = trusted.get(k)!;
        parts.set(k, handFrame(hand));
        offset.set(k, sub(hand[0]!, body[k]![wrist]!));
      }

      const segFrames: Vec3[][] = [];
      for (let t = first; t <= final; t++) {
        if (parts.has(t)) {
          const clone = trusted.get(t)!.map((p): Vec3 => [p[0], p[1], p[2]]);
          out[t] = clone;
          flag[t] = "t";
          segFrames.push(clone);
          continue;
        }
        let before: number | null = null;
        let after: number | null = null;
        for (const k of keys) {
          if (k < t) before = k;
          else if (k > t && after === null) after = k;
        }

        const carried: { axes: Mat3; length: number; local: Vec3[]; shift: Vec3 }[] = [];
        for (const k of [before, after]) {
          if (k !== null) {
            const part = parts.get(k)!;
            carried.push({
              axes: matMul(shortestArc(forearm[k]!, forearm[t]!), part.axes),
              length: part.length,
              local: part.local,
              shift: offset.get(k)!,
            });
          }
        }

        let axes: Mat3;
        let length: number;
        let local: Vec3[];
        let shift: Vec3;

        if (carried.length === 2 && before !== null && after !== null) {
          const rawW = (t - before) / (after - before);
          const w = rawW * rawW * (3 - 2 * rawW);
          axes = slerp(carried[0]!.axes, carried[1]!.axes, w);
          length = (1 - w) * carried[0]!.length + w * carried[1]!.length;
          local = carried[0]!.local.map((p, i) => [
            (1 - w) * p[0] + w * carried[1]!.local[i]![0],
            (1 - w) * p[1] + w * carried[1]!.local[i]![1],
            (1 - w) * p[2] + w * carried[1]!.local[i]![2],
          ]);
          shift = [
            (1 - w) * carried[0]!.shift[0] + w * carried[1]!.shift[0],
            (1 - w) * carried[0]!.shift[1] + w * carried[1]!.shift[1],
            (1 - w) * carried[0]!.shift[2] + w * carried[1]!.shift[2],
          ];
        } else {
          const only = carried[0]!;
          axes = only.axes;
          length = only.length;
          local = only.local;
          shift = only.shift;
        }

        const base = add(body[t]![wrist]!, shift);
        const pts: Vec3[] = local.map((loc) => [
          base[0] + length * (loc[0] * axes[0][0] + loc[1] * axes[0][1] + loc[2] * axes[0][2]),
          base[1] + length * (loc[0] * axes[1][0] + loc[1] * axes[1][1] + loc[2] * axes[1][2]),
          base[2] + length * (loc[0] * axes[2][0] + loc[1] * axes[2][1] + loc[2] * axes[2][2]),
        ]);
        out[t] = pts;
        flag[t] = "f";
        segFrames.push(pts);
      }

      smoothJointSeries(segFrames, [0, 1], 5);
      smoothJointSeries(segFrames, [2], 7);
    }

    hands[side] = out;
    quality[side] = flag;
    const shown = flag.filter((q) => q !== null).length;
    const trustedCount = flag.filter((q) => q === "t").length;
    stats[side] = {
      visibleFrames: visible.filter(Boolean).length,
      trusted: trusted.size,
      carried: shown - trustedCount,
      ...reasons,
    };
  }

  const originX = median(body.map((b) => (b[L_SHOULDER]![0] + b[R_SHOULDER]![0]) / 2));
  const originY = median(body.map((b) => (b[L_SHOULDER]![1] + b[R_SHOULDER]![1]) / 2));
  const origin: Vec3 = [originX, originY, 0];

  const stageVec = (p: Vec3): Vec3 => [
    Math.round(((p[0] - origin[0]) / shoulder) * 1000),
    Math.round(((p[1] - origin[1]) / shoulder) * 1000),
    Math.round(((p[2] - origin[2]) / shoulder) * 1000),
  ];

  const flatStage = (pts: Vec3[]): number[] => {
    const out: number[] = [];
    for (const p of pts) {
      const s = stageVec(p);
      out.push(s[0], s[1], s[2]);
    }
    return out;
  };

  const hipY = median(body.map((b) => (b[L_HIP]![1] + b[R_HIP]![1]) / 2));
  const shoulderY = median(body.map((b) => (b[L_SHOULDER]![1] + b[R_SHOULDER]![1]) / 2));
  const restLine = hipY - 0.15 * (hipY - shoulderY);

  const active = new Array<boolean>(n).fill(false);
  for (const side of SIDES) {
    const wrist = ARM[side][2];
    for (let t = 0; t < n; t++) {
      if (quality[side][t] !== null && body[t]![wrist]![1] < restLine) {
        active[t] = true;
      }
    }
  }

  const rawSpans = runs(active);
  const merged: [number, number][] = [];
  for (const [a, b] of rawSpans) {
    if (merged.length > 0 && a - merged[merged.length - 1]![1] <= 0.25 * fps) {
      merged[merged.length - 1]![1] = b;
    } else {
      merged.push([a, b]);
    }
  }
  const pad = Math.round(0.1 * fps);
  let span: [number, number];
  if (merged.length > 0) {
    let best = merged[0]!;
    for (const ab of merged) {
      if (ab[1] - ab[0] > best[1] - best[0]) best = ab;
    }
    span = [Math.max(0, best[0] - pad), Math.min(n - 1, best[1] + pad)];
  } else {
    span = [0, n - 1];
  }

  const first = Math.max(0, span[0] - PACK_PAD);
  const last = Math.min(n - 1, span[1] + PACK_PAD);

  const packedFrames: PackedPoseFrame[] = [];
  for (let t = first; t <= last; t++) {
    const f = validFrames[t]!;
    const bPts = BODY_JOINTS.map((idx) => body[t]![idx]!);
    let packedFace: number[] | null = null;
    if (f.face && f.face.length >= 468) {
      const noseZ = f.face[4]![2]!;
      const bodyNoseZ = body[t]![0]![2];
      packedFace = [];
      for (const name of FACE_ORDER) {
        const indices = FACE_INDICES[name];
        const step = FACE_KEEP[name];
        for (let i = 0; i < indices.length; i += step) {
          const pt = f.face[indices[i]!]!;
          const staged = stageVec([
            pt[0]! * width,
            pt[1]! * height,
            (pt[2]! - noseZ) * width + bodyNoseZ,
          ]);
          packedFace.push(staged[0], staged[1], staged[2]);
        }
      }
    }
    packedFrames.push({
      b: flatStage(bPts),
      l: hands.left[t] ? flatStage(hands.left[t]!) : null,
      r: hands.right[t] ? flatStage(hands.right[t]!) : null,
      f: packedFace,
    });
  }

  return {
    clip: {
      format: "palma-pose/1",
      fps: Math.round(fps * 100) / 100,
      first,
      span,
      faceLayout: DEFAULT_FACE_LAYOUT,
      frames: packedFrames,
    },
    stats,
    frameCount: n,
  };
}

export function packInsignePoseV2(insignePose: {
  fps: number;
  frameCount: number;
  span: [number, number];
  frames: Array<{
    b: number[][];
    l: number[][] | null;
    r: number[][] | null;
    f: Record<FaceGroupName, number[][]> | null;
  }>;
}): PoseClip {
  const first = Math.max(0, insignePose.span[0] - PACK_PAD);
  const last = Math.min(insignePose.frameCount - 1, insignePose.span[1] + PACK_PAD);
  const flat = (pts: number[][]) => pts.flatMap((p) => p);

  const frames: PackedPoseFrame[] = [];
  for (let t = first; t <= last; t++) {
    const fr = insignePose.frames[t]!;
    let packedFace: number[] | null = null;
    if (fr.f) {
      packedFace = [];
      for (const name of FACE_ORDER) {
        const grp = fr.f[name];
        const step = FACE_KEEP[name];
        for (let i = 0; i < grp.length; i += step) {
          packedFace.push(...grp[i]!);
        }
      }
    }
    frames.push({
      b: flat(fr.b),
      l: fr.l ? flat(fr.l) : null,
      r: fr.r ? flat(fr.r) : null,
      f: packedFace,
    });
  }

  return {
    format: "palma-pose/1",
    fps: Math.round(insignePose.fps * 100) / 100,
    first,
    span: [insignePose.span[0], insignePose.span[1]],
    faceLayout: DEFAULT_FACE_LAYOUT,
    frames,
  };
}
