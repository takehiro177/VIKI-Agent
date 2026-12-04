import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned.
const css = readCss(import.meta.url, "BotWrittenFiles.css");

test("Bot-written names, folders and chat titles break anywhere instead of widening the rail", () => {
  // A file name, folder or chat title with a long path and no spaces would otherwise make the
  // Files tab scroll sideways at the rail's narrowest content width (208px).
  expect(ruleIn(css, ".bot-written :is(li, span, button, p)")).toMatch(/overflow-wrap:\s*anywhere/);
});

test("the section draws no colour literal and no chip class", () => {
  expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  expect(css).not.toMatch(/\.chip\b/);
});
