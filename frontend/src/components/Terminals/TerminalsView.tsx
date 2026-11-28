/**
 * The Terminals tab: a tablist of open terminals (your shell, or a CLI agent, in a trusted code
 * folder or one of its worktrees) and the selected one's live screen. State, streaming and xterm
 * wiring belong to P13-P15b (state/terminals.ts, state/terminalStreams.ts, TerminalScreens.ts);
 * this view only calls into them. The panel shows exactly one of four things: the unsupported
 * notice, the new-terminal form (also shown with no rows at all), an ended terminal's banner, or
 * the selected terminal's live screen.
 */
import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import { en, type Key } from "../../i18n/index";
import { t, tf } from "../../i18n/t";
import { useRoots } from "../../state/sessionRoots";
import type { TerminalRow } from "../../state/terminalProtocol";
import type { Terminals } from "../../state/terminals";
import { terminalRefusal } from "../Workbench/TerminalLauncher";
import "./Terminals.css";
import { TerminalLaunch } from "./TerminalLaunch";
import type { TerminalScreens } from "./TerminalScreens";

export interface TerminalsViewProps {
  terminals: Terminals;
  screens: TerminalScreens;
  folders: readonly WorkspaceJson[];
  selectedId: string | null;
  onSelect: (terminalId: string) => void;
  unread: ReadonlySet<string>;
  renderBack?: (onBack: () => void) => ReactNode;
  onBack: () => void;
  onOpenUrl: (url: string) => void;
}

type Activity = "working" | "waiting" | "idle" | "ended";

/** A row's dot state: `ended` wins over whatever activity it last reported; a row that has not
 * reported one yet (a plain shell has no probe) reads as calm, not as any busier state. */
function activityOf(row: TerminalRow): Activity {
  return row.ended ? "ended" : (row.activity ?? "idle");
}

const ACTIVITY_LABEL: Record<Activity, Key> = {
  working: "terminals.state.working",
  waiting: "terminals.state.waiting",
  idle: "terminals.state.idle",
  ended: "terminals.state.ended",
};

/** "Folder" or "Folder · branch", the same join `sessionRoots.ts`'s `folderLabel` uses; App's
 * terminal notices use it for their `{where}` placeholder too. */
export function folderCaption(
  row: TerminalRow,
  folders: readonly WorkspaceJson[],
  worktrees: readonly WorktreeJson[],
): string {
  const name =
    folders.find((folder) => folder.workspace_id === row.workspace_id)?.name ?? "Unknown folder";
  if (row.worktree_id === null) return name;
  const worktree = worktrees.find((item) => item.worktree_id === row.worktree_id);
  return worktree ? `${name} · ${worktree.branch}` : name;
}

/** `terminals.refusal.<code>` when the catalog has a row for it, else the Workbench terminal
 * launcher's own words (which fall back to the root refusals in turn) — the same two-tier lookup
 * `TerminalLaunch.tsx` uses for the same `Terminals.start()` refusal codes. */
function refusalWords(code: string): string {
  const key = `terminals.refusal.${code}` as Key;
  return key in en ? t(key) : terminalRefusal(code);
}

