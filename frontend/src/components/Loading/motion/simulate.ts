import { type Tile, type TileSet, wordmark } from "./data";
import {
  clamp01,
  easeInOutCubic,
  easeOutBack,
  easeOutCubic,
  easeOutExpo,
  hash01,
  lerp,
  noise3,
  pulse,
  stepped,
} from "./math";
import { GENERATIONS, generationAt, SIXTEENTH, T } from "./timeline";

export interface Layout {
  sphere: { cx: number; cy: number; r: number };
  word: { x: number; y: number; cap: number };
}

export function createFrame(n: number) {
  return {
    x: new Float32Array(n),
    y: new Float32Array(n),
    w: new Float32Array(n),
    h: new Float32Array(n),
    a: new Float32Array(n),
    alpha: new Float32Array(n),
    glow: new Float32Array(n),
    visible: 0,
  };
}
export type TileFrame = ReturnType<typeof createFrame>;

// One working pose per simulation call. Preserve floating point precision through
// all overlapping transitions, then narrow to the shared canvas buffers once.
interface Pose {
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
  alpha: number;
  glow: number;
}

function blend(
  p: Pose,
  t: number,
  x: number,
  y: number,
  w: number,
  h: number,
  angle: number,
  alpha: number,
  glow: number,
) {
  p.x = lerp(p.x, x, t);
  p.y = lerp(p.y, y, t);
  p.w = lerp(p.w, w, t);
  p.h = lerp(p.h, h, t);
  p.angle = lerp(p.angle, angle, t);
  p.alpha = lerp(p.alpha, alpha, t);
  p.glow = lerp(p.glow, glow, t);
}

const RADII = [0, 0.34, 0.52, 0.67, 0.8, 0.91, 1];
const angleAt = (frame: number) => -0.2 + 0.0032 * (frame - T.divide);
function lattice(frame: number, r: number) {
  let level = 0;
  let breathe = 1;
  for (let k = 1; k <= GENERATIONS; k++) {
    if (frame >= generationAt(k)) level = k;
    breathe += 0.035 * pulse(frame, generationAt(k), 9);
  }
  const angle = angleAt(frame);
  return {
    level,
    angle,
    cos: Math.cos(angle),
    sin: Math.sin(angle),
    sizes: RADII.map((radius, g) => ({
      radius: radius * r * breathe,
      width: g === 0 ? r * 0.24 : ((2 * radius * r) / 2 ** g) * 0.74,
    })),
  };
}
type Lattice = ReturnType<typeof lattice>;

function disk(
  p: Pick<Pose, "x" | "y" | "w">,
  tile: Tile,
  base: Lattice,
  g: number,
  { cx, cy }: Layout["sphere"],
) {
  const shift = GENERATIONS - g;
  const side = 2 ** g;
  const u = (2 * ((tile.cell.x >> shift) + 0.5)) / side - 1;
  const v = (2 * ((tile.cell.y >> shift) + 0.5)) / side - 1;
  const x = u * Math.sqrt(1 - (v * v) / 2),
    y = v * Math.sqrt(1 - (u * u) / 2);
  const size = base.sizes[g];
  if (!size) throw new RangeError("Missing lattice generation");
  p.x = cx + (x * base.cos - y * base.sin) * size.radius;
  p.y = cy + (x * base.sin + y * base.cos) * size.radius;
  p.w = size.width;
}

function divide(
  p: Pose,
  tile: Tile,
  i: number,
  t: number,
  base: Lattice,
  sphere: Layout["sphere"],
) {
  const gen = tile.cell.generation;
  const r0 = tile.random[0];
  const born = generationAt(gen) + (gen === GENERATIONS ? r0 * 3 : 0);
  if (gen > base.level) return false;
  if (base.level === 0) {
    // Start at the CSS angle and ease the time offset to zero so the
    // rotation meets the lattice at its normal speed on the split.
    const progress = t / T.divide;
    disk(p, tile, base, 0, sphere);
    p.w *= 1 + 0.1 * Math.sin(Math.PI * progress) ** 2;
    p.h = p.w;
    p.angle = angleAt(t + T.blink * (1 - progress) ** 2);
    p.alpha = 1;
    p.glow = 0.25;
    return true;
  }
  if (t < born) return false;
  const g = base.level;
  const start = g === gen ? born : generationAt(g);
  disk(p, tile, base, Math.max(0, g - 1), sphere);
  const { x, y, w } = p;
  disk(p, tile, base, g, sphere);
  const progress = (t - start - (g === gen ? 0 : r0 * 2.5)) / 6;
  const q = r0 < 0.12 && g >= 2 ? easeOutBack(progress, 3) : easeOutCubic(progress);
  p.x = lerp(x, p.x, q);
  p.y = lerp(y, p.y, q);
  p.w = lerp(w * (g === gen && g > 0 ? 0.6 : 1), p.w, q);
  p.h = p.w;
  p.angle = base.angle;
  p.alpha = clamp01((t - born) / 2.5);
  if (hash01(i, Math.floor(t / SIXTEENTH)) < 0.06) p.alpha *= 0.3;
  p.glow = 0.25 + 0.75 * pulse(t, start, 7);
  return true;
}

