import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentProvider, SessionRow } from "../../protocol";
import { chatRowKey, type LiveNowGroup, type LiveNowRow } from "../../state/liveNow";
import type { HandoverState } from "../Handover/words";
import { HandedOver, type HandedOverProps } from "./HandedOver";
import { LiveNow } from "./LiveNow";
import { SessionList } from "./SessionList";

afterEach(cleanup);

const NOW = Date.parse("2026-12-26T09:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const ASKER = "asker";
const ASKER_NAME = "Fix the settings page";

/** A row of Live now, of a chat of this name. */
const live = (id: string, title: string): LiveNowRow => ({
  key: chatRowKey(id),
  sessionId: id,
  kind: "chat",
  state: "working",
  title,
  caption: "",
  line: "",
  selected: false,
  onOpen: vi.fn(),
});
const handed = (
  id: string,
  state: HandoverState | null,
  over: Partial<LiveNowRow> = {},
  unread = false,
): LiveNowRow => ({
  ...live(id, `Task ${id}`),
  caption: `Handed over by ${ASKER_NAME}`,
  who: { kind: "chat", model: null, provider: "codex" },
  since: ago(5),
  handed: { askerId: ASKER, state, unread },
  ...over,
});
const block = (rows: LiveNowRow[], over: Partial<HandedOverProps> = {}) => (
  <HandedOver
    askerId={ASKER}
    asker={ASKER_NAME}
    rows={rows}
    open={false}
    nowMs={NOW}
    onToggle={vi.fn()}
    menu={() => null}
    {...over}
  />
);

/** The asking chat in Live now, under this heading, with `under` below its row. */
const inLiveNow = (
  under: React.ReactNode,
  group: LiveNowGroup = "working",
  ...rest: { group: LiveNowGroup; rows: LiveNowRow[] }[]
) => (
  <LiveNow
    groups={[{ group, rows: [live(ASKER, ASKER_NAME)] }, ...rest]}
    nowMs={NOW}
    under={(id) => (id === ASKER ? under : null)}
  />
);
const listed = (id: string, title: string): SessionRow => ({
  session_id: id,
  title,
  first_prompt: title,
  modified: ago(60),
  entrypoint: "viki-agent",
  cli_version: "",
  other: false,
});
/** The asking chat in the dated list, between two others. */
const inList = (under: React.ReactNode) => (
  <SessionList
    groups={[
      {
        label: "Today",
        rows: [listed("a", "Before"), listed(ASKER, ASKER_NAME), listed("b", "After")],
      },
    ]}
    other={[]}
    selectedId={null}
    liveIds={new Set()}
    nowMs={NOW}
    onOpen={vi.fn()}
    under={(id) => (id === ASKER ? under : null)}
  />
);
const keys = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-live-key]")].map((el) => el.dataset.liveKey);
const line = (expanded: boolean) => screen.getByRole("button", { name: /handed over/, expanded });