export function TerminalsView({
  terminals,
  screens,
  folders,
  selectedId,
  onSelect,
  unread,
  renderBack,
  onBack,
  onOpenUrl,
}: TerminalsViewProps): ReactElement {
  const snapshot = useSyncExternalStore(terminals.subscribe, terminals.getSnapshot);
  const { worktrees } = useRoots();
  const [newPane, setNewPane] = useState(false);
  const previousId = useRef(selectedId);
  useEffect(() => {
    if (previousId.current !== selectedId) setNewPane(false);
    previousId.current = selectedId;
  }, [selectedId]);
  const heading = useRef<HTMLHeadingElement>(null);
  // A layout effect, so it runs before ScreenHost's effect focuses a screen shown at once (a
  // notice's click): that screen keeps the keyboard.
  useLayoutEffect(() => heading.current?.focus(), []);

  const { rows } = snapshot;
  const selected = rows.find((row) => row.terminal_id === selectedId) ?? null;

  /** Closes `id`, then — only when it was the selected row — selects whichever row now sits at
   * its old index (the one after it, else the one before), the same rule `Workbench.tsx`'s
   * `closeFileTab` uses for its tab strip. Leaves selection alone otherwise: closing a background
   * row never moves it. */
  function closeTerminal(id: string): void {
    const index = rows.findIndex((row) => row.terminal_id === id);
    terminals.close(id);
    if (id !== selectedId || index < 0) return;
    const remaining = rows.filter((row) => row.terminal_id !== id);
    const next = remaining[index] ?? remaining[index - 1];
    if (next) onSelect(next.terminal_id);
  }

  return (
    <section className="terminals-view" aria-label={t("terminals.title")}>
      {renderBack?.(onBack) ?? (
        <button type="button" className="btn txt sm" onClick={onBack}>
          Back to chat
        </button>
      )}
      <header className="page-head">
        <h1 className="page-title" ref={heading} tabIndex={-1}>
          {t("terminals.title")}
        </h1>
      </header>
      {!snapshot.supported ? (
        <p role="alert">{t("terminals.unsupported")}</p>
      ) : (
        <div className="terminals-body">
          <div className="terminals-list">
            <button type="button" className="btn go" onClick={() => setNewPane(true)}>
              {t("terminals.new")}
            </button>
            <div role="tablist" aria-label={t("terminals.title")} className="terminals-tabs">
              {rows.map((row) => {
                const isSelected = !newPane && row.terminal_id === selectedId;
                const activity = activityOf(row);
                return (
                  <div key={row.terminal_id} className="terminals-tab-row" role="presentation">
                    <button
                      type="button"
                      className="terminals-tab"
                      role="tab"
                      aria-selected={isSelected}
                      onClick={() => {
                        setNewPane(false);
                        onSelect(row.terminal_id);
                      }}
                    >
                      <span className="terminals-tab-title">
                        <span
                          className="term-dot"
                          data-activity={activity}
                          role="img"
                          aria-label={t(ACTIVITY_LABEL[activity])}
                        />
                        <span>{row.title}</span>
                        {unread.has(row.terminal_id) ? (
                          <span className="terminals-tab-unread">{t("terminals.unread")}</span>
                        ) : null}
                      </span>
                      <span className="terminals-tab-caption">
                        {folderCaption(row, folders, worktrees)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="terminals-tab-close"
                      aria-label={tf("terminals.close", { title: row.title })}
                      onClick={(event) => {
                        event.stopPropagation();
                        closeTerminal(row.terminal_id);
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="terminals-pane">
            {newPane || rows.length === 0 ? (
              <TerminalLaunch
                terminals={terminals}
                folders={folders}
                initialFolderId={null}
                onStarted={(terminalId) => {
                  setNewPane(false);
                  onSelect(terminalId);
                }}
                onOpenUrl={onOpenUrl}
              />
            ) : selected ? (
              selected.ended ? (
                <EndedBanner
                  key={selected.terminal_id}
                  row={selected}
                  terminals={terminals}
                  onSelect={onSelect}
                  onClose={closeTerminal}
                />
              ) : (
                <ScreenHost
                  key={selected.terminal_id}
                  id={selected.terminal_id}
                  screens={screens}
                />
              )
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}

/** Mounts `id`'s screen into a host div owned here, fits it once plus on every host resize, and
 * focuses it; unmounting (a different id selected, or this view going away) parks it back off
 * screen through `screens.unmount` rather than disposing it, so its scrollback survives. */
function ScreenHost({ id, screens }: { id: string; screens: TerminalScreens }): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    screens.mount(id, host);
    screens.fit(id);
    screens.focus(id);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => screens.fit(id));
    observer?.observe(host);
    return () => {
      observer?.disconnect();
      screens.unmount(id);
    };
  }, [id, screens]);
  return <div className="terminals-screen-host" ref={hostRef} />;
}

/** `row`'s ended notice: starting again re-sends the exact folder, worktree and agent it had;
 * keyed by the parent so switching ended rows always starts from a clean `busy`/`refusal`. */
function EndedBanner({
  row,
  terminals,
  onSelect,
  onClose,
}: {
  row: TerminalRow;
  terminals: Terminals;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function startAgain() {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    const result = await terminals.start({
      workspaceId: row.workspace_id,
      worktreeId: row.worktree_id,
      agent: row.agent,
      cols: 120,
      rows: 30,
    });
    setBusy(false);
    if ("terminalId" in result) onSelect(result.terminalId);
    else setRefusal(result.code);
  }

  return (
    <div className="terminals-ended">
      <p>
        {row.exit_code === null
          ? tf("terminals.ended_unknown", { title: row.title })
          : tf("terminals.ended", { title: row.title, code: row.exit_code })}
      </p>
      <button type="button" className="btn go sm" disabled={busy} onClick={() => void startAgain()}>
        {busy ? t("terminals.starting") : t("terminals.again")}
      </button>
      <button type="button" className="btn alt sm" onClick={() => onClose(row.terminal_id)}>
        {tf("terminals.close", { title: row.title })}
      </button>
      {refusal !== null && <p role="alert">{refusalWords(refusal)}</p>}
    </div>
  );
}
