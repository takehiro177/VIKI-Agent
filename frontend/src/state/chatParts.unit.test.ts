// @vitest-environment node
import { describe, expect, test } from "vitest";
import type { AgentProvider, ChatPart } from "../protocol";
import { chatTurns, keepParts } from "./chatParts";
import { emptyView, type SessionView, type Turn } from "./view";

const CLAUDE = "claude-session";
const CODEX = "codex-session";

function part(session_id: string, model: string | null = null): ChatPart {
  const provider: AgentProvider = session_id === CODEX ? "codex" : "claude";
  return { session_id, provider, model };
}

/** `mark`: the message changed the agent. */
function turn(id: string, mark = false): Turn {
  return {
    id,
    user: { text: id, command: "", at: `at ${id}` },
    blocks: [],
    status: "success",
    usage: null,
    durationMs: 0,
    history: true,
    ...(mark ? { earlier: { messages: [], left_out: 0 } } : {}),
  };
}

function view(sessionId: string, turns: Turn[], more: Partial<SessionView> = {}): SessionView {
  return { ...emptyView(sessionId), synced: true, historyCursor: null, turns, ...more };
}

const sessions = (...views: SessionView[]) =>
  Object.fromEntries(views.map((item) => [item.sessionId, item]));
const texts = (turns: readonly Turn[]) => turns.map((item) => item.user?.text);

const CHANGED = [part(CLAUDE), part(CODEX, "gpt")];
const BACK = [part(CLAUDE), part(CODEX), part(CLAUDE)];

test("a chat of one part passes through as it is", () => {
  const turns = [turn("a"), turn("b", true)];
  const chat = chatTurns([part(CLAUDE)], sessions(view(CLAUDE, turns, { historyCursor: "older" })));
  expect(chat.turns).toBe(turns);
  expect(chat.starts.size).toBe(0);
  expect(chat.next).toEqual({ sessionId: CLAUDE, lease: false });
});

describe("a chat of two parts", () => {
  const first = [turn("a"), turn("b")];
  const second = [turn("c", true), turn("d")];

  test("shows the first part above the second, with the change between them", () => {
    const chat = chatTurns(CHANGED, sessions(view(CLAUDE, first), view(CODEX, second)));
    expect(texts(chat.turns)).toEqual(["a", "b", "c", "d"]);
    expect([...chat.starts]).toEqual([
      ["c", { change: { from: "claude", to: "codex", model: "gpt" }, lost: [], cut: false }],
    ]);
    expect(chat.next).toBeNull();
    // The newest part's turns are the session's own. The others say whose they are.
    expect(chat.turns.slice(2)).toEqual(second);
    expect(chat.turns[2]).toBe(second[0]);
    expect(chat.turns[0]?.part).toEqual({ sessionId: CLAUDE, provider: "claude" });
    expect(chat.turns[0]?.id).toBe(`${CLAUDE}:a`);
  });

  test("keeps the turns' objects while the newest part goes on", () => {
    const before = chatTurns(CHANGED, sessions(view(CLAUDE, first), view(CODEX, second)));
    const more = [...second, turn("e")];
    const after = chatTurns(CHANGED, sessions(view(CLAUDE, first), view(CODEX, more)));
    expect(after.turns).toHaveLength(5);
    for (const [index, item] of before.turns.entries()) expect(after.turns[index]).toBe(item);
  });

  test("asks for the first part once the second is there from its start", () => {
    const loading = view(CODEX, [turn("d")], { historyCursor: "older" });
    const half = chatTurns(CHANGED, sessions(view(CLAUDE, first), loading));
    // The first part is here, but not what lies between them: it would stand in the wrong place.
    expect(texts(half.turns)).toEqual(["d"]);
    expect(half.starts.size).toBe(0);
    expect(half.next).toEqual({ sessionId: CODEX, lease: false });

    const whole = chatTurns(CHANGED, sessions(view(CODEX, second, { historyCursor: "older" })));
    expect(texts(whole.turns)).toEqual(["c", "d"]);
    expect([...whole.starts.keys()]).toEqual(["c"]);
    expect(whole.next).toEqual({ sessionId: CLAUDE, lease: true });
  });

  test("shows the end of a first part that is half loaded, and asks for the rest of it", () => {
    const half = view(CLAUDE, [turn("b")], { historyCursor: "older" });
    const chat = chatTurns(CHANGED, sessions(half, view(CODEX, second)));
    expect(texts(chat.turns)).toEqual(["b", "c", "d"]);
    expect(chat.top).toBe(CLAUDE);
    expect(chat.next).toEqual({ sessionId: CLAUDE, lease: false });
  });

  test("waits while a part loads, and at one that must be asked for again", () => {
    const opening = view(CLAUDE, [], { historyCursor: undefined, historyLoading: true });
    const chat = chatTurns(CHANGED, sessions(opening, view(CODEX, second)));
    expect(chat).toMatchObject({ top: CLAUDE, loading: true, next: null });
    expect([...chat.starts.values()]).toMatchObject([{ lost: [] }]);

    const busy = { ...opening, historyLoading: false, historyError: "busy" as const };
    const stopped = chatTurns(CHANGED, sessions(busy, view(CODEX, second)));
    expect(stopped).toMatchObject({ top: CLAUDE, loading: false, next: null });
  });

  test.each([
    ["is gone", { historyError: "transcript_missing" }],
    ["cannot be opened", { openRefused: "unavailable", historyCursor: undefined }],
  ] as const)("says so in place of a first part that %s", (_name, state) => {
    const chat = chatTurns(CHANGED, sessions(view(CLAUDE, [], state), view(CODEX, second)));
    expect(texts(chat.turns)).toEqual(["c", "d"]);
    expect(chat.starts.get("c")).toMatchObject({ lost: [null] });
    expect(chat.next).toBeNull();
  });

  test("draws the change below the first part while the second has no turn", () => {
    const chat = chatTurns(CHANGED, sessions(view(CLAUDE, first), view(CODEX, [])));
    expect(texts(chat.turns)).toEqual(["a", "b"]);
    expect(chat.tail).toMatchObject({ change: { from: "claude", to: "codex", model: "gpt" } });
  });
});

