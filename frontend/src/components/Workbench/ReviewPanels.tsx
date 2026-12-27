import { useEffect, useId, useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import {
  type IntegrationJson,
  type ReviewApi,
  ReviewApiError,
  type ReviewChange,
  type ReviewKind,
} from "../../clients/code/reviewApi";
import { t } from "../../i18n/t";
import { PullRequest, type ReviewPulls } from "./PullRequest";
import { rootRefusal } from "./rootRefusal";

const IN_PROGRESS =
  "A merge, rebase, cherry-pick or revert is in progress here. Finish it in a terminal first.";
const DETACHED = "No branch is checked out here (detached HEAD). Commit in a terminal.";
const DRIVE_UNSUPPORTED =
  "This folder's drive doesn't support commit, integrate and push from VIKI.";
const NO_REMOTE = "This branch has no remote, and there is no origin.";
const REMOTE_UNSUPPORTED =
  "This remote pushes somewhere other than it fetches from, or to several places. Push in a terminal.";
const STALE_REVIEW = "This changed since you reviewed it. Refresh and review again.";
const CANNOT_USE_FILE = "VIKI can't use this file.";
// The codes the review, commit, integrate and push routes add to the roots routes' own;
// anything else is `rootRefusal`'s.
const REFUSALS: Record<string, string> = {
  stale_review: STALE_REVIEW,
  stale_base: "The folder's branch moved since you reviewed it. Refresh and review again.",
  unrelated_staged:
    "Git already has other files staged here. Commit or unstage them in a terminal first.",
  in_progress: IN_PROGRESS,
  detached_head: DETACHED,
  detached_target: "The folder has no branch checked out.",
  identity_missing:
    "Git doesn't know your name and email. Run git config --global user.name and git config --global user.email in a terminal, then try again.",
  commit_refused:
    "Git or a hook refused the commit, and the selected files stay staged. Run git commit in a terminal to see why.",
  unsupported_path: "A selected file can't be committed from VIKI. Refresh and review again.",
  too_many_paths: "Commit at most 200 files at a time.",
  invalid_message: "Write a commit message of up to 4,000 characters.",
  checkout_busy: "A chat is working in this folder. Try again once it stops.",
  dirty_target:
    "The folder has uncommitted changes to tracked files. Commit or discard them first.",
  not_fast_forward:
    "The folder's branch has moved on, so this can't fast-forward. Merge or rebase in a terminal.",
  up_to_date: "Nothing to integrate.",
  unsupported_change: "These commits change files VIKI can't review. Integrate in a terminal.",
  merge_refused:
    "Git refused the fast-forward, so nothing changed. An untracked file may be in the way.",
  merge_failed: "The fast-forward stopped partway. Check the folder with git status in a terminal.",
  push_rejected:
    "Git, a hook or the remote refused the push. Run git push in a terminal to see why.",
  push_failed: "VIKI could not reach the remote. Try again later.",
  no_remote: NO_REMOTE,
  remote_unsupported: REMOTE_UNSUPPORTED,
  unsupported_branch: "VIKI can't use this branch name. Use a terminal.",
  worktree_moved: "This worktree changed. Refresh and try again.",
  unknown_worktree: "This worktree is gone. Choose another checkout.",
  unsupported_filesystem: DRIVE_UNSUPPORTED,
  private_path: CANNOT_USE_FILE,
  invalid_path: CANNOT_USE_FILE,
};

/** The words for a refusal code from the review routes; the roots routes' codes are theirs. */
export function reviewRefusal(code: string): string {
  return (Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : undefined) ?? rootRefusal(code);
}

/** The words when a commit, an integration or a push was refused, or its answer never came: the
 * server finishes what it began. */
export function actionRefusal(code: string): string {
  return code === "unavailable" ? t("projects.sync.no_answer") : reviewRefusal(code);
}

const KINDS: Record<ReviewKind, string> = {
  text: "",
  binary: "Binary file: commit it in a terminal.",
  symlink: "Link: commit it in a terminal.",
  submodule: "Submodule: commit it in a terminal.",
  nested_repository: "A separate repository inside this folder: VIKI does not commit it.",
  filtered: "Git LFS or another filter handles this file: commit it in a terminal.",
  private: "Private file: VIKI does not show or commit it.",
  too_large: "Too large to review in VIKI: commit it in a terminal.",
  unmerged: "Unmerged: resolve it in a terminal.",
  unsupported_name: "VIKI can't handle this file name: commit it in a terminal.",
  other: "Git's index and this folder disagree about this file: fix it in a terminal.",
};
const CHANGES: Record<ReviewChange, string> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
};