// Five tilted perspective lanes. The same positions at the grid beat define
// the order in which tiles fill columns, preserving their identities on resize.
function orbit(p: Pose, tile: Tile, t: number, { cx, cy, r }: Layout["sphere"], progress: number) {
  const [r0, r1, r2, r3, , r5] = tile.random;
  const lane = Math.floor(r0 * 5);
  const laneRadius = 1.5 + 0.1 * lane + 0.06 * (r1 - 0.5);
  const radius = r * laneRadius;
  const theta = 2 * Math.PI * r2 + 0.045 * (1 - 0.1 * lane) * (t - T.orbit);
  const x = radius * Math.cos(theta);
  const y = radius * Math.sin(theta) * Math.cos(1.2) + (r3 - 0.5) * r * 0.07;
  const depth = Math.sin(theta) * Math.sin(1.2);
  const scale = 5 / (5 - laneRadius * depth);
  const angle = -0.24;
  const size = r * 0.012 * scale * (r5 > 0.93 ? 2 : 1);
  blend(
    p,
    progress,
    cx + (x * Math.cos(angle) - y * Math.sin(angle)) * scale,
    cy + (x * Math.sin(angle) + y * Math.cos(angle)) * scale,
    size * (r5 > 0.96 ? 2.4 : 1),
    size,
    angle,
    0.3 + 0.7 * (depth * 0.5 + 0.5),
    0.15 + 0.35 * clamp01(depth),
  );
}

const blank = (): Pose => ({ x: 0, y: 0, w: 0, h: 0, angle: 0, alpha: 0, glow: 0 });

function prepareGrid(set: TileSet, width: number, height: number, sphere: Layout["sphere"]) {
  const cols = Math.max(1, Math.round(width / Math.sqrt((width * height) / set.n)));
  const rows = Math.ceil(set.n / cols);
  const p = blank();
  const cells = set.points.map((tile) => {
    orbit(p, tile, T.grid, sphere, 1);
    return { x: Math.fround(p.x), y: Math.fround(p.y), col: 0, row: 0 };
  });
  const byX = cells.slice().sort((a, b) => a.x - b.x);
  for (let start = 0; start < set.n; start += rows) {
    const column = byX.slice(start, start + rows).sort((a, b) => a.y - b.y);
    column.forEach((cell, row) => {
      cell.col = start / rows;
      cell.row = row;
    });
  }
  return { cols, cells, gx: width / cols, gy: height / rows };
}

export function prepare(
  set: TileSet,
  width: number,
  height: number,
  layout: Layout,
  early?: { grid: ReturnType<typeof prepareGrid> },
) {
  const grid = early?.grid ?? prepareGrid(set, width, height, layout.sphere);
  const base = lattice(T.drop, layout.sphere.r);
  const origins = set.points.map((tile) => {
    const origin = { x: 0, y: 0, w: 0 };
    disk(origin, tile, base, GENERATIONS, layout.sphere);
    origin.x = Math.fround(origin.x);
    origin.y = Math.fround(origin.y);
    return origin;
  });
  return { layout, grid, origins, half: Math.hypot(width, height) / 2 };
}
export type Prepared = ReturnType<typeof prepare>;

function burst(p: Pose, tile: Tile, prep: Prepared, i: number, t: number) {
  const { cx, cy, r } = prep.layout.sphere;
  const [, r1, r2, r3, r4, r5, r6, r7] = tile.random;
  const base = prep.origins[i];
  if (!base) throw new RangeError("Missing launch origin");
  const dx = base.x - cx,
    dy = base.y - cy;
  const spark = tile.cell.generation > GENERATIONS;
  const distance = Math.hypot(dx, dy) * (spark ? 0.3 : 1);
  let angle = spark ? (Math.round(r1 * 16) * Math.PI) / 8 + (r2 - 0.5) * 0.08 : Math.atan2(dy, dx);
  if (r2 < 0.26) angle = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
  const reach = distance * 1.05 + (0.03 + 1.2 * r1 ** 1.45) * prep.half;
  const time = t - T.drop;
  const progress = time / (16 + 26 * r2);
  const radius = lerp(distance, reach, r4 < 0.38 ? stepped(progress) : easeOutExpo(progress));
  const swirl = (0.35 + 1.25 * r3) * (r3 < 0.14 ? -1 : 1);
  angle += swirl * easeOutCubic(time / 70) + 0.004 * time;
  p.x = cx + Math.cos(angle) * radius;
  p.y = cy + Math.sin(angle) * radius;
  const drift = 0.07 * prep.half * clamp01(time / 40) ** 3;
  p.x += noise3(p.x * 0.0035, p.y * 0.0035, time * 0.014) * drift;
  p.y += noise3(p.x * 0.0035 + 31.7, p.y * 0.0035, time * 0.014) * drift;
  const size = r * (0.011 + 0.013 * r7) * (r5 > 0.93 ? 2.4 : 1);
  p.w = lerp(base.w, size, clamp01(time / 10));
  p.h = r5 > 0.96 ? p.w * 2.6 : p.w;
  p.angle = r7 < 0.35 ? (r6 - 0.5) * 0.16 * time : angleAt(T.drop) * (1 - clamp01(time / 12));
  p.alpha = spark ? clamp01(time / 3) : 1;
  p.glow = 1 - clamp01(time / 18);
}

