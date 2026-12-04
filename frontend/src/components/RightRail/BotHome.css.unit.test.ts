import { expect, test } from "vitest";
import { readCss, ruleIn } from "../../testing/css";

// jsdom applies no stylesheet, so the source is pinned.
const css = readCss(import.meta.url, "BotHome.css");

test("Bot-written text in Home breaks anywhere instead of widening the rail", () => {
  // A card title, question or option with a long path or URL and no spaces would otherwise make
  // the whole Home panel scroll sideways at the rail's narrowest content width (208px).
  expect(ruleIn(css, ".bot-home :is(h3, p, button, li)")).toMatch(/overflow-wrap:\s*anywhere/);
});
