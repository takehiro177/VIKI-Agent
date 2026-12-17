import { LARGE_TILES } from "../../Brand/TileWordmark";
import { randomSequence, shuffledIndices } from "./math";
import sphere from "./sphere.txt?raw";
import { GENERATIONS } from "./timeline";

// Read the published docs/showcase/assets/showcase.js sphere in its original order.
// sphere.txt stores the first five fields per tile as integers: x,y,w,h in 1/10000
// of the radius and the angle in milliradians. Whitespace separates points.
function sphereTargets() {
  return sphere
    .trim()
    .split(/\s+/)
    .map((point) => {
      const [x, y, w, h, angle] = point.split(",").map(Number);
      if (x === undefined || y === undefined || !w || !h || angle === undefined)
        throw new Error("Incomplete sphere tile");
      return {
        x: Math.fround(x / 10000),
        y: Math.fround(y / 10000),
        w: Math.fround(w / 10000),
        h: Math.fround(h / 10000),
        angle: Math.fround(angle / 1000),
        letter: -1,
      };
    });
}

// Match the showcase's four-place cap units; each solid run of columns is one letter.
function lettering() {
  const positions: [number, number][] = [];
  const letters: number[] = [];
  let letter = -1;
  let gap = true;
  const width = LARGE_TILES[0]?.length ?? 0;
  for (let col = 0; col < width; col++) {
    const ink = LARGE_TILES.some((row) => row[col] === "#");
    if (ink && gap) letter++;
    letters.push(letter);
    gap = !ink;
  }
  const center = (cell: number) => Math.round(((cell + 0.5) / 13) * 10000) / 10000;
  const size = Math.fround(0.0646);
  const targets = LARGE_TILES.flatMap((row, y) =>
    Array.from(row).flatMap((mark, x) => {
      if (mark !== "#") return [];
      const cx = center(x),
        cy = center(y);
      positions.push([cx, cy]);
      return [
        {
          x: Math.fround(cx),
          y: Math.fround(cy),
          w: size,
          h: size,
          angle: 0,
          letter: letters[x] ?? 0,
        },
      ];
    }),
  );
  return { positions, targets, letters: letter + 1 };
}

const text = lettering();
export const wordmark = { tiles: text.positions, letters: text.letters };

// Each parent keeps one child and creates three more. Preserve birth order so the
// seeded shuffle connects the same lattice cells to the cloud and the final artwork.
function divide(rand: () => number) {
  const cells = [{ x: 0, y: 0, generation: 0 }];
  for (let generation = 1; generation <= GENERATIONS; generation++) {
    cells.forEach((cell) => {
      const keep = Math.floor(rand() * 4);
      const left = 2 * cell.x,
        top = 2 * cell.y;
      for (let child = 0; child < 4; child++) {
        const x = left + (child & 1),
          y = top + (child >> 1);
        if (child === keep) {
          cell.x = x;
          cell.y = y;
        } else cells.push({ x, y, generation });
      }
    });
  }
  return cells;
}

function build() {
  const globe = sphereTargets();
  const rand = randomSequence(0x71e5);
  const next = () => Math.fround(rand());
  const points = [...globe, ...text.targets].map((target) => ({
    target,
    random: [next(), next(), next(), next(), next(), next(), next(), next()] as const,
    cell: { x: 0, y: 0, generation: 0 },
    fx: 0,
    fy: 0,
    fz: 0,
  }));
  const cells = divide(rand);
  const n = points.length;
  const side = 2 ** GENERATIONS;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  shuffledIndices(n, rand).forEach((index, slot) => {
    const point = points[index];
    if (!point) throw new RangeError("Missing launch tile");
    // Sparks originate in occupied cells, then join the others on the Fibonacci sphere.
    point.cell = cells[slot] ?? {
      x: Math.floor(rand() * side),
      y: Math.floor(rand() * side),
      generation: GENERATIONS + 1,
    };
    const y = 1 - (2 * (slot + 0.5)) / n;
    const radius = Math.sqrt(1 - y * y);
    point.fx = Math.fround(Math.cos(goldenAngle * slot) * radius);
    point.fy = Math.fround(y);
    point.fz = Math.fround(Math.sin(goldenAngle * slot) * radius);
  });
  return { n, nSphere: globe.length, points };
}
export const tiles = build();
export type TileSet = typeof tiles;
export type Tile = TileSet["points"][number];
