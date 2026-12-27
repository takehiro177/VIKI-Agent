/** The Storage panel: the work home's size against an optional budget and the free
 * space, a row per worktree in the work home with what cleanup does to it, the fixed cleanup rules
 * with live counts, the cleanup switch and the budget, and Reclaim build output in two steps. The
 * numbers come from the store's storage read; everything the panel changes goes through the props.
 *
 * Reclaim: `preview` makes the server hold a plan and answer an opaque token. The confirm shows
 * that preview's bytes, tree count and entries, and Delete sends exactly that preview's token,
 * nothing else. A refusal leaves the confirm closed; `reclaim_expired` asks for a new preview. */
import { type FormEvent, type ReactElement, useEffect, useId, useRef, useState } from "react";
import type { DecisionJson } from "../../clients/code/rootsApi";
import {
  type ReclaimJson,
  type ReclaimPreviewJson,
  type StorageApi,
  StorageApiError,
} from "../../clients/code/storageApi";
import { en } from "../../i18n";
import type { Key } from "../../i18n/index";
import { t, tf, tn } from "../../i18n/t";
import { keptReasonText, type ProjectsTimers, type StorageRead } from "../../state/projects";
import { formatBytes } from "../Data/formatBytes";
import { ConfirmDialog, type ConfirmSection } from "../Dialog/ConfirmDialog";
import "./StoragePanel.css";

export const CLEANUP_KEY = "workbench.worktree_cleanup";
export const BUDGET_KEY = "code.storage_budget_gb";
/** How often a read that says `measuring` is asked again. */
export const REREAD_MS = 5000;

const BUDGET_MIN = 1;
const BUDGET_MAX = 10000;
const NONE = "—";

const WINDOW_TIMERS: ProjectsTimers = {
  set: (callback, ms) => window.setTimeout(callback, ms),
  clear: (handle) => window.clearTimeout(handle),
};

export interface StorageRowName {
  project: string;
  name: string;
}

export interface StoragePanelProps {
  /** The store's storage read: the last good answer and the newest read's status. */
  storage: StorageRead;
  decisions: ReadonlyMap<string, DecisionJson>;
  /** Project and worktree name per worktree id; a row without one is not listed. */
  names: ReadonlyMap<string, StorageRowName>;
  /** `workbench.worktree_cleanup` and `code.storage_budget_gb` (null: no budget) as saved. */
  cleanupOn: boolean;
  budgetGb: number | null;
  canEdit: boolean;
  /** The app's settings patch (`shell.patchSettings`'s store call); a null value resets a key. */
  patchSettings(changes: Record<string, unknown>): Promise<unknown>;
  api: Pick<StorageApi, "preview" | "reclaim">;
  /** The storage changed (a reclaim ran) or is still being measured: read it again. */
  onChanged(): void;
  timers?: ProjectsTimers;
}

type Step =
  | { step: "idle" }
  | { step: "previewing" }
  | { step: "confirm"; preview: ReclaimPreviewJson; token: string }
  | { step: "reclaiming" };

const dateOf = (stamp: string | null): string => {
  if (stamp === null) return NONE;
  const at = new Date(stamp);
  return Number.isNaN(at.getTime()) ? NONE : at.toLocaleDateString("en-US");
};
const sizeOf = (bytes: number | null): string => (bytes === null ? NONE : formatBytes(bytes));
const labelOf = (name: StorageRowName | undefined): string | null =>
  name ? `${name.project} › ${name.name}` : null;

function cleanupWords(decision: DecisionJson | undefined): string {
  if (!decision) return NONE;
  return `${t(`worktrees.action.${decision.action}` as Key)} · ${keptReasonText(decision)}`;
}

/** A skipped tree's reason in words: this panel's own, else the cleanup reasons', else generic. */
function skipWords(reason: string): string {
  if (Object.hasOwn(en, `projects.storage.skip.${reason}`))
    return t(`projects.storage.skip.${reason}` as Key);
  if (Object.hasOwn(en, `worktrees.reason.${reason}`))
    return keptReasonText({
      worktree_id: "",
      action: "keep",
      reason: reason as DecisionJson["reason"],
      idle_since: null,
      eligible_at: null,
      bytes: null,
    });
  return t("projects.refusal.generic");
}

