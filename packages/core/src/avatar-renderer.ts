import type { FaceGroupName, PoseClip } from "./types.js";

type Vec3 = [number, number, number];
type Vec2 = [number, number];

export interface PreparedClip {
  clip: PoseClip;
  palm: number;
  dominant: 0 | 1;
  trail: (Vec3 | null)[];
  box: { x0: number; x1: number; y0: number; y1: number };
}

export interface SampledFrame {
  b: Float32Array;
  l: Float32Array | null;
  r: Float32Array | null;
  f: Float32Array | null;
}

export interface RenderViewOptions {
  yaw: number;
  mirror: boolean;
  trail: boolean;
  dpr?: number;
  loupe?: { x: number; y: number; r: number } | null;
}

const TAU = Math.PI * 2;
const PALETTE = {
  stage: "#F6F3EC",
  ink: "#161B22",
  body: "#8E887A",
  shade: "#6C665A",
  face: "#BDB7A9",
  joint: "#FFFFFF",
  palm: [255, 255, 255] as Vec3,
  back: [52, 56, 64] as Vec3,
  sepLight: "#8A9099",
  shadow: "rgba(22,27,34,.22)",
  trail: "15,98,146",
  loupeIdleRing: "rgba(22,27,34,.24)",
  loupeIdleText: "rgba(22,27,34,.6)",
  loupeRing: "rgba(22,27,34,.32)",
} as const;

const LOUPE_REACH = 1.25;
const FINGERS = [
  { joints: [1, 2, 3, 4], radius: [0.128, 0.112, 0.098, 0.088], thumb: true },
  { joints: [5, 6, 7, 8], radius: [0.102, 0.094, 0.086, 0.078], thumb: false },
  { joints: [9, 10, 11, 12], radius: [0.104, 0.096, 0.088, 0.08], thumb: false },
  { joints: [13, 14, 15, 16], radius: [0.098, 0.09, 0.083, 0.076], thumb: false },
  { joints: [17, 18, 19, 20], radius: [0.088, 0.08, 0.074, 0.068], thumb: false },
] as const;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const mix = (a: Vec3, b: Vec3, w: number): Vec3 => [
  a[0] + (b[0] - a[0]) * w,
  a[1] + (b[1] - a[1]) * w,
  a[2] + (b[2] - a[2]) * w,
];
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smoothStep = (lo: number, hi: number, v: number): number => {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};
const rgb = (c: Vec3): string =>
  `rgb(${Math.round(clamp(c[0], 0, 255))},${Math.round(clamp(c[1], 0, 255))},${Math.round(clamp(c[2], 0, 255))})`;
const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1]! : 0;
};
const at = (arr: Float32Array, i: number): Vec3 => [arr[3 * i]!, arr[3 * i + 1]!, arr[3 * i + 2]!];

function blend(a: number[] | null, b: number[] | null, w: number): Float32Array | null {
  if (!a && !b) return null;
  if (!a || !b) {
    const src = w < 0.5 ? a : b;
    return src ? Float32Array.from(src, (v) => v * 0.001) : null;
  }
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) {
    out[i] = (a[i]! + (b[i]! - a[i]!) * w) * 0.001;
  }
  return out;
}

export function sampleFrame(clip: PoseClip, absoluteFrame: number): SampledFrame {
  const local = clamp(absoluteFrame - clip.first, 0, clip.frames.length - 1);
  const i0 = Math.floor(local);
  const i1 = Math.min(clip.frames.length - 1, i0 + 1);
  const w = local - i0;
  const A = clip.frames[i0]!;
  const B = clip.frames[i1]!;
  return {
    b: blend(A.b, B.b, w)!,
    l: blend(A.l, B.l, w),
    r: blend(A.r, B.r, w),
    f: blend(A.f, B.f, w),
  };
}

