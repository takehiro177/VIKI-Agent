import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import {
  type CheckRunJson,
  type ChecksApi,
  ChecksApiError,
  type CodeCheckJson,
} from "../../clients/code/checksApi";
import { checksRefusal, outcomeWords, runLine } from "../../clients/code/checkWords";
import { t } from "../../i18n/t";
import { useReportUnsavedWork } from "../../state/unsavedWork";
import { visibleTimeout } from "../../state/visibility";
import { CheckOutput } from "./CheckOutput";
import { rootRefusal } from "./rootRefusal";
import { useCheckout } from "./useCheckout";
import { useRowFocus } from "./useRowFocus";
import "./Checks.css";

const LIST_POLL_MS = 1000;
const LIVE_LIMIT = 4;

type View =
  | { kind: "output"; runId: string; name: string }
  | { kind: "history"; name: string; runs: CheckRunJson[] | null; failed: boolean };

const copy = {
  note: "A check runs a command you write in this folder or one of its worktrees, through cmd.exe on Windows or /bin/sh on macOS and Linux. It is not a sandbox: like a terminal, it can change files and use the network.",
  runIn: "Run in",
  thisFolder: "This folder",
  refresh: "Refresh",
  worktree: (branch: string) => `${branch} (worktree)`,
  none: "No checks yet.",
  add: "Add a check",
  name: "Name",
  command: "Command",
  minutes: "Time limit (minutes)",
  setup: "Run in every new worktree",
  setupRow: "Runs in every new worktree",
  submit: "Add",
  submitting: "Adding…",
  fill: "Enter a name, a command and a time limit first.",
  limit: (n: number) => `Time limit: ${n} min`,
  run: "Run",
  starting: "Starting…",
  cancel: "Cancel",
  output: "Output",
  earlier: "Earlier runs",
  remove: "Delete",
  confirm: (name: string) => `Delete the check ${name} and its run records?`,
  keep: "Keep",
  notRun: "Not run here yet.",
  waiting: "Waiting for another run to end.",
  earlierOf: (name: string) => `Earlier runs of ${name}`,
  showOutput: "Show output",
  unknownWorktree: "Unknown worktree",
  back: "Back to the list",
};

const codeOf = (error: unknown) => (error instanceof ChecksApiError ? error.code : "unavailable");
/** An action's: `NO_ANSWER` when none came, so it may have been done all the same. */
const NO_ANSWER = "no_answer";
const refusalOf = (error: unknown) =>
  error instanceof ChecksApiError && (error.refused || error.code !== "unavailable")
    ? error.code
    : NO_ANSWER;
const isLive = (check: CodeCheckJson) => check.last_run?.outcome === "running";

/** An unsupported platform or an untrusted folder shows its refusal without running checks. */
export function Checks({
  api,
  folder,
  canRun,
  initialWorktree,
}: {
  api: ChecksApi;
  folder: WorkspaceJson;
  canRun: boolean;
  /** A ready worktree to run in at first; the folder when it is gone or not ready. */
  initialWorktree?: string;
}) {
  if (!canRun) return <p className="checks-reason">{checksRefusal("unsupported_platform")}</p>;
  if (folder.policy !== "ordinary")
    return <p className="checks-reason">{rootRefusal("trust_required")}</p>;
  return <ChecksPanel api={api} folder={folder} initialWorktree={initialWorktree ?? null} />;
}

