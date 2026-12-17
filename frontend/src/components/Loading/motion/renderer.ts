import portraitUrl from "../../../../../docs/showcase/assets/sphere.webp?url";
import { tiles, wordmark } from "./data";
import { drawTiles } from "./drawTiles";
import { clamp01, easeOutCubic, lerp, pulse } from "./math";
import { camera, createFrame, portraitScan, prepare, simulate } from "./simulate";
import { FPS, SIXTEENTH, T } from "./timeline";

// Stop painting once the last letter has landed. The three CSS dots remain live.
// This clock only controls the artwork. It cannot hold the window open.
const END = T.word + wordmark.letters * SIXTEENTH + 21;

function layer(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable");
  return ctx;
}

function backdrop(
  width: number,
  height: number,
  cx: number,
  cy: number,
  unit: number,
  style: CSSStyleDeclaration,
) {
  const ctx = layer(width, height);
  const fade = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(width, height) * 0.55);
  fade.addColorStop(0, style.getPropertyValue("--launch-center"));
  fade.addColorStop(0.43, style.getPropertyValue("--launch-mid"));
  fade.addColorStop(1, style.getPropertyValue("--launch-edge"));
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, width, height);
  const pitch = Math.max(10, Math.round(unit / 54));
  const dot = Math.max(1, Math.round(pitch * 0.073));
  ctx.fillStyle = style.getPropertyValue("--or");
  for (let y = cy % pitch; y < height; y += pitch) {
    for (let x = cx % pitch; x < width; x += pitch) {
      const radius = Math.hypot((x - cx) / width, (y - cy) / height);
      const t = clamp01((radius - 0.09) / 0.56);
      ctx.globalAlpha = 0.106 - 0.095 * t * t * (3 - 2 * t);
      ctx.fillRect(Math.floor(x), Math.floor(y), dot, dot);
    }
  }
  return ctx.canvas;
}

// Cache the scan as a one-pixel strip. A four-stop canvas gradient can stall
// the first reveal on a cold GPU, so draw its two short fades just once.
function scanLine(ink: string) {
  const ctx = layer(256, 1);
  const width = ctx.canvas.width;
  ctx.fillStyle = ink;
  for (let x = 0; x < width; x++) {
    ctx.globalAlpha = clamp01((Math.min(x, width - 1 - x) + 0.5) / (0.32 * width));
    ctx.fillRect(x, 0, 1, 1);
  }
  return ctx.canvas;
}

function reveal(
  ctx: CanvasRenderingContext2D,
  portrait: HTMLImageElement,
  progress: number,
  cx: number,
  cy: number,
  r: number,
  line: HTMLCanvasElement,
) {
  if (progress <= 0) return;
  const size = 2.36 * r;
  const top = cy - size / 2;
  const y = top + size * progress;
  ctx.drawImage(
    portrait,
    0,
    0,
    portrait.naturalWidth,
    portrait.naturalHeight * progress,
    cx - size / 2,
    top,
    size,
    size * progress,
  );
  if (progress >= 1) return;
  const chord = Math.sqrt(1 - (2 * progress - 1) ** 2) * 1.035 * r;
  ctx.save();
  ctx.globalAlpha = 0.78 * Math.sin(progress * Math.PI);
  ctx.drawImage(line, cx - chord, y - 1, 2 * chord, Math.max(1, r * 0.016));
  ctx.restore();
}

/** Keep the original grid spacing and camera in CSS pixels. The offscreen
 * buffers are reused between frames, with the glow drawn at quarter resolution. */
