// @vitest-environment node
import { expect, test, vi } from "vitest";
import type { ReviewApi } from "../clients/code/reviewApi";
import { ReviewApiError } from "../clients/code/reviewApi";
import type { SyncApi } from "../clients/code/syncApi";
import { SyncApiError } from "../clients/code/syncApi";
import { runSyncAction, type SyncTarget } from "./syncActions";

const OID = "a".repeat(40);
const NEW = "b".repeat(40);
const target: SyncTarget = {
  workspaceId: "ws",
  worktreeId: "wt",
  policyRevision: 3,
  rootPhysicalId: "1:2",
  headOid: OID,
  remote: "origin",
  branch: "viki/x",
};
const merged = {
  outcome: "merged",
  head_oid: NEW,
  fetched: true,
  source: "origin/viki/x",
} as const;

function apis(over: { update?: unknown; push?: unknown; abort?: unknown } = {}) {
  const update = vi.fn(async (_id: string, _body: object) => over.update ?? merged);
  const push = vi.fn(
    async (_id: string, _body: object) => over.push ?? { outcome: "pushed", remote_oid: NEW },
  );
  const abort = vi.fn(
    async (_id: string, _body: object) => over.abort ?? { outcome: "aborted", head_oid: OID },
  );
  return {
    update,
    push,
    abort,
    apis: {
      sync: { update, abort } as unknown as SyncApi,
      review: { push } as unknown as ReviewApi,
    },
  };
}

test("update merges from the base", async () => {
  const a = apis();
  expect(await runSyncAction(a.apis, target, "update")).toEqual({
    ok: true,
    kind: "update",
    headOid: NEW,
    update: merged,
  });
  expect(a.update).toHaveBeenCalledWith("wt", {
    policy_revision: 3,
    root_physical_id: "1:2",
    head_oid: OID,
    source: "base",
  });
  expect(a.push).not.toHaveBeenCalled();
});

test("pull merges from the branch's own remote copy", async () => {
  const a = apis();
  const result = await runSyncAction(a.apis, target, "pull");
  expect(result).toMatchObject({ ok: true, kind: "pull", headOid: NEW });
  expect(a.update.mock.calls[0]?.[1]).toMatchObject({ source: "remote" });
});

test("push sends the target head to the remote branch", async () => {
  const a = apis();
  expect(await runSyncAction(a.apis, target, "push")).toEqual({
    ok: true,
    kind: "push",
    headOid: OID,
    push: { outcome: "pushed", remote_oid: NEW },
  });
  expect(a.push).toHaveBeenCalledWith("ws", {
    policy_revision: 3,
    root_physical_id: "1:2",
    remote: "origin",
    branch: "viki/x",
    head_oid: OID,
  });
  expect(a.update).not.toHaveBeenCalled();
});

test("sync pulls, then pushes the merged head", async () => {
  const a = apis();
  const result = await runSyncAction(a.apis, target, "sync");
  expect(result).toMatchObject({ ok: true, kind: "sync", headOid: NEW, update: merged });
  expect(result.ok && result.push).toEqual({ outcome: "pushed", remote_oid: NEW });
  expect(a.update.mock.invocationCallOrder[0]).toBeLessThan(
    a.push.mock.invocationCallOrder[0] ?? 0,
  );
  expect(a.push.mock.calls[0]?.[1]).toMatchObject({ head_oid: NEW });
});

test("sync pushes the unchanged head when the pull was up to date", async () => {
  const a = apis({ update: { ...merged, outcome: "up_to_date", head_oid: OID } });
  await runSyncAction(a.apis, target, "sync");
  expect(a.push.mock.calls[0]?.[1]).toMatchObject({ head_oid: OID });
});

test("sync stops at a conflict and does not push", async () => {
  const a = apis({ update: { ...merged, outcome: "conflict", conflicts: 2, head_oid: OID } });
  const result = await runSyncAction(a.apis, target, "sync");
  expect(result).toMatchObject({ ok: true, kind: "sync", headOid: OID });
  expect(result.ok && result.update?.outcome).toBe("conflict");
  expect(result.ok && result.push).toBeUndefined();
  expect(a.push).not.toHaveBeenCalled();
});

test("abort sends the head and returns the restored head", async () => {
  const a = apis({ abort: { outcome: "aborted", head_oid: NEW } });
  expect(await runSyncAction(a.apis, target, "abort")).toEqual({
    ok: true,
    kind: "abort",
    headOid: NEW,
  });
  expect(a.abort).toHaveBeenCalledWith("wt", {
    policy_revision: 3,
    root_physical_id: "1:2",
    head_oid: OID,
  });
});

test("a refusal comes back as its code, naming the step that failed", async () => {
  const a = apis();
  a.update.mockRejectedValueOnce(new SyncApiError("dirty_worktree"));
  expect(await runSyncAction(a.apis, target, "update")).toEqual({
    ok: false,
    kind: "update",
    code: "dirty_worktree",
    step: "update",
  });

  const b = apis();
  b.push.mockRejectedValueOnce(new ReviewApiError("push_failed"));
  expect(await runSyncAction(b.apis, target, "sync")).toEqual({
    ok: false,
    kind: "sync",
    code: "push_failed",
    step: "push",
    update: merged,
  });

  const c = apis();
  c.abort.mockRejectedValueOnce(new Error("boom"));
  expect(await runSyncAction(c.apis, target, "abort")).toMatchObject({
    ok: false,
    code: "unavailable",
  });
});

test("a failed pull in sync never reaches the push", async () => {
  const a = apis();
  a.update.mockRejectedValueOnce(new SyncApiError("source_missing"));
  const result = await runSyncAction(a.apis, target, "sync");
  expect(result).toMatchObject({ ok: false, code: "source_missing", step: "update" });
  expect(a.push).not.toHaveBeenCalled();
});

test("a push refused after sync's pull keeps the pull's result for the words", async () => {
  const a = apis();
  a.push.mockRejectedValueOnce(new ReviewApiError("push_rejected"));
  const result = await runSyncAction(a.apis, target, "sync");
  expect(result).toMatchObject({ ok: false, kind: "sync", code: "push_rejected", step: "push" });
  expect(result.ok ? null : result.update?.source).toBeTruthy();
});