function ChecksPanel({
  api,
  folder,
  initialWorktree,
}: {
  api: ChecksApi;
  folder: WorkspaceJson;
  initialWorktree: string | null;
}) {
  const ids = useId();
  const { ready, worktreeId, choose, notice } = useCheckout(folder, initialWorktree);
  const [checks, setChecks] = useState<CodeCheckJson[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Counts the reads that settled, so a failed read arms the next one too. */
  const [settledReads, setSettledReads] = useState(0);
  const [view, setView] = useState<View | null>(null);
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  useReportUnsavedWork("check", (name + command).trim() !== "");
  const [minutes, setMinutes] = useState("10");
  const [setup, setSetup] = useState(false);
  const [adding, setAdding] = useState(false);
  /** The checkout on screen, for an answer that lands after "Run in" changed. */
  const checkout = useRef(worktreeId);
  checkout.current = worktreeId;
  const listCall = useRef<AbortController | null>(null);
  const viewCall = useRef<AbortController | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const addRef = useRef<HTMLHeadingElement>(null);
  const { rootRef, listRef, returnTo, focusAction, giveBack, noteFocus } = useRowFocus(
    "check",
    checks,
    addRef,
  );

  function load() {
    listCall.current?.abort();
    const controller = new AbortController();
    listCall.current = controller;
    api.list(folder.workspace_id, checkout.current, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setChecks(next);
        setLoadError(null);
        setSettledReads((n) => n + 1);
      },
      (error) => {
        if (controller.signal.aborted) return;
        setLoadError(codeOf(error));
        setSettledReads((n) => n + 1);
      },
    );
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: one read per checkout.
  useEffect(() => {
    setChecks(null);
    setLoadError(null);
    // A result line or a refusal belongs to the checkout Run was pressed in.
    setMessage("");
    setRefusal(null);
    load();
    return () => listCall.current?.abort();
  }, [api, folder.workspace_id, worktreeId]);

  // A live or waiting run changes without an action of ours, so the list is read again until none is.
  const live = checks?.filter(isLive).length ?? 0;
  const changing = live > 0 || (checks?.some((check) => check.waiting) ?? false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `load` is the current render's.
  useEffect(() => {
    if (view !== null || !changing) return;
    return visibleTimeout(load, LIST_POLL_MS);
  }, [settledReads, view, changing]);

  useEffect(() => {
    return () => viewCall.current?.abort();
  }, []);

  const viewOpen = view !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the view opening or closing moves focus.
  useEffect(() => {
    if (viewOpen) {
      backRef.current?.focus();
    } else {
      giveBack();
    }
  }, [viewOpen]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: only the confirm opening or closing moves focus.
  useEffect(() => {
    if (confirming !== null) focusAction({ id: confirming, action: "keep" });
    else giveBack();
  }, [confirming]);

  function refresh() {
    setLoadError(null);
    load();
  }

  function back() {
    viewCall.current?.abort();
    setView(null);
    // The line may be an earlier run's, with no date or checkout; the list has the latest result.
    setMessage("");
    load();
  }

  function showOutput(check: CodeCheckJson, run: CheckRunJson, action: string) {
    returnTo.current = { id: check.check_id, action };
    // An "Earlier runs" read still on its way would take this view over.
    viewCall.current?.abort();
    setRefusal(null);
    setMessage("");
    setView({ kind: "output", runId: run.run_id, name: check.name ?? "" });
  }

  async function start(check: CodeCheckJson) {
    setStarting((now) => new Set(now).add(check.check_id));
    setRefusal(null);
    setMessage("");
    try {
      const run = await api.run(check.check_id, worktreeId);
      // Neither the output nor a refusal names the checkout: both show only where Run was pressed.
      if (checkout.current === worktreeId) showOutput(check, run, "run");
    } catch (error) {
      if (checkout.current === worktreeId) setRefusal(refusalOf(error));
      load();
    }
    setStarting((now) => {
      const next = new Set(now);
      next.delete(check.check_id);
      return next;
    });
  }

  async function cancel(run: CheckRunJson) {
    setRefusal(null);
    try {
      await api.cancel(run.run_id);
    } catch (error) {
      setRefusal(refusalOf(error));
    }
    load();
  }

  function openHistory(check: CodeCheckJson) {
    viewCall.current?.abort();
    const controller = new AbortController();
    viewCall.current = controller;
    returnTo.current = { id: check.check_id, action: "earlier" };
    setRefusal(null);
    setMessage("");
    const label = check.name ?? "";
    setView({ kind: "history", name: label, runs: null, failed: false });
    api.runs(check.check_id, controller.signal).then(
      (runs) => {
        if (!controller.signal.aborted) {
          setView({ kind: "history", name: label, runs, failed: false });
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setView({ kind: "history", name: label, runs: null, failed: true });
        }
      },
    );
  }

  async function remove(check: CodeCheckJson) {
    setConfirming(null);
    setRefusal(null);
    try {
      await api.remove(check.check_id);
    } catch (error) {
      setRefusal(refusalOf(error));
    }
    load();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (adding) return;
    setAdding(true);
    setRefusal(null);
    const limit = Number(minutes);
    try {
      await api.add(folder.workspace_id, {
        name,
        command,
        timeout_s: Number.isFinite(limit) ? limit * 60 : 0,
        setup,
      });
      setName("");
      setCommand("");
      setSetup(false);
    } catch (error) {
      setRefusal(refusalOf(error));
    }
    setAdding(false);
    load();
  }

  const checkoutOf = (id: string | null) => {
    if (id === null) return copy.thisFolder;
    const row = ready.find((worktree) => worktree.worktree_id === id);
    return row ? copy.worktree(row.branch) : copy.unknownWorktree;
  };

  const blank = name.trim() === "" || command.trim() === "" || minutes.trim() === "";

  return (
    <div ref={rootRef} className="checks">
      <p className="checks-reason">{copy.note}</p>
      {view === null ? (
        <>
          <div className="checks-bar">
            <label>
              {copy.runIn}
              <select
                value={worktreeId ?? ""}
                onChange={(event) => choose(event.target.value || null)}
              >
                <option value="">{copy.thisFolder}</option>
                {ready.map((row) => (
                  <option key={row.worktree_id} value={row.worktree_id}>
                    {copy.worktree(row.branch)}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn txt sm" onClick={refresh}>
              {copy.refresh}
            </button>
          </div>
          {notice !== null && (
            <p role="status" className="checks-reason">
              {notice}
            </p>
          )}
          {loadError !== null && (
            <p role="alert" className="checks-refusal">
              {checksRefusal(loadError)}
            </p>
          )}
          {checks !== null &&
            (checks.length === 0 ? (
              <p className="checks-reason">{copy.none}</p>
            ) : (
              <ul ref={listRef} className="checks-list" onFocus={noteFocus}>
                {checks.map((check) => {
                  const label = `${ids}-${check.check_id}`;
                  const running = isLive(check);
                  const run = check.last_run;
                  const asking = starting.has(check.check_id);
                  const full = live >= LIVE_LIMIT;
                  const runOff = running
                    ? checksRefusal("check_running")
                    : check.waiting
                      ? copy.waiting
                      : full
                        ? checksRefusal("run_limit")
                        : undefined;
                  return (
                    <li key={check.check_id} className="check">
                      {check.name !== null && (
                        <strong id={label} className="check-name">
                          {check.name}
                        </strong>
                      )}
                      {check.command !== null && (
                        <code className="check-command">{check.command}</code>
                      )}
                      {check.readable ? (
                        <>
                          <span className="checks-reason">{copy.limit(check.timeout_s / 60)}</span>
                          {check.setup && <span className="checks-reason">{copy.setupRow}</span>}
                          <span className="checks-reason">
                            {check.waiting ? copy.waiting : run ? runLine(run) : copy.notRun}
                          </span>
                        </>
                      ) : (
                        <span id={label} className="checks-reason">
                          {checksRefusal("check_unreadable")}
                        </span>
                      )}
                      {confirming === check.check_id ? (
                        <fieldset aria-labelledby={`${label}-ask`} className="check-actions">
                          <span id={`${label}-ask`}>
                            {copy.confirm(check.name ?? check.check_id.slice(0, 8))}
                          </span>
                          <button
                            type="button"
                            className="btn go sm"
                            data-check={check.check_id}
                            data-action="confirm"
                            onClick={() => void remove(check)}
                          >
                            {copy.remove}
                          </button>
                          <button
                            type="button"
                            className="btn txt sm"
                            data-check={check.check_id}
                            data-action="keep"
                            onClick={() => setConfirming(null)}
                          >
                            {copy.keep}
                          </button>
                        </fieldset>
                      ) : (
                        <div className="check-actions">
                          {check.readable && (
                            <button
                              type="button"
                              className="btn alt sm"
                              aria-describedby={label}
                              data-check={check.check_id}
                              data-action="run"
                              disabled={asking || running || check.waiting || full}
                              title={runOff}
                              onClick={() => void start(check)}
                            >
                              {asking ? copy.starting : copy.run}
                            </button>
                          )}
                          {running && run && (
                            <button
                              type="button"
                              className="btn txt sm"
                              aria-describedby={label}
                              data-check={check.check_id}
                              data-action="cancel"
                              onClick={() => void cancel(run)}
                            >
                              {copy.cancel}
                            </button>
                          )}
                          {check.readable && run && (
                            <button
                              type="button"
                              className="btn txt sm"
                              aria-describedby={label}
                              data-check={check.check_id}
                              data-action="output"
                              onClick={() => showOutput(check, run, "output")}
                            >
                              {copy.output}
                            </button>
                          )}
                          {check.readable && (
                            <button
                              type="button"
                              className="btn txt sm"
                              aria-describedby={label}
                              data-check={check.check_id}
                              data-action="earlier"
                              onClick={() => openHistory(check)}
                            >
                              {copy.earlier}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn txt sm"
                            aria-describedby={label}
                            data-check={check.check_id}
                            data-action="delete"
                            disabled={running}
                            title={running ? checksRefusal("check_running") : undefined}
                            onClick={() => {
                              returnTo.current = { id: check.check_id, action: "delete" };
                              setConfirming(check.check_id);
                            }}
                          >
                            {copy.remove}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ))}
          <form
            className="checks-form"
            aria-labelledby={`${ids}-add`}
            onSubmit={(event) => void submit(event)}
          >
            <h4 ref={addRef} id={`${ids}-add`} tabIndex={-1}>
              {copy.add}
            </h4>
            <label>
              {copy.name}
              <input
                type="text"
                value={name}
                spellCheck={false}
                readOnly={adding} // the form is cleared once the check is added
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label>
              {copy.command}
              <input
                type="text"
                value={command}
                spellCheck={false}
                readOnly={adding}
                onChange={(event) => setCommand(event.target.value)}
              />
            </label>
            <label>
              {copy.minutes}
              <input
                type="number"
                min={1}
                max={60}
                value={minutes}
                readOnly={adding}
                onChange={(event) => setMinutes(event.target.value)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={setup}
                disabled={adding}
                onChange={(event) => setSetup(event.target.checked)}
              />
              {copy.setup}
            </label>
            <button
              type="submit"
              className="btn go sm"
              disabled={adding || blank}
              title={blank ? copy.fill : undefined}
            >
              {adding ? copy.submitting : copy.submit}
            </button>
          </form>
        </>
      ) : (
        <section className="checks-view">
          <button ref={backRef} type="button" className="btn txt sm" onClick={back}>
            {copy.back}
          </button>
          {view.kind === "output" ? (
            <CheckOutput
              api={api}
              runId={view.runId}
              name={view.name}
              onSettled={(run) => {
                setMessage(`${view.name} — ${outcomeWords(run)}`);
                load();
              }}
            />
          ) : (
            <div>
              <h4>{copy.earlierOf(view.name)}</h4>
              {view.failed && (
                <p role="alert" className="checks-refusal">
                  {checksRefusal("unavailable")}
                </p>
              )}
              <ul className="checks-list">
                {view.runs?.map((run) => (
                  <li key={run.run_id} className="check">
                    <span className="checks-reason">{checkoutOf(run.worktree_id)}</span>
                    <span>{runLine(run)}</span>
                    <div className="check-actions">
                      <button
                        type="button"
                        className="btn txt sm"
                        onClick={() =>
                          setView({ kind: "output", runId: run.run_id, name: view.name })
                        }
                      >
                        {copy.showOutput}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
      {refusal !== null && (
        <p role="alert" className="checks-refusal">
          {refusal === NO_ANSWER ? t("projects.table.no_answer") : checksRefusal(refusal)}
        </p>
      )}
    </div>
  );
}
