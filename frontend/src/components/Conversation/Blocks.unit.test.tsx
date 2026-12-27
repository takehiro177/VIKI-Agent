/**
 * Unit tests pinning behaviour that blocks.accept.test.tsx leaves implicit: NoticeRow (no
 * frozen test covers it directly), the exact boundary of the tool-block collapsing rule at
 * exactly three rows once finished, and RoutingRow's `.routing-meta`/`.routing-summary`
 * line — the live/background/done word, its tool/token/time counts, and the model's summary.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { toolDone, toolStarted, turnStarted, userMessage, view } from "../../accept/m2b/fakes";
import type {
  NoticeBlock,
  RoutingBlock,
  ThinkingBlock,
  ToolBlock,
  ToolRowView,
} from "../../state/view";
import { NoticeRow, RoutingRow, ThoughtRow, ToolRows } from "./Blocks";

afterEach(cleanup);

test("a reasoning step waiting for a summary displays Thinking without an expand control", () => {
  const block: ThinkingBlock = {
    kind: "thinking",
    id: "k1",
    text: "",
    done: false,
    durationMs: null,
  };
  const { getByText, queryByRole } = render(<ThoughtRow block={block} />);
  expect(getByText("Thinking")).toBeTruthy();
  expect(queryByRole("button")).toBeNull();
});

test("an opened thought's full text is a sibling of the button, so it can be selected", () => {
  const block: ThinkingBlock = {
    kind: "thinking",
    id: "k1",
    text: "First, read CLAUDE.md.",
    done: true,
    durationMs: 6000,
  };
  const { container } = render(<ThoughtRow block={block} />);
  const button = container.querySelector(".thought") as HTMLElement;
  expect(button.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(button);
  const full = container.querySelector(".thought-full") as HTMLElement;
  expect(full.textContent).toBe("First, read CLAUDE.md.");
  // Inside the button, every drag over this text would be a click on the toggle.
  expect(button.contains(full)).toBe(false);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(full.id).toBe(button.getAttribute("aria-controls"));
  expect(full.id).not.toBe("");
});

/* The frozen notices.accept.test.tsx owns the notice's wording and markup. What is tested
   here is what that test does not say: the two structural facts the row depends on. */

test("the mark column is decorative: a screen reader hears the sentence, not the glyph", () => {
  const block: NoticeBlock = {
    kind: "notice",
    id: "hook-1",
    tone: "hook",
    subject: "pre-commit",
    detail: "vault write blocked outside a session",
  };
  const { container } = render(<NoticeRow block={block} />);
  const mark = container.querySelector(".notice-mark") as HTMLElement;
  expect(mark.getAttribute("aria-hidden")).toBe("true");
  expect(mark.textContent).toBe("⊘");
});

test("the head and its tail share one span, so a long reason wraps as one sentence", () => {
  const block: NoticeBlock = {
    kind: "notice",
    id: "d-1",
    tone: "denied",
    subject: "Bash",
    detail: "auto mode does not allow this command",
  };
  const { container } = render(<NoticeRow block={block} />);
  const text = container.querySelector(".notice-text") as HTMLElement;
  expect(text.textContent).toBe("auto mode blocked Bash · auto mode does not allow this command");
  expect(text.querySelector(".notice-tail")).not.toBeNull();
});

test("only a judged refusal says what to do next", () => {
  const denied: NoticeBlock = {
    kind: "notice",
    id: "d-2",
    tone: "denied",
    subject: "Bash",
    detail: "[Undermining Oversight]",
    judged: true,
  };
  const { container, rerender } = render(<NoticeRow block={denied} />);
  expect(container.querySelector(".notice-next")?.textContent).toBe(
    "To try again, name the action in your next message, or do it yourself. " +
      "Auto mode may block it again.",
  );
  rerender(<NoticeRow block={{ ...denied, judged: false }} />);
  expect(container.querySelector(".notice-next")).toBeNull();
});

test("a compacted notice with no tail shows no dangling separator", () => {
  const block: NoticeBlock = {
    kind: "notice",
    id: "c-1",
    tone: "compacted",
    subject: "",
    detail: "",
  };
  const { container } = render(<NoticeRow block={block} />);
  expect(container.querySelector(".notice-tail")).toBeNull();
  expect(container.querySelector(".notice-text")?.textContent).toBe("context compacted");
});

