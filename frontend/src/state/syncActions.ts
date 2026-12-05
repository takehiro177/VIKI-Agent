import type { PushJson, ReviewApi } from "../clients/code/reviewApi";
import type { SyncApi, UpdateJson } from "../clients/code/syncApi";

export type SyncKind = "update" | "pull" | "sync" | "push" | "abort";
export interface SyncApis {
  sync: Pick<SyncApi, "update" | "abort">;
  review: Pick<ReviewApi, "push">;
}
/** What the server needs to act on one worktree; `remote` and `branch` are used by push and sync. */
export interface SyncTarget {
  workspaceId: string;
  worktreeId: string;
  policyRevision: number;
  rootPhysicalId: string;
  headOid: string;
  remote: string;
  branch: string;
}
export type SyncResult =
  | {
      ok: true;
      kind: SyncKind;
      /** The worktree's head after the action. */
      headOid: string;
      update?: UpdateJson;
      push?: PushJson;
    }
  | {
      ok: false;
      kind: SyncKind;
      code: string;
      step: "update" | "push" | "abort";
      /** Sync's pull, once it went through and only the push was refused. */
      update?: UpdateJson;
    };

const codeOf = (error: unknown): string =>
  error instanceof Error && "code" in error && typeof error.code === "string" && error.code
    ? error.code
    : "unavailable";

/** Runs one git action from the worktree page or a row; sync is pull, then push of the pulled head. */
export async function runSyncAction(
  apis: SyncApis,
  target: SyncTarget,
  kind: SyncKind,
): Promise<SyncResult> {
  const base = { policy_revision: target.policyRevision, root_physical_id: target.rootPhysicalId };
  const push = (headOid: string) =>
    apis.review.push(target.workspaceId, {
      ...base,
      remote: target.remote,
      branch: target.branch,
      head_oid: headOid,
    });
  let step: "update" | "push" | "abort" = kind === "abort" ? "abort" : "update";
  let pulled: UpdateJson | undefined;
  try {
    if (kind === "abort") {
      const done = await apis.sync.abort(target.worktreeId, { ...base, head_oid: target.headOid });
      return { ok: true, kind, headOid: done.head_oid };
    }
    if (kind === "push") {
      step = "push";
      return { ok: true, kind, headOid: target.headOid, push: await push(target.headOid) };
    }
    const update = await apis.sync.update(target.worktreeId, {
      ...base,
      head_oid: target.headOid,
      source: kind === "update" ? "base" : "remote",
    });
    if (kind !== "sync" || update.outcome === "conflict")
      return { ok: true, kind, headOid: update.head_oid, update };
    step = "push";
    pulled = update;
    return { ok: true, kind, headOid: update.head_oid, update, push: await push(update.head_oid) };
  } catch (error) {
    return {
      ok: false,
      kind,
      code: codeOf(error),
      step,
      ...(pulled && step === "push" ? { update: pulled } : {}),
    };
  }
}
