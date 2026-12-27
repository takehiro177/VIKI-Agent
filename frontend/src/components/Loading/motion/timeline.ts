// The first beat lands 285 ms in, at frame 8.55. Frame numbers stay fractional throughout.
export const FPS = 30;
export const BEAT = (60 / 96) * FPS;
export const SIXTEENTH = BEAT / 4;
const beat = (count: number) => 8.55 + count * BEAT;
export const T = {
  blink: beat(0),
  divide: beat(1),
  drop: beat(4),
  orbit: beat(5.5),
  grid: beat(7.25),
  cloud: beat(8.25),
  assemble: beat(9),
  lock: beat(11),
  word: beat(11.5),
};
export const GENERATIONS = 6;
export const generationAt = (level: number) => T.divide + ((level - 1) * BEAT) / 2;
