import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { Stage } from "../../state/stage";
import { StageMark } from "./StageMark";

afterEach(cleanup);

const WORDS: Record<Stage, string> = {
  needs_you: "Needs you",
  working: "Working",
  ready_to_merge: "Ready to merge",
  in_review: "In review",
  merged: "Merged",
  missing: "Missing",
  setting_up: "Setting up",
  idle: "Idle",
};

const GLYPH: Partial<Record<Stage, string>> = { ready_to_merge: "◆", in_review: "◇" };

test.each(Object.entries(WORDS) as [Stage, string][])("%s always shows its word", (stage, word) => {
  const { container } = render(<StageMark stage={stage} />);
  expect(screen.getByText(word)).toBeTruthy();
  expect(container.textContent).toBe(`${GLYPH[stage] ?? ""}${word}`);
});

test("quiet keeps the mark and moves the word into an sr-only span", () => {
  const { container } = render(<StageMark stage="needs_you" quiet />);
  const word = screen.getByText("Needs you");
  expect(word.className).toBe("sr-only");
  expect(container.querySelectorAll("svg").length).toBe(1);
  cleanup();
  const loud = render(<StageMark stage="needs_you" />);
  expect(loud.getByText("Needs you").className).toBe("");
});

test("marks follow R-1: working is a dot, needs/merged/missing an icon, setting up and idle none", () => {
  const shape = (stage: Stage) => {
    const { container } = render(<StageMark stage={stage} />);
    const out = {
      dot: container.querySelectorAll(".state-mark-dot").length,
      svg: container.querySelectorAll("svg").length,
      path: container.querySelector("svg path")?.getAttribute("d") ?? null,
    };
    cleanup();
    return out;
  };
  expect(shape("working")).toMatchObject({ dot: 1, svg: 0 });
  const icons = (["needs_you", "merged", "missing"] as Stage[]).map(shape);
  for (const i of icons) expect(i).toMatchObject({ dot: 0, svg: 1 });
  expect(new Set(icons.map((i) => i.path)).size).toBe(3);
  expect(shape("setting_up")).toMatchObject({ dot: 0, svg: 0 });
  expect(shape("idle")).toMatchObject({ dot: 0, svg: 0 });
});
