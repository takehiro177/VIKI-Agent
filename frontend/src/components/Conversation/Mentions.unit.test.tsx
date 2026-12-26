import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { UserTurn } from "./Conversation";

afterEach(cleanup);

function sent(text: string, fromAgent?: "claude") {
  const at = "2026-01-01T00:00:00Z";
  const user = { text, at, command: "", ...(fromAgent ? { fromAgent } : {}) };
  const { container } = render(<UserTurn user={user} nowMs={0} />);
  return {
    container,
    names: [...container.querySelectorAll(".mention")].map((name) => name.textContent),
  };
}

test("an agent's name after @ shows with its logo, and the words stay as sent", () => {
  const text = "@Codex write tests. これは＠Claude Codeに, then (@Codex.)\n@Codexで";
  const { container, names } = sent(text);
  expect(names).toEqual(["@Codex", "＠Claude Code", "@Codex", "@Codex"]);
  expect(container.querySelectorAll(".mention img").length).toBeGreaterThanOrEqual(4);
  expect(container.querySelector(".user-turn")?.textContent).toBe(text);
});

test.each([
  "mail user@Codex",
  "https://example.com/@Codex",
  "see @Codexes and @Codex-cli and @Codex/sdk and @Codex.md",
  "@codex and @Claude are not names",
  "run `npm i @Codex` now",
  "```\n@Codex\n```",
  "```\n@Codex never closed",
  "``@Codex`` and ``a ` @Codex b``",
  "~~~\n@Codex\n~~~",
  "~~~~\n~~~\n@Codex never closed",
])("no logo in %j", (text) => {
  expect(sent(text).names).toEqual([]);
});

test.each(["a ` b @Codex", "~~~ @Codex~~", "`a` @Codex `b`", "``a`` @Codex"])(
  "a logo beside code in %j",
  (text) => {
    expect(sent(text).names).toEqual(text.startsWith("~~~") ? [] : ["@Codex"]);
  },
);

test("a task another agent wrote shows names as plain text", () => {
  expect(sent("@Codex write tests", "claude").names).toEqual([]);
});
