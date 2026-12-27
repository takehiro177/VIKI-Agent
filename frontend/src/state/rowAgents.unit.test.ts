import { expect, test } from "vitest";
import type { ChatPart } from "../protocol";
import { agentsWords, rowAgents } from "./rowAgents";

const part = (session_id: string, provider: ChatPart["provider"]): ChatPart => ({
  session_id,
  provider,
  model: null,
});

test("a chat of one agent has one", () => {
  expect(rowAgents("claude", undefined)).toEqual(["claude"]);
  expect(rowAgents("codex", [])).toEqual(["codex"]);
});

test("the present agent comes first, then the other", () => {
  const parts = [part("a", "claude"), part("b", "codex")];
  expect(rowAgents("codex", parts)).toEqual(["codex", "claude"]);
  expect(agentsWords(["codex", "claude"])).toBe("Codex now, Claude Code before");
});

test("back to the first agent keeps each agent once, the present one first", () => {
  const parts = [part("a", "claude"), part("b", "codex"), part("a", "claude")];
  expect(rowAgents("claude", parts)).toEqual(["claude", "codex"]);
});
