// @vitest-environment node
import { expect, test } from "vitest";
import { shellRows } from "./backgroundShells";
import { emptyView, type SessionView } from "./view";

function view(sessionId: string, overrides: Partial<SessionView> = {}): SessionView {
  return { ...emptyView(sessionId), ...overrides };
}

function withoutShells(source: SessionView): SessionView {
  const { backgroundShells: _dropped, ...rest } = source;
  return rest;
}

function shell(blockId: string, description: string, startedAt: string) {
  return { block_id: blockId, description, started_at: startedAt };
}

test("lists every open chat's shells, oldest first, ties by key", () => {
  const rows = shellRows({
    b: view("b", {
      backgroundShells: [
        shell("t2", "npm run dev", "2026-12-07T09:10:00.000Z"),
        shell("t1", "tail -f log", "2026-12-07T09:00:00.000Z"),
      ],
    }),
    a: view("a", { backgroundShells: [shell("t3", "pytest -x", "2026-12-07T09:10:00.000Z")] }),
  });
  expect(rows.map((row) => row.key)).toEqual(["shell:b:t1", "shell:a:t3", "shell:b:t2"]);
  expect(rows[0]).toEqual({
    key: "shell:b:t1",
    sessionId: "b",
    blockId: "t1",
    command: "tail -f log",
    startedAt: Date.parse("2026-12-07T09:00:00.000Z"),
  });
});

test("skips a closed chat, and a chat without the field reads as none", () => {
  const rows = shellRows({
    gone: view("gone", {
      closed: true,
      backgroundShells: [shell("t1", "npm run dev", "2026-12-07T09:00:00.000Z")],
    }),
    plain: withoutShells(emptyView("plain")),
  });
  expect(rows).toEqual([]);
});

test("an empty description reads as Background command; an unreadable start is null and sorts last", () => {
  const rows = shellRows({
    s: view("s", {
      backgroundShells: [
        shell("t1", "", "not a date"),
        shell("t2", "make watch", "2026-12-07T09:00:00.000Z"),
      ],
    }),
  });
  expect(rows.map((row) => row.blockId)).toEqual(["t2", "t1"]);
  expect(rows[1]).toMatchObject({ command: "Background command", startedAt: null });
});
