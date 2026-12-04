import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned.
const css = readCss(import.meta.url, "RoutinesRail.css");

test("a routine's when label grows past its 76px column instead of running under the name", () => {
  // RightRail.css gives `.rt .h` a fixed 76px with no overflow rule, so "Tomorrow 07:00" drew
  // over the routine's name in Up next and in a Bot's Automations.
  const label = ruleIn(css, ".rt.routines-rail-row .h");
  expect(label).toMatch(/width:\s*auto/);
  expect(label).toMatch(/min-width:\s*76px/);
});
