/**
 * A deterministic page: seeded `Math.random` and counter-based UUIDs. `fakes.tsx` imports this
 * first, so it runs before any app module is evaluated (ES imports run in order, and their
 * bodies before the importer's own).
 */
export {};

let seed = 123456789;
Math.random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};
let counter = 0;
crypto.randomUUID = () => {
  counter += 1;
  const tail = counter.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${tail}` as `${string}-${string}-${string}-${string}-${string}`;
};