function wave(p: Pose, tile: Tile, grid: Prepared["grid"], i: number, t: number, progress: number) {
  const cell = grid.cells[i];
  if (!cell) throw new RangeError("Missing grid cell");
  const { gx, gy } = grid;
  const { col, row } = cell;
  let x = (col + 0.5) * gx,
    y = (row + 0.5) * gy;
  const time = t - T.grid;
  const tick = Math.floor(time / SIXTEENTH);
  if (tile.random[5] < 0.07 && hash01(i, tick) < 0.5) {
    x += (hash01(i, tick + 7) < 0.5 ? -1 : 1) * gx;
    y += Math.round((hash01(i, tick + 3) - 0.5) * 2) * gy;
  }
  const wobble = 1.6 * noise3(col * 0.08, row * 0.08, time * 0.03);
  const intensity = 0.5 + 0.5 * Math.sin(col * 0.33 + row * 0.19 - time * 0.6 + wobble);
  const size = Math.min(gx, gy) * (0.22 + 0.4 * intensity);
  blend(
    p,
    progress,
    x,
    y,
    size,
    size,
    0,
    0.3 + 0.7 * intensity,
    0.5 * pulse(t, T.grid + 1, 10) + 0.25 * intensity,
  );
}

function cloud(p: Pose, tile: Tile, t: number, { cx, cy, r }: Layout["sphere"], progress: number) {
  const spin = 2.28 * (1 - Math.exp(-Math.max(0, t - T.cloud) / 24));
  const c = Math.cos(spin),
    s = Math.sin(spin);
  const x = tile.fx * c + tile.fz * s;
  const z = -tile.fx * s + tile.fz * c;
  const y = tile.fy * Math.cos(0.42) - z * Math.sin(0.42);
  const depth = tile.fy * Math.sin(0.42) + z * Math.cos(0.42);
  const scale = 4 / (4 - depth * 1.06);
  const size = r * 0.013 * scale;
  blend(
    p,
    progress,
    cx + x * r * 1.06 * scale,
    cy + y * r * 1.06 * scale,
    size,
    size,
    (tile.random[6] - 0.5) * 3,
    0.35 + 0.65 * (depth * 0.5 + 0.5),
    0.2,
  );
}

// Skip each expensive formation once its successor covers it completely. The
// cloud delay is at most 5 + 3 frames, followed by its 12-frame transition.
function scatter(p: Pose, tile: Tile, prep: Prepared, i: number, t: number) {
  const {
    grid,
    layout: { sphere },
  } = prep;
  if (t >= T.cloud + 20) {
    cloud(p, tile, t, sphere, 1);
    return;
  }
  const [r0, r1, , , , , r6] = tile.random;
  const col = grid.cells[i]?.col ?? 0;
  const gridStart = T.grid + (col / grid.cols) * 7 + r0 * 1.5;
  if (t < gridStart + 7) {
    const orbitStart = T.orbit + r6 * 14;
    if (t < orbitStart + 20) burst(p, tile, prep, i, t);
    if (t > orbitStart) orbit(p, tile, t, sphere, easeInOutCubic((t - orbitStart) / 20));
  }
  if (t > gridStart) wave(p, tile, grid, i, t, easeOutExpo((t - gridStart) / 7));
  if (t < T.cloud - 1) return;
  const distance = Math.hypot(p.x - sphere.cx, p.y - sphere.cy);
  const start = T.cloud + (1 - distance / prep.half) * 5 + r1 * 3;
  if (t > start) cloud(p, tile, t, sphere, easeInOutCubic((t - start) / 12));
}

const snap = (value: number, goal: number, step: number) =>
  goal - Math.round((goal - value) / step) * step;