export function prepareClip(clip: PoseClip): PreparedClip {
  const palms: number[] = [];
  let x0 = -1.15;
  let x1 = 1.15;
  let y0 = 0;
  let y1 = 1.3;
  const paths: { l: (Vec3 | null)[]; r: (Vec3 | null)[] } = { l: [], r: [] };

  for (let f = clip.span[0]; f <= clip.span[1]; f++) {
    const fr = sampleFrame(clip, f);
    for (const key of ["l", "r"] as const) {
      const h = fr[key];
      if (!h) {
        paths[key].push(null);
        continue;
      }
      palms.push(len(sub(at(h, 9), at(h, 0))));
      paths[key].push(at(h, 0));
      for (let i = 0; i < 21; i++) {
        x0 = Math.min(x0, h[3 * i]!);
        x1 = Math.max(x1, h[3 * i]!);
        y1 = Math.max(y1, h[3 * i + 1]!);
        y0 = Math.min(y0, h[3 * i + 1]!);
      }
    }
    for (const j of [3, 4]) {
      x0 = Math.min(x0, fr.b[3 * j]!);
      x1 = Math.max(x1, fr.b[3 * j]!);
    }
    if (fr.f) {
      const lay = clip.faceLayout.oval;
      for (let i = 0; i < lay[1]; i++) {
        y0 = Math.min(y0, fr.f[3 * (lay[0] + i) + 1]!);
      }
    } else {
      y0 = Math.min(y0, fr.b[1]! - 0.45);
    }
  }
  y0 -= 0.34;
  const pathLength = (pts: (Vec3 | null)[]) =>
    pts.reduce((sum, p, i) => (p && pts[i - 1] ? sum + len(sub(p, pts[i - 1]!)) : sum), 0);
  const dominant: 0 | 1 = pathLength(paths.r) >= pathLength(paths.l) ? 1 : 0;
  const half = Math.max(Math.abs(x0), Math.abs(x1)) + 0.22;

  return {
    clip,
    palm: median(palms) || 0.4,
    dominant,
    trail: dominant ? paths.r : paths.l,
    box: { x0: -half, x1: half, y0: y0 - 0.1, y1: y1 + 0.22 },
  };
}

function capsule(ctx: CanvasRenderingContext2D, a: Vec3 | Vec2, ra: number, b: Vec3 | Vec2, rb: number): void {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const d = Math.hypot(dx, dy);
  if (d <= Math.abs(ra - rb) + 1e-3) {
    const big = ra >= rb ? a : b;
    const r = Math.max(ra, rb);
    ctx.moveTo(big[0] + r, big[1]);
    ctx.arc(big[0], big[1], r, 0, TAU);
    ctx.closePath();
    return;
  }
  const ang = Math.atan2(dy, dx);
  const off = Math.acos(clamp((ra - rb) / d, -1, 1));
  ctx.moveTo(a[0] + ra * Math.cos(ang + off), a[1] + ra * Math.sin(ang + off));
  ctx.arc(a[0], a[1], ra, ang + off, ang - off + TAU);
  ctx.arc(b[0], b[1], rb, ang - off, ang + off);
  ctx.closePath();
}

function smoothLoop(ctx: CanvasRenderingContext2D, pts: (Vec3 | Vec2)[]): void {
  const n = pts.length;
  const m = (i: number): Vec2 => [
    (pts[i % n]![0] + pts[(i + 1) % n]![0]) / 2,
    (pts[i % n]![1] + pts[(i + 1) % n]![1]) / 2,
  ];
  const start = m(0);
  ctx.moveTo(start[0], start[1]);
  for (let i = 1; i <= n; i++) {
    const p = pts[i % n]!;
    const q = m(i);
    ctx.quadraticCurveTo(p[0], p[1], q[0], q[1]);
  }
  ctx.closePath();
}

function polyline(ctx: CanvasRenderingContext2D, pts: (Vec3 | Vec2)[], close = false): void {
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
  if (close) ctx.closePath();
}

