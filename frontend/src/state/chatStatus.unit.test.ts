// @vitest-environment node
/**
 * chatStatus.ts: the first-match state of one chat (including Stopped, which Live now lacks, and
 * the chat on screen, which Live now hides when done), its line, `since`, turn number and askedAt.
 */
import { describe, expect, it } from "vitest";
import { chatStatus } from "./chatStatus";
import { chatLine, cutLine } from "./liveNow";
import { type Card, emptyView, type SessionView, type Turn } from "./view";

const AT = "2026-12-07T09:00:00.000Z";
const AT_MS = Date.parse(AT);
const ERROR = { code: "internal", message: "boom", recoverable: false } as const;

function turn(overrides: Partial<Turn> = {}): Turn {
  return {
    id: "t1",
    user: { text: "go", command: "", at: AT },
    blocks: [],
    status: "success",
    usage: null,
    durationMs: 0,
    history: false,
    ...overrides,
  };
}

function view(overrides: Partial<SessionView> = {}): SessionView {
  return { ...emptyView("s1"), info: null, ...overrides };
}

function question(text: string): Card {
  return {
    kind: "question",
    data: {
      tool_use_id: "q1",
      questions: [{ header: "Pick", question: text, options: [], multi_select: false }],
    },
    nativeRequest: null,
  };
}

describe("chatStatus state, first match wins", () => {
  it("is ready with no turns and nothing to say", () => {
    const status = chatStatus(view({ historyCursor: null }));
    expect(status).toEqual({ state: "ready", line: "", since: null, turn: 0, askedAt: null });
  });

  it("needs you when a card is open, even over a running turn", () => {
    const status = chatStatus(
      view({ cards: [question("Which one?")], turns: [turn({ status: "running" })] }),
    );
    expect(status.state).toBe("needs");
    expect(status.line).toBe("Which one?");
  });

  it("works while a chat it handed work to does, and says who", () => {
    const work = [{ agent: "codex" as const, title: "Add settings tests" }];
    const chat = view({ turns: [turn()] });
    expect(chatStatus(chat).state).toBe("done");
    const status = chatStatus(chat, work);
    expect(status).toMatchObject({ state: "working", since: null });
    expect(status.line).toBe("Codex works on Add settings tests");
  });

  it("works while the last turn runs", () => {
    expect(chatStatus(view({ turns: [turn({ status: "running" })] })).state).toBe("working");
  });

  it("works on background agents alone after a finished turn", () => {
    const status = chatStatus(view({ turns: [turn()], background: 2 }));
    expect(status.state).toBe("working");
    expect(status.since).toBeNull();
  });

  it("fails on a view error with no turns", () => {
    const status = chatStatus(view({ error: ERROR }));
    expect(status.state).toBe("failed");
    expect(status.line).toBe("boom");
  });

  it("fails when the last turn ended in error", () => {
    expect(chatStatus(view({ turns: [turn({ status: "error" })] })).state).toBe("failed");
  });

  it("is stopped when the last turn was cancelled", () => {
    expect(chatStatus(view({ turns: [turn({ status: "cancelled" })] })).state).toBe("stopped");
  });

  it("is done when the last turn succeeded, with no seen or unseen rule", () => {
    expect(chatStatus(view({ turns: [turn()] })).state).toBe("done");
  });

  it("looks only at the last turn", () => {
    const turns = [turn({ id: "a", status: "error" }), turn({ id: "b" })];
    expect(chatStatus(view({ turns })).state).toBe("done");
  });
});

describe("chatStatus line", () => {
  it("equals cutLine(chatLine(view)) and is cut", () => {
    const long = "x".repeat(300);
    const v = view({ cards: [question(long)] });
    expect(chatStatus(v).line).toBe(cutLine(chatLine(v)));
    expect(Array.from(chatStatus(v).line)).toHaveLength(120);
  });
});

describe("chatStatus since", () => {
  it("is running at the prompt time for a live running turn", () => {
    const status = chatStatus(view({ turns: [turn({ status: "running" })] }));
    expect(status.since).toEqual({ kind: "running", at: AT_MS });
  });

  it("is ended at prompt plus duration for done, failed and stopped", () => {
    for (const [status, state] of [
      ["success", "done"],
      ["error", "failed"],
      ["cancelled", "stopped"],
    ] as const) {
      const out = chatStatus(view({ turns: [turn({ status, durationMs: 5000 })] }));
      expect(out.state).toBe(state);
      expect(out.since).toEqual({ kind: "ended", at: AT_MS + 5000 });
    }
  });

  it("is null for a history turn, a turn with no duration or no prompt, and a CLI-started turn", () => {
    expect(chatStatus(view({ turns: [turn({ history: true, durationMs: 5 })] })).since).toBeNull();
    expect(chatStatus(view({ turns: [turn({ durationMs: 0 })] })).since).toBeNull();
    expect(chatStatus(view({ turns: [turn({ user: null, durationMs: 5 })] })).since).toBeNull();
    expect(chatStatus(view({ turns: [turn({ user: null, status: "running" })] })).since).toBeNull();
    expect(
      chatStatus(view({ turns: [turn({ history: true, status: "running" })] })).since,
    ).toBeNull();
  });

  it("is null for a view error whose last turn did not fail", () => {
    const out = chatStatus(view({ error: ERROR, turns: [turn({ durationMs: 5000 })] }));
    expect(out.state).toBe("failed");
    expect(out.since).toBeNull();
  });
});

describe("chatStatus turn and askedAt", () => {
  it("counts loaded prompts once the whole history is loaded", () => {
    const turns = [turn({ id: "a" }), turn({ id: "b", user: null }), turn({ id: "c" })];
    expect(chatStatus(view({ turns, historyCursor: null })).turn).toBe(2);
  });

  it("is null while earlier history is still to load", () => {
    expect(chatStatus(view({ turns: [turn()], historyCursor: "cursor-1" })).turn).toBeNull();
  });

  it("is null while the first history page is loading, even with no turns yet", () => {
    const loading = view({ historyCursor: undefined, historyLoading: true });
    expect(chatStatus(loading).turn).toBeNull();
    expect(chatStatus(view({ historyCursor: undefined })).turn).toBeNull();
    expect(chatStatus(view({ historyCursor: null, historyRequestId: "r1" })).turn).toBeNull();
  });

  it("is null after a failed history page, whose cursor closes the chain without the whole story", () => {
    const failed = view({
      turns: [turn()],
      historyCursor: null,
      historyError: "unavailable",
    });
    expect(chatStatus(failed).turn).toBeNull();
  });

  it("counts for a new chat with nothing run: no older page, nothing pending", () => {
    expect(chatStatus(view({ historyCursor: null })).turn).toBe(0);
    expect(chatStatus(view({ historyCursor: null, truncated: true })).turn).toBeNull();
  });

  it("reads askedAt from the last turn's prompt only when that turn asked", () => {
    const earlier = turn({
      id: "a",
      asked: true,
      user: { text: "a", command: "", at: "2026-12-07T08:00:00.000Z" },
    });
    expect(chatStatus(view({ turns: [earlier, turn()] })).askedAt).toBeNull();
    expect(chatStatus(view({ turns: [earlier, turn({ asked: true })] })).askedAt).toBe(AT);
    expect(chatStatus(view({ turns: [turn({ asked: true, user: null })] })).askedAt).toBeNull();
  });

  it("keeps askedAt on a running turn after its card is answered", () => {
    const status = chatStatus(
      view({ cards: [], turns: [turn({ status: "running", asked: true })] }),
    );
    expect(status.state).toBe("working");
    expect(status.askedAt).toBe(AT);
  });
});