function toolBlockOf(v: ReturnType<typeof view>): ToolBlock {
  const found = v.turns.at(-1)?.blocks.find((b) => b.kind === "tools");
  if (!found) throw new Error("no tools block");
  return found as ToolBlock;
}

test("a running command stays open across late classification, output and completion", () => {
  const item = toolStarted("c", "Shell", { head: "rg", rest: "needle src" });
  const command = 'bash -lc "rg  needle src\n<svg onload=alert()>"';
  const before = view([
    userMessage("find"),
    turnStarted,
    { ...item, data: { ...item.data, command } },
  ]);
  const { container, rerender, getByRole } = render(<ToolRows block={toolBlockOf(before)} />);
  fireEvent.click(getByRole("button", { name: /rg needle src/ }));
  expect(container.querySelector(".tool-command")?.textContent).toBe(command);
  expect(container.querySelector("svg:not(.ico)")).toBeNull();
  const finish = toolDone("c", { preview: "main.ts", tail: "exit 0" });
  const after = view(
    [
      {
        ...finish,
        data: {
          ...finish.data,
          tool: "Search",
          row: { head: "Search", rest: "needle in src", tail: "" },
        },
      },
    ],
    before,
  );
  const done = toolBlockOf(after);
  expect(done.rows).toHaveLength(1);
  expect(done.rows[0]?.tool).toBe("Search");
  rerender(<ToolRows block={done} />);
  expect(
    getByRole("button", { name: /Searched needle in src exit 0/ }).getAttribute("aria-expanded"),
  ).toBe("true");
  expect(container.querySelector(".tool-command")?.textContent).toBe(command);
  expect(container.querySelector(".artifact-inspector pre:last-child")?.textContent).toBe(
    "main.ts",
  );
});

test("exactly three rows, all done, still show every row: three is not 'more than three'", () => {
  const v = view([
    userMessage("hi"),
    turnStarted,
    toolStarted("t1", "Read", { head: "Read", rest: "a.md" }),
    toolDone("t1"),
    toolStarted("t2", "Read", { head: "Read", rest: "b.md" }),
    toolDone("t2"),
    toolStarted("t3", "Read", { head: "Read", rest: "c.md" }),
    toolDone("t3"),
  ]);
  const { container } = render(<ToolRows block={toolBlockOf(v)} />);
  expect(container.querySelectorAll(".tool-row")).toHaveLength(3);
  expect(container.querySelector(".tool-more")).toBeNull();
});

/* RoutingRow's `.routing-meta`/`.routing-summary` — built as plain objects rather than
   through fakes.ts/view(), which pins only the shape the frozen accept tests use (no
   toolUses/totalTokens/durationMs/summary on subagentDone) and must not change. */

function routingBlock(overrides: Partial<RoutingBlock> = {}): RoutingBlock {
  return {
    kind: "routing",
    id: "a1",
    agent: "researcher",
    model: "opus",
    description: "Find daily note template",
    reason: "",
    status: "running",
    tools: [],
    ...overrides,
  };
}

function toolRow(id: string): ToolRowView {
  return {
    id,
    tool: "Read",
    row: { head: "Read", rest: "note.md", tail: "" },
    done: true,
    isError: false,
    summary: "",
    preview: "",
  };
}

test("a running routing row's meta line shows the description and Running, with its live tool count", () => {
  const block = routingBlock({ tools: [toolRow("x1")] });
  const { container } = render(<RoutingRow block={block} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — Running · 1 tool use",
  );
  expect(container.querySelector(".routing-summary")).toBeNull();
});

test("still running after its own turn ends, the row reads Running in background", () => {
  const block = routingBlock({ tools: [toolRow("x1"), toolRow("x2")] });
  const { container } = render(<RoutingRow block={block} background={true} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — Running in background · 2 tool uses",
  );
});

test("a background agent keeps recent calls between tools until the agent itself finishes", () => {
  const block = routingBlock({ tools: ["a", "b", "c", "d"].map(toolRow) });
  const { container, rerender } = render(<RoutingRow block={block} background />);
  expect(container.querySelectorAll(".tool-row")).toHaveLength(3);
  expect(container.querySelector(".tool-more")?.textContent).toBe("+1 more");
  rerender(<RoutingRow block={{ ...block, status: "completed" }} />);
  expect(container.querySelectorAll(".tool-row")).toHaveLength(0);
  expect(container.querySelector(".tool-more")?.textContent).toBe("+4 more");
});