describe("one handed-over chat", () => {
  test("its row stands right under the chat that asked, in Live now and in the dated list", () => {
    const one = block([handed("t1", "working")]);
    const { container, unmount } = render(inLiveNow(one));
    expect(keys(container)).toEqual([chatRowKey(ASKER), chatRowKey("t1")]);
    // The group counts the chat that asked alone.
    expect(screen.getByRole("heading").textContent).toBe("Working 1");
    unmount();

    const list = render(inList(one)).container;
    const names = [...list.querySelectorAll<HTMLElement>(".sess, .live-now-row")].map(
      (el) => el.dataset.sessionId ?? el.dataset.liveKey,
    );
    expect(names).toEqual(["a", ASKER, chatRowKey("t1"), "b"]);
  });

  test("the row says how the work goes, whose it is, its title and time, and has no line above", () => {
    const { container } = render(inLiveNow(block([handed("t1", "limit")])));
    const row = container.querySelector(`[data-live-key="${chatRowKey("t1")}"]`) as HTMLElement;
    expect(row.querySelector(".state-mark")?.textContent).toBe("Usage limit");
    expect(row.querySelector('img[src="/logos/agents/codex.svg"]')).not.toBeNull();
    expect(row.querySelector(".live-now-title")?.textContent).toBe("Task t1");
    expect(row.querySelector(".live-now-time")?.textContent).toBe("5m");
    expect(screen.queryByRole("button", { name: /handed over/ })).toBeNull();
  });

  test("a screen reader hears that it was handed over, by which chat, and what goes on there", () => {
    render(inLiveNow(block([handed("t1", "working", { line: "Reading settings.tsx" })])));
    const open = screen.getByRole("button", { name: /Task t1/ });
    expect(document.getElementById(open.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Handed over by Fix the settings page · Reading settings.tsx",
    );
  });

  test("a click opens it, and its menu is the one it is given", () => {
    const onOpen = vi.fn();
    render(
      inLiveNow(
        block([handed("t1", "finished", { onOpen })], {
          menu: (row) => <button type="button">Menu of {row.title}</button>,
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Finished ?Task t1/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Menu of Task t1" }).parentElement?.className).toBe(
      "live-now-actions",
    );
  });

  test("with nothing known of its state it draws no mark, and says so of none", () => {
    const { container } = render(inList(block([handed("t1", null)])));
    expect(container.querySelector(".live-now-row .state-mark")).toBeNull();
    expect(screen.getByRole("button", { name: /^Task t1/ })).toBeTruthy();
  });

  test("an unread one says so", () => {
    const { container } = render(inList(block([handed("t1", "finished", {}, true)])));
    expect(screen.getByRole("button", { name: /Task t1 ?Unread/ })).toBeTruthy();
    expect(container.querySelector(".live-now-row")?.hasAttribute("data-unread")).toBe(true);
  });

  test("a long title is whole in the tooltip", () => {
    const title = "long title ".repeat(18).trim();
    render(inLiveNow(block([handed("t1", "working", { title })])));
    expect(screen.getByRole("button", { name: /long title/ }).title).toBe(
      `${title}\nHanded over by ${ASKER_NAME}`,
    );
  });
});

describe("several", () => {
  const three = [
    handed("old", "finished", { since: ago(90) }),
    handed("busy", "working", { since: ago(30) }),
    handed("new", "failed", { since: ago(10) }),
  ];

  test("stand behind one closed line that counts them, those at work, and names the chat", () => {
    const onToggle = vi.fn();
    const { container } = render(inLiveNow(block(three, { onToggle })));
    expect(keys(container)).toEqual([chatRowKey(ASKER)]);
    const button = line(false);
    expect(button.textContent).toBe("3 handed over by Fix the settings page to Codex · 1 at work");
    // Seen, the chat is the row above and the agents are the logos.
    expect(button.querySelector(".sr-only")?.textContent).toBe("by Fix the settings page to Codex");
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test("the closed line still tells who helped: each agent's logo once, before the words", () => {
    const by = (id: string, provider: AgentProvider) =>
      handed(id, "finished", { who: { kind: "chat", model: null, provider } });
    render(inList(block([by("t1", "codex"), by("t2", "claude"), by("t3", "codex")])));
    const button = line(false);
    const parts = [...button.querySelectorAll(".agent-icon:not(.agent-icon-dark), .sr-only")];
    expect(parts.map((el) => el.getAttribute("src") ?? el.textContent)).toEqual([
      "/logos/agents/claude.svg",
      "/logos/agents/codex.svg",
      "by Fix the settings page to Claude Code, Codex",
    ]);
  });

  test("open, they stand under it: those at work first, then the newest", () => {
    const { container } = render(inList(block(three, { open: true })));
    expect(line(true)).toBeTruthy();
    expect(keys(container)).toEqual(["busy", "new", "old"].map(chatRowKey));
  });

  test("with none at work the line is the count alone", () => {
    render(inList(block([handed("t1", "finished"), handed("t2", null)])));
    expect(line(false).textContent).toBe("2 handed over by Fix the settings page to Codex");
  });

  test("Tab goes from the asking chat to its block", () => {
    const { container } = render(inLiveNow(block(three, { open: true })));
    const stops = [...container.querySelectorAll<HTMLElement>("button")].map((el) =>
      el === line(true)
        ? "line"
        : el.closest<HTMLElement>("[data-live-key]")?.dataset.liveKey?.replace("session:", ""),
    );
    expect(stops).toEqual([ASKER, "line", "busy", "new", "old"]);
  });
});

describe("the focus", () => {
  const two = [handed("t1", "working"), handed("t2", "finished")];
  const at = () => {
    const el = document.activeElement as HTMLElement;
    return el.closest<HTMLElement>("[data-live-key]")?.dataset.liveKey ?? el.dataset.sessionId;
  };
  const focusRow = (name: RegExp) => act(async () => screen.getByRole("button", { name }).focus());

  test("goes to the asking chat when the block closes over it, in both lists", async () => {
    for (const show of [inLiveNow, inList]) {
      const { rerender, unmount } = render(show(block(two, { open: true })));
      await focusRow(/Task t2/);
      await act(async () => rerender(show(block(two))));
      expect(at()).toBe(show === inList ? ASKER : chatRowKey(ASKER));
      unmount();
    }
  });

  test("finds the asking chat also where its row still has the key of its first part", async () => {
    const rows = [{ ...live(ASKER, ASKER_NAME), key: chatRowKey("first") }];
    const show = (under: React.ReactNode) => (
      <LiveNow groups={[{ group: "working", rows }]} nowMs={NOW} under={() => under} />
    );
    const { rerender } = render(show(block(two, { open: true })));
    await focusRow(/Task t2/);
    await act(async () => rerender(show(block(two))));
    expect(at()).toBe(chatRowKey("first"));
  });

  test("goes to the asking chat when its row leaves the block, also for a row of its own", async () => {
    const { rerender } = render(inLiveNow(block(two, { open: true })));
    await focusRow(/Task t1/);
    const own = { ...live("t1", "Task t1"), state: "needs" as const };
    await act(async () =>
      rerender(
        inLiveNow(block([handed("t2", "finished")]), "working", { group: "needs", rows: [own] }),
      ),
    );
    expect(at()).toBe(chatRowKey(ASKER));
  });

  test("goes to the asking chat when the line goes because one is left", async () => {
    const { rerender } = render(inLiveNow(block(two)));
    await act(async () => line(false).focus());
    await act(async () => rerender(inLiveNow(block([handed("t2", "finished")]))));
    expect(at()).toBe(chatRowKey(ASKER));
  });

  test("stays on the same row and the same line when the asking chat moves with its block", async () => {
    const { rerender } = render(inLiveNow(block(two, { open: true })));
    await focusRow(/Task t2/);
    await act(async () => rerender(inLiveNow(block(two, { open: true }), "done")));
    expect(at()).toBe(chatRowKey("t2"));
    await act(async () => line(true).focus());
    await act(async () => rerender(inLiveNow(block(two, { open: true }), "working")));
    expect(document.activeElement).toBe(line(true));
  });

  test("of a row of Live now that goes never lands in a block of the list below", async () => {
    const lists = (rows: LiveNowRow[]) => (
      <>
        <LiveNow groups={rows.length ? [{ group: "done", rows }] : []} nowMs={NOW} />
        <div className="rail-sessions">{inList(block([handed("t1", "finished")]))}</div>
      </>
    );
    const { rerender } = render(lists([live("gone", "Gone")]));
    await focusRow(/Gone/);
    await act(async () => rerender(lists([])));
    expect(at()).toBe("a");
  });
});

test("a chat with nothing handed over is drawn exactly as without the rule", () => {
  const plain = render(
    <LiveNow groups={[{ group: "working", rows: [live("c", "Plain")] }]} nowMs={NOW} />,
  );
  const before = plain.container.innerHTML.replace(/ aria-describedby="[^"]*"| id="[^"]*"/g, "");
  plain.unmount();
  const { container } = render(
    <LiveNow
      groups={[{ group: "working", rows: [live("c", "Plain")] }]}
      nowMs={NOW}
      under={() => null}
    />,
  );
  expect(container.innerHTML.replace(/ aria-describedby="[^"]*"| id="[^"]*"/g, "")).toBe(before);
});
