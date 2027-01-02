import { useEffect, useRef, useState } from "react";
import { t, tf } from "../../i18n/t";
import { type VaultRecoveryStatus, validWriteRef } from "../../state/vaultApi";
import type {
  OperationKind,
  OperationOutcome,
  RecoveryEntry,
  ResolveChoice,
  StuckOperation,
  VaultOpsApi,
} from "../../state/vaultOpsApi";
import { VaultOpsError } from "../../state/vaultOpsApi";
import { fileDay } from "../../state/vaultOverviewStats";
import { formatBytes } from "../Data/formatBytes";
import { Loading } from "../Loading/Loading";
import { STOPPED } from "./NoteActions";
import "./RecoveryPanel.css";

// The two reasons a save row can be blocked (VaultRecoveryStatus.reason), in the vault page's voice.
const REASON: Record<VaultRecoveryStatus["reason"], string> = {
  conflict: "This save is stopped because the note changed before it was saved.",
  recovery_required: "Recovery is needed because the previous save didn't finish.",
};

// Every choice acts on a half-finished save of one note, never on the restore of a deleted note.
const CHOICE_LABEL: Record<ResolveChoice, string> = {
  finish: t("vault.recovery.finish"),
  forget: "Discard record",
  drop_previous: "Delete previous version",
};
const CHOICE_CONFIRM: Record<ResolveChoice, string> = {
  finish: t("vault.recovery.finish_confirm"),
  forget: "This discards only the record of this save. The note's file doesn't change.",
  drop_previous:
    "This deletes the previous version (the backup) of this save. This can't be undone.",
};
// Until a save reaches the note, its text may be only in its hidden file.
const reasonText = (row: VaultRecoveryStatus) =>
  row.state === "reserved" || row.state === "staged"
    ? tf("vault.recovery.text_in_stage", { name: `.viki-stage-${row.operation_id}.tmp` })
    : REASON[row.reason];
const confirmText = (row: VaultRecoveryStatus, choice: ResolveChoice) =>
  // Between a save's two renames the note's name is empty.
  choice === "forget" && (row.state === "prepared" || row.state === "backed_up")
    ? t("vault.recovery.discard_absent_confirm")
    : CHOICE_CONFIRM[choice];
const KIND_LABEL: Record<OperationKind | "unreadable", string> = {
  unreadable: "Unreadable record",
  rename: "Rename",
  move: "Move",
  archive: "Archive",
  delete: "Delete",
  restore: "Restore",
};
const FORGET_STUCK_CONFIRM =
  "This discards only the app's record. The vault's files don't change, and the copy for recovery stays until it expires.";
// What a resolve or forget may leave in the vault, per the server's flags.
const STAGE_NOTE = "A hidden temporary file may remain in the vault.";
const BACKUP_NOTE = "A backup of the previous version may remain in the vault.";
const withNotes = (head: string, ...notes: string[]) => [head, ...notes].join(" ");
// Where a deleted note can go back to: its place or, where an agent keeps its files now, the vault's
// top folder. Nowhere for Bot memory.
const restorePlace = (ref: string) =>
  /^bot-memory\//i.test(ref) ? undefined : [ref, ref.split("/").pop()].find(validWriteRef);