test("a finished row reads Done with the CLI's tool count, tokens and time", () => {
  const block = routingBlock({
    status: "completed",
    toolUses: 2,
    totalTokens: 19700,
    durationMs: 9400,
  });
  const { container } = render(<RoutingRow block={block} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — Done · 2 tool uses · 19.7k tokens · 9.4s",
  );
});

test("a finished row with no CLI numbers counts its nested rows instead, with no tokens or time", () => {
  const block = routingBlock({ status: "completed", tools: [toolRow("x1"), toolRow("x2")] });
  const { container } = render(<RoutingRow block={block} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — Done · 2 tool uses",
  );
});

// A row rebuilt from history carries neither `toolUses` (the history path closes a block
// with {block_id, status} only) nor any nested row (a subagent's tools live in a separate
// transcript, never replayed into this one) — it must not fall back to `tools.length` and claim
// "0 tool uses" for a run that may have used several.
test("a row rebuilt from history has no toolUses and no nested rows: it reads Done alone, never a false zero", () => {
  const block = routingBlock({ status: "completed", tools: [] });
  const { container } = render(<RoutingRow block={block} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — Done",
  );
});

test("a running row with no tool yet shows no tool count either", () => {
  const block = routingBlock({ status: "running", tools: [] });
  const { container } = render(<RoutingRow block={block} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — Running",
  );
});

test("tokens under 1000 show plain, and a minute or more shows minutes and whole seconds", () => {
  const block = routingBlock({
    status: "completed",
    toolUses: 1,
    totalTokens: 500,
    durationMs: 125_000,
  });
  const { container } = render(<RoutingRow block={block} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — Done · 1 tool use · 500 tokens · 2m 5s",
  );
});

// `elapsed()` must round the millisecond count exactly once. Rounding the sub-second part and
// the whole-second part separately would let each one round up to a false "60.0s" or "1m 60s" at
// a minute boundary. 59_949 and 119_499 ms sit just below a boundary and must read unchanged;
// 59_950 and 119_500 ms sit at the boundary that two-step rounding would overshoot.
test("59_949 ms stays 59.9s: the tenths place must not round up past the boundary", () => {
  const block = routingBlock({ status: "completed", toolUses: 1, durationMs: 59_949 });
  const { container } = render(<RoutingRow block={block} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — Done · 1 tool use · 59.9s",
  );
});

test("59_950 ms rounds to a full minute, never a false 60.0s", () => {
  const block = routingBlock({ status: "completed", toolUses: 1, durationMs: 59_950 });
  const { container } = render(<RoutingRow block={block} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — Done · 1 tool use · 1m 0s",
  );
});

test("119_499 ms stays 1m 59s: the whole-second part must not round up past the boundary", () => {
  const block = routingBlock({ status: "completed", toolUses: 1, durationMs: 119_499 });
  const { container } = render(<RoutingRow block={block} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — Done · 1 tool use · 1m 59s",
  );
});

test("119_500 ms rounds to the next minute, never a false 1m 60s", () => {
  const block = routingBlock({ status: "completed", toolUses: 1, durationMs: 119_500 });
  const { container } = render(<RoutingRow block={block} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — Done · 1 tool use · 2m 0s",
  );
});

test("a failed or stopped row adds no state word, just the counts", () => {
  const failed = routingBlock({ status: "failed", toolUses: 2 });
  const { container } = render(<RoutingRow block={failed} />);
  expect(container.querySelector(".routing-meta")?.textContent).toBe(
    "Find daily note template — 2 tool uses",
  );
  cleanup();
  const stopped = routingBlock({ status: "stopped", tools: [toolRow("x1")] });
  expect(
    render(<RoutingRow block={stopped} />).container.querySelector(".routing-meta")?.textContent,
  ).toBe("Find daily note template — 1 tool use");
});

test("a routing row's target outlines the row, keeps it out of tab order, and expands its own tool rows fully", () => {
  const block = routingBlock({
    status: "completed",
    tools: [toolRow("x1"), toolRow("x2"), toolRow("x3"), toolRow("x4"), toolRow("x5")],
  });
  const { container } = render(<RoutingRow block={block} target={true} />);
  const row = container.querySelector(".routing") as HTMLElement;
  expect(row.className).toBe("routing routing-target");
  expect(row.getAttribute("tabindex")).toBe("-1");
  expect(row.getAttribute("data-routing-id")).toBe(block.id);
  // All five done rows show, never "+5 more" — the user jumped here to see this call.
  expect(container.querySelectorAll(".tool-row")).toHaveLength(5);
  expect(container.querySelector(".tool-more")).toBeNull();
});

