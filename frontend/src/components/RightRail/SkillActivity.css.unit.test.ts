import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned.
const css = readCss(import.meta.url, "SkillActivity.css");

test("a skill call in flight marks itself with its border colour alone, no glow", () => {
  const rule = ruleIn(css, ".skill-activity-call--calling");
  expect(rule).toMatch(/border-color:\s*var\(--or\)/);
  expect(rule).not.toMatch(/box-shadow/);
});