describe("a chat that went back to its first agent", () => {
  const own = [turn("a"), turn("b"), turn("e", true), turn("f")];
  const other = [turn("c", true), turn("d")];

  test("draws one session in two places", () => {
    const chat = chatTurns(BACK, sessions(view(CLAUDE, own), view(CODEX, other)));
    expect(texts(chat.turns)).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect([...chat.starts.keys()]).toEqual([`${CODEX}:c`, "e"]);
    expect(new Set(chat.turns.map((item) => item.id)).size).toBe(6);
  });

  test("counts the session's stretches from its end while its start is not loaded", () => {
    const loaded = view(CLAUDE, own.slice(1), { historyCursor: "older" });
    const chat = chatTurns(BACK, sessions(loaded, view(CODEX, other)));
    expect(texts(chat.turns)).toEqual(["b", "c", "d", "e", "f"]);
    expect(chat.next).toEqual({ sessionId: CLAUDE, lease: false });
  });

  test("a saved id that two sessions share stays unique in the chat", () => {
    const same = (item: Turn, id: string): Turn => ({ ...item, id });
    const chat = chatTurns(
      BACK,
      sessions(
        view(
          CLAUDE,
          own.map((item, index) => same(item, `h-start-${index}`)),
        ),
        view(
          CODEX,
          other.map((item, index) => same(item, `h-start-${index}`)),
        ),
      ),
    );
    expect(new Set(chat.turns.map((item) => item.id)).size).toBe(6);
  });

  test("bridges a middle part that is gone, and still shows the one before it", () => {
    const gone = view(CODEX, [], { historyError: "transcript_missing" });
    const chat = chatTurns(BACK, sessions(view(CLAUDE, own), gone));
    expect(texts(chat.turns)).toEqual(["a", "b", "e", "f"]);
    expect(chat.starts.get("e")).toEqual({
      change: { from: "codex", to: "claude", model: null },
      lost: [{ from: "claude", to: "codex", model: null }],
      cut: false,
    });
  });

  test("says when the start of a part cannot be read", () => {
    const cut = view(CODEX, [turn("d")], { historyError: "tail_budget" });
    const chat = chatTurns(BACK, sessions(view(CLAUDE, own), cut));
    expect(texts(chat.turns)).toEqual(["a", "b", "d", "e", "f"]);
    expect(chat.starts.get(`${CODEX}:d`)).toMatchObject({ cut: true });
  });

  test("an older change inside the first part stays where it is", () => {
    // A branch of a chat holds marks that this chat's record does not know.
    const branch = [turn("x"), turn("y", true), ...own.slice(2)];
    const chat = chatTurns(BACK, sessions(view(CLAUDE, branch), view(CODEX, other)));
    expect(texts(chat.turns)).toEqual(["x", "y", "c", "d", "e", "f"]);
    expect(chat.starts.has(`${CLAUDE}:y`)).toBe(false);
  });
});

