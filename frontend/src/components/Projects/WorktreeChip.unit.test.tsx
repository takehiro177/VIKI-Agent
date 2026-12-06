import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { STAGE_WORD } from "./StageMark";
import { WorktreeChip } from "./WorktreeChip";

afterEach(cleanup);

test("shows name and stage word, with no PR number", () => {
  render(<WorktreeChip worktreeId="w1" name="Login fix" stage="working" onOpen={() => {}} />);
  const button = screen.getByRole("button", { name: "Login fix · Working" });
  expect(button.textContent).toBe("Login fix · Working");
  expect(button.textContent).not.toMatch(/#\d/);
});

test("a click opens the worktree by id", () => {
  const onOpen = vi.fn();
  render(<WorktreeChip worktreeId="w1" name="Login fix" stage="needs_you" onOpen={onOpen} />);
  fireEvent.click(screen.getByRole("button", { name: "Login fix · Needs you" }));
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("w1");
});

test("without facts or title the markup is the chip's original shape", () => {
  const { container } = render(
    <WorktreeChip worktreeId="w1" name="Login fix" stage="idle" onOpen={() => {}} />,
  );
  expect(container.innerHTML).toBe(
    '<button type="button" class="worktree-chip" aria-label="Login fix · ' +
      `${STAGE_WORD.idle}">` +
      '<span class="worktree-chip-name">Login fix</span><span aria-hidden="true"> · </span>' +
      `<span class="stage-mark" data-stage="idle"><span>${STAGE_WORD.idle}</span></span></button>`,
  );
  expect(container.querySelector(".worktree-chip-facts")).toBeNull();
  expect(container.querySelector("button")?.hasAttribute("title")).toBe(false);
});

test("facts draw after the stage mark as a node, and title lands on the button", () => {
  const { container } = render(
    <WorktreeChip
      worktreeId="w1"
      name="Login fix"
      stage="idle"
      title="Open it"
      facts={<b>#41 open</b>}
      onOpen={() => {}}
    />,
  );
  const button = container.querySelector("button");
  expect(button?.getAttribute("title")).toBe("Open it");
  const facts = button?.lastElementChild;
  expect(facts?.className).toBe("worktree-chip-facts");
  expect(facts?.previousElementSibling?.className).toBe("stage-mark");
  expect(facts?.innerHTML).toBe("<b>#41 open</b>");
});

test("facts given as a string stay text, never markup", () => {
  const { container } = render(
    <WorktreeChip
      worktreeId="w1"
      name="<i>x</i>"
      stage="idle"
      facts="<img src=x onerror=alert(1)>"
      onOpen={() => {}}
    />,
  );
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("i")).toBeNull();
  expect(container.querySelector(".worktree-chip-facts")?.textContent).toBe(
    "<img src=x onerror=alert(1)>",
  );
});

test("a facts label joins the button's name, so a screen reader hears it", () => {
  render(
    <WorktreeChip
      worktreeId="w1"
      name="Login fix"
      stage="idle"
      facts={<b>#41 open</b>}
      factsLabel="#41 open · checks passed"
      onOpen={() => {}}
    />,
  );
  expect(
    screen.getByRole("button", {
      name: `Login fix · ${STAGE_WORD.idle} · #41 open · checks passed`,
    }),
  ).toBeTruthy();
});
