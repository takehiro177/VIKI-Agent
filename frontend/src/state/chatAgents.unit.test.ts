import { expect, test } from "vitest";
import { sessionRow } from "../accept/m3b/fakes";
import type { SessionRootJson } from "../clients/code/rootsApi";
import { continuationPlace, sessionAgent } from "./chatAgents";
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

test("a known worktree remains the destination and a chat with extra roots needs a choice", () => {
  const view = emptyView(SESSION);
  const roots = { ...ROOTS, roots: new Map([[SESSION, ROOT]]) };
  expect(continuationPlace(view, roots, true)).toEqual({ kind: "project", root: ROOT });
  const shared = { ...ROOT, additional_workspace_ids: ["another-project"] };
  expect(continuationPlace(view, { ...roots, roots: new Map([[SESSION, shared]]) }, true)).toEqual({
    kind: "multiple_folders",
  });
});

test("newly shared projects affect vault switches only", () => {
  const view = emptyView(SESSION);
  expect(continuationPlace(view, ROOTS, true, true)).toEqual({ kind: "multiple_folders" });
  for (const root of [ROOT, { ...ROOT, worktree_id: null }]) {
    const roots = { ...ROOTS, roots: new Map([[SESSION, root]]) };
    expect(continuationPlace(view, roots, true, true)).toEqual({ kind: "project", root });
  }
});