// The record is already gone, so the list is refreshed instead of retried.
const GONE = ["unknown_publication", "unknown_operation", "recovery_missing"];
// An outcome the client cannot know: the retry keeps its command id to get the real answer.
const UNKNOWN_OUTCOME = ["unavailable", "op_in_progress"];
const GENERIC = "Couldn't complete the operation. Try again in a moment.";
// A refusal shows its typed sentence; a code not listed here shows GENERIC, never the code.
export const REFUSALS: Record<string, string> = {
  recovery_full: "The storage for deleted notes is full. Wait for one to expire.",
  vault_recovery_required:
    "An earlier operation stopped partway through. Resolve it under Unfinished operations first.",
  recovery_corrupt: "The kept copy of this note is damaged, so it can't be restored.",
  target_busy: "Another app has this note open. Close it, then try again.",
  parent_busy: "Another app briefly has this note's folder open. Try again.",
  stage_busy: "Another app briefly has this note's temporary file open. Try again.",
  operation_busy:
    "An earlier operation on this note hasn't finished. Try again in a moment. If this stays, resolve it under Unfinished operations.",
  publication_busy:
    "A save of a note at that location hasn't finished. Try again in a moment. If this stays, resolve it under Saves stopped partway through.",
  overloaded: "The vault is busy. Try again in a moment.",
  conflict: "Can't restore because a note already exists at that location.",
  stale_revision: "The vault's settings changed. Open it again.",
  workspace_changed: "The vault changed. Open it again.",
  not_resolvable: "This record can't be handled this way right now.",
  recovery_missing:
    "The copy of the deleted note has expired or has already been used. The list has been refreshed.",
  invalid_ref: "The note's reference isn't valid.",
  unknown_publication: "This record has already been handled. The list has been refreshed.",
  unknown_operation: "This record has already been handled. The list has been refreshed.",
  unsupported_filesystem: "This vault's drive can't save here.",
  // A vault folder moved on the same drive keeps its registration, and with it these records.
  path_too_long:
    "That path is too long for Windows. Move the vault folder to a shorter path on the same drive, open it again, then restore the note.",
};
const LOAD_ERROR = "Couldn't read the recovery list.";
// A 200 answer that is not "done": the restore did not happen, and the sentence says why.
const notDone = ({ status, reason }: OperationOutcome): string =>
  status === "conflict"
    ? (REFUSALS.conflict ?? GENERIC)
    : status === "recovery_required"
      ? STOPPED
      : (REFUSALS[reason ?? ""] ?? GENERIC);
const unheard = (error: unknown): boolean =>
  !(error instanceof VaultOpsError) || UNKNOWN_OUTCOME.includes(error.code);
const refusal = (error: unknown): string =>
  error instanceof VaultOpsError ? (REFUSALS[error.code] ?? GENERIC) : GENERIC;

/** The local calendar day of a server stamp. */
const expiryDay = (stamp: string): string =>
  fileDay(Date.parse(stamp) / 1000) ?? stamp.slice(0, 10);