function scene(ctx: CanvasRenderingContext2D) {
  const { canvas } = ctx;
  const w = Math.max(1, canvas.clientWidth),
    h = Math.max(1, canvas.clientHeight);
  const dpr = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(4_000_000 / (w * h)));
  const width = Math.max(1, Math.round(w * dpr));
  const height = Math.max(1, Math.round(h * dpr));
  canvas.width = width;
  canvas.height = height;
  const unit = Math.min(height, width / 1.37);
  const cx = width / 2,
    cy = height / 2 - Math.min(height * 0.032, 26 * dpr);
  const radius = Math.max(1, Math.round(unit * 0.128));
  const gap = Math.round(0.037 * unit);
  // One letter tile uses one cell. Keep the final word on whole pixels where it fits.
  const cell =
    unit < 490
      ? Math.min((unit * 0.56) / 159, (width * 0.76) / 159)
      : Math.max(0.75, Math.min(Math.round(unit / 294), (width * 0.75) / 159));
  const centerY = Math.round(cy - (gap + 14 * cell) / 2);
  const wordX = Math.round(cx - (159 * cell) / 2),
    wordY = Math.round(centerY + radius + gap);
  const word = { x: wordX / dpr, y: wordY / dpr, cap: (13 * cell) / dpr };
  const intro = { sphere: { cx: cx / dpr, cy: cy / dpr, r: (0.24 * unit) / dpr }, word };
  const target = { sphere: { cx: cx / dpr, cy: centerY / dpr, r: radius / dpr }, word };
  const early = prepare(tiles, w, h, intro);
  const late = prepare(tiles, w, h, target, early);
  const style = getComputedStyle(canvas);
  const ink = style.getPropertyValue("--or");
  const background = backdrop(width, height, cx, cy, unit, style);
  const line = scanLine(ink);
  const glow = layer(Math.ceil(w / 4), Math.ceil(h / 4));
  ctx.fillStyle = ink;
  glow.fillStyle = ink;
  const state = createFrame(tiles.n);
  const buckets = new Uint8Array(tiles.n);
  const sharp = (i: number) => state.alpha[i] ?? 0;
  const bloom = (i: number) => sharp(i) * (0.25 + 0.75 * (state.glow[i] ?? 0));
  const below = wordY + 14 * cell + Math.max(31 * dpr, Math.min(unit * 0.048, 45 * dpr));
  const anchor = cy + Math.max(unit * 0.342, 70 * dpr);
  let lastY = -1;

  return (frame: number, portrait: HTMLImageElement | null) => {
    // Both layouts coincide on the screen-wide grid. Contract to the launch
    // portrait from there, without moving cells between the two layouts.
    const prep = frame < T.grid + 16 ? early : late;
    const cam = camera(frame);
    const scan = portrait ? portraitScan(frame) : 0;
    simulate(tiles, prep, frame, state, scan);
    ctx.drawImage(background, 0, 0);
    if (portrait) reveal(ctx, portrait, scan, cx, centerY, radius, line);
    glow.clearRect(0, 0, glow.canvas.width, glow.canvas.height);
    drawTiles(glow, state, tiles.n, 0.25, bloom, buckets);

    ctx.save();
    const pivot = prep.layout.sphere;
    ctx.translate((pivot.cx + cam.x) * dpr, (pivot.cy + cam.y) * dpr);
    ctx.scale(cam.scale, cam.scale);
    ctx.translate(-pivot.cx * dpr, -pivot.cy * dpr);
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = clamp01(
      0.55 +
        0.35 * clamp01((frame - T.drop) / 6) * (1 - clamp01((frame - T.lock) / 40)) +
        0.4 * pulse(frame, T.lock, 18),
    );
    ctx.filter = `blur(${7 * dpr}px) brightness(1.6)`;
    ctx.drawImage(glow.canvas, 0, 0, width, height);
    ctx.filter = "none";
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    drawTiles(ctx, state, tiles.n, dpr, sharp, buckets);
    ctx.restore();

    const crisp = clamp01((frame - (T.word + wordmark.letters * SIXTEENTH + 2)) / 12);
    if (crisp > 0) {
      ctx.save();
      ctx.globalAlpha = crisp;
      for (const [x, y] of wordmark.tiles)
        ctx.fillRect(
          wordX + Math.round(13 * x - 0.5) * cell,
          wordY + Math.round(13 * y - 0.5) * cell,
          0.84 * cell,
          0.84 * cell,
        );
      ctx.restore();
    }
    const drop = (frame - T.drop) / 22;
    if (drop >= 0 && drop < 1) {
      const q = easeOutCubic(drop);
      ctx.save();
      ctx.lineWidth = Math.max(0.6 * dpr, (1 - q) * 0.24 * unit * 0.02);
      ctx.strokeStyle = ink;
      ctx.globalAlpha = 0.9 * (1 - drop) ** 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, lerp(0.24 * unit * 0.4, Math.hypot(width, height) * 0.6, q), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    const flash = 0.07 * pulse(frame, T.grid + 1, 6);
    if (flash > 0.002) {
      ctx.save();
      ctx.globalAlpha = flash;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
    const dock = clamp01((frame / FPS - 6.33) / 1.32);
    const progress = dock ** 3 * (dock * (dock * 6 - 15) + 10);
    const y = Math.round(lerp(anchor, below, progress) / dpr);
    if (y !== lastY) {
      canvas.parentElement?.style.setProperty("--launch-y", `${(y / h) * 100}cqh`);
      lastY = y;
    }
  };
}

// Visibility, motion preferences and the slow-start action restart the effect
// on the same canvas. Keep both the clock and the decoded artwork for its life.
export interface LaunchPlayback {
  frame: number;
  portrait: HTMLImageElement | null;
  decoding?: Promise<void>;
}

async function loadPortrait(playback: LaunchPlayback) {
  const image = new Image();
  image.src = portraitUrl;
  try {
    await image.decode();
    playback.portrait = image;
  } catch {
    // Keep the sphere assembled from tiles if the image is unavailable.
  }
}

export async function startLaunchMotion(
  canvas: HTMLCanvasElement,
  playback: LaunchPlayback,
  still: boolean,
  signal: AbortSignal,
) {
  if (signal.aborted || !canvas.isConnected) return;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return;
  playback.decoding ??= loadPortrait(playback);
  // Reduced motion gets a single still. Playing tiles can start immediately.
  if (still && !canvas.dataset.motion) await playback.decoding;
  if (signal.aborted || !canvas.isConnected) return;

  let paint = scene(ctx);
  let request = 0;
  let resized = false;
  const start = performance.now() - (playback.frame * 1000) / FPS;
  const tick = (now: number) => {
    if (signal.aborted || !canvas.isConnected) return;
    request = 0;
    if (resized) {
      paint = scene(ctx);
      resized = false;
    }
    playback.frame = still
      ? END
      : Math.min(END, Math.max(playback.frame, ((now - start) * FPS) / 1000));
    paint(playback.frame, playback.portrait);
    const mode = still ? "still" : playback.frame >= END ? "settled" : "playing";
    if (canvas.dataset.motion !== mode) canvas.dataset.motion = mode;
    if (playback.frame < END) schedule();
  };
  function schedule() {
    if (!request && !signal.aborted && canvas.isConnected) request = requestAnimationFrame(tick);
  }
  signal.addEventListener("abort", () => cancelAnimationFrame(request), { once: true });
  window.addEventListener(
    "resize",
    () => {
      resized = true;
      schedule();
    },
    { signal },
  );
  tick(performance.now());
  if (!playback.portrait) {
    await playback.decoding;
    if (playback.portrait && playback.frame >= END) schedule();
  }
}
