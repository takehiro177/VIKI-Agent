/** The branch tree section: base line, rows and their words, the fold and the failure states. The
 * trees are written by hand; `branchTree.unit.test.ts` owns how a tree is made. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { BranchTree as Tree, TreeRow } from "../../state/branchTree";
import { BranchTree, TREE_FOLD } from "./BranchTree";

afterEach(cleanup);

function row(over: Partial<TreeRow> & { name: string }): TreeRow {
  return {
    worktreeId: `id-${over.name}`,
    stage: "idle",
    depth: 0,
    here: false,
    arrows: "",
    pull: null,
    who: null,
    openChat: null,
    ...over,
  };
}

function tree(over: Partial<Tree> = {}): Tree {
  const rows = over.rows ?? [];
  return {
    state: "ok",
    baseName: "main",
    mainState: "clean",
    gitFailed: false,
    rows,
    shown: rows.length,
    more: null,
    ...over,
  };
}

function setup(t: Tree, extra: Partial<Parameters<typeof BranchTree>[0]> = {}) {
  const props = {
    project: "app",
    tree: t,
    open: true,
    onToggle: vi.fn(),
    onOpenChat: vi.fn(),
    onOpenPage: vi.fn(),
    onRetry: vi.fn(),
    ...extra,
  };
  const view = render(<BranchTree {...props} />);
  return { ...view, props };
}

const FAILED = row({
  name: "fix-login",
  stage: "needs_you",
  arrows: "↑3 ↓1",
  pull: { kind: "open", number: 41, checks: "failed" },
  who: { kind: "bot", name: "Coder", profileId: "p1", identity: null },
  openChat: "11111111-1111-4111-8111-111111111111",
});

describe("the section", () => {
  test("its fold key is work.branches", () => {
    expect(TREE_FOLD).toBe("work.branches");
  });

  test("the head names the project and counts the worktrees; the head button toggles", () => {
    const { props } = setup(tree({ rows: [FAILED, row({ name: "a" })] }));
    const head = screen.getByRole("button", { name: /Branches · app/ });
    expect(head.textContent).toBe("Branches · app");
    expect(screen.getByText("2")).toBeTruthy();
    fireEvent.click(head);
    expect(props.onToggle).toHaveBeenCalledTimes(1);
  });

  test("closed, the body is gone", () => {
    setup(tree({ rows: [FAILED] }), { open: false });
    expect(screen.queryByText("fix-login")).toBeNull();
  });
});

describe("the base line", () => {
  test("branch, main checkout and its state, not a button", () => {
    const { container } = setup(tree({ mainState: "3 changed" }));
    const base = container.querySelector(".work-tree-base");
    expect(base?.textContent).toBe("mainmain checkout · 3 changed");
    expect(base?.querySelector("button")).toBeNull();
    expect(base?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  test("before a good health read: main checkout alone", () => {
    const { container } = setup(tree({ mainState: null }));
    expect(container.querySelector(".work-tree-base")?.textContent).toBe("mainmain checkout");
  });

  test("no branch name known: the words alone", () => {
    const { container } = setup(tree({ baseName: null, mainState: null }));
    expect(container.querySelector(".work-tree-base")?.textContent).toBe("main checkout");
  });
});

describe("rows", () => {
  test("a row is a button named stage, name, facts, checks words, then who", () => {
    setup(tree({ rows: [FAILED] }));
    const button = screen.getByRole("button", {
      name: "Needs you fix-login ↑3 ↓1 · #41 checks failed Coder",
    });
    expect(button.getAttribute("data-depth")).toBe("0");
  });

  test("the here row is a div with aria-current, not a button, named by the here pill", () => {
    const { container } = setup(tree({ rows: [row({ name: "mine", here: true, stage: "idle" })] }));
    expect(screen.queryByRole("button", { name: /mine/ })).toBeNull();
    const here = container.querySelector("div.work-tree-row");
    expect(here?.getAttribute("aria-current")).toBe("true");
    expect(here?.textContent).toContain("here");
    expect(here?.getAttribute("title")).toBe("This chat works here");
    // Other rows carry no aria-current.
    expect(container.querySelectorAll("[aria-current]").length).toBe(1);
  });

  test("a row's accessible name puts 'here' after the worktree name", () => {
    // The here row is not a button; the order is still the one a reader gets from its text.
    const { container } = setup(tree({ rows: [row({ name: "mine", here: true })] }));
    const text = container.querySelector("div.work-tree-row")?.textContent ?? "";
    expect(text.indexOf("mine")).toBeLessThan(text.indexOf("here"));
  });

  test("one facts element per row; its stage word is hidden from screen readers", () => {
    const { container } = setup(
      tree({ rows: [FAILED, row({ name: "b", arrows: "↓12", pull: { kind: "none" } })] }),
    );
    for (const li of container.querySelectorAll("li")) {
      const facts = li.querySelectorAll(".work-tree-facts");
      expect(facts.length).toBe(1);
      const stage = facts[0]?.querySelector(".work-tree-stage");
      expect(stage?.getAttribute("aria-hidden")).toBe("true");
    }
    const first = container.querySelector(".work-tree-facts");
    expect(first?.querySelector(".work-tree-stage")?.textContent).toBe("Needs you · ");
    expect(first?.textContent).toContain("↑3 ↓1 · #41");
    expect(first?.querySelector(".work-pr-glyph .ico")?.getAttribute("data-icon")).toBe("close");
  });

  test.each([
    [{ kind: "open", number: 39, checks: "passed" }, "↑5", "↑5 · #39 checks passed"],
    [{ kind: "open", number: 40, checks: "running" }, "↑2", "↑2 · #40 checks running"],
    [{ kind: "open", number: 40, checks: null }, "↑2", "↑2 · #40"],
    [{ kind: "none" }, "↑1", "↑1 · no PR"],
    [{ kind: "merged", number: 38 }, "", "#38 merged"],
    [null, "↑1", "↑1"],
  ] as const)("facts text for %j with arrows %j", (pull, arrows, expected) => {
    const { container } = setup(tree({ rows: [row({ name: "x", arrows, pull })] }));
    const facts = container.querySelector(".work-tree-facts");
    facts?.querySelector(".work-tree-stage")?.remove();
    expect(facts?.textContent).toBe(expected);
  });

  test("no separator after the stage word when there are neither facts nor checks", () => {
    const { container } = setup(
      tree({
        rows: [
          row({ name: "quiet", stage: "working" }),
          row({
            name: "checked",
            stage: "working",
            pull: { kind: "open", number: 7, checks: "passed" },
          }),
        ],
      }),
    );
    const stages = [...container.querySelectorAll(".work-tree-stage")].map((el) => el.textContent);
    expect(stages[0]).toBe("Working");
    expect(stages[1]).toBe("Working · ");
  });

  test("the name carries its full text as a title, and the mark cell exists on every row", () => {
    const { container } = setup(
      tree({ rows: [row({ name: "a-long-worktree-name", stage: "idle" }), FAILED] }),
    );
    expect(container.querySelector(".work-tree-name")?.getAttribute("title")).toBe(
      "a-long-worktree-name",
    );
    expect(container.querySelectorAll(".work-tree-mark").length).toBe(2);
  });

  test("the chat glyph's wrapper is styled by a class, not inline", () => {
    const { container } = setup(
      tree({ rows: [row({ name: "b", who: { kind: "chat", title: "Fix the login" } })] }),
    );
    const wrap = container.querySelector('.work-tree-who [role="img"]');
    expect(wrap?.getAttribute("style")).toBeNull();
    expect(wrap?.classList.contains("work-tree-chat")).toBe(true);
  });

  test("a Bot's face is named by the Bot, a chat's glyph by its title, nobody nothing", () => {
    const { container } = setup(
      tree({
        rows: [
          row({
            name: "a",
            who: { kind: "bot", name: "Coder", profileId: null, identity: null },
          }),
          row({ name: "b", who: { kind: "chat", title: "Fix the login" } }),
          row({ name: "c" }),
        ],
      }),
    );
    const items = container.querySelectorAll("li");
    const bot = items[0]?.querySelector(".work-tree-who");
    expect(bot?.getAttribute("title")).toBe("Coder");
    expect(within(items[0] as HTMLElement).getByRole("img", { name: "Coder" })).toBeTruthy();
    const chat = items[1]?.querySelector(".work-tree-who");
    expect(chat?.getAttribute("title")).toBe("Fix the login");
    expect(
      within(items[1] as HTMLElement).getByRole("img", { name: "Fix the login" }),
    ).toBeTruthy();
    expect(items[2]?.querySelector(".work-tree-who")).toBeNull();
  });

  test("a Bot with a profile draws its face", () => {
    const { container } = setup(
      tree({
        rows: [
          row({
            name: "a",
            who: { kind: "bot", name: "Coder", profileId: "p1", identity: null },
          }),
        ],
      }),
    );
    expect(container.querySelector(".work-tree-who .bot-face")).toBeTruthy();
  });

  test("a nested row carries depth 1", () => {
    const { container } = setup(tree({ rows: [row({ name: "p" }), row({ name: "k", depth: 1 })] }));
    const depths = [...container.querySelectorAll(".work-tree-row")].map((el) =>
      el.getAttribute("data-depth"),
    );
    expect(depths).toEqual(["0", "1"]);
  });

  test("a row with a chat opens it; a row without opens the worktree page", () => {
    const { props } = setup(
      tree({ rows: [FAILED, row({ name: "plain", worktreeId: "wt-plain" })] }),
    );
    fireEvent.click(screen.getByRole("button", { name: /fix-login/ }));
    expect(props.onOpenChat).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111");
    expect(props.onOpenPage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /plain/ }));
    expect(props.onOpenPage).toHaveBeenCalledWith("wt-plain");
  });

  test("a row's title is its stage word, or the chat works here", () => {
    setup(
      tree({
        rows: [
          row({ name: "a", stage: "working", who: { kind: "chat", title: "T" } }),
          row({ name: "b", stage: "idle" }),
        ],
      }),
    );
    expect(screen.getByRole("button", { name: /^Working a/ }).getAttribute("title")).toBe(
      "Working · T works here",
    );
    expect(screen.getByRole("button", { name: /^Idle b/ }).getAttribute("title")).toBe("Idle");
  });
});

describe("Show N more", () => {
  const rows = ["a", "b", "c", "d", "e", "f", "g"].map((name) => row({ name }));
  const folded = tree({ rows, shown: 5, more: "Show 2 more · idle and merged" });

  test("rows past `shown` wait behind the button, which reads the tree's own words", () => {
    setup(folded);
    expect(screen.queryByText("f")).toBeNull();
    expect(screen.getByText("e")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show 2 more · idle and merged" })).toBeTruthy();
  });

  test("a click shows every row and the button goes", () => {
    setup(folded);
    fireEvent.click(screen.getByRole("button", { name: /Show 2 more/ }));
    expect(screen.getByText("g")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Show 2 more/ })).toBeNull();
  });

  test("no `more`, no button", () => {
    setup(tree({ rows }));
    expect(screen.queryByRole("button", { name: /Show/ })).toBeNull();
    expect(screen.getByText("g")).toBeTruthy();
  });
});

describe("states without rows", () => {
  test("untrusted: the trust line only", () => {
    const { container } = setup(tree({ state: "untrusted" }));
    expect(screen.getByText("Trust this project to work in it.")).toBeTruthy();
    expect(container.querySelector(".work-tree-base")).toBeNull();
    // Its worktrees were not read, so no count is claimed.
    expect(container.querySelector(".work-fold-total")?.textContent).toBe("");
  });

  test("gone: the folder line only", () => {
    const { container } = setup(tree({ state: "gone" }));
    expect(screen.getByText("Folder not found")).toBeTruthy();
    expect(container.querySelector(".work-tree-base")).toBeNull();
  });

  test("no worktrees: the base line and the note", () => {
    const { container } = setup(tree());
    expect(container.querySelector(".work-tree-base")).toBeTruthy();
    expect(screen.getByText("No worktrees yet.")).toBeTruthy();
  });

  test("git unknown: the note and Retry, which calls onRetry", () => {
    const { props } = setup(tree({ gitFailed: true, mainState: null }));
    expect(screen.getByText("Git status unknown.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });
});