export function RecoveryPanel({
  api,
  workspaceId,
  policyRevision,
  rootPhysicalId,
  publications,
  publicationsFailed = false,
  onRetryPublications,
  refreshKey,
  onDone,
  onPending,
  onAttention,
  forgetOnly = false,
}: {
  api: VaultOpsApi;
  workspaceId: string;
  /** A restore names the vault revision; a forget-only panel has no folder to restore into. */
  policyRevision?: number;
  rootPhysicalId?: string;
  publications: readonly VaultRecoveryStatus[];
  /** The save records could not be read, so `publications` may be out of date. */
  publicationsFailed?: boolean;
  onRetryPublications?: () => void;
  /** Changes whenever an operation elsewhere may have changed the lists. */
  refreshKey: number;
  onDone: () => void;
  /** Holds only this admitted request, including its existing recovery reload. */
  onPending?: () => () => void;
  /** The count of rows needing attention (pending saves plus stuck operations), on every change. */
  onAttention?: (count: number) => void;
  /**
   * For a vault whose folder is not available: only the app's records can be cleared, so there is
   * no restore, Finish this save or Delete previous version, which read or write the folder.
   */
  forgetOnly?: boolean;
}) {
  const [entries, setEntries] = useState<RecoveryEntry[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ id: string; choice: ResolveChoice } | null>(null);
  const [busy, setBusy] = useState(false);
  const [stuck, setStuck] = useState<StuckOperation[]>([]);
  const [confirmingStuck, setConfirmingStuck] = useState<string | null>(null);
  const [handled, setHandled] = useState<readonly string[]>([]);
  // A failed read is not an empty list: it says so and offers a retry.
  const [loadError, setLoadError] = useState(false);
  const [retries, setRetries] = useState(0);
  // A restore's command id per entry, kept only while its outcome is unknown, so a retry replays
  // the server's real answer; a definitive answer drops it, since the server remembers it per id.
  const commands = useRef(new Map<string, string>());

  useEffect(() => {
    void refreshKey;
    void retries;
    const controller = new AbortController();
    setEntries(null);
    setLoadError(false);
    api
      .recovery(workspaceId, controller.signal)
      .then((list) => {
        setEntries(list.entries);
        setStuck(list.stuck);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setEntries([]);
        setLoadError(true);
      });
    return () => controller.abort();
  }, [api, workspaceId, refreshKey, retries]);

  async function reload() {
    const list = await api.recovery(workspaceId);
    setEntries(list.entries);
    setStuck(list.stuck);
    setLoadError(false);
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    const release = onPending?.();
    try {
      await work();
      onDone();
    } catch (error) {
      setMessage(unheard(error) ? t("projects.table.no_answer") : refusal(error));
      // It may be done, so the panel's owner reads the lists again.
      if (unheard(error)) onDone();
      else if (error instanceof VaultOpsError && GONE.includes(error.code))
        await reload().catch(() => {});
    } finally {
      setBusy(false);
      release?.();
    }
  }

  // The server refuses a place that is taken.
  const restore = (entry: RecoveryEntry, to: string) =>
    run(async () => {
      if (policyRevision === undefined || rootPhysicalId === undefined) return;
      const held = commands.current.get(entry.recovery_id) ?? crypto.randomUUID();
      commands.current.set(entry.recovery_id, held);
      let outcome: OperationOutcome;
      try {
        outcome = await api.apply(
          workspaceId,
          {
            policyRevision,
            rootPhysicalId,
            kind: "restore",
            recoveryId: entry.recovery_id,
            to,
          },
          held,
        );
      } catch (error) {
        if (!unheard(error)) commands.current.delete(entry.recovery_id);
        throw error;
      }
      commands.current.delete(entry.recovery_id);
      if (outcome.status === "done") {
        setEntries((rows) => rows?.filter((row) => row.recovery_id !== entry.recovery_id) ?? null);
        setMessage(
          to === entry.ref
            ? "Restored the deleted note to its original location."
            : tf("vault.recovery.restored_elsewhere", { to }),
        );
      } else setMessage(notDone(outcome));
    });

  const resolve = (id: string, choice: ResolveChoice) =>
    run(async () => {
      try {
        const done = await api.resolve(id, choice);
        setConfirming(null);
        // A finished save that kept its previous version keeps its row, with other choices.
        if (choice !== "finish" || !done.backup_retained) setHandled((ids) => [...ids, id]);
        setMessage(
          withNotes(
            `Done: ${CHOICE_LABEL[choice]}.`,
            ...(done.stage_retained ? [STAGE_NOTE] : []),
            ...(done.backup_retained ? [BACKUP_NOTE] : []),
          ),
        );
      } catch (error) {
        if (error instanceof VaultOpsError && GONE.includes(error.code)) {
          setConfirming(null);
          setHandled((ids) => [...ids, id]);
        }
        if (choice === "finish" && error instanceof VaultOpsError) {
          // The save's text may not have reached the note.
          if (error.code === "unknown_publication") {
            setMessage(t("vault.recovery.finish_gone"));
            return;
          }
          // The try may have changed what the row offers, so its list is read again.
          if (error.code === "not_resolvable") {
            setConfirming(null);
            setMessage(t("vault.recovery.finish_refused"));
            return;
          }
        }
        throw error;
      }
    });

  const forgetStuck = (id: string) =>
    run(async () => {
      try {
        const done = await api.forgetOperation(id);
        setMessage(
          withNotes("Done: Discard record.", ...(done.stage_retained ? [STAGE_NOTE] : [])),
        );
      } finally {
        setConfirmingStuck(null);
      }
      // The record is gone either way: a failed read does not turn that into a failure.
      await reload().catch(() => {});
    });

  const deleted = entries?.filter((entry) => entry.kind === "deleted") ?? [];
  const pending = publications.filter((row) => !handled.includes(row.operation_id));
  useEffect(() => {
    onAttention?.(pending.length + stuck.length);
  }, [pending.length, stuck.length, onAttention]);
  // Every other choice reads the vault's folder, so a forget-only panel offers only Discard record.
  const choicesOf = (row: VaultRecoveryStatus) =>
    forgetOnly ? row.resolvable.filter((choice) => choice === "forget") : row.resolvable;

  return (
    <section className="recovery-panel" aria-label="Recovery">
      {loadError || publicationsFailed ? (
        <p role="alert">
          {LOAD_ERROR}{" "}
          <button
            type="button"
            className="btn alt sm"
            onClick={() => {
              setRetries((n) => n + 1);
              if (publicationsFailed) onRetryPublications?.();
            }}
          >
            Retry
          </button>
        </p>
      ) : null}
      {forgetOnly ? (
        <p className="recovery-meta">
          The vault's folder can't be opened, so this can only clear the app's records. The vault's
          files don't change.
        </p>
      ) : (
        <>
          <h3>Deleted notes</h3>
          {entries === null ? <Loading announce={false}>Loading…</Loading> : null}
          {entries !== null && !loadError && deleted.length === 0 ? (
            <p>There are no deleted notes to restore.</p>
          ) : null}
          <ul>
            {deleted.map((entry) => {
              const place = restorePlace(entry.ref);
              return (
                <li key={entry.recovery_id}>
                  <span className="recovery-ref">{entry.ref}</span>
                  <span className="recovery-meta">
                    {formatBytes(entry.byte_size)} · Expires {expiryDay(entry.expires_at)}
                  </span>
                  {place !== undefined && place !== entry.ref ? (
                    <span className="recovery-meta">
                      {tf("vault.recovery.restores_elsewhere", { to: place })}
                    </span>
                  ) : null}
                  {place !== undefined ? (
                    <button
                      type="button"
                      className="btn alt sm"
                      disabled={busy}
                      onClick={() => void restore(entry, place)}
                    >
                      Restore
                    </button>
                  ) : (
                    <span className="recovery-meta">
                      {t("vault.recovery.bot_memory_read_only")}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="recovery-meta">
            Restoring here brings one deleted note back from the app's storage location. It's
            different from restoring from a backup into another folder.
          </p>
        </>
      )}
      <h3>Saves stopped partway through</h3>
      {pending.length === 0 && !publicationsFailed ? (
        <p>There are no unfinished save records.</p>
      ) : null}
      <ul>
        {pending.map((row) => (
          <li key={row.operation_id}>
            <span className="recovery-ref">{row.ref}</span>
            <span className="recovery-meta">{reasonText(row)}</span>
            {choicesOf(row).map((choice) =>
              confirming?.id === row.operation_id && confirming.choice === choice ? (
                <span key={choice} className="recovery-confirm">
                  <span>{confirmText(row, choice)}</span>
                  <button
                    type="button"
                    className="btn alt sm"
                    disabled={busy}
                    onClick={() => void resolve(row.operation_id, choice)}
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    className="btn txt sm"
                    disabled={busy}
                    onClick={() => setConfirming(null)}
                  >
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  key={choice}
                  type="button"
                  className="btn alt sm"
                  disabled={busy}
                  onClick={() => setConfirming({ id: row.operation_id, choice })}
                >
                  {CHOICE_LABEL[choice]}
                </button>
              ),
            )}
          </li>
        ))}
      </ul>
      <h3>Unfinished operations</h3>
      {/* The Deleted notes part above has its own line while the same read runs. */}
      {entries === null && forgetOnly ? <Loading announce={false}>Loading…</Loading> : null}
      {entries !== null && stuck.length === 0 && !loadError ? (
        <p>There are no unfinished operations.</p>
      ) : null}
      <ul>
        {stuck.map((op) => (
          <li key={op.operation_id}>
            <span>{KIND_LABEL[op.kind]}</span>
            <span className="recovery-ref">
              {op.paths.length === 0 ? "—" : op.paths.join(" → ")}
            </span>
            {confirmingStuck === op.operation_id ? (
              <span className="recovery-confirm">
                <span>{FORGET_STUCK_CONFIRM}</span>
                <button
                  type="button"
                  className="btn alt sm"
                  disabled={busy}
                  onClick={() => void forgetStuck(op.operation_id)}
                >
                  Apply
                </button>
                <button
                  type="button"
                  className="btn txt sm"
                  disabled={busy}
                  onClick={() => setConfirmingStuck(null)}
                >
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="btn alt sm"
                disabled={busy}
                onClick={() => setConfirmingStuck(op.operation_id)}
              >
                Discard record
              </button>
            )}
          </li>
        ))}
      </ul>
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}
