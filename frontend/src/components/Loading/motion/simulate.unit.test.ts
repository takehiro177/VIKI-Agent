import { expect, it, vi } from "vitest";
import { tiles, wordmark } from "./data";
import { drawTiles } from "./drawTiles";
import { camera, createFrame, prepare, simulate } from "./simulate";
import { BEAT, FPS, T } from "./timeline";

// Reference positions sampled from the 1280 x 720 launch study at fractional frames.
const word = { x: 481, y: 428, cap: 26 };
const early = prepare(tiles, 1280, 720, { sphere: { cx: 640, cy: 336.96, r: 172.8 }, word });
const late = prepare(tiles, 1280, 720, { sphere: { cx: 640, cy: 309, r: 92 }, word }, early);
const sample = (frame: number, out = createFrame(tiles.n)) =>
  simulate(tiles, frame < T.grid + 16 ? early : late, frame, out);

it("divides on the 96 BPM clock and adds sparks on the drop", () => {
  expect((FPS * 60) / BEAT).toBe(96);
  expect([T.drop, T.grid, T.cloud, T.lock, T.word]).toEqual([
    83.55, 144.4875, 163.2375, 214.8, 224.175,
  ]);
  expect([0, 10, 44.4, 73.8, 83, 97.2].map((frame) => sample(frame).visible)).toEqual([
    1, 1, 16, 1024, 4096, 4628,
  ]);
});

it("moves the opaque CSS square continuously into the first split", () => {
  const seed = tiles.points.findIndex((tile) => tile.cell.generation === 0);
  const state = sample(0);
  const width = 172.8 * 0.24;
  expect(state.a[seed]).toBeCloseTo(-0.26, 5);
  expect(state.w[seed]).toBeCloseTo(width, 4);
  let angle = state.a[seed] ?? 0;
  for (let t = 0.25; t < T.divide; t += 0.25) {
    sample(t, state);
    expect(state.visible).toBe(1);
    expect(state.alpha[seed]).toBe(1);
    expect(state.a[seed]).toBeGreaterThan(angle);
    angle = state.a[seed] ?? 0;
  }
  expect(sample(T.divide / 2, state).w[seed]).toBeGreaterThan(width + 2);
  sample(T.divide, state);
  expect(state.alpha[seed]).toBe(1);
  expect(state.a[seed]).toBeCloseTo(-0.2, 5);
  expect(state.w[seed]).toBeCloseTo(width, 4);
});

it.each([
  [83, 520.05371, 246.47295, 3.996, 1],
  [97.2, 316.78262, -291.27295, 3.30777, 1],
  [143.1, 404.58615, 454.72748, 2.46532, 0.83386],
  [156.3, 218.02197, 444.70587, 5.65251, 0.61825],
  [162.3, 218.02197, 444.70587, 6.19713, 0.68601],
  [172.5, 370.27243, 428.2384, 5.69192, 0.84152],
  [185.4, 676.80804, 398.89441, 1.19144, 0.67031],
  [222, 647.9856, 222.3084, 6.4032, 1],
])("keeps a tile on its reference path at frame %f", (frame, x, y, width, alpha) => {
  const out = sample(frame);
  expect(out.x[0]).toBeCloseTo(x, 3);
  expect(out.y[0]).toBeCloseTo(y, 3);
  expect(out.w[0]).toBeCloseTo(width, 3);
  expect(out.alpha[0]).toBeCloseTo(alpha, 4);
});

it("fills the viewport and retains the moving wave across the change of radius", () => {
  const state = sample(162.3);
  expect(Math.min(...state.x)).toBeLessThan(10);
  expect(Math.max(...state.x)).toBeGreaterThan(1270);
  expect(Math.min(...state.y)).toBeLessThan(10);
  expect(Math.max(...state.y)).toBeGreaterThan(710);
  const before = state.w.slice();
  sample(222, state);
  sample(162.3, state);
  expect(state.w).toEqual(before);
});

it("keeps each sphere target inside the scan and resolves from top to bottom", () => {
  expect(
    tiles.points
      .slice(0, tiles.nSphere)
      .every(
        ({ target }) =>
          Math.abs(target.x) < 1 &&
          Math.abs(target.y) < 1 &&
          target.w > 0 &&
          target.w < 1 &&
          target.h > 0 &&
          target.h < 1 &&
          Math.abs(target.angle) < Math.PI,
      ),
  ).toBe(true);
  const state = sample(T.lock + 11);
  expect(state.alpha[0]).toBe(0);
  expect(state.alpha[tiles.nSphere - 1]).toBe(1);
});

it("keeps scan values finite when resizing collapses the portrait to zero pixels", () => {
  const tiny = prepare(tiles, 1, 1, {
    sphere: { cx: 0.5, cy: 0, r: 0 },
    word: { x: 0, y: 0, cap: 0.05 },
  });
  const state = simulate(tiles, tiny, T.lock + 11, createFrame(tiles.n));
  expect(state.alpha.every(Number.isFinite)).toBe(true);
  expect(state.glow.every(Number.isFinite)).toBe(true);
});

it("retains the assembled sphere until the portrait can replace it", () => {
  const state = simulate(tiles, late, 290, createFrame(tiles.n), 0);
  expect(state.visible).toBe(tiles.nSphere);
  expect(state.alpha[0]).toBe(1);
  expect(sample(290, state).visible).toBe(0);
});

it("hands off the sphere, then all nine letters, to stationary artwork", () => {
  expect(tiles.nSphere).toBe(3742);
  expect(wordmark.letters).toBe(9);
  expect(wordmark.tiles).toHaveLength(886);
  const out = sample(249);
  expect(out.visible).toBe(886);
  expect(out.alpha.subarray(0, tiles.nSphere).some(Boolean)).toBe(false);
  expect(out.y[tiles.nSphere]).toBeCloseTo(429.001);
  expect(out.y.at(-1)).toBeCloseTo(460.85593);
  for (const frame of [290, 10000]) {
    expect(sample(frame, out).visible).toBe(0);
    expect(out.alpha.some(Boolean)).toBe(false);
    expect(camera(frame)).toMatchObject({ scale: 1 });
  }
});

it("batches like opacities, skips hidden tiles and draws rotated corners at device scale", () => {
  const state = createFrame(4);
  state.alpha.set([1, 0.98, 0.5, 0]);
  state.w.fill(4);
  state.h.fill(2);
  state.a[2] = Math.PI / 2;
  const ctx = {
    fillStyle: "",
    globalAlpha: 1,
    beginPath: vi.fn(),
    fill: vi.fn(),
    rect: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
  };
  drawTiles(ctx, state, 4, 2, (i) => state.alpha[i] ?? 0, new Uint8Array(4));
  expect(ctx.fill).toHaveBeenCalledTimes(2);
  expect(ctx.rect).toHaveBeenCalledTimes(2);
  expect(ctx.rect).toHaveBeenCalledWith(-4, -2, 8, 4);
  expect(ctx.moveTo).toHaveBeenCalledTimes(1);
  expect(ctx.lineTo).toHaveBeenCalledTimes(3);
  expect(ctx.globalAlpha).toBe(1);
});
