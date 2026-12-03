import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { LiveNowState } from "../../state/liveNow";
import { readCss, ruleIn } from "../../testing/css";
import { StateMark } from "./StateMark";

afterEach(cleanup);

const WORDS: Record<LiveNowState, string> = {
  needs: "Needs you",
  working: "Working",
  failed: "Failed",
  done: "Done",
  ready: "Ready",
};

test.each(Object.entries(WORDS) as [LiveNowState, string][])(
  "%s is one mark with its word, and only working is a dot",
  (state, word) => {
    const { container } = render(<StateMark state={state} />);
    const mark = container.querySelector(".state-mark");
    expect(mark?.getAttribute("data-state")).toBe(state);
    expect(mark?.querySelector(".sr-only")?.textContent).toBe(word);
    expect(mark?.querySelectorAll(".state-mark-dot")).toHaveLength(state === "working" ? 1 : 0);
    expect(mark?.querySelectorAll("svg")).toHaveLength(state === "working" ? 0 : 1);
  },
);

test("every state draws a different shape, so colour is never the only cue", () => {
  const shapes = (Object.keys(WORDS) as LiveNowState[]).map((state) => {
    const { container } = render(<StateMark state={state} />);
    const path = container.querySelector("svg path")?.getAttribute("d") ?? "dot";
    cleanup();
    return path;
  });
  expect(new Set(shapes).size).toBe(shapes.length);
});

test("a caller's word replaces the state's own", () => {
  const { container } = render(<StateMark state="needs" word="Needs input" />);
  expect(container.querySelector(".sr-only")?.textContent).toBe("Needs input");
});

test("the dot stops moving when motion is reduced, by the system or by the app's setting", () => {
  const css = readCss(import.meta.url, "./StateMark.css");
  expect(css).toMatch(
    /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.state-mark-dot\s*\{\s*animation:\s*none/,
  );
  expect(ruleIn(css, 'html[data-motion="reduce"] .state-mark-dot')).toMatch(/animation:\s*none/);
});