test("without target the row reads as before, but always carries its own id for the jump to find", () => {
  const block = routingBlock({
    status: "completed",
    tools: [toolRow("x1"), toolRow("x2"), toolRow("x3"), toolRow("x4"), toolRow("x5")],
  });
  const { container } = render(<RoutingRow block={block} />);
  const row = container.querySelector(".routing") as HTMLElement;
  expect(row.className).toBe("routing");
  expect(row.hasAttribute("tabindex")).toBe(false);
  expect(row.getAttribute("data-routing-id")).toBe(block.id);
  // The pre-existing collapsing rule is untouched: five done rows still fold to "+5 more".
  expect(container.querySelectorAll(".tool-row")).toHaveLength(0);
  expect(container.querySelector(".tool-more")?.textContent).toBe("+5 more");
});

test("the summary renders as plain text, with the full string on title for a hover", () => {
  const hostile = "<script>window.__pwned=1</script> **bold** text";
  const block = routingBlock({ status: "completed", toolUses: 0, summary: hostile });
  const { container } = render(<RoutingRow block={block} />);
  const el = container.querySelector(".routing-summary") as HTMLElement;
  expect(el.textContent).toBe(hostile);
  expect(el.getAttribute("title")).toBe(hostile);
  expect(container.querySelector("script")).toBeNull();
  expect(container.querySelector("strong")).toBeNull();
});

test("a folded tool group exposes its call and error counts before revealing rows", () => {
  const block: ToolBlock = {
    kind: "tools",
    id: "group",
    rows: [
      { ...toolRow("failed"), isError: true, preview: "The command returned an error." },
      toolRow("second"),
      toolRow("third"),
      toolRow("fourth"),
      toolRow("fifth"),
    ],
  };
  const { container, getByRole } = render(<ToolRows block={block} />);
  expect(container.querySelectorAll(".tool-row")).toHaveLength(0);
  expect(container.querySelector(".tool-group-summary")?.textContent).toContain(
    "Tried to read 1 file, read 1 file",
  );
  expect(container.querySelector(".tool-error-count")?.textContent).toBe("1 error");
  expect(container.querySelector(".tool-group-summary > .tool-more")).toBe(
    getByRole("button", { name: "Show 5 more tool calls" }),
  );
  expect(container.querySelector(".tool-more")?.textContent).toBe("+5 more");
  fireEvent.click(getByRole("button", { name: "Show 5 more tool calls" }));
  expect(container.querySelectorAll(".tool-row")).toHaveLength(5);
  expect(container.querySelector(".tool-more")).toBeNull();
  expect(container.querySelector(".tool-row--error .tool-error-label")?.textContent).toBe("Error");
});

test("tool preview controls keep their target when earlier folded rows are revealed", () => {
  const block: ToolBlock = {
    kind: "tools",
    id: "group",
    rows: [
      toolRow("first"),
      toolRow("second"),
      { ...toolRow("third row/id"), preview: "Selected output" },
      toolRow("fourth"),
      { ...toolRow("fifth"), done: false },
    ],
  };
  const { container, getByRole } = render(<ToolRows block={block} />);
  const row = container.querySelector("button.tool-row") as HTMLButtonElement;
  expect(row.getAttribute("aria-expanded")).toBe("false");
  expect(row.hasAttribute("aria-controls")).toBe(false);
  fireEvent.click(row);
  const preview = container.querySelector(".tool-preview") as HTMLElement;
  const id = preview.id;
  expect(id).not.toBe("");
  expect(id).not.toMatch(/\s/);
  expect(row.getAttribute("aria-controls")).toBe(id);
  expect(row.getAttribute("aria-expanded")).toBe("true");
  expect(row.contains(preview)).toBe(false);

  fireEvent.click(getByRole("button", { name: "Show 2 more tool calls" }));
  expect(container.querySelector(".tool-preview")?.id).toBe(id);
  expect(container.querySelectorAll("button[aria-expanded=true]")).toHaveLength(1);
  fireEvent.click(row);
  expect(container.querySelector(".tool-preview")).toBeNull();
  expect(row.getAttribute("aria-expanded")).toBe("false");
});