export function drawFigure(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  prepared: PreparedClip,
  fr: SampledFrame,
  view: RenderViewOptions,
): void {
  const flip = view.mirror ? -1 : 1;
  const box = prepared.box;
  const k = Math.min(W / (box.x1 - box.x0), H / (box.y1 - box.y0));
  const cosY = Math.cos(view.yaw);
  const sinY = Math.sin(view.yaw);
  const pivotZ = -0.3;
  const midX = (box.x0 + box.x1) / 2;
  const top = box.y0;
  const offsetY = (H - (box.y1 - box.y0) * k) / 2;

  const turn = (v: Vec3): Vec3 => [v[0] * cosY - v[2] * sinY, v[1], v[0] * sinY + v[2] * cosY];
  const P = (p: Vec3): Vec3 => {
    const zr = p[2] - pivotZ;
    const x = p[0] * cosY - zr * sinY;
    const z = p[0] * sinY + zr * cosY + pivotZ;
    return [W / 2 + (x - midX) * k, offsetY + (p[1] - top) * k, z];
  };
  const mirrored = (arr: Float32Array | null): Float32Array | null => {
    if (!arr) return null;
    const o = Float32Array.from(arr);
    if (flip < 0) for (let i = 0; i < o.length; i += 3) o[i] = -o[i]!;
    return o;
  };

  const body = mirrored(fr.b)!;
  const face = mirrored(fr.f);
  const J = (i: number) => at(body, i);
  const nose = J(0);
  const sL = J(1);
  const sR = J(2);
  const eL = J(3);
  const eR = J(4);
  const wL = J(5);
  const wR = J(6);
  const hL = J(7);
  const hR = J(8);

  const hands = [
    { pts: mirrored(fr.l), sign: -flip, shoulder: sL, elbow: eL, wrist: wL },
    { pts: mirrored(fr.r), sign: flip, shoulder: sR, elbow: eR, wrist: wR },
  ];
  const items: { key: number; draw: () => void }[] = [];
  const dpr = view.dpr ?? 1;

  const sMid = mix(sL, sR, 0.5);
  const hMid = mix(hL, hR, 0.5);
  const hip = (h: Vec3) => add(hMid, mul(sub(h, hMid), 1.5));
  const torsoKey = P(mix(sMid, hMid, 0.5))[2] + 0.3;
  const lw = 0.02 * k;
  const depth = -sinY * 0.16 * k;

  const paint = (fill: string | null, edge: string | null = PALETTE.ink, width = lw) => {
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (edge && width > 0) {
      ctx.strokeStyle = edge;
      ctx.lineWidth = width;
      ctx.lineJoin = "round";
      ctx.stroke();
    }
  };
  const roundRect = (cx: number, cy: number, w: number, h: number, r: number, rot: number) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, Math.min(r, w / 2, h / 2));
    ctx.restore();
  };
  const disc = (x: number, y: number, r: number) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
  };

  type Eye = { cx: number; cy: number; wide: number; open: number; closed: boolean };
  let c: Vec2;
  let roll = 0;
  let fw: number;
  let fh: number;
  let faceKey: number;
  let eyes: Eye[] = [];
  let brows: Vec3[][] = [];
  let inner: Vec3[] = [];
  if (face) {
    const lay = prepared.clip.faceLayout;
    const grp = (name: FaceGroupName): Vec3[] => {
      const [s, n] = lay[name];
      const out: Vec3[] = [];
      for (let i = 0; i < n; i++) out.push(at(face, s + i));
      return out;
    };
    const oval = grp("oval");
    const n = oval.length;
    const topPt = oval[0]!;
    const chin = oval[n >> 1]!;
    fh = len(sub(topPt, chin)) * k;
    fw = len(sub(oval[n >> 2]!, oval[n - (n >> 2)]!)) * k;
    const cc = P(mix(chin, topPt, 0.5));
    c = [cc[0], cc[1]];
    faceKey = cc[2];
    eyes = (["eyeL", "eyeR"] as const).map((name) => {
      const e = grp(name).map(P);
      const cx = e.reduce((s, p) => s + p[0], 0) / 6;
      const cy = e.reduce((s, p) => s + p[1], 0) / 6;
      const wide = Math.hypot(e[3]![0] - e[0]![0], e[3]![1] - e[0]![1]);
      const open =
        (Math.hypot(e[1]![0] - e[5]![0], e[1]![1] - e[5]![1]) +
          Math.hypot(e[2]![0] - e[4]![0], e[2]![1] - e[4]![1])) /
        2;
      return { cx, cy, wide, open, closed: open < 0.16 * wide };
    });
    const [a, b] = eyes[0]!.cx < eyes[1]!.cx ? [eyes[0]!, eyes[1]!] : [eyes[1]!, eyes[0]!];
    roll = Math.atan2(b.cy - a.cy, b.cx - a.cx);
    brows = [grp("browL").map(P), grp("browR").map(P)];
    inner = grp("lipsInner").map(P);
  } else {
    const cc = P(add(nose, [0, -0.06, 0.12]));
    c = [cc[0], cc[1]];
    faceKey = cc[2];
    fw = 0.5 * k;
    fh = 0.62 * k;
  }
  const ux = Math.sin(roll);
  const uy = -Math.cos(roll);
  const rx = Math.cos(roll);
  const ry = Math.sin(roll);
  const local = (r: number, u: number): Vec2 => [c[0] + rx * r - ux * u, c[1] + ry * r - uy * u];

  const head = {
    w: 1.38 * fw,
    h: 1.16 * fh,
    r: 0.3 * fw,
    at: local(0, 0),
    gw: 1.14 * fw,
    gh: 0.9 * fh,
    gr: 0.2 * fw,
    gat: local(0, 0.03 * fh),
  };

  items.push({
    key: torsoKey,
    draw() {
      const a = P(sL);
      const b = P(sR);
      const hr = P(hip(hR));
      const hl = P(hip(hL));
      const cx = (a[0] + b[0]) / 2;
      const cy = (a[1] + b[1]) / 2;
      const hw = Math.hypot(a[0] - b[0], a[1] - b[1]) / 2;
      const Lh = Math.max(0.6 * k, (hr[1] + hl[1]) / 2 - cy);
      // Measure shoulder tilt left-to-right in screen space so mirrored or yawed poses stay upright.
      const [lft, rgt] = a[0] < b[0] ? [a, b] : [b, a];
      const rot = Math.atan2(rgt[1] - lft[1], rgt[0] - lft[0]);
      const poly = (pts: Vec2[], r: number) => {
        const n = pts.length;
        const l = pts[n - 1]!;
        const f = pts[0]!;
        ctx.beginPath();
        ctx.moveTo((l[0] + f[0]) / 2, (l[1] + f[1]) / 2);
        for (let i = 0; i < n; i++) {
          const p = pts[i]!;
          const q = pts[(i + 1) % n]!;
          ctx.arcTo(p[0], p[1], q[0], q[1], r);
        }
        ctx.closePath();
      };
      const pass = (dx: number, side: boolean) => {
        const fill = side ? PALETTE.shade : PALETTE.body;
        ctx.save();
        ctx.translate(cx + dx, cy);
        ctx.rotate(rot);
        if (!side) {
          ctx.beginPath();
          ctx.roundRect(-hw * 0.3, Lh * 0.7, hw * 0.6, 0.22 * k, 0.04 * k);
          paint(PALETTE.shade);
        }
        ctx.beginPath();
        ctx.roundRect(-hw * 0.74, Lh * 0.86, hw * 1.48, 0.34 * k, 0.1 * k);
        paint(fill);
        poly(
          [
            [-hw * 1.02, -0.08 * k],
            [hw * 1.02, -0.08 * k],
            [hw * 0.64, Lh * 0.8],
            [-hw * 0.64, Lh * 0.8],
          ],
          0.13 * k,
        );
        paint(fill);
        if (!side) {
          ctx.beginPath();
          polyline(ctx, [
            [-hw * 0.45, 0.2 * k],
            [hw * 0.45, 0.2 * k],
          ]);
          ctx.strokeStyle = PALETTE.ink;
          ctx.lineWidth = lw;
          ctx.lineCap = "round";
          ctx.stroke();
          disc(0, 0.36 * k, 0.042 * k);
          paint(PALETTE.joint);
        }
        ctx.restore();
      };
      if (Math.abs(depth) > 1) pass(depth * 1.6, true);
      pass(0, false);
    },
  });

  items.push({
    key: torsoKey + 0.01,
    draw() {
      const m = P(sMid);
      ctx.beginPath();
      capsule(ctx, m, 0.06 * k, c, 0.06 * k);
      paint(PALETTE.shade);
    },
  });

  items.push({
    key: faceKey,
    draw() {
      const base = local(0, -head.h / 2);
      const tip = local(0, -head.h / 2 - 0.2 * k);
      ctx.beginPath();
      polyline(ctx, [base, tip]);
      ctx.strokeStyle = PALETTE.ink;
      ctx.lineWidth = 0.024 * k;
      ctx.lineCap = "round";
      ctx.stroke();
      disc(tip[0], tip[1], 0.045 * k);
      paint(PALETTE.joint);

      for (const s of [-1, 1]) {
        const e = local(s * head.w * 0.5, 0.02 * fh);
        roundRect(e[0], e[1], 0.14 * fw, 0.34 * fh, 0.05 * fw, roll);
        paint(PALETTE.joint);
      }

      if (Math.abs(depth) > 1) {
        roundRect(head.at[0] + depth, head.at[1], head.w, head.h, head.r, roll);
        paint(PALETTE.shade);
      }
      roundRect(head.at[0], head.at[1], head.w, head.h, head.r, roll);
      paint(PALETTE.body);
      roundRect(head.gat[0], head.gat[1], head.gw, head.gh, head.gr, roll);
      paint(PALETTE.face, PALETTE.ink, lw * 0.7);

      ctx.save();
      roundRect(head.gat[0], head.gat[1], head.gw, head.gh, head.gr, roll);
      ctx.clip();
      ctx.strokeStyle = ctx.fillStyle = PALETTE.ink;
      ctx.lineCap = ctx.lineJoin = "round";
      for (const br of brows) {
        ctx.beginPath();
        polyline(ctx, br);
        ctx.lineWidth = 0.04 * k;
        ctx.stroke();
      }
      for (const ey of eyes) {
        const h = (ey.closed ? 0.04 : clamp((ey.open / ey.wide) * 0.75, 0.07, 0.27)) * fw;
        roundRect(ey.cx, ey.cy, 0.16 * fw, h, 0.08 * fw, roll);
        ctx.fill();
      }
      if (inner.length) {
        ctx.beginPath();
        smoothLoop(ctx, inner);
        ctx.save();
        ctx.globalAlpha = 0.85;
        ctx.fill();
        ctx.restore();
        ctx.lineWidth = 0.032 * k;
        ctx.stroke();
      }
      ctx.restore();
    },
  });

  if (view.trail && prepared.trail.length > 0) {
    const pts = prepared.trail.filter((p): p is Vec3 => p !== null).map((p) => P([p[0] * flip, p[1], p[2]]));
    if (pts.length > 3) {
      items.push({
        key: faceKey - 0.01,
        draw() {
          ctx.lineCap = "round";
          ctx.lineWidth = 0.03 * k;
          for (let i = 1; i < pts.length; i++) {
            ctx.beginPath();
            polyline(ctx, [pts[i - 1]!, pts[i]!]);
            ctx.strokeStyle = `rgba(${PALETTE.trail},${0.15 + (0.7 * i) / pts.length})`;
            ctx.stroke();
          }
          const a = pts[pts.length - 1]!;
          const b = pts[Math.max(0, pts.length - 4)]!;
          const ang = Math.atan2(a[1] - b[1], a[0] - b[0]);
          const s = 0.09 * k;
          ctx.beginPath();
          ctx.moveTo(a[0] + s * Math.cos(ang), a[1] + s * Math.sin(ang));
          ctx.lineTo(a[0] + s * Math.cos(ang + 2.5), a[1] + s * Math.sin(ang + 2.5));
          ctx.lineTo(a[0] + s * Math.cos(ang - 2.5), a[1] + s * Math.sin(ang - 2.5));
          ctx.closePath();
          ctx.fillStyle = `rgba(${PALETTE.trail},.9)`;
          ctx.fill();
        },
      });
    }
  }

  const handDepth = (pts: Float32Array) => {
    let z = 0;
    for (let i = 0; i < 21; i++) z += P(at(pts, i))[2];
    return z / 21;
  };

  const drawHand = (hand: (typeof hands)[number]) => {
    const ptsArr = hand.pts!;
    const H3 = (i: number) => at(ptsArr, i);
    const size = prepared.palm * k;
    const w0 = H3(0);
    const i5 = H3(5);
    const m9 = H3(9);
    const r13 = H3(13);
    const p17 = H3(17);
    const lateral = norm(sub(i5, p17));
    const up = norm(sub(m9, w0));
    const palmar = mul(norm(cross(sub(i5, w0), sub(p17, w0))), hand.sign);
    const palmFacing = -turn(palmar)[2];
    const dorsalSign = dot(cross(lateral, up), mul(palmar, -1)) >= 0 ? 1 : -1;
    const tone = (facing: number) => mix(PALETTE.back, PALETTE.palm, smoothStep(-0.22, 0.22, facing));

    const corner = 0.27 * prepared.palm;
    const palmPts = [sub(w0, mul(lateral, corner)), p17, r13, m9, i5, add(w0, mul(lateral, corner))].map(P);
    const palmR = 0.092 * size;

    type HandPart =
      | { palm: true; key: number }
      | {
          palm: false;
          key: number;
          segs: { a: Vec3; b: Vec3; ra: number; rb: number; facing: number }[];
        };

    const parts: HandPart[] = [{ palm: true, key: palmPts.reduce((sum, p) => sum + p[2], 0) / palmPts.length }];
    for (const finger of FINGERS) {
      const pts3 = finger.joints.map(H3);
      const pts = pts3.map(P);
      const segs = [];
      for (let i = 0; i < 3; i++) {
        const dir = norm(sub(pts3[i + 1]!, pts3[i]!));
        let dorsal: Vec3;
        if (finger.thumb) {
          dorsal = norm(cross(palmar, dir));
          if (dot(dorsal, sub(pts3[1]!, m9)) < 0) dorsal = mul(dorsal, -1);
        } else {
          dorsal = mul(norm(cross(lateral, dir)), dorsalSign);
        }
        const dorsalFacing = -turn(dorsal)[2];
        const facing = finger.thumb ? 0.5 * palmFacing - 0.5 * dorsalFacing : -dorsalFacing;
        segs.push({
          a: pts[i]!,
          b: pts[i + 1]!,
          ra: finger.radius[i]! * size,
          rb: finger.radius[i + 1]! * size,
          facing,
        });
      }
      parts.push({ palm: false, segs, key: (pts[1]![2] + pts[2]![2] + pts[3]![2]) / 3 });
    }
    parts.sort((a, b) => b.key - a.key);

    const grow = 0.026 * size + 0.8;
    ctx.save();
    ctx.shadowColor = PALETTE.shadow;
    ctx.shadowBlur = 0.08 * k * dpr;
    ctx.shadowOffsetY = 0.03 * k * dpr;
    ctx.fillStyle = ctx.strokeStyle = PALETTE.ink;
    ctx.lineJoin = "round";
    ctx.beginPath();
    polyline(ctx, palmPts, true);
    ctx.lineWidth = 2 * (palmR + grow);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    for (const part of parts) {
      if (!part.palm) for (const g of part.segs) capsule(ctx, g.a, g.ra + grow, g.b, g.rb + grow);
    }
    ctx.fill();
    ctx.restore();

    const innerW = 0.9;
    for (const part of parts) {
      if (part.palm) {
        ctx.lineJoin = "round";
        ctx.fillStyle = ctx.strokeStyle = palmFacing < 0 ? PALETTE.sepLight : PALETTE.ink;
        ctx.beginPath();
        polyline(ctx, palmPts, true);
        ctx.lineWidth = 2 * (palmR + innerW);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = ctx.strokeStyle = rgb(tone(palmFacing));
        ctx.beginPath();
        polyline(ctx, palmPts, true);
        ctx.lineWidth = 2 * palmR;
        ctx.fill();
        ctx.stroke();
        continue;
      }
      ctx.fillStyle = part.segs.reduce((t, g) => t + g.facing, 0) < 0 ? PALETTE.sepLight : PALETTE.ink;
      ctx.beginPath();
      for (const g of part.segs) capsule(ctx, g.a, g.ra + innerW, g.b, g.rb + innerW);
      ctx.fill();
      for (const g of part.segs) {
        ctx.fillStyle = rgb(tone(g.facing));
        ctx.beginPath();
        capsule(ctx, g.a, g.ra, g.b, g.rb);
        ctx.fill();
      }
    }
  };

  for (const hand of hands) {
    const wristPt = hand.pts ? at(hand.pts, 0) : hand.wrist;
    const s = P(hand.shoulder);
    const e = P(hand.elbow);
    const w = P(wristPt);
    items.push({
      key: Math.min((s[2] + e[2]) / 2, (e[2] + w[2]) / 2 - 0.2),
      draw() {
        ctx.beginPath();
        capsule(ctx, s, 0.055 * k, e, 0.05 * k);
        paint(PALETTE.body);
        ctx.beginPath();
        capsule(ctx, e, 0.05 * k, w, 0.045 * k);
        paint(PALETTE.body);
        for (const [p, r] of [
          [s, 0.115],
          [e, 0.08],
          [w, 0.062],
        ] as const) {
          disc(p[0], p[1], r * k);
          paint(PALETTE.joint);
        }
      },
    });
    if (hand.pts) {
      items.push({ key: handDepth(hand.pts) - 0.35, draw: () => drawHand(hand) });
    } else {
      items.push({
        key: w[2] - 0.35,
        draw() {
          const ang = Math.atan2(w[1] - e[1], w[0] - e[0]);
          const palm = prepared.palm * k;
          const tip: Vec2 = [w[0] + palm * Math.cos(ang), w[1] + palm * Math.sin(ang)];
          ctx.fillStyle = PALETTE.ink;
          ctx.beginPath();
          capsule(ctx, w, 0.3 * palm + 1.5, tip, 0.36 * palm + 1.5);
          ctx.fill();
          ctx.fillStyle = rgb(PALETTE.back);
          ctx.beginPath();
          capsule(ctx, w, 0.3 * palm, tip, 0.36 * palm);
          ctx.fill();
        },
      });
    }
  }

  items.sort((a, b) => b.key - a.key);
  for (const item of items) item.draw();

  const lens = view.loupe;
  const focus = lens ? hands[prepared.dominant]!.pts : null;
  if (lens && !focus) {
    // No tracked hand this frame: keep the figure visible and mark the close-up as idle
    // instead of painting an opaque disc over the body.
    ctx.save();
    ctx.beginPath();
    ctx.arc(lens.x, lens.y, lens.r, 0, TAU);
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = PALETTE.loupeIdleRing;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = PALETTE.loupeIdleText;
    ctx.font = `600 ${Math.max(9, Math.round(lens.r * 0.2))}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("Hand", lens.x, lens.y - lens.r * 0.13);
    ctx.fillText("not tracked", lens.x, lens.y + lens.r * 0.13);
    ctx.restore();
  }
  if (lens && focus) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(lens.x, lens.y, lens.r, 0, TAU);
    ctx.clip();
    ctx.fillStyle = PALETTE.stage;
    ctx.fill();
    if (focus) {
      const c = P(mix(at(focus, 0), at(focus, 9), 0.75));
      const zoom = lens.r / (LOUPE_REACH * prepared.palm * k);
      ctx.translate(lens.x, lens.y);
      ctx.scale(zoom, zoom);
      ctx.translate(-c[0], -c[1]);
      for (const item of items) item.draw();
    }
    ctx.restore();
    ctx.beginPath();
    ctx.arc(lens.x, lens.y, lens.r, 0, TAU);
    ctx.strokeStyle = PALETTE.loupeRing;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}
