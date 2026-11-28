import { useEffect, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import { en, type Key } from "../../i18n/index";
import { t, tf } from "../../i18n/t";
import { useRoots } from "../../state/sessionRoots";
import type { AgentRow } from "../../state/terminalProtocol";
import type { Terminals } from "../../state/terminals";
import { terminalRefusal } from "../Workbench/TerminalLauncher";

type Props = {
  terminals: Terminals;
  folders: readonly WorkspaceJson[];
  initialFolderId: string | null;
  onStarted: (terminalId: string) => void;
  onOpenUrl: (url: string) => void;
};

/** `terminals.refusal.<code>` when the catalog has a row for it, else the Workbench terminal
 * launcher's own words (which fall back to the root refusals in turn). */
function refusalWords(code: string): string {
  const key = `terminals.refusal.${code}` as Key;
  return key in en ? t(key) : terminalRefusal(code);
}

/** `id`, or the first folder when `id` is absent or not one of `folders`. `folders` must be
 * non-empty; `TerminalLaunch` below is the only caller and it never renders `Panel` otherwise. */
function resolveFolder(folders: readonly WorkspaceJson[], id: string): WorkspaceJson {
  const found = folders.find((row) => row.workspace_id === id);
  if (found) return found;
  const first = folders[0];
  if (!first) throw new Error("TerminalLaunch: folders must not be empty here");
  return first;
}

/**
 * The new-terminal form: choose a trusted folder (or one of its ready worktrees) and a program,
 * then start it. `folders` arrives already filtered to trusted, persistent code folders with an
 * available root (App's job); this component does not re-check that.
 */
export function TerminalLaunch({
  folders,
  terminals,
  initialFolderId,
  onStarted,
  onOpenUrl,
}: Props) {
  if (folders.length === 0) return <p>{t("terminals.no_folders")}</p>;
  return (
    <Panel
      folders={folders}
      terminals={terminals}
      initialFolderId={initialFolderId}
      onStarted={onStarted}
      onOpenUrl={onOpenUrl}
    />
  );
}

function Panel({ terminals, folders, initialFolderId, onStarted, onOpenUrl }: Props) {
  const [folderId, setFolderId] = useState(
    () => resolveFolder(folders, initialFolderId ?? "").workspace_id,
  );
  const folder = resolveFolder(folders, folderId);

  const ready = useRoots().worktrees.filter(
    (row) => row.workspace_id === folder.workspace_id && row.state === "ready",
  );
  const [chosenWorktree, setChosenWorktree] = useState<string | null>(null);
  // A worktree that is gone, not ready, or under a different folder falls back to the folder.
  const worktreeId = ready.find((row) => row.worktree_id === chosenWorktree)?.worktree_id ?? null;

  const [agents, setAgents] = useState<readonly AgentRow[] | null>(null);
  useEffect(() => {
    let live = true;
    void terminals.agents().then((rows) => {
      if (live) setAgents(rows ?? []);
    });
    return () => {
      live = false;
    };
  }, [terminals]);
  const installed = agents?.filter((agent) => agent.installed) ?? [];
  const missing = agents?.filter((agent) => !agent.installed) ?? [];
  const [program, setProgram] = useState("shell");

  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function start() {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    const result = await terminals.start({
      workspaceId: folder.workspace_id,
      worktreeId,
      agent: program,
      cols: 120,
      rows: 30,
    });
    setBusy(false);
    if ("terminalId" in result) onStarted(result.terminalId);
    else setRefusal(result.code);
  }

  return (
    <div className="terminal-launch">
      <label>
        {t("terminals.folder")}
        <select value={folder.workspace_id} onChange={(event) => setFolderId(event.target.value)}>
          {folders.map((row) => (
            <option key={row.workspace_id} value={row.workspace_id}>
              {row.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("terminals.place")}
        <select
          value={worktreeId ?? ""}
          onChange={(event) => setChosenWorktree(event.target.value || null)}
        >
          <option value="">{t("terminals.this_folder")}</option>
          {ready.map((row) => (
            <option key={row.worktree_id} value={row.worktree_id}>
              {tf("terminals.worktree", { branch: row.branch })}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("terminals.program")}
        <select value={program} onChange={(event) => setProgram(event.target.value)}>
          <option value="shell">{t("terminals.shell")}</option>
          {installed.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.label}
            </option>
          ))}
        </select>
      </label>
      {agents === null ? (
        <p>{t("terminals.loading_agents")}</p>
      ) : (
        missing.length > 0 && (
          <details>
            <summary>{t("terminals.more_agents")}</summary>
            <p>{t("terminals.more_agents_note")}</p>
            {missing.map((agent) => (
              <button
                key={agent.id}
                type="button"
                className="btn alt sm"
                onClick={() => onOpenUrl(agent.url)}
              >
                {tf("terminals.get", { label: agent.label })}
              </button>
            ))}
          </details>
        )
      )}
      <button type="button" className="btn go sm" disabled={busy} onClick={() => void start()}>
        {busy ? t("terminals.starting") : t("terminals.start")}
      </button>
      {refusal !== null && <p role="alert">{refusalWords(refusal)}</p>}
    </div>
  );
}