/** Why a path can't be committed from VIKI; empty for a `text` path. */
export const kindWords = (kind: ReviewKind): string => KINDS[kind];
export const changeWords = (change: ReviewChange): string => CHANGES[change];

const copy = {
  integrate: "Integrate",
  integrateInto: (target: string) => `Integrate into ${target}`,
  integrating: "Integrating…",
  folderAt: (target: string, oid: string) => `Folder branch ${target} at ${oid}`,
  counts: (ahead: number, behind: number) =>
    `${ahead} ${ahead === 1 ? "commit" : "commits"} to integrate; ${behind} behind`,
  uncommitted: "Uncommitted changes in the worktree are not integrated.",
  firstCommits: "Only the first 50 commits are listed.",
  integrated: (target: string, oid: string) => `Integrated: ${target} is now at ${oid}.`,
  push: "Push",
  pushBranch: (branch: string, remote: string | null) =>
    remote === null ? `Push ${branch}` : `Push ${branch} to ${remote}`,
  pushing: "Pushing…",
  seen: (remote: string, oid: string) => `Remote ${remote}; last fetched at ${oid}`,
  unseen: (remote: string) => `Remote ${remote}; not on the remote when last fetched`,
  pushed: (branch: string, remote: string) => `Pushed ${branch} to ${remote}.`,
  unknown: (branch: string, remote: string) =>
    `VIKI couldn't tell whether the push of ${branch} to ${remote} finished.`,
  check: "Check again",
  checking: "Wait until the check ends.",
  notPushed: (branch: string, remote: string) =>
    `${branch} on ${remote} is not at the commit that was pushed: the push did not land.`,
  page: "Open pull request page",
  noPage:
    "VIKI has no pull request page for this branch: its base has no copy from the remote here, or VIKI doesn't know the host. Push the base first, or open the page on your host.",
  noRoot: "This folder can't be changed now.",
};

const codeOf = (error: unknown) => (error instanceof ReviewApiError ? error.code : "unavailable");
const oid12 = (oid: string) => oid.slice(0, 12);

/** A refusal that says to refresh goes once the review is read again. */
function useRefusal(answers: number) {
  const [refusal, setRefusal] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new answer clears it.
  useEffect(() => setRefusal(null), [answers]);
  return [refusal, setRefusal] as const;
}

/** The outcome in a polite live region, a refusal as an alert. */
function Feedback({ message, refusal }: { message: string; refusal: string | null }) {
  return (
    <>
      <p role="status" aria-live="polite">
        {message}
      </p>
      {refusal !== null && (
        <p role="alert" className="review-refusal">
          {actionRefusal(refusal)}
        </p>
      )}
    </>
  );
}