test("inspecting a running command does not expand unrelated calls", () => {
  const block: ToolBlock = {
    kind: "tools",
    id: "group",
    rows: [
      ...["a", "b", "c", "d"].map(toolRow),
      {
        ...toolRow("e"),
        row: { head: "echo", rest: "test", tail: "" },
        done: false,
        command: "echo test",
      },
    ],
  };
  const { container, getByRole } = render(<ToolRows block={block} />);
  fireEvent.click(getByRole("button", { name: "Reading echo test" }));
  expect(container.querySelector(".tool-command")?.textContent).toBe("echo test");
  expect(container.querySelector(".tool-more")?.textContent).toBe("+2 more");
});

test("a focused result that rolls out of the recent rows hands focus to the disclosure", () => {
  const rows = ["a", "b", "c"].map(toolRow);
  const block: ToolBlock = { kind: "tools", id: "group", rows };
  const { container, rerender, getByRole } = render(<ToolRows block={block} running />);
  const first = container.querySelector("button.tool-row") as HTMLButtonElement;
  first.focus();
  rerender(<ToolRows block={{ ...block, rows: [...rows, toolRow("d")] }} running />);
  expect(document.activeElement).toBe(getByRole("button", { name: "Show 1 more tool call" }));
});

test("an open result stays in order as it leaves the recent rows and the group folds", () => {
  const read = (id: string, done = true) => ({
    ...toolRow(id),
    row: { head: "Read", rest: id, tail: "" },
    preview: id,
    done,
  });
  const block: ToolBlock = {
    kind: "tools",
    id: "group",
    rows: [read("a"), read("b"), read("c"), read("d", false)],
  };
  const { container, rerender, getByRole } = render(<ToolRows block={block} />);
  const toggle = getByRole("button", { name: /Read\s*b/ });
  fireEvent.click(toggle);
  const preview = container.querySelector(".tool-preview");
  const visible = () =>
    Array.from(container.querySelectorAll(".tool-rest"), (el) => el.textContent);
  const rows = ["a", "b", "c", "d", "e"].map((id) => read(id));
  rerender(<ToolRows block={{ ...block, rows: [...rows, read("f", false)] }} />);
  expect(visible()).toEqual(["b", "d", "e", "f"]);
  expect(container.querySelector(".tool-preview")).toBe(preview);
  expect(container.querySelector(".tool-more")?.textContent).toBe("+2 more");
  rerender(<ToolRows block={{ ...block, rows: [...rows, read("f")] }} />);
  expect(visible()).toEqual(["b"]);
  expect(container.querySelector(".tool-preview")).toBe(preview);
  expect(toggle.getAttribute("aria-controls")).toBe(preview?.id);
  expect(container.querySelector(".tool-more")?.textContent).toBe("+5 more");
  toggle.focus();
  fireEvent.click(toggle);
  expect(document.activeElement).toBe(getByRole("button", { name: "Show 6 more tool calls" }));
  expect(visible()).toEqual([]);
  expect(container.querySelector(".tool-more")?.textContent).toBe("+6 more");
});

test("separate tool groups give repeated provider row IDs separate disclosure targets", () => {
  const block: ToolBlock = { kind: "tools", id: "same", rows: [toolRow("same")] };
  const { container } = render(
    <>
      <ToolRows block={block} />
      <ToolRows block={block} />
    </>,
  );
  for (const button of container.querySelectorAll("button.tool-row")) fireEvent.click(button);
  const ids = [...container.querySelectorAll(".tool-preview")].map((preview) => preview.id);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
});

