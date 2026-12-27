import { expect, test } from "vitest";
import { narrowBlock, readCss, ruleIn } from "../../testing/css";

test("in forced colours only the selected Agents tab shows its line", () => {
  const forced = narrowBlock(
    readCss(import.meta.url, "./AgentsView.css"),
    "@media (forced-colors: active) {",
  );
  const tab = '.agents-view-tabs > [role="tab"]';
  const selected = '.agents-view-tabs > [aria-selected="true"]';
  expect(ruleIn(forced, tab)).toMatch(/border-bottom-color:\s*Canvas/);
  expect(ruleIn(forced, selected)).toMatch(/border-bottom-color:\s*Highlight/);
  // Equal in weight, so the later one wins.
  expect(forced.indexOf(selected)).toBeGreaterThan(forced.indexOf(tab));
});