function refusalWords(error: unknown): string {
  const code = error instanceof StorageApiError ? error.code : "unavailable";
  return Object.hasOwn(en, `projects.refusal.${code}`)
    ? t(`projects.refusal.${code}` as Key)
    : t("projects.refusal.generic");
}

/** The reclaim ended without an answer the panel can act on, so folders may or may not be gone. */
function noAnswer(error: unknown): boolean {
  return (
    !(error instanceof StorageApiError) ||
    error.code === "timed_out" ||
    error.code === "unavailable" ||
    error.code === "not_found"
  );
}

/** A refusal that came before anything ran, so there is nothing to read again. */
function refusedFirst(error: unknown): boolean {
  return (
    error instanceof StorageApiError &&
    (error.code === "reclaim_expired" ||
      error.code === "reclaim_busy" ||
      error.code === "invalid_body")
  );
}

const plural = (count: number, one: Key, many: Key, vars: Record<string, unknown>): string =>
  tf(count === 1 ? one : many, { ...vars, count });

function resultWords(done: ReclaimJson): string {
  const skipped = done.worktrees.filter((row) => row.outcome === "skipped").length;
  const left = done.worktrees.reduce((sum, row) => sum + row.left, 0);
  const count = done.worktrees.length - skipped;
  const bytes = formatBytes(done.bytes);
  return [
    plural(count, "projects.storage.reclaim_done.one", "projects.storage.reclaim_done.many", {
      bytes,
    }),
    ...(skipped > 0 ? [tf("projects.storage.reclaim_skipped", { skipped })] : []),
    ...(left > 0
      ? [
          plural(left, "projects.storage.reclaim_left.one", "projects.storage.reclaim_left.many", {
            left,
          }),
        ]
      : []),
  ].join(" ");
}

