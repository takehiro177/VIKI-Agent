import type { GitChip } from "../../protocol";
import { shortAge } from "../../state/shortAge";
import { type ChatDigest, NOTE_PATH, noteLabel } from "../../state/sources";
import { Icon } from "../Icon/Icon";
import { VaultTiles, type VaultTilesProps } from "./VaultTiles";
import "./VaultWork.css";

interface VaultWorkProps extends VaultTilesProps {
  name: string | null;
  git: GitChip;
  nowMs: number;
  digest: ChatDigest | null;
  deleted: ReadonlySet<string>;
  onOpenNote?: (path: string) => void;
}

/** The digest is newest first within each group. Give edits priority, then fill from reads.
 * Only a resolved path is a destination. Plain transcript labels stay in Files. */
function chatNotes(digest: ChatDigest, deleted: ReadonlySet<string>) {
  const notes = new Map<string, string>();
  for (const group of ["changed", "read"] as const) {
    for (const { path } of digest[group]) {
      if (!path || !NOTE_PATH.test(path) || deleted.has(path) || notes.has(path)) continue;
      notes.set(path, group === "changed" ? "Edited" : "Read");
      if (notes.size === 3) return notes;
    }
  }
  return notes;
}

export function VaultWork({
  name,
  git,
  nowMs,
  digest,
  deleted,
  onOpenNote,
  ...tiles
}: VaultWorkProps) {
  const { counts, onOpen } = tiles;
  const inbox = Boolean(counts && counts.inbox > 0);
  const commit = Date.parse(git.committed_at);
  const notes = digest && onOpenNote ? chatNotes(digest, deleted) : null;
  return (
    <section className="vault-work" aria-label="Vault activity">
      <div className="vault-work-head">
        <Icon name="folder" size={16} />
        <h3 title={name || "Vault folders"}>{name || "Vault folders"}</h3>
        {onOpen && (
          <button
            type="button"
            className="btn txt sm"
            onClick={() => onOpen(inbox ? "00-inbox" : "")}
          >
            {inbox ? "Open inbox" : "Browse vault"}
            <Icon name="chevron" size={12} />
          </button>
        )}
      </div>
      <VaultTiles {...tiles} />
      {counts === null && (
        <p className="work-note">
          Folder counts unavailable. The vault may be very large or the disk slow. VIKI Agent tries
          again on the next refresh.
        </p>
      )}
      {notes && (
        <div className="vault-work-chat">
          <h4>Notes in this chat</h4>
          {notes.size > 0 ? (
            <ul>
              {Array.from(notes, ([path, action]) => (
                <li key={path}>
                  <button type="button" title={path} onClick={() => onOpenNote?.(path)}>
                    <span className="vault-work-note">
                      <span>{noteLabel(path)}</span>
                      {path.includes("/") && (
                        <span className="vault-work-folder">
                          {path.slice(0, path.lastIndexOf("/"))}
                        </span>
                      )}
                    </span>
                    <span className="vault-work-action">{action}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="work-note">No notes to show yet.</p>
          )}
        </div>
      )}
      {git.state === "known" && git.dirty === 0 && (
        <div className="vault-work-clean">
          <Icon name="check" size={14} />
          <div>
            No pending changes
            {Number.isFinite(commit) && commit <= nowMs && (
              <p className="work-note">Last commit {shortAge(nowMs - commit)} ago</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
