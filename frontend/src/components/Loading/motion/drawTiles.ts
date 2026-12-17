import type { TileFrame } from "./simulate";

type TileContext = Pick<
  CanvasRenderingContext2D,
  "globalAlpha" | "beginPath" | "rect" | "moveTo" | "lineTo" | "fill"
>;
const LEVELS = 12;

// Draw one path per opacity. The sharp and glow passes reuse the same scratch buffer.
export function drawTiles(
  ctx: TileContext,
  frame: TileFrame,
  n: number,
  scale: number,
  weight: (index: number) => number,
  buckets: Uint8Array,
) {
  let levels = 0;
  for (let i = 0; i < n; i++) {
    const alpha = (frame.alpha[i] ?? 0) > 0 ? weight(i) : 0;
    const level = alpha <= 0.01 ? 0 : Math.min(LEVELS, Math.ceil(alpha * LEVELS));
    buckets[i] = level;
    levels |= 1 << level;
  }
  for (let level = 1; level <= LEVELS; level++) {
    if (!(levels & (1 << level))) continue;
    ctx.globalAlpha = level / LEVELS;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      if (buckets[i] !== level) continue;
      const x = (frame.x[i] ?? 0) * scale,
        y = (frame.y[i] ?? 0) * scale;
      const w = ((frame.w[i] ?? 0) * scale) / 2,
        h = ((frame.h[i] ?? 0) * scale) / 2;
      const angle = frame.a[i] ?? 0;
      if (Math.abs(angle) < 0.002) {
        ctx.rect(x - w, y - h, 2 * w, 2 * h);
        continue;
      }
      const c = Math.cos(angle),
        s = Math.sin(angle);
      ctx.moveTo(x - w * c + h * s, y - w * s - h * c);
      ctx.lineTo(x + w * c + h * s, y + w * s - h * c);
      ctx.lineTo(x + w * c - h * s, y + w * s + h * c);
      ctx.lineTo(x - w * c - h * s, y - w * s + h * c);
      // fill() closes each subpath. Explicitly closing thousands of tiles
      // repeatedly walks the growing path in Chromium and stalls the burst.
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}