describe("a part whose session this window closed", () => {
  const live = [turn("a"), turn("b"), { ...turn("n"), history: false }];
  const second = [turn("c", true)];

  test("stays as it was on screen", () => {
    const kept = [{ turns: live, whole: true }];
    const chat = chatTurns(CHANGED, sessions(view(CODEX, second)), kept);
    expect(texts(chat.turns)).toEqual(["a", "b", "n", "c"]);
    expect(chat.next).toBeNull();
    // Reading the session again, for a later part of it, does not draw it anew.
    const again = chatTurns(
      CHANGED,
      sessions(view(CODEX, second), view(CLAUDE, [turn("other read")])),
      kept,
    );
    expect(again.turns[0]).toBe(chat.turns[0]);
    expect(again.turns).toHaveLength(4);
  });

  test("keeps every place its session has in the chat", () => {
    const own = view(CLAUDE, [...live, turn("e", true)]);
    const kept = keepParts(BACK, own, []);
    expect(kept.map((item) => item && texts(item.turns))).toEqual([
      ["a", "b", "n"],
      undefined,
      ["e"],
    ]);
    const again = [...BACK, part(CODEX)];
    const other = view(CODEX, [...second, turn("g", true)]);
    const before = chatTurns(again, sessions(own, other));
    const after = chatTurns(again, sessions(other), kept);
    expect(texts(after.turns)).toEqual(["a", "b", "n", "c", "e", "g"]);
    for (const [index, item] of after.turns.entries()) expect(before.turns[index]).toBe(item);
  });

  test("goes on upwards with what its session holds before it", () => {
    const kept = [{ turns: live, whole: false }];
    const closed = chatTurns(CHANGED, sessions(view(CODEX, second)), kept);
    expect(texts(closed.turns)).toEqual(["a", "b", "n", "c"]);
    expect(closed.next).toEqual({ sessionId: CLAUDE, lease: true });

    // Read again: other ids and objects for the same messages, and older ones before them.
    const read = [turn("z"), turn("a"), turn("b"), turn("n")].map((item, index) => ({
      ...item,
      id: `h-1-${index}`,
    }));
    const half = view(CLAUDE, read.slice(2), { historyCursor: "older" });
    const reading = chatTurns(CHANGED, sessions(view(CODEX, second), half), kept);
    expect(texts(reading.turns)).toEqual(["a", "b", "n", "c"]);
    expect(reading.next).toEqual({ sessionId: CLAUDE, lease: false });

    const open = chatTurns(CHANGED, sessions(view(CODEX, second), view(CLAUDE, read)), kept);
    expect(texts(open.turns)).toEqual(["z", "a", "b", "n", "c"]);
    expect(open.turns[1]).toBe(closed.turns[0]);
    expect(open.next).toBeNull();
  });

  test("finds its place by the words too, for Codex can save a message without its time", () => {
    const untimed = ["z", "a", "b"].map((id) => ({
      ...turn(id),
      user: { text: id, command: "", at: "" },
    }));
    const kept = [{ turns: untimed.slice(1), whole: false }];
    const read = view(
      CLAUDE,
      untimed.map((item) => ({ ...item })),
    );
    const chat = chatTurns(CHANGED, sessions(view(CODEX, second), read), kept);
    expect(texts(chat.turns)).toEqual(["z", "a", "b", "c"]);
  });
});
