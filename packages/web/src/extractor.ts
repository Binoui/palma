import { FilesetResolver, HolisticLandmarker, type HolisticLandmarkerResult } from "@mediapipe/tasks-vision";
import {
  cleanRawCapture,
  type CleanedPoseResult,
  type RawLandmarkFrame,
} from "@palma/core";

export interface ExtractionTiming {
  delegate: "GPU" | "CPU";
  initMs: number;
  extractMs: number;
  cleanMs: number;
  totalMs: number;
  frameCount: number;
  msPerFrame: number;
  width: number;
  height: number;
  fps: number;
}

export interface BrowserExtractionOutput extends CleanedPoseResult {
  timing: ExtractionTiming;
  extractorVersion: string;
}

let cachedLandmarker: { instance: HolisticLandmarker; delegate: "GPU" | "CPU" } | null = null;
let monotonicTimestampMs = 1;

async function getLandmarker(): Promise<{ instance: HolisticLandmarker; delegate: "GPU" | "CPU"; initMs: number }> {
  if (cachedLandmarker) {
    return { ...cachedLandmarker, initMs: 0 };
  }
  const t0 = performance.now();
  const vision = await FilesetResolver.forVisionTasks("/mediapipe-wasm");
  for (const delegate of ["GPU", "CPU"] as const) {
    try {
      const instance = await HolisticLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: "/models/holistic_landmarker.task",
          delegate,
        },
        runningMode: "VIDEO",
      });
      const initMs = Math.round(performance.now() - t0);
      cachedLandmarker = { instance, delegate };
      return { instance, delegate, initMs };
    } catch {
      if (delegate === "CPU") throw new Error("Failed to initialize MediaPipe HolisticLandmarker in browser.");
    }
  }
  throw new Error("Unreachable.");
}

function packLandmarks(list: { x: number; y: number; z: number }[] | undefined): number[][] | null {
  if (!list || list.length === 0) return null;
  return list.map((p) => [p.x, p.y, p.z]);
}

function resultToFrame(res: HolisticLandmarkerResult): RawLandmarkFrame {
  return {
    body: packLandmarks(res.poseLandmarks?.[0]),
    bodyWorld: packLandmarks(res.poseWorldLandmarks?.[0]),
    left: packLandmarks(res.leftHandLandmarks?.[0]),
    leftWorld: packLandmarks(res.leftHandWorldLandmarks?.[0]),
    right: packLandmarks(res.rightHandLandmarks?.[0]),
    rightWorld: packLandmarks(res.rightHandWorldLandmarks?.[0]),
    face: packLandmarks(res.faceLandmarks?.[0]),
  };
}

function waitForEvent(target: EventTarget, eventName: string, timeoutMs = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for video ${eventName}.`));
    }, timeoutMs);
    const onOk = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new Error(`Video failed during ${eventName}.`));
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      target.removeEventListener(eventName, onOk);
      target.removeEventListener("error", onErr);
    };
    target.addEventListener(eventName, onOk, { once: true });
    target.addEventListener("error", onErr, { once: true });
  });
}

async function resolveDuration(video: HTMLVideoElement): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  // MediaRecorder WebM blobs often report Infinity duration until seeked past the end.
  video.currentTime = 1e6;
  await waitForEvent(video, "seeked", 4000).catch(() => {});
  const d = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 3.0;
  video.currentTime = 0;
  await waitForEvent(video, "seeked", 4000).catch(() => {});
  return d;
}

export async function extractPoseFromVideoBlob(
  blob: Blob,
  opts?: { targetFps?: number; maxDurationSec?: number; onProgress?: (pct: number, label: string) => void },
): Promise<BrowserExtractionOutput> {
  const targetFps = opts?.targetFps ?? 25;
  const maxDurationSec = opts?.maxDurationSec ?? 6;
  const onProgress = opts?.onProgress ?? (() => {});

  const totalStart = performance.now();
  onProgress(5, "Loading MediaPipe Holistic locally...");
  const { instance, delegate, initMs } = await getLandmarker();

  const url = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;

  try {
    await waitForEvent(video, "loadedmetadata");
    const rawDuration = await resolveDuration(video);
    const duration = Math.min(rawDuration, maxDurationSec);
    const width = video.videoWidth || 640;
    const height = video.videoHeight || 480;

    // Downscale wide videos for faster local inference while preserving aspect ratio.
    const maxDim = 640;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const drawW = Math.max(2, Math.round((width * scale) / 2) * 2);
    const drawH = Math.max(2, Math.round((height * scale) / 2) * 2);

    const canvas = document.createElement("canvas");
    canvas.width = drawW;
    canvas.height = drawH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Could not create 2D canvas context.");

    const stepSec = 1 / targetFps;
    const stepMs = Math.round(1000 / targetFps);
    const totalSteps = Math.max(2, Math.min(180, Math.floor(duration * targetFps) + 1));
    const frames: RawLandmarkFrame[] = [];

    const extractStart = performance.now();
    for (let i = 0; i < totalSteps; i++) {
      const targetTime = Math.min(duration - 0.01, i * stepSec);
      video.currentTime = Math.max(0, targetTime);
      await waitForEvent(video, "seeked", 4000);
      ctx.drawImage(video, 0, 0, drawW, drawH);

      monotonicTimestampMs += stepMs;
      const result = instance.detectForVideo(canvas, monotonicTimestampMs);
      frames.push(resultToFrame(result));

      const pct = 10 + Math.round(((i + 1) / totalSteps) * 80);
      onProgress(pct, `Extracting frame ${i + 1} / ${totalSteps} (${delegate})...`);
    }
    const extractMs = Math.round(performance.now() - extractStart);

    onProgress(94, "Cleaning and normalizing pose...");
    const cleanStart = performance.now();
    const cleaned = cleanRawCapture({ width: drawW, height: drawH, fps: targetFps, frames });
    const cleanMs = Math.round(performance.now() - cleanStart);
    const totalMs = Math.round(performance.now() - totalStart);
    onProgress(100, "Done");

    return {
      ...cleaned,
      extractorVersion: `@mediapipe/tasks-vision@1.3.0 (${delegate})`,
      timing: {
        delegate,
        initMs,
        extractMs,
        cleanMs,
        totalMs,
        frameCount: frames.length,
        msPerFrame: Math.round((extractMs / Math.max(1, frames.length)) * 10) / 10,
        width: drawW,
        height: drawH,
        fps: targetFps,
      },
    };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
