import { drawFigure, prepareClip, sampleFrame, type PoseClip } from "@palma/core";

const PLAY_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.3v11.4a.8.8 0 0 0 1.2.7l9-5.7a.8.8 0 0 0 0-1.4l-9-5.7A.8.8 0 0 0 4 2.3z"/></svg>`;
const PAUSE_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="2" width="3.6" height="12" rx="1"/><rect x="9.4" y="2" width="3.6" height="12" rx="1"/></svg>`;
const LOOP_HOLD = 0.55;

export interface AvatarPlayerHandle {
  destroy(): void;
}

export interface AvatarPlayerOptions {
  compact?: boolean;
  clock?: () => number;
  label?: string;
  /** Stable key (e.g. the clip id). Position and play state survive a re-render of the same key. */
  key?: string;
}

/** Viewing preferences a learner sets once and expects to keep across clips and re-renders. */
const prefs = { speed: 1, yaw: 0, loupe: true, trail: false, mirror: false };
const positions = new Map<string, { frame: number; playing: boolean }>();
const HINT_KEY = "palma-rotate-hint-seen";

function hintSeen(): boolean {
  try {
    return sessionStorage.getItem(HINT_KEY) === "1";
  } catch {
    return false;
  }
}

function markHintSeen() {
  try {
    sessionStorage.setItem(HINT_KEY, "1");
  } catch {
    // Storage unavailable: the hint simply shows again next time.
  }
}

function sizeCanvas(canvas: HTMLCanvasElement, cssW: number, cssH: number) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.style.height = `${cssH}px`;
  canvas.width = Math.max(1, Math.round(cssW * dpr));
  canvas.height = Math.max(1, Math.round(cssH * dpr));
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, dpr };
}

let playerSeq = 0;

export function mountAvatarPlayer(
  container: HTMLElement,
  clip: PoseClip,
  opts: AvatarPlayerOptions = {},
): AvatarPlayerHandle {
  const prepared = prepareClip(clip);
  const uid = `ap${++playerSeq}`;
  const compact = Boolean(opts.compact);
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const saved = opts.key ? positions.get(opts.key) : undefined;
  const state = {
    frame: saved?.frame ?? clip.span[0],
    playing: saved?.playing ?? (!reducedMotion && !opts.clock),
    speed: compact ? 1 : prefs.speed,
    yaw: compact ? 0 : prefs.yaw,
    loupe: compact ? false : prefs.loupe,
    trail: compact ? false : prefs.trail,
    mirror: compact ? false : prefs.mirror,
  };

  function remember() {
    if (opts.key) positions.set(opts.key, { frame: state.frame, playing: state.playing });
    if (!compact) {
      prefs.speed = state.speed;
      prefs.yaw = state.yaw;
      prefs.loupe = state.loupe;
      prefs.trail = state.trail;
      prefs.mirror = state.mirror;
    }
  }

  container.innerHTML = `
    <div class="avatar-player">
      <div class="avatar-stage">
        <canvas ${opts.clock ? "" : `tabindex="0"`}></canvas>
        ${hintSeen() ? "" : `<div class="avatar-hint" aria-hidden="true">Drag to turn</div>`}
      </div>
      ${
        opts.clock
          ? ""
          : `<div class="avatar-transport">
              <button type="button" class="play-btn" aria-label="Play"></button>
              <input type="range" min="0" max="1000" value="0" aria-label="Position in sign" />
              <span class="avatar-time"></span>
            </div>
            <div class="avatar-controls">
              <div class="control-group" role="group" aria-labelledby="${uid}-speed">
                <span class="control-label" id="${uid}-speed">Speed</span>
                <div class="chip-group">
                  <button type="button" class="chip" data-speed="1" aria-pressed="true">1×</button>
                  <button type="button" class="chip" data-speed="0.5" aria-pressed="false">½×</button>
                  <button type="button" class="chip" data-speed="0.25" aria-pressed="false">¼×</button>
                </div>
              </div>
              <div class="control-group" role="group" aria-labelledby="${uid}-view">
                <span class="control-label" id="${uid}-view">Angle</span>
                <div class="chip-group">
                  <button type="button" class="chip" data-yaw="0" aria-pressed="true">Front</button>
                  <button type="button" class="chip" data-yaw="35" aria-pressed="false">¾</button>
                  <button type="button" class="chip" data-yaw="60" aria-pressed="false">Side</button>
                </div>
              </div>
              ${
                compact
                  ? ""
                  : `<div class="control-group" role="group" aria-labelledby="${uid}-show">
                      <span class="control-label" id="${uid}-show">Show</span>
                      <div class="chip-group">
                        <button type="button" class="chip" data-toggle="loupe" aria-pressed="true">Hand close-up</button>
                        <button type="button" class="chip" data-toggle="trail" aria-pressed="false">Motion trail</button>
                        <button type="button" class="chip" data-toggle="mirror" aria-pressed="false">Mirror</button>
                      </div>
                    </div>`
              }
            </div>`
      }
    </div>
  `;

  const stage = container.querySelector<HTMLElement>(".avatar-stage")!;
  const canvas = container.querySelector<HTMLCanvasElement>("canvas")!;
  // The interactive stage takes Space and arrow keys itself, so screen readers must pass them through.
  canvas.setAttribute("role", opts.clock ? "img" : "application");
  canvas.setAttribute(
    "aria-label",
    `${opts.label ?? "Sign avatar animation"}. ${opts.clock ? "" : "Space plays or pauses, arrow keys step through frames."}`.trim(),
  );
  const playBtn = container.querySelector<HTMLButtonElement>(".play-btn");
  const range = container.querySelector<HTMLInputElement>('input[type="range"]');
  const timeEl = container.querySelector<HTMLElement>(".avatar-time");

  let surface: { ctx: CanvasRenderingContext2D; dpr: number; w: number; h: number; figure: number; inset: number } | null = null;
  let hold = 0;
  let last = performance.now();
  let raf = 0;
  let visible = true;

  const spanLen = Math.max(1, clip.span[1] - clip.span[0]);

  function syncPlay() {
    if (!playBtn) return;
    playBtn.innerHTML = state.playing ? PAUSE_ICON : PLAY_ICON;
    playBtn.setAttribute("aria-label", state.playing ? "Pause" : "Play");
  }

  function syncButtons() {
    container.querySelectorAll<HTMLButtonElement>("[data-speed]").forEach((b) => {
      b.setAttribute("aria-pressed", String(Number(b.dataset.speed) === state.speed));
    });
    container.querySelectorAll<HTMLButtonElement>("[data-yaw]").forEach((b) => {
      b.setAttribute("aria-pressed", String(Math.abs(Number(b.dataset.yaw) - state.yaw) < 0.5));
    });
    container.querySelectorAll<HTMLButtonElement>("[data-toggle]").forEach((b) => {
      const key = b.dataset.toggle as "loupe" | "trail" | "mirror";
      b.setAttribute("aria-pressed", String(state[key]));
    });
    syncPlay();
  }

  function layout() {
    const w = Math.max(220, stage.clientWidth || 320);
    // Keep the stage and its transport inside one desktop viewport.
    const maxFigure = Math.max(240, Math.round(window.innerHeight * 0.4));
    const figure = compact
      ? Math.round(Math.min(360, Math.max(220, w * 0.92)))
      : Math.round(Math.min(440, maxFigure, Math.max(260, w * 0.88)));
    const inset = state.loupe ? Math.round(Math.min(84, Math.max(50, w * 0.19))) : 0;
    const band = state.loupe ? Math.round(inset * 1.28) : 0;
    const h = figure + band;
    surface = { ...sizeCanvas(canvas, w, h), w, h, figure, inset };
  }

  function paint() {
    if (!surface) layout();
    const { ctx, w, h, figure, inset: r, dpr } = surface!;
    ctx.clearRect(0, 0, w, h);
    const loupeLeft = (prepared.dominant === 1) === state.mirror;
    drawFigure(ctx, w, figure, prepared, sampleFrame(clip, state.frame), {
      yaw: (state.yaw * Math.PI) / 180,
      mirror: state.mirror,
      trail: state.trail,
      dpr,
      loupe: state.loupe && r > 0 ? { x: loupeLeft ? 12 + r : w - 12 - r, y: h - 12 - r, r } : null,
    });
    const cur = Math.max(0, (state.frame - clip.span[0]) / clip.fps);
    const tot = spanLen / clip.fps;
    if (range) {
      range.value = String(Math.round((1000 * (state.frame - clip.span[0])) / spanLen));
      range.setAttribute("aria-valuetext", `${cur.toFixed(1)} of ${tot.toFixed(1)} seconds`);
    }
    if (timeEl) timeEl.textContent = `${cur.toFixed(1)} / ${tot.toFixed(1)}s`;
  }

  function tick(now: number) {
    raf = 0;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (opts.clock) {
      state.frame = Math.max(clip.first, Math.min(clip.first + clip.frames.length - 1, opts.clock()));
      paint();
    } else if (state.playing) {
      if (hold > 0) {
        hold -= dt;
        if (hold <= 0) state.frame = clip.span[0];
      } else {
        state.frame += dt * clip.fps * state.speed;
        if (state.frame >= clip.span[1]) {
          state.frame = clip.span[1];
          hold = LOOP_HOLD;
        }
      }
      paint();
    }
    remember();
    ensureLoop();
  }

  /** Animate only while something moves and the stage is on screen; idle players cost nothing. */
  function ensureLoop() {
    const needed = visible && (state.playing || Boolean(opts.clock));
    if (needed && !raf) {
      last = performance.now();
      raf = requestAnimationFrame(tick);
    } else if (!needed && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  function step(delta: number) {
    state.playing = false;
    hold = 0;
    state.frame = Math.max(clip.span[0], Math.min(clip.span[1], Math.round(state.frame) + delta));
    syncPlay();
    paint();
    remember();
    ensureLoop();
  }

  function togglePlay() {
    state.playing = !state.playing;
    if (state.playing && hold > 0) hold = 0.01;
    if (state.playing && state.frame >= clip.span[1]) state.frame = clip.span[0];
    syncPlay();
    remember();
    ensureLoop();
  }

  playBtn?.addEventListener("click", togglePlay);

  range?.addEventListener("input", () => {
    state.playing = false;
    hold = 0;
    state.frame = clip.span[0] + (spanLen * Number(range.value)) / 1000;
    syncPlay();
    paint();
    remember();
    ensureLoop();
  });

  if (!opts.clock) {
    canvas.addEventListener("keydown", (ev) => {
      if (ev.key === " " || ev.key === "k") {
        ev.preventDefault();
        togglePlay();
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        step(1);
      } else if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        step(-1);
      } else if (ev.key === "Home") {
        ev.preventDefault();
        step(-Infinity);
      }
    });
  }

  container.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest("button");
    if (!btn) return;
    if (btn.dataset.speed) {
      state.speed = Number(btn.dataset.speed);
      syncButtons();
    } else if (btn.dataset.yaw) {
      state.yaw = Number(btn.dataset.yaw);
      syncButtons();
      paint();
    } else if (btn.dataset.toggle) {
      const key = btn.dataset.toggle as "loupe" | "trail" | "mirror";
      state[key] = !state[key];
      if (key === "loupe") layout();
      syncButtons();
      paint();
    }
    remember();
  });

  let drag: { x: number; yaw: number } | null = null;
  canvas.addEventListener("pointerdown", (ev) => {
    drag = { x: ev.clientX, yaw: state.yaw };
    canvas.setPointerCapture(ev.pointerId);
    const hint = container.querySelector(".avatar-hint");
    if (hint) {
      hint.remove();
      markHintSeen();
    }
  });
  canvas.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    state.yaw = Math.max(-65, Math.min(65, drag.yaw + (ev.clientX - drag.x) * 0.45));
    syncButtons();
    paint();
  });
  const release = () => {
    if (drag) remember();
    drag = null;
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("dblclick", () => {
    state.yaw = 0;
    syncButtons();
    paint();
    remember();
  });

  const observer = new ResizeObserver(() => {
    layout();
    paint();
  });
  observer.observe(stage);

  const viewport = new IntersectionObserver(([entry]) => {
    visible = Boolean(entry?.isIntersecting);
    ensureLoop();
  });
  viewport.observe(stage);

  syncButtons();
  layout();
  paint();
  ensureLoop();

  return {
    destroy() {
      remember();
      cancelAnimationFrame(raf);
      raf = 0;
      observer.disconnect();
      viewport.disconnect();
    },
  };
}
