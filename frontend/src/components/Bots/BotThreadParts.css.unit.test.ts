import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned.
const css = readCss(import.meta.url, "BotThreadParts.css");

test("a lit strip avatar keeps a solid hue ring with no animation and no blurred shadow", () => {
  const lit = ruleIn(css, '.bot-thread-strip-face[data-lit="true"] .avatar');
  expect(lit).toMatch(/box-shadow:\s*0 0 0 2px var\(--bot-hue\);/);
  expect(lit).not.toMatch(/animation|color-mix|\d+px \d+px|0 0 \d{2,}px/);
  expect(css).not.toMatch(/bot-thread-strip-pulse|@keyframes/);
});

test("an idle strip avatar keeps its grayscale", () => {
  expect(ruleIn(css, '.bot-thread-strip-face[data-lit="false"] .avatar')).toMatch(
    /filter:\s*grayscale\(1\)/,
  );
});
