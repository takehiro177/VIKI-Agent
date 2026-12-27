import { useEffect, useRef, useState } from "react";
import { t, tf } from "../../i18n/t";
import type { VaultRecoveryStatus } from "../../state/vaultApi";
import { VaultOpsError } from "../../state/vaultOpsApi";

export interface CodeRecoveryApi {
  list(signal?: AbortSignal): Promise<VaultRecoveryStatus[]>;
  finish(operationId: string): Promise<unknown>;
  forget(operationId: string): Promise<unknown>;
}

const TRY_AGAIN = "That did not work. Try again in a moment.";

export function CodeRecovery({
  recovery,
  workspaceId,
  refreshKey,
}: {
  recovery: CodeRecoveryApi;
  workspaceId: string;
  refreshKey: number;
}) {
  const [rows, setRows] = useState<VaultRecoveryStatus[]>([]);
  const [failed, setFailed] = useState("");
  const [readFailed, setReadFailed] = useState(false);
  const readTarget = useRef<{ recovery: CodeRecoveryApi; workspaceId: string } | null>(null);
  const readCall = useRef<AbortController | null>(null);
  /** Records being settled, until the list is read again: a second press would find its record gone
   * and report a save that landed as unsure. */
  const settling = useRef(new Set<string>());

  function read() {
    const target = readTarget.current;
    if (target === null) return;
    readCall.current?.abort();
    const controller = new AbortController();
    readCall.current = controller;
    return target.recovery.list(controller.signal).then(
      (list) => {
        if (!controller.signal.aborted) {
          setReadFailed(false);
          setRows(list.filter((r) => r.workspace_id === target.workspaceId));
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setRows([]);
          setReadFailed(true);
        }
      },
    );
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: read uses the current mounted target; refreshKey is the caller's reload signal.
  useEffect(() => {
    readTarget.current = { recovery, workspaceId };
    setRows([]);
    setFailed("");
    setReadFailed(false);
    void read();
    return () => {
      readTarget.current = null;
      readCall.current?.abort();
    };
  }, [recovery, workspaceId, refreshKey]);

  async function resolve(row: VaultRecoveryStatus, choice: "finish" | "forget") {
    const target = readTarget.current;
    if (target === null || row.workspace_id !== target.workspaceId) return;
    if (settling.current.has(row.operation_id)) return;
    const ask = row.resolvable.includes("finish")
      ? t("vault.recovery.forget_absent_file_confirm")
      : "This drops the app's record only; the file does not change. Temporary files starting .viki-stage- or .viki-backup- may remain in the folder.";
    if (choice === "forget" && !window.confirm(ask)) return;
    setFailed("");
    settling.current.add(row.operation_id);
    try {
      await settle(target, row, choice);
    } finally {
      settling.current.delete(row.operation_id);
    }
  }

  async function settle(
    target: { recovery: CodeRecoveryApi; workspaceId: string },
    row: VaultRecoveryStatus,
    choice: "finish" | "forget",
  ) {
    try {
      await target.recovery[choice](row.operation_id);
    } catch (error) {
      const code = error instanceof VaultOpsError ? error.code : "unavailable";
      const unheard = code === "unavailable";
      const finish = choice === "finish";
      const gone = code === "unknown_publication";
      const refused = finish && code === "not_resolvable";
      // A record already gone needs no words after Forget: the reread is the whole answer.
      if (readTarget.current === target && (finish || !gone))
        setFailed(
          gone
            ? t("vault.recovery.finish_gone")
            : refused
              ? t("vault.recovery.finish_refused")
              : unheard
                ? t("projects.table.no_answer")
                : TRY_AGAIN,
        );
      // A refused finish may have changed what the row offers, and one with no answer may be done.
      if (!gone && !refused && !unheard) return;
    }
    await read();
  }

  if (readFailed && rows.length === 0) {
    return (
      <section className="code-recovery">
        <p role="alert">Couldn't read the recovery state.</p>
        <button type="button" className="btn txt sm" onClick={() => void read()}>
          Retry
        </button>
      </section>
    );
  }
  if (rows.length === 0 && !failed) return null;
  return (
    <section className="code-recovery">
      <h3>Stopped saves</h3>
      {rows.length > 0 ? <p>Restarting VIKI Agent finishes most of them.</p> : null}
      <ul>
        {rows.map((row) => (
          <li key={row.operation_id}>
            <span className="mono">{row.ref}</span>
            <span>
              {row.state === "reserved" || row.state === "staged"
                ? tf("vault.recovery.text_in_stage", {
                    name: `.viki-stage-${row.operation_id}.tmp`,
                  })
                : row.reason === "conflict"
                  ? "Stopped because the file changed before the save."
                  : "The previous save did not finish and needs recovery."}
            </span>
            {row.resolvable.includes("finish") && (
              <button type="button" onClick={() => void resolve(row, "finish")}>
                {t("vault.recovery.finish")}
              </button>
            )}
            <button type="button" onClick={() => void resolve(row, "forget")}>
              Forget the record
            </button>
          </li>
        ))}
      </ul>
      {failed ? <p role="status">{failed}</p> : null}
    </section>
  );
}
