import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { sessionRow } from "../accept/m3b/fakes";
import type { SessionRootJson } from "../clients/code/rootsApi";
import { continuationPlace, sessionAgent, useAgentDrafts } from "./chatAgents";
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
    result.current.model("one", "custom", ["high"]);
    result.current.effort("one", "high");
  });
  act(() => result.current.choose("one", "claude"));
  expect(result.current.agent("one")).toBe("claude");
  expect(result.current.codexPick("two")).toEqual({ model: "default" });
  act(() => result.current.choose("one", "codex"));
  expect(result.current.codexPick("one")).toEqual({ model: "custom", effort: "high" });
  act(() => result.current.forget("one"));
  expect(result.current.codexPick("one")).toEqual({ model: "default" });
  expect(result.current.agent("one")).toBe("claude");
  unmount();
});