export function IntegrationPanel({
  api,
  folder,
  worktreeId,
  headOid,
  integration,
  answers,
  onDone,
  onAnswered,
  onOpenRange,
}: {
  api: ReviewApi;
  folder: WorkspaceJson;
  worktreeId: string;
  headOid: string;
  integration: IntegrationJson;
  /** Counts the answered reviews. */
  answers: number;
  onDone(): void;
  onAnswered?: (() => void) | undefined;
  onOpenRange(path: string): void;
}) {
  const reasonId = useId();
  const [busy, setBusy] = useState(false);
  /** What landed, shown until the folder's branch is at neither the commit before nor this one. */
  const [landed, setLanded] = useState<{ text: string; oids: readonly string[] } | null>(null);
  const [refusal, setRefusal] = useRefusal(answers);
  const rootId = folder.root_physical_id;
  const target = integration.target_branch;
  const reason = !rootId
    ? copy.noRoot
    : target === null
      ? reviewRefusal("detached_target")
      : integration.ahead === 0
        ? reviewRefusal("up_to_date")
        : !integration.fast_forward
          ? reviewRefusal("not_fast_forward")
          : integration.paths_truncated || integration.paths.some((p) => p.kind !== "text")
            ? reviewRefusal("unsupported_change")
            : null;

  async function integrate() {
    if (busy || reason !== null || !rootId || target === null) return;
    setBusy(true);
    setLanded(null);
    setRefusal(null);
    try {
      const done = await api.integrate(worktreeId, {
        policy_revision: folder.policy_revision,
        root_physical_id: rootId,
        target_branch: target,
        target_oid: integration.target_oid,
        head_oid: headOid,
      });
      setLanded({
        text: copy.integrated(target, oid12(done.head_oid)),
        oids: [integration.target_oid, done.head_oid],
      });
      onDone();
    } catch (error) {
      setRefusal(codeOf(error));
    }
    onAnswered?.();
    setBusy(false);
  }

  return (
    <section className="review-panel" aria-label={copy.integrate}>
      {target !== null && (
        <p className="review-reason">{copy.folderAt(target, oid12(integration.target_oid))}</p>
      )}
      <p className="review-reason">{copy.counts(integration.ahead, integration.behind)}</p>
      <ul className="review-panel-list">
        {integration.commits.map((commit) => (
          <li key={commit.oid}>
            <code>{oid12(commit.oid)}</code> <span>{commit.subject}</span>
          </li>
        ))}
      </ul>
      {integration.commits_truncated && <p className="review-reason">{copy.firstCommits}</p>}
      <ul className="review-panel-list">
        {integration.paths.map((path) => (
          <li key={path.path}>
            {path.kind === "text" ? (
              <button
                type="button"
                className="review-path-button"
                data-path={path.path}
                data-range=""
                onClick={() => onOpenRange(path.path)}
              >
                {path.path}
              </button>
            ) : (
              <span>{path.path}</span>
            )}{" "}
            <span className="chip">{changeWords(path.change)}</span>
            {path.kind !== "text" && <span className="review-reason"> {kindWords(path.kind)}</span>}
          </li>
        ))}
      </ul>
      <p className="review-reason">{copy.uncommitted}</p>
      <button
        type="button"
        className="btn go sm"
        aria-describedby={reason !== null ? reasonId : undefined}
        disabled={busy || reason !== null}
        onClick={() => void integrate()}
      >
        {busy ? copy.integrating : target === null ? copy.integrate : copy.integrateInto(target)}
      </button>
      {reason !== null && (
        <p id={reasonId} className="review-reason">
          {reason}
        </p>
      )}
      <Feedback
        message={landed?.oids.includes(integration.target_oid) ? landed.text : ""}
        refusal={refusal}
      />
    </section>
  );
}

type PushPhase = "idle" | "pushing" | "unknown" | "checking";