test("a routing summary has a focused disclosure outside its selectable text", () => {
  const summary = "First finding.\nSecond finding.\nA longer explanation follows.";
  const { container, getByRole } = render(
    <RoutingRow block={routingBlock({ status: "completed", summary })} />,
  );
  const button = getByRole("button", { name: "Expand summary from researcher" });
  const text = container.querySelector(".routing-summary") as HTMLElement;
  expect(text.textContent).toBe(summary);
  expect(button.getAttribute("aria-controls")).toBe(text.id);
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(button.contains(text)).toBe(false);
  button.focus();
  fireEvent.click(button);
  expect(document.activeElement).toBe(button);
  expect(text.classList.contains("routing-summary--open")).toBe(true);
  expect(getByRole("button", { name: "Collapse summary from researcher" })).toBe(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(button);
  expect(text.classList.contains("routing-summary--open")).toBe(false);
  expect(text.textContent).toBe(summary);
});

function call(id: string, tool: string, extra: Partial<ToolRowView> = {}): ToolRowView {
  return { ...toolRow(id), tool, row: { head: tool, rest: id, tail: "" }, ...extra };
}

function group(...rows: ToolRowView[]): ToolBlock {
  return { kind: "tools", id: "g", rows };
}

test("each row has its kind icon and verb, and a long group reads as a sentence", () => {
  const block = group(
    call("a", "Read"),
    call("b", "Read"),
    call("c", "Bash", { row: { head: "rg", rest: "needle", tail: "" } }),
    call("d", "Edit", { row: { head: "Edit", rest: "d.md", tail: "+3 −1" } }),
  );
  const { container, getByRole } = render(<ToolRows block={block} />);
  expect(container.querySelector(".tool-group-sentence")?.textContent).toBe(
    "Read 2 files, ran 1 command, edited 1 file",
  );
  fireEvent.click(getByRole("button", { name: "Show 4 more tool calls" }));
  const rows = [...container.querySelectorAll(".tool-row")];
  expect(rows.map((r) => r.querySelector("[data-icon]")?.getAttribute("data-icon"))).toEqual([
    "eye",
    "eye",
    "terminal",
    "rename",
  ]);
  expect(rows.map((r) => r.querySelector(".tool-verb")?.textContent)).toEqual([
    "Read",
    "Read",
    "Ran",
    "Edited",
  ]);
  // The head repeats the tool's name unless it says more, like a shell's program.
  expect(rows.map((r) => r.querySelector(".tool-head")?.textContent)).toEqual([
    undefined,
    undefined,
    "rg",
    undefined,
  ]);
  expect(getByRole("button", { name: "Ran rg needle" })).toBeTruthy();
  expect(rows[3]?.querySelector(".tool-add")?.textContent).toBe("+3");
  expect(rows[3]?.querySelector(".tool-del")?.textContent).toBe("−1");
  expect(rows[3]?.querySelector(".tool-tail")?.textContent).toBe("+3 −1");
});

test.each([
  ["done", { done: true }, false, "Read", false],
  ["running", { done: false }, true, "Reading", true],
  ["failed", { done: true, isError: true }, true, "Tried to read", false],
  ["in a stopped turn", { done: false }, false, "Tried to read", false],
] as const)("a call that is %s words its verb", (_state, extra, running, verb, pulses) => {
  const { container } = render(
    <ToolRows block={group(call("a", "Read", extra))} running={running} />,
  );
  const row = container.querySelector(".tool-row") as HTMLElement;
  expect(row.querySelector(".tool-verb")?.textContent).toBe(verb);
  expect(row.classList.contains("tool-row--running")).toBe(pulses);
});

test("an unknown tool keeps its name", () => {
  const { container } = render(<ToolRows block={group(call("a", "ExitPlanMode"))} />);
  expect(container.querySelector(".tool-head")?.textContent).toBe("ExitPlanMode");
  expect(container.querySelector(".tool-verb")?.textContent).toBe("Called");
});

test("the thought row has an icon that pulses only while thinking", () => {
  const block: ThinkingBlock = {
    kind: "thinking",
    id: "k",
    text: "",
    done: false,
    durationMs: null,
  };
  const { container, rerender } = render(<ThoughtRow block={block} />);
  expect(container.querySelector('.thought--running [data-icon="sparkle"]')).not.toBeNull();
  rerender(<ThoughtRow block={{ ...block, done: true, durationMs: 1000 }} />);
  expect(container.querySelector('[data-icon="sparkle"]')).not.toBeNull();
  expect(container.querySelector(".thought--running")).toBeNull();
});

test("a finished thought without words is no button, since it has nothing to open", () => {
  const block = { kind: "thinking", id: "t", text: "", done: true, durationMs: 6000 } as const;
  const { container } = render(<ThoughtRow block={block} />);
  expect(container.textContent).toBe("Thought · 6s");
  expect(container.querySelector("button")).toBeNull();
});

test("a thought cut off by a stopped turn does not pulse", () => {
  const block = { kind: "thinking", id: "t", text: "", done: false, durationMs: null } as const;
  const { container } = render(<ThoughtRow block={block} running={false} />);
  expect(container.querySelector(".thought--running")).toBeNull();
});
