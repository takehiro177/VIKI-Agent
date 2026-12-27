import { useEffect, useId, useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type {
  OutsideApi,
  OutsideListingJson,
  OutsideReason,
  OutsideRowJson,
  OutsideVerdict,
} from "../../clients/code/outsideApi";
import { RootsApiError } from "../../clients/code/rootsApi";
import type { Key } from "../../i18n/index";
import { t, tf, tn } from "../../i18n/t";
import { noteWorktree } from "../../state/sessionRoots";
import { ConfirmDialog } from "../Dialog/ConfirmDialog";
import "./OutsideList.css";

const OUTCOME_KEY: Record<"removed" | "archived" | "forgotten", Key> = {
  removed: "worktrees.outside.removed",
  archived: "worktrees.outside.archived",
  forgotten: "worktrees.outside.forgotten",
};

const REASON_KEY: Record<OutsideReason, Key> = {
  dirty: "worktrees.outside.reason.dirty",
  git_refused: "worktrees.outside.reason.git_refused",
  unknown_state: "worktrees.outside.reason.unknown_state",
  locked: "worktrees.outside.reason.locked",
  changed: "worktrees.outside.reason.changed",
  in_use: "worktrees.outside.reason.in_use",
  pr_open: "worktrees.outside.reason.pr_open",
  protected_inside: "worktrees.outside.reason.protected_inside",
  unknown: "worktrees.outside.reason.unknown",
};

/** The refusal codes the outside routes answer with words; anything else reads as `worktrees.outside.other`. */
const REFUSAL_KEY: Record<string, Key> = {
  not_listed: "worktrees.outside.refusal.not_listed",
  git_failed: "worktrees.outside.refusal.git_failed",
  main_worktree: "worktrees.outside.refusal.main_worktree",
  already_managed: "worktrees.outside.refusal.already_managed",
  denied_location: "worktrees.outside.refusal.denied_location",
  holds_base: "worktrees.outside.refusal.holds_base",
  detached_head: "worktrees.outside.refusal.detached_head",
  invalid_branch: "worktrees.outside.refusal.invalid_branch",
  invalid_name: "worktrees.outside.refusal.invalid_name",
  name_taken: "worktrees.outside.refusal.name_taken",
  locked: "worktrees.outside.refusal.locked",
  submodule: "worktrees.outside.refusal.submodule",
  has_chats: "worktrees.outside.refusal.has_chats",
  worktree_in_use: "worktrees.outside.refusal.worktree_in_use",
  other_volume: "worktrees.outside.refusal.other_volume",
  work_home_unusable: "worktrees.outside.refusal.work_home_unusable",
  changed: "worktrees.outside.refusal.changed",
};

const codeOf = (error: unknown) => (error instanceof RootsApiError ? error.code : "unavailable");
export const refusalWords = (code: string): string => {
  const key = Object.hasOwn(REFUSAL_KEY, code) ? REFUSAL_KEY[code] : undefined;
  return t(key ?? "worktrees.outside.other");
};

/** Verdicts whose dry look says what Remove will do; any other verdict gets no bulk removal. */
const REMOVABLE: ReadonlySet<OutsideVerdict> = new Set([
  "clean",
  "merged",
  "has_changes",
  "only_here",
  "gone",
]);
/** Verdicts that lose nothing when removed, so Select all picks them. */
const NOTHING_LOST: ReadonlySet<OutsideVerdict> = new Set(["merged", "gone"]);

/** A row the window can read; an unknown class or verdict carries no action. */
const readable = (row: OutsideRowJson) => row.class !== "unknown" && row.verdict !== "unknown";
const isLocked = (row: OutsideRowJson) => row.unlockNeeded || row.verdict === "locked";
const canAct = (row: OutsideRowJson) =>
  readable(row) && (row.remove || row.adopt || row.forget || row.unlockNeeded);
/** Bulk Remove takes these: removal or forgetting is allowed, nothing needs unlocking. */
const bulkRemovable = (row: OutsideRowJson) =>
  readable(row) && !isLocked(row) && (row.remove || row.forget) && REMOVABLE.has(row.verdict);
const bulkAdoptable = (row: OutsideRowJson) => readable(row) && !isLocked(row) && row.adopt;
/** Git-ignored files the folder holds, which removal deletes and never archives. */
const holdsIgnored = (row: OutsideRowJson) => (row.ignoredCount ?? 0) > 0;
/** A tree whose folder exists but whose ignored files were not read could still hold some. */
const ignoredUnread = (row: OutsideRowJson) => row.ignoredCount === null && row.class === "outside";
/** Select all picks a tree only when removing it loses nothing, ignored files included. */
const losesNothing = (row: OutsideRowJson) =>
  bulkRemovable(row) && NOTHING_LOST.has(row.verdict) && !holdsIgnored(row) && !ignoredUnread(row);

/** What a row says about the ignored files its folder holds; null when there is nothing to say. */
function ignoredWords(row: OutsideRowJson): string | null {
  if (row.ignoredCount === null)
    return ignoredUnread(row) && (row.remove || row.unlockNeeded)
      ? t("worktrees.outside.ignored_unread")
      : null;
  if (row.ignoredCount === 0) return null;
  if (row.ignored.length === 0)
    return tn("worktrees.outside.ignored", row.ignoredCount, { count: row.ignoredCount });
  const names = row.ignored.join(", ");
  const more = row.ignoredCount - row.ignored.length;
  return more > 0
    ? tf("worktrees.outside.ignored_more", { count: row.ignoredCount, names, more })
    : tn("worktrees.outside.ignored_names", row.ignoredCount, { count: row.ignoredCount, names });
}

const unlockLabel = (row: OutsideRowJson) =>
  row.class === "missing"
    ? t("worktrees.outside.unlock_forget")
    : t("worktrees.outside.unlock_remove");
const unlockTitle = (row: OutsideRowJson) =>
  tf("worktrees.outside.confirm.unlock_title", { action: unlockLabel(row), path: row.path });

/** The words for a proven merge: the pull request when one is known, else the git proof. */
function mergeWords(row: OutsideRowJson): string | null {
  if (row.merge === null) return null;
  return row.merge === "pr" && row.prNumber !== null
    ? tf("worktrees.outside.verdict.merged_pr", { number: row.prNumber })
    : t("worktrees.outside.verdict.merged_git");
}

/** What a row says on lines of its own after its verdict: a locked row's proven merge, an open pull request. */
function noteWords(row: OutsideRowJson): string[] {
  return [
    row.verdict === "locked" ? mergeWords(row) : null,
    row.prOpen && row.prNumber !== null
      ? tf("worktrees.outside.pr_open", { number: row.prNumber })
      : null,
  ].filter((words): words is string => words !== null);
}

function verdictWords(row: OutsideRowJson): string {
  switch (row.verdict) {
    case "merged":
      return mergeWords(row) ?? t("worktrees.outside.verdict.merged_git");
    case "holds_base":
      return tf("worktrees.outside.verdict.holds_base", { branch: row.branch ?? "" });
    case "locked":
      return row.lockReason
        ? tf("worktrees.outside.verdict.locked_reason", { reason: row.lockReason })
        : t("worktrees.outside.verdict.locked");
    case "has_changes":
      return tn("worktrees.outside.verdict.has_changes", row.count ?? 0, { count: row.count ?? 0 });
    case "only_here":
      return tn("worktrees.outside.verdict.only_here", row.count ?? 0, { count: row.count ?? 0 });
    case "protected":
      return t("worktrees.outside.verdict.protected");
    case "detached":
      return t("worktrees.outside.verdict.detached");
    case "gone":
      return t("worktrees.outside.verdict.gone");
    case "gone_unique":
      return t("worktrees.outside.verdict.gone_unique");
    case "clean":
      return t("worktrees.outside.verdict.clean");
    case "unreadable":
      return t("worktrees.outside.verdict.unreadable");
    case "not_checked":
      return t("worktrees.outside.verdict.not_checked");
    case "submodule":
      return t("worktrees.outside.verdict.submodule");
    default:
      return t("worktrees.outside.verdict.unknown");
  }
}

type Phase =
  | { kind: "loading" }
  | { kind: "error"; code: string }
  | { kind: "ready"; listing: OutsideListingJson };
type Result = { path: string; words: string };
type Confirm = { kind: "bulk" } | { kind: "unlock"; row: OutsideRowJson };
type Running = { kind: "remove" | "adopt"; done: number; total: number };
type Tally = {
  removed: number;
  archived: number;
  forgotten: number;
  adopted: number;
  kept: number;
  /** Requests whose answer did not arrive: the server may or may not have acted. */
  unanswered: number;
};

export function OutsideList({
  api,
  folder,
  onArchived,
}: {
  api: OutsideApi;
  folder: WorkspaceJson;
  onArchived?: () => void;
}) {
  const headingId = useId();
  const alive = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<Confirm | null>(null);
  const [running, setRunning] = useState<Running | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [summary, setSummary] = useState("");
  const rootId = folder.root_physical_id;
  const workspaceId = folder.workspace_id;

  /** Reads the list again; the rows already shown stay until the answer comes. */
  async function load(signal: AbortSignal | undefined, quiet: boolean) {
    if (!quiet) setPhase({ kind: "loading" });
    try {
      const listing = await api.list(workspaceId, signal);
      if (signal?.aborted) return;
      setPhase({ kind: "ready", listing });
      const paths = new Set(listing.rows.map((row) => row.path));
      setSelected((now) => new Set([...now].filter((path) => paths.has(path))));
    } catch (error) {
      if (!signal?.aborted) setPhase({ kind: "error", code: codeOf(error) });
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: one read per folder and API.
  useEffect(() => {
    const controller = new AbortController();
    alive.current = controller;
    setOpen(false);
    setSelected(new Set());
    setResults([]);
    setSummary("");
    void load(controller.signal, false);
    return () => controller.abort();
  }, [api, workspaceId]);

  const rows = phase.kind === "ready" ? phase.listing.rows : [];
  const chosen = rows.filter((row) => selected.has(row.path));
  const toRemove = chosen.filter(bulkRemovable);
  const toAdopt = chosen.filter(bulkAdoptable);
  const keptLocked = chosen.filter(isLocked);
  const busy = running !== null;
  const noRoot = !rootId;

  /** One request per row, in order; a failed row is kept with its reason and the rest still run. */
  async function run(kind: "remove" | "adopt", targets: OutsideRowJson[], unlock = false) {
    const signal = alive.current?.signal;
    if (!rootId || !signal || targets.length === 0) return;
    const admission = { policy_revision: folder.policy_revision, root_physical_id: rootId };
    const tally: Tally = {
      removed: 0,
      archived: 0,
      forgotten: 0,
      adopted: 0,
      kept: 0,
      unanswered: 0,
    };
    setRunning({ kind, done: 0, total: targets.length });
    setResults([]);
    setSummary("");
    for (const [index, target] of targets.entries()) {
      let words: string;
      try {
        if (kind === "remove") {
          const answer = await api.remove(
            workspaceId,
            {
              ...admission,
              path: target.path,
              head: target.head,
              unlock,
              ignoredCount: target.ignoredCount,
            },
            signal,
          );
          tally[answer.outcome] += 1;
          words =
            answer.outcome === "kept"
              ? answer.reason === "pr_open"
                ? t(REASON_KEY.pr_open)
                : answer.reason
                  ? `${t("worktrees.outside.kept")} ${t(REASON_KEY[answer.reason])}`
                  : t("worktrees.outside.kept")
              : t(OUTCOME_KEY[answer.outcome]);
          if (
            (answer.outcome === "removed" || answer.outcome === "archived") &&
            (answer.ignoredCount ?? 0) > 0
          )
            words = `${words} ${tn("worktrees.outside.went", answer.ignoredCount ?? 0, {
              count: answer.ignoredCount,
            })}`;
        } else {
          noteWorktree(await api.adopt(workspaceId, { ...admission, path: target.path }, signal));
          tally.adopted += 1;
          words = t("worktrees.outside.adopted");
        }
      } catch (error) {
        if (signal.aborted) return;
        const code = codeOf(error);
        if (code === "unavailable") {
          tally.unanswered += 1;
          words = t("worktrees.outside.no_answer");
        } else {
          tally.kept += 1;
          words = `${t("worktrees.outside.kept")} ${refusalWords(code)}`;
        }
      }
      if (signal.aborted) return;
      setResults((now) => [...now, { path: target.path, words }]);
      setRunning({ kind, done: index + 1, total: targets.length });
    }
    setRunning(null);
    setSelected(new Set());
    const done =
      kind === "remove"
        ? tf("worktrees.outside.done", {
            removed: tally.removed,
            archived: tally.archived,
            forgotten: tally.forgotten,
            kept: tally.kept,
          })
        : tf("worktrees.outside.adopt_done", { adopted: tally.adopted, kept: tally.kept });
    setSummary(
      tally.unanswered > 0
        ? `${done} ${tf("worktrees.outside.unanswered", { count: tally.unanswered })}`
        : done,
    );
    // A removal without an answer may have archived its tree.
    if (tally.archived > 0 || (kind === "remove" && tally.unanswered > 0)) onArchived?.();
    await load(signal, true);
  }

  const toggle = (path: string, on: boolean) =>
    setSelected((now) => {
      const next = new Set(now);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });

  const withIgnored = toRemove.filter(holdsIgnored).length;
  // An open pull request keeps a tree unless its proof says it is merged, so it counts on its own.
  const holdsOpenPr = (row: OutsideRowJson) => row.prOpen && row.verdict !== "merged";
  const confirmLines = [
    tf("worktrees.outside.confirm.merged", {
      count: toRemove.filter((row) => row.verdict === "merged").length,
    }),
    tf("worktrees.outside.confirm.archived", {
      count: toRemove.filter(
        (row) =>
          (row.verdict === "clean" ||
            row.verdict === "has_changes" ||
            row.verdict === "only_here") &&
          !holdsOpenPr(row),
      ).length,
    }),
    tf("worktrees.outside.confirm.pr_open", { count: toRemove.filter(holdsOpenPr).length }),
    tf("worktrees.outside.confirm.forget", {
      count: toRemove.filter((row) => row.verdict === "gone").length,
    }),
    tf("worktrees.outside.confirm.kept", { count: keptLocked.length }),
  ].filter((line) => !line.startsWith("0 "));
  if (withIgnored === 1) confirmLines.push(t("worktrees.outside.confirm.ignored_one"));
  else if (withIgnored > 1)
    confirmLines.push(tf("worktrees.outside.confirm.ignored", { count: withIgnored }));

  if (phase.kind === "loading")
    return (
      <section className="outside-list" aria-labelledby={headingId}>
        <p id={headingId} role="status" className="code-reason">
          {t("worktrees.outside.loading")}
        </p>
      </section>
    );
  const report = (
    <>
      {running && (
        <p role="status" aria-live="polite">
          {running.kind === "remove"
            ? tf("worktrees.outside.progress", { done: running.done, total: running.total })
            : tf("worktrees.outside.adopting", { done: running.done, total: running.total })}
        </p>
      )}
      {!running && summary && (
        <p role="status" aria-live="polite">
          {summary}
        </p>
      )}
      {results.length > 0 && (
        <ul aria-label={t("worktrees.outside.results")} className="outside-results">
          {results.map((result) => (
            <li key={result.path}>{`${result.path}: ${result.words}`}</li>
          ))}
        </ul>
      )}
    </>
  );
  if (phase.kind === "error")
    return (
      <section className="outside-list" aria-labelledby={headingId}>
        <p id={headingId} role="alert" className="worktrees-refusal">
          {phase.code === "trust_required"
            ? t("worktrees.outside.refused")
            : t("worktrees.outside.error")}
        </p>
        {report}
        <div className="worktree-actions">
          <button
            type="button"
            className="btn alt sm"
            onClick={() => void load(alive.current?.signal, false)}
          >
            {t("worktrees.outside.review")}
          </button>
        </div>
      </section>
    );

  const { claudeCount } = phase.listing;
  if (rows.length === 0)
    return (
      <section className="outside-list" aria-labelledby={headingId}>
        <p id={headingId} className="code-reason">
          {t("worktrees.outside.empty")}
        </p>
        {report}
        {claudeCount > 0 && (
          <p className="code-reason">
            {tn("worktrees.outside.claude_count", claudeCount, { count: claudeCount })}
          </p>
        )}
      </section>
    );

  return (
    <section className="outside-list" aria-labelledby={headingId}>
      <div className="worktree-head">
        <strong id={headingId}>{`${t("worktrees.outside.title")} (${rows.length})`}</strong>
        <button
          type="button"
          className="btn alt sm"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {t("worktrees.outside.review")}
        </button>
      </div>
      {open && (
        <>
          <div className="worktree-actions">
            <button
              type="button"
              className="btn txt sm"
              disabled={busy}
              onClick={() => setSelected(new Set(rows.filter(losesNothing).map((row) => row.path)))}
            >
              {t("worktrees.outside.select_clean")}
            </button>
            <span className="code-reason">
              {tf("worktrees.outside.selected", { count: chosen.length })}
            </span>
            <button
              type="button"
              className="btn go sm"
              disabled={busy || noRoot || toRemove.length === 0}
              onClick={() => setConfirming({ kind: "bulk" })}
            >
              {`${t("worktrees.outside.remove")} ${toRemove.length}`}
            </button>
            <button
              type="button"
              className="btn alt sm"
              disabled={busy || noRoot || toAdopt.length === 0}
              onClick={() => void run("adopt", toAdopt)}
            >
              {`${t("worktrees.outside.adopt")} ${toAdopt.length}`}
            </button>
          </div>
          {report}
          <ul>
            {rows.map((row, index) => {
              const pathId = `${headingId}-row-${index}`;
              const actions = readable(row) && row.unlockNeeded;
              return (
                <li key={row.path} className="worktree-row" data-verdict={row.verdict}>
                  <div className="outside-row-head">
                    <input
                      type="checkbox"
                      aria-labelledby={pathId}
                      checked={selected.has(row.path)}
                      disabled={busy || !canAct(row)}
                      onChange={(event) => toggle(row.path, event.target.checked)}
                    />
                    <span id={pathId} className="worktree-path">
                      {row.path}
                    </span>
                  </div>
                  {row.branch !== null && <strong>{row.branch}</strong>}
                  <span className="code-reason">{verdictWords(row)}</span>
                  {noteWords(row).map((words) => (
                    <div key={words} className="code-reason">
                      {words}
                    </div>
                  ))}
                  {ignoredWords(row) && (
                    <span className="code-reason outside-ignored">{ignoredWords(row)}</span>
                  )}
                  {actions && (
                    <div className="worktree-actions">
                      <button
                        type="button"
                        className="btn txt sm"
                        disabled={busy || noRoot}
                        onClick={() => setConfirming({ kind: "unlock", row })}
                      >
                        {unlockLabel(row)}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {claudeCount > 0 && (
            <p className="code-reason">
              {tn("worktrees.outside.claude_count", claudeCount, { count: claudeCount })}
            </p>
          )}
        </>
      )}
      {confirming?.kind === "bulk" && (
        <ConfirmDialog
          label={tn("worktrees.outside.confirm.title", toRemove.length, { count: toRemove.length })}
          confirmLabel={t("worktrees.outside.remove")}
          body={`${tn("worktrees.outside.confirm.title", toRemove.length, { count: toRemove.length })} ${confirmLines.join(" ")}`}
          destructive
          irreversible
          onConfirm={() => {
            setConfirming(null);
            void run("remove", toRemove);
          }}
          onCancel={() => setConfirming(null)}
        />
      )}
      {confirming?.kind === "unlock" && (
        <ConfirmDialog
          label={unlockTitle(confirming.row)}
          confirmLabel={unlockLabel(confirming.row)}
          body={[
            unlockTitle(confirming.row),
            t("worktrees.outside.confirm.unlock_body"),
            holdsIgnored(confirming.row) ? t("worktrees.outside.confirm.ignored_this") : "",
          ]
            .filter(Boolean)
            .join(" ")}
          destructive
          irreversible
          onConfirm={() => {
            const target = confirming.row;
            setConfirming(null);
            void run("remove", [target], true);
          }}
          onCancel={() => setConfirming(null)}
        />
      )}
    </section>
  );
}
