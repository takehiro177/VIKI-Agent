import type { ReactElement } from "react";
import { t, tf } from "../../i18n/t";
import type { GitChip } from "../../protocol";
import { shortAge } from "../../state/shortAge";
import { NOTE_PATH } from "../../state/sources";
import { type VaultRow, vaultRows } from "../../state/vaultRows";
import { ShowAll, WorkFold } from "./WorkFold";
import "./WorkRows.css";

export const NOTES_FOLD = "work.notes";

const LETTER_WORD = {
  added: "work_tab.change.added",
  modified: "work_tab.change.modified",
  deleted: "work_tab.change.deleted",
  untracked: "work_tab.change.untracked",
  conflicted: "work_tab.change.conflicted",
} as const;

function NoteRow({
  row,
  onOpenNote,
  onOpenFolder,
}: {
  row: VaultRow;
  onOpenNote: (path: string) => void;
  onOpenFolder: (path: string) => void;
}): ReactElement {
  const inner = (
    <>
      <span
        role="img"
        aria-label={t(LETTER_WORD[row.change])}
        className={`work-row-letter is-${row.letter === "A" ? "added" : row.letter === "D" || row.letter === "!" ? "deleted" : "modified"}`}
      >
        {row.letter}
      </span>
      <span className="work-row-name" title={row.path}>
        {row.folder ? `${row.name}/` : row.name}
        {row.dir ? (
          <>
            {" "}
            <span className="work-row-dir">{row.dir}</span>
          </>
        ) : null}
      </span>
      {row.mine ? (
        <span role="img" className="work-row-dot" aria-label={t("work_tab.notes.mine")} />
      ) : null}
    </>
  );
  // The Vault view opens notes and folders only, and a deleted note is not there any more.
  if (row.change === "deleted" || !(row.folder || NOTE_PATH.test(row.path))) {
    return (
      <li className="work-row" title={row.path}>
        {inner}
      </li>
    );
  }
  return (
    <li>
      <button
        type="button"
        className="work-row"
        title={t(row.folder ? "work_tab.notes.open_folder" : "work_tab.notes.open")}
        onClick={() =>
          row.folder ? onOpenFolder(row.path.replace(/\/+$/, "")) : onOpenNote(row.path)
        }
      >
        {inner}
      </button>
    </li>
  );
}

/** The vault chat's "Changed since the last commit" section. `changes` is the rails value as it
 * crossed the wire; it draws only while the vault is dirty and a row survived validation. */
export function VaultChanges({
  changes,
  dirty,
  git,
  mine,
  nowMs,
  onOpenNote,
  onOpenFolder,
  open,
  onToggle,
}: {
  changes: unknown;
  dirty: number | null;
  git: GitChip;
  mine: readonly string[];
  nowMs: number;
  onOpenNote: (path: string) => void;
  onOpenFolder: (path: string) => void;
  open?: boolean | undefined;
  onToggle?: (() => void) | undefined;
}): ReactElement | null {
  const read = vaultRows(changes, mine);
  if (dirty === null || dirty <= 0 || read === null || read.rows.length === 0) return null;
  // Keep this chat's work visible even if other changes fill the first five rows.
  const rows = read.rows.sort((a, b) => Number(b.mine) - Number(a.mine));
  const commitAt = git.committed_at ? Date.parse(git.committed_at) : Number.NaN;
  const lastCommit =
    git.branch !== "" && !Number.isNaN(commitAt)
      ? tf("work_tab.notes.last_commit", { branch: git.branch, age: shortAge(nowMs - commitAt) })
      : null;
  return (
    <WorkFold
      title={t("work_tab.notes.title")}
      total={String(dirty)}
      open={open}
      onToggle={onToggle}
    >
      <ShowAll total={rows.length}>
        {(count) => (
          <ul className="work-rows">
            {rows.slice(0, count).map((row) => (
              <NoteRow
                key={row.path}
                row={row}
                onOpenNote={onOpenNote}
                onOpenFolder={onOpenFolder}
              />
            ))}
          </ul>
        )}
      </ShowAll>
      {lastCommit ? <p className="work-note">{lastCommit}</p> : null}
      {dirty > rows.length ? (
        <p className="work-note">
          {tf("work_tab.notes.not_listed", { count: dirty - rows.length })}
        </p>
      ) : null}
    </WorkFold>
  );
}
