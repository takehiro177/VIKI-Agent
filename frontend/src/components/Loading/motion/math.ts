export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
// A completed transition fully replaces the previous working pose.
export const lerp = (a: number, b: number, t: number) => (t === 1 ? b : a + (b - a) * t);
export const easeOutCubic = (t: number) => 1 - (1 - clamp01(t)) ** 3;
export function easeInOutCubic(t: number) {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}
export const easeOutExpo = (t: number) => (t >= 1 ? 1 : 1 - 2 ** (-10 * clamp01(t)));
export function easeOutBack(t: number, overshoot: number) {
  const x = clamp01(t) - 1;
  return 1 + (overshoot + 1) * x * x * x + overshoot * x * x;
}
export function stepped(t: number) {
  const x = clamp01(t) * 4;
  const tick = Math.floor(x);
  return (tick + easeOutCubic((x - tick - 0.65) / 0.35)) / 4;
}
export function pulse(frame: number, at: number, length: number) {
  const delta = frame - at;
  return delta < 0 || delta > length ? 0 : (1 - delta / length) ** 2;
}

// Mulberry32 and a separate integer hash keep frame seeks independent of playback history.
export function randomSequence(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function hash01(a: number, b: number) {
  let h = Math.imul(a, 0x27d4eb2d) ^ Math.imul(b, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function shuffledIndices(length: number, rand: () => number) {
  const indices = Array.from({ length }, (_, i) => i);
  for (let i = length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const left = indices[i],
      right = indices[j];
    if (left === undefined || right === undefined) throw new RangeError("Missing shuffle index");
    indices[i] = right;
    indices[j] = left;
  }
  return indices;
}

// 3D simplex noise (after Stefan Gustavson). Select one of twelve signed axis pairs
// at each of the four lattice corners, using the showcase's fixed permutation.
const permutation = Uint8Array.from(shuffledIndices(256, randomSequence(0x5eed1)));
const perm = (index: number) => permutation[index & 255] ?? 0;
function corner(i: number, j: number, k: number, x: number, y: number, z: number) {
  const radius = 0.6 - x * x - y * y - z * z;
  if (radius <= 0) return 0;
  const g = perm(i + perm(j + perm(k))) % 12;
  const a = g < 8 ? x : y;
  const b = g < 4 ? y : z;
  return radius ** 4 * ((g & 1 ? -a : a) + (g & 2 ? -b : b));
}

export function noise3(x: number, y: number, z: number) {
  const skew = (x + y + z) / 3;
  const i = Math.floor(x + skew),
    j = Math.floor(y + skew),
    k = Math.floor(z + skew);
  const offset = (i + j + k) / 6;
  const u = x - (i - offset),
    v = y - (j - offset),
    w = z - (k - offset);
  // Largest component enters first, smallest enters last. Resolve ties x, y, z.
  const a = Number(u >= v && u >= w),
    b = Number(v > u && v >= w),
    c = 1 - a - b;
  const d = Number(u >= v || u >= w),
    e = Number(v > u || v >= w),
    f = 2 - d - e;
  return (
    32 *
    (corner(i, j, k, u, v, w) +
      corner(i + a, j + b, k + c, u - a + 1 / 6, v - b + 1 / 6, w - c + 1 / 6) +
      corner(i + d, j + e, k + f, u - d + 1 / 3, v - e + 1 / 3, w - f + 1 / 3) +
      corner(i + 1, j + 1, k + 1, u - 0.5, v - 0.5, w - 0.5))
  );
}