export function StoragePanel({
  storage,
  decisions,
  names,
  cleanupOn,
  budgetGb,
  canEdit,
  patchSettings,
  api,
  onChanged,
  timers = WINDOW_TIMERS,
}: StoragePanelProps): ReactElement {
  const data = storage.data;
  const measuring = data?.measuring === true;
  const [reclaim, setReclaim] = useState<Step>({ step: "idle" });
  const [result, setResult] = useState("");
  /** A preview with nothing to delete and worktrees it left out: each with why. */
  const [passed, setPassed] = useState<string[]>([]);
  const [refusal, setRefusal] = useState("");
  const [saving, setSaving] = useState(false);
  const [settingFailed, setSettingFailed] = useState(false);
  const [budgetText, setBudgetText] = useState(budgetGb === null ? "" : String(budgetGb));
  const budgetId = useId();
  const budgetInput = useRef<HTMLInputElement>(null);
  const alive = useRef<AbortController | null>(null);
  const latest = useRef(onChanged);
  latest.current = onChanged;

  useEffect(() => {
    const controller = new AbortController();
    alive.current = controller;
    return () => controller.abort();
  }, []);

  // While the server is still measuring, ask again until it has finished or the panel closes.
  useEffect(() => {
    if (!measuring) return;
    let handle = 0;
    const arm = () => {
      handle = timers.set(() => {
        latest.current();
        arm();
      }, REREAD_MS);
    };
    arm();
    return () => timers.clear(handle);
  }, [measuring, timers]);

  useEffect(() => {
    setBudgetText(budgetGb === null ? "" : String(budgetGb));
  }, [budgetGb]);

  async function save(changes: Record<string, unknown>): Promise<void> {
    if (!canEdit) return;
    setSaving(true);
    setSettingFailed(false);
    try {
      await patchSettings(changes);
    } catch {
      setSettingFailed(true);
    }
    setSaving(false);
  }

  /** Empty clears the budget; a whole number in range sets it; anything else is put back. */
  function commitBudget(event?: FormEvent): void {
    event?.preventDefault();
    const text = budgetText.trim();
    // A number box holding half-typed text ("5e") reads as empty, which is not asking to clear.
    const unread = budgetInput.current?.validity.badInput === true;
    const value = unread || !/^\d*$/.test(text) ? Number.NaN : text === "" ? null : Number(text);
    if (value !== null && !(value >= BUDGET_MIN && value <= BUDGET_MAX)) {
      // React sees the box as empty already, so it would leave the half-typed text on screen.
      if (unread && budgetInput.current) budgetInput.current.value = "";
      setBudgetText(budgetGb === null ? "" : String(budgetGb));
      return;
    }
    if (value !== budgetGb) void save({ [BUDGET_KEY]: value });
  }

  async function preview(): Promise<void> {
    setResult("");
    setPassed([]);
    setRefusal("");
    setReclaim({ step: "previewing" });
    const signal = alive.current?.signal;
    try {
      const plan = await api.preview(signal);
      if (signal?.aborted) return;
      if (plan.token === null) {
        setResult(
          t(
            plan.skipped.length === 0
              ? "projects.storage.reclaim_none"
              : "projects.storage.reclaim_all_skipped",
          ),
        );
        setPassed(skippedWords(plan));
        setReclaim({ step: "idle" });
      } else {
        setReclaim({ step: "confirm", preview: plan, token: plan.token });
      }
    } catch (error) {
      if (signal?.aborted) return;
      setRefusal(refusalWords(error));
      setReclaim({ step: "idle" });
    }
  }

  /** Sends the token of the preview the confirm showed, and nothing else. The request is not tied
   * to the panel: the server keeps deleting after the panel closes, so the sizes are read again
   * whenever the call settles, through `latest` (the store's call, safe after unmount). */
  async function confirm(shown: { token: string }): Promise<void> {
    setReclaim({ step: "reclaiming" });
    try {
      const done = await api.reclaim(shown.token);
      setResult(resultWords(done));
      setReclaim({ step: "idle" });
      latest.current();
    } catch (error) {
      setRefusal(noAnswer(error) ? t("projects.refusal.no_answer") : refusalWords(error));
      setReclaim({ step: "idle" });
      // An answer that never came may still have deleted something: read the sizes again.
      if (!refusedFirst(error)) latest.current();
    }
  }

  const rows = (data?.worktrees ?? []).filter((row) => row.in_home && names.has(row.worktree_id));
  let removable = 0;
  let archivable = 0;
  for (const decision of decisions.values()) {
    if (decision.action === "remove") removable += 1;
    else if (decision.action === "archive") archivable += 1;
  }

  const home = data?.work_home;
  const headerKey = (
    home?.budget_bytes != null
      ? home.complete
        ? "projects.storage.header"
        : "projects.storage.header_at_least"
      : home?.complete === false
        ? "projects.storage.header_no_budget_at_least"
        : "projects.storage.header_no_budget"
  ) satisfies Key;
  const overBy =
    home?.over_budget && home.bytes !== null && home.budget_bytes !== null
      ? home.bytes - home.budget_bytes
      : null;

  const unnamed = (index: number): string => `${t("projects.storage.col.worktree")} ${index + 1}`;

  const skippedWords = (plan: ReclaimPreviewJson): string[] =>
    plan.skipped.map(
      (row, index) =>
        `${labelOf(names.get(row.worktree_id)) ?? unnamed(index)}: ${skipWords(row.reason)}`,
    );

  function confirmSections(plan: ReclaimPreviewJson): ConfirmSection[] {
    const trees = plan.worktrees.map((tree, index) => ({
      heading: `${labelOf(names.get(tree.worktree_id)) ?? unnamed(index)} · ${formatBytes(tree.bytes)}`,
      items: [
        ...tree.entries.map((entry) => `${entry.name} · ${formatBytes(entry.bytes)}`),
        ...(tree.more > 0 ? [tn("projects.storage.more", tree.more, { n: tree.more })] : []),
      ],
    }));
    // Inside the dialog, so the modal's description reaches it and nothing sits outside the modal.
    return plan.skipped.length === 0
      ? trees
      : [
          ...trees,
          {
            heading: t("projects.storage.skipped"),
            items: skippedWords(plan),
          },
        ];
  }

  return (
    <section className="storage" aria-label={t("projects.storage.title")}>
      <h2 className="storage-title">{t("projects.storage.title")}</h2>
      {home && (
        <p className="storage-header">
          {tf(headerKey, {
            size: sizeOf(home.bytes),
            budget: sizeOf(home.budget_bytes),
            free: sizeOf(home.free_bytes),
          })}
        </p>
      )}
      {overBy !== null && (
        <p role="alert" className="storage-warning">
          {tf("projects.storage.over_budget", { over: formatBytes(overBy) })}
        </p>
      )}
      {home && (
        <p className="storage-note">
          {tf("projects.storage.floor", { floor: formatBytes(home.floor_bytes) })}
        </p>
      )}
      {storage.status === "failed" && (
        <p role="alert" className="storage-warning">
          {tf("projects.storage.error", { time: data ? dateOf(data.measured_at) : NONE })}
        </p>
      )}
      {data && rows.length === 0 && storage.status !== "failed" && (
        <p className="storage-note">{t("projects.storage.empty")}</p>
      )}
      {rows.length > 0 && (
        <div className="storage-scroll">
          <table className="storage-table">
            <thead>
              <tr>
                <th scope="col">{t("projects.storage.col.worktree")}</th>
                <th scope="col">{t("projects.storage.col.size")}</th>
                <th scope="col">{t("projects.storage.col.scratch")}</th>
                <th scope="col">{t("projects.storage.col.idle")}</th>
                <th scope="col">{t("projects.storage.col.cleanup")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const decision = decisions.get(row.worktree_id);
                return (
                  <tr key={row.worktree_id}>
                    <th scope="row">{labelOf(names.get(row.worktree_id))}</th>
                    <td>{sizeOf(row.tree_bytes)}</td>
                    <td>{sizeOf(row.scratch_bytes)}</td>
                    <td>{dateOf(decision?.idle_since ?? null)}</td>
                    <td>{cleanupWords(decision)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="storage-rules">
        <h3 className="storage-subtitle">{t("projects.storage.rules")}</h3>
        <ul>
          <li>
            {t("projects.storage.rule.removed")}{" "}
            <span className="storage-note">
              {tf("projects.storage.rule.matches", { count: removable })}
            </span>
          </li>
          <li>
            {t("projects.storage.rule.archived")}{" "}
            <span className="storage-note">
              {tf("projects.storage.rule.matches", { count: archivable })}
            </span>
          </li>
          <li>{t("projects.storage.rule.kept")}</li>
        </ul>
      </div>
      <div className="storage-controls">
        <label className="storage-switch">
          <input
            type="checkbox"
            checked={cleanupOn}
            // Not off while the budget saves: pressing it leaves the budget box, which starts that
            // save, and the press would be lost. The settings store writes one after the other.
            disabled={!canEdit}
            onChange={() => void save({ [CLEANUP_KEY]: !cleanupOn })}
          />
          {t("projects.storage.cleanup_switch")}
        </label>
        <form className="storage-budget" onSubmit={commitBudget}>
          <label htmlFor={budgetId}>{t("settings.key.code_storage_budget_gb.label")}</label>
          <input
            ref={budgetInput}
            id={budgetId}
            type="number"
            inputMode="numeric"
            min={BUDGET_MIN}
            max={BUDGET_MAX}
            step={1}
            value={budgetText}
            disabled={!canEdit || saving}
            onChange={(event) => setBudgetText(event.target.value)}
            onBlur={() => commitBudget()}
          />
        </form>
      </div>
      {settingFailed && (
        <p role="alert" className="storage-warning">
          {t("projects.refusal.generic")}
        </p>
      )}
      {data && data.session_temp.bytes !== null && (
        <p className="storage-note">
          {tf("projects.storage.temp", { size: formatBytes(data.session_temp.bytes) })}
        </p>
      )}
      <div className="storage-reclaim">
        <button
          type="button"
          className="btn alt sm"
          disabled={reclaim.step !== "idle"}
          onClick={() => void preview()}
        >
          {reclaim.step === "previewing" ? t("worktrees.checking") : t("projects.storage.reclaim")}
        </button>
        <span className="storage-note">{t("projects.storage.reclaim_hint")}</span>
      </div>
      {reclaim.step === "confirm" && (
        <ConfirmDialog
          label={t("projects.storage.reclaim")}
          confirmLabel={t("projects.storage.reclaim_delete")}
          body={plural(
            reclaim.preview.worktrees.length,
            "projects.storage.reclaim_confirm.one",
            "projects.storage.reclaim_confirm.many",
            { bytes: formatBytes(reclaim.preview.bytes) },
          )}
          sections={confirmSections(reclaim.preview)}
          destructive
          irreversible
          onConfirm={() => void confirm(reclaim)}
          onCancel={() => setReclaim({ step: "idle" })}
        />
      )}
      <div role="status" aria-live="polite">
        <p>{result}</p>
        {passed.length > 0 && (
          <ul className="storage-note">
            {passed.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
      </div>
      {refusal !== "" && (
        <p role="alert" className="storage-warning">
          {refusal}
        </p>
      )}
    </section>
  );
}