export function PushPanel({
  api,
  folder,
  branch,
  headOid,
  remote,
  remoteState,
  remoteOid,
  answers,
  pullRequestUrl,
  isWorktree,
  pullRequest,
  onOpenUrl,
  onDone,
  onAnswered,
}: {
  api: ReviewApi;
  folder: WorkspaceJson;
  branch: string;
  headOid: string;
  remote: string | null;
  remoteState: "ready" | "none" | "unsupported";
  remoteOid: string | null;
  /** Counts the answered reviews. */
  answers: number;
  pullRequestUrl: string | null;
  isWorktree: boolean;
  pullRequest?: { pulls: ReviewPulls; worktreeId: string; shown: boolean; reloadKey: number };
  onOpenUrl(url: string): void;
  onDone(): void;
  onAnswered?: (() => void) | undefined;
}) {
  const reasonId = useId();
  const [phase, setPhase] = useState<PushPhase>("idle");
  /** The outcome line; "Pushed" goes when the head moves on from the one it was answered over. */
  const [message, setMessage] = useState<{ text: string; head: string | null } | null>(null);
  const [refusal, setRefusal] = useRefusal(answers);
  /** What the last push sent: Check again asks about it, whatever the review shows by then. */
  const [sent, setSent] = useState<{ branch: string; remote: string; head: string } | null>(null);
  const rootId = folder.root_physical_id;
  const reason = !rootId ? copy.noRoot : null;
  /** The head on screen when an answer lands, which may not be the one that was pushed. */
  const headNow = useRef(headOid);
  headNow.current = headOid;
  const remoteLine =
    remoteState === "none"
      ? NO_REMOTE
      : remoteState === "unsupported"
        ? REMOTE_UNSUPPORTED
        : remote === null
          ? null
          : remoteOid !== null
            ? copy.seen(remote, oid12(remoteOid))
            : copy.unseen(remote);

  function landed(pushed: { branch: string; remote: string }) {
    setPhase("idle");
    setSent(null);
    setMessage({ text: copy.pushed(pushed.branch, pushed.remote), head: headNow.current });
    onDone();
  }

  async function push() {
    if (phase !== "idle" || reason !== null || remoteState !== "ready" || !rootId || !remote)
      return;
    const pushing = { branch, remote, head: headOid };
    setPhase("pushing");
    setMessage(null);
    setRefusal(null);
    setSent(pushing);
    try {
      const answer = await api.push(folder.workspace_id, {
        policy_revision: folder.policy_revision,
        root_physical_id: rootId,
        remote,
        branch,
        head_oid: headOid,
      });
      if (answer.outcome === "pushed") {
        landed(pushing);
      } else {
        setPhase("unknown");
        setMessage({ text: copy.unknown(branch, remote), head: null });
      }
    } catch (error) {
      setPhase("idle");
      setSent(null);
      setRefusal(codeOf(error));
    }
    onAnswered?.();
  }

  async function check() {
    if (phase !== "unknown" || sent === null) return;
    setPhase("checking");
    setRefusal(null);
    try {
      const answer = await api.check(folder.workspace_id, {
        remote: sent.remote,
        branch: sent.branch,
        head_oid: sent.head,
      });
      if (answer.outcome === "pushed") {
        landed(sent);
      } else {
        setPhase("idle");
        setSent(null);
        setMessage({ text: copy.notPushed(sent.branch, sent.remote), head: null });
      }
    } catch (error) {
      setPhase("unknown");
      setRefusal(codeOf(error));
    }
    onAnswered?.();
  }

  return (
    <section className="review-panel" aria-label={copy.push}>
      {remoteLine !== null && <p className="review-reason">{remoteLine}</p>}
      <button
        type="button"
        className="btn go sm"
        aria-describedby={reason !== null ? reasonId : undefined}
        disabled={phase !== "idle" || reason !== null || remoteState !== "ready" || !remote}
        onClick={() => void push()}
      >
        {phase === "pushing" ? copy.pushing : copy.pushBranch(branch, remote)}
      </button>
      {phase === "unknown" || phase === "checking" ? (
        <button
          type="button"
          className="btn txt sm"
          disabled={phase === "checking"}
          title={phase === "checking" ? copy.checking : undefined}
          onClick={() => void check()}
        >
          {copy.check}
        </button>
      ) : null}
      {reason !== null && (
        <p id={reasonId} className="review-reason">
          {reason}
        </p>
      )}
      {pullRequestUrl !== null ? (
        <button type="button" className="btn txt sm" onClick={() => onOpenUrl(pullRequestUrl)}>
          {copy.page}
        </button>
      ) : isWorktree ? (
        <p className="review-reason">{copy.noPage}</p>
      ) : null}
      <Feedback
        message={
          message !== null && (message.head === null || message.head === headOid)
            ? message.text
            : ""
        }
        refusal={refusal}
      />
      {pullRequest && (
        <PullRequest
          pulls={pullRequest.pulls}
          workspaceId={folder.workspace_id}
          worktreeId={pullRequest.worktreeId}
          shown={pullRequest.shown}
          reloadKey={pullRequest.reloadKey}
          onOpenUrl={onOpenUrl}
        />
      )}
    </section>
  );
}
