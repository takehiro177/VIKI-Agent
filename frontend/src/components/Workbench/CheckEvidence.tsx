import { useEffect, useState } from "react";
import { type ChecksApi, ChecksApiError, type CodeCheckJson } from "../../clients/code/checksApi";
import { outcomeWords } from "../../clients/code/checkWords";
import { visibleTimeout } from "../../state/visibility";

/** How often the list is read again while a run of it runs or waits. */
const POLL_MS = 2000;

const oid12 = (oid: string) => oid.slice(0, 12);

type State =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; rows: CodeCheckJson[]; stale?: boolean };

function lineFor(check: CodeCheckJson, headOid: string): string {
  const name = check.name ?? "";
  const run = check.last_run;
  if (!run) return `${name} — not run here yet`;
  if (run.outcome === "running") return `${name} — running`;
  let state: string;
  if (run.head_oid === null) state = "no Git state";
  else if (run.head_oid !== headOid) state = `another commit (${oid12(run.head_oid)})`;
  else if (run.dirty) state = "uncommitted changes at the time";
  else state = "matches this commit";
  return `${name} — ${outcomeWords(run)} · ${state}`;
}

/** Read-only: shows each check's last run in the reviewed checkout and enables nothing. */
export function CheckEvidence({
  api,
  workspaceId,
  worktreeId,
  headOid,
  shown,
  reloadKey,
}: {
  api: ChecksApi;
  workspaceId: string;
  worktreeId: string | null;
  headOid: string;
  /** False while the Review tab is hidden: no call, and one read when it shows again. */
  shown: boolean;
  /** A new value reads again at the same head: the Checks tab may have run since. */
  reloadKey: number;
}) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [hidden, setHidden] = useState(false);
  const [polls, setPolls] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new head, reloadKey or poll asks again
  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController();
    setHidden(false);
    api
      .list(workspaceId, worktreeId, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) setState({ status: "ready", rows });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const code = error instanceof ChecksApiError ? error.code : "";
        if (code === "unsupported_platform" || code === "trust_required") setHidden(true);
        // The rows stay, and the new object arms the next read while one of them is live.
        else
          setState((now) =>
            now.status === "ready" ? { ...now, stale: true } : { status: "failed" },
          );
      });
    return () => controller.abort();
  }, [api, workspaceId, worktreeId, headOid, shown, reloadKey, polls]);

  // Each answer arms the next read, until none of the runs is live.
  useEffect(() => {
    if (!shown || state.status !== "ready") return;
    if (!state.rows.some((c) => c.waiting || c.last_run?.outcome === "running")) return;
    return visibleTimeout(() => setPolls((n) => n + 1), POLL_MS);
  }, [state, shown]);

  if (hidden) return null;
  // An unreadable check has no name to show.
  const rows = state.status === "ready" ? state.rows.filter((check) => check.readable) : [];
  return (
    <section className="review-checks">
      <h3>Checks</h3>
      <p className="review-reason">
        Results of the checks saved in the Checks tab. VIKI does not require them to pass.
      </p>
      {(state.status === "failed" || (state.status === "ready" && state.stale)) && (
        <p className="review-reason">Checks could not be loaded.</p>
      )}
      {state.status === "ready" && state.rows.length === 0 && (
        <p className="review-reason">No checks yet. Add them in the Checks tab.</p>
      )}
      {rows.length > 0 && (
        <ul>
          {rows.map((check) => (
            <li key={check.check_id}>{lineFor(check, headOid)}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