function assemble(p: Pose, tile: Tile, t: number, { cx, cy, r }: Layout["sphere"], scanY: number) {
  const { target, random } = tile;
  const order = clamp01((target.x + 1) * 0.4 + random[6] * 0.2);
  const start = T.assemble + order * 27;
  if (t <= start) return;
  const span = 10 + 9 * random[7];
  const progress = clamp01((t - start) / span);
  const q = random[4] < 0.3 ? easeOutBack(progress, 1.3) : easeOutExpo(progress);
  const x = Math.fround(cx + target.x * r),
    y = Math.fround(cy + target.y * r);
  blend(p, q, x, y, Math.max(1, target.w * r), Math.max(1, target.h * r), target.angle, 1, 0.2);
  if (progress > 0.6) {
    const step = Math.max(1, r * 0.008);
    p.x = snap(p.x, x, step);
    p.y = snap(p.y, y, step);
  }
  p.glow = 0.2 + 0.8 * pulse(t, start + span, 8) + 0.6 * pulse(t, T.lock, 10);
  if (t > T.lock + 2) {
    p.alpha *= clamp01((p.y - scanY) / (0.06 * r) + 1);
    p.glow += 0.8 * pulse(t, T.lock + 2 + ((p.y - cy + 1.18 * r) / (2.36 * r)) * 18, 6);
  }
}

function letter(p: Pose, tile: Tile, t: number, word: Layout["word"]) {
  const { target, random } = tile;
  const lineStart = T.assemble + 4 + random[6] * 18;
  if (t <= lineStart) return;
  const x = word.x + target.x * word.cap;
  const lineY = word.y + word.cap * 1.3 + (random[1] - 0.5) * word.cap * 0.08;
  const size = word.cap * 0.06;
  const shimmer = 0.25 + 0.6 * (0.5 + 0.5 * Math.sin(target.x * 2.2 - t * 0.45));
  blend(p, easeOutCubic((t - lineStart) / 14), x, lineY, size, size, 0, shimmer, p.glow);
  const jump = T.word + target.letter * SIXTEENTH + random[0] * 3;
  if (t <= jump) return;
  const progress = clamp01((t - jump) / 8);
  const y = Math.fround(word.y + target.y * word.cap);
  const width = Math.max(1, target.w * word.cap);
  blend(p, easeOutExpo(progress), Math.fround(x), y, width, width, 0, 1, p.glow);
  if (progress > 0.55) p.y = snap(p.y, y, Math.max(1, size));
  p.glow = 0.2 + 0.8 * pulse(t, jump + 8, 8);
  const crisp = T.word + wordmark.letters * SIXTEENTH + 10;
  p.alpha *= 1 - clamp01((t - crisp) / 10);
}

export const portraitScan = (t: number) => easeInOutCubic((t - T.lock - 2) / 18);

export function simulate(
  set: TileSet,
  prep: Prepared,
  t: number,
  out: TileFrame,
  scan = portraitScan(t),
) {
  const { sphere, word } = prep.layout;
  const scanY = sphere.cy - 1.18 * sphere.r + 2.36 * sphere.r * scan;
  out.alpha.fill(0);
  out.visible = 0;
  // A minimized window can temporarily round the destination radius to zero.
  if (sphere.r <= 0 || t < 0 || (scan === 1 && t >= T.word + wordmark.letters * SIXTEENTH + 20))
    return out;
  const base = t < T.drop ? lattice(t, sphere.r) : null;
  const p = blank();
  set.points.forEach((tile, i) => {
    if (base) {
      if (!divide(p, tile, i, t, base, sphere)) return;
    } else {
      if (scan === 1 && i < set.nSphere) return;
      scatter(p, tile, prep, i, t);
      if (i < set.nSphere) assemble(p, tile, t, sphere, scanY);
      else letter(p, tile, t, word);
    }
    if (p.alpha <= 0.004 || p.w <= 0) return;
    out.x[i] = p.x;
    out.y[i] = p.y;
    out.w[i] = Math.max(0.8, p.w);
    out.h[i] = Math.max(0.8, p.h);
    out.a[i] = p.angle;
    out.alpha[i] = Math.min(1, p.alpha);
    out.glow[i] = clamp01(p.glow);
    out.visible++;
  });
  return out;
}

export function camera(frame: number) {
  const push = 1.08 - 0.08 * easeOutCubic((frame - T.divide) / (T.drop - T.divide));
  const shake = 10 * pulse(frame, T.drop, 8);
  return {
    scale: push + 0.012 * pulse(frame, T.lock, 14),
    x: (hash01(Math.floor(frame), 1) - 0.5) * shake,
    y: (hash01(Math.floor(frame), 2) - 0.5) * shake,
  };
}
