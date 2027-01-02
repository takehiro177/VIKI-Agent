import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { sessionRow } from "../accept/m3b/fakes";
import type { SessionRootJson } from "../clients/code/rootsApi";
import {
  CHAT_CAPABILITIES,
  continuationPlace,
  defaultMode,
  hasOwnAccount,
  sessionAgent,
  useAgentDrafts,
} from "./chatAgents";
import type { RootsSnapshot } from "./sessionRoots";
import { emptyView } from "./view";

const SESSION = "chat";
const ROOT: SessionRootJson = { session_id: SESSION, workspace_id: "project", worktree_id: "tree" };
const ROOTS: RootsSnapshot = { roots: new Map(), worktrees: [], loaded: true, rootsComplete: true };

test("the bound agent takes precedence when reopening a listed chat", () => {
  const listed = [sessionRow({ session_id: SESSION, provider: "claude" })];
  expect(sessionAgent(SESSION, undefined, listed)).toBe("claude");
  expect(sessionAgent(SESSION, { ...emptyView(SESSION), provider: "codex" }, listed)).toBe("codex");
  expect(sessionAgent("missing", undefined, listed)).toBe("claude");
});

test("an absent source root means the vault only after root coverage is established", () => {
  const view = emptyView(SESSION);
  expect(continuationPlace(view, ROOTS, true)).toEqual({ kind: "vault" });
  const partial = { ...ROOTS, rootsComplete: false };
  expect(continuationPlace(view, partial, true)).toEqual({ kind: "unavailable" });
  expect(continuationPlace(view, partial, false)).toEqual({ kind: "vault" });
});

test("a continuation retains the primary worktree and its additional roots", () => {
  const view = emptyView(SESSION);
  const roots = { ...ROOTS, roots: new Map([[SESSION, ROOT]]) };
  expect(continuationPlace(view, roots, true)).toEqual({ kind: "project", root: ROOT });
  const shared = { ...ROOT, additional_workspace_ids: ["another-project"] };
  expect(continuationPlace(view, { ...roots, roots: new Map([[SESSION, shared]]) }, true)).toEqual({
    kind: "project",
    root: shared,
  });
});

test("the server resolves shared projects without changing the primary folder", () => {
  const view = emptyView(SESSION);
  expect(continuationPlace(view, ROOTS, true)).toEqual({ kind: "vault" });
  for (const root of [ROOT, { ...ROOT, worktree_id: null }]) {
    const roots = { ...ROOTS, roots: new Map([[SESSION, root]]) };
    expect(continuationPlace(view, roots, true)).toEqual({ kind: "project", root });
  }
});

test("changing a draft's agent keeps the Codex model and effort until the draft is forgotten", () => {
  const { result, unmount } = renderHook(() =>
    useAgentDrafts("claude", { "chat.codex_model": "default" }),
  );
  act(() => {
    result.current.choose("one", "codex");
    result.current.model("one", "codex", "custom", ["high"]);
    result.current.effort("one", "codex", "high");
  });
  act(() => result.current.choose("one", "claude"));
  expect(result.current.agent("one")).toBe("claude");
  expect(result.current.pick("two", "codex")).toEqual({ model: "default" });
  act(() => result.current.choose("one", "codex"));
  expect(result.current.pick("one", "codex")).toEqual({ model: "custom", effort: "high" });
  act(() => result.current.forget("one"));
  expect(result.current.pick("one", "codex")).toEqual({ model: "default" });
  expect(result.current.agent("one")).toBe("claude");
  unmount();
});

test.each([
  ["claude", undefined, "default", undefined],
  ["claude", "plan", "plan", undefined],
  ["claude", "other", "other", undefined],
  ["claude", false, "default", undefined],
  ["copilot", undefined, "ask", "ask"],
  ["copilot", "accept_edits", "accept_edits", "accept_edits"],
  ["copilot", "auto_review", "ask", "ask"],
  ["copilot", "full_access", "full_access", undefined],
  ["codex", undefined, "full_access", undefined],
  ["codex", "full_access", "full_access", undefined],
  ["codex", "auto_review", "auto_review", "auto_review"],
  ["codex", "other", "ask", "ask"],
  ["codex", "plan", "ask", "ask"],
  ["codex", "toString", "ask", "ask"],
  ["codex", null, "ask", "ask"],
] as const)("a %s draft with saved mode %s", (agent, saved, shown, requested) => {
  const settings = { [CHAT_CAPABILITIES[agent].defaults.mode]: saved };
  const { result } = renderHook(() => useAgentDrafts(agent, settings));
  expect(defaultMode(agent, saved)).toBe(shown);
  expect(result.current.shownMode(SESSION, agent)).toBe(shown);
  expect(result.current.requestedMode(SESSION, agent)).toBe(requested);
});

test("only a picked Full access is requested, and only for its own agent", () => {
  const { result } = renderHook(() => useAgentDrafts("claude"));
  act(() => {
    result.current.mode(SESSION, "codex", "full_access");
    result.current.mode(SESSION, "claude", "plan");
  });
  expect(result.current.holds(SESSION)).toBe(true);
  expect(result.current.shownMode(SESSION, "codex")).toBe("full_access");
  expect(result.current.requestedMode(SESSION, "codex")).toBe("full_access");
  expect(result.current.requestedMode(SESSION, "claude")).toBe("plan");
  act(() => result.current.forget(SESSION));
  expect(result.current.holds(SESSION)).toBe(false);
  expect(result.current.requestedMode(SESSION, "codex")).toBeUndefined();
});

const { ownAccount } = CHAT_CAPABILITIES.claude;
afterEach(() => {
  Object.assign(CHAT_CAPABILITIES.claude, { ownAccount });
});

test("account picks stay with the chosen agent and keep the defaults from that moment", () => {
  Object.assign(CHAT_CAPABILITIES.claude, { ownAccount: true });
  const { result, rerender } = renderHook(
    (model: string) =>
      useAgentDrafts("claude", {
        "chat.default_model": model,
        "chat.default_effort": "low",
        "chat.codex_model": "second",
        "chat.codex_effort": "high",
      }),
    { initialProps: "first" },
  );
  const first = "claude";
  if (!hasOwnAccount(first)) throw new Error("Expected an account");
  act(() => result.current.choose(SESSION, first));
  rerender("changed");
  act(() => result.current.choose(SESSION, "codex"));
  expect(result.current.pick(SESSION, first)).toEqual({ model: "first", effort: "low" });
  expect(result.current.pick(SESSION, "codex")).toEqual({ model: "second", effort: "high" });
  act(() => {
    result.current.model(SESSION, first, "custom", ["low"]);
    result.current.effort(SESSION, "codex", "max");
  });
  expect(result.current.pick(SESSION, first)).toEqual({ model: "custom", effort: "low" });
  expect(result.current.pick(SESSION, "codex")).toEqual({ model: "second", effort: "max" });
});
