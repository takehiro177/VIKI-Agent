import { type ReactElement, useState } from "react";
import { t, tf } from "../../i18n/t";
import {
  factsText,
  type BranchTree as Tree,
  type TreeRow,
  type TreeWho,
} from "../../state/branchTree";
import { Avatar } from "../Avatar/Avatar";
import { BotFace } from "../Bots/BotFace";
import { Icon } from "../Icon/Icon";
import { STAGE_WORD, StageMark } from "../Projects/StageMark";
import { CheckGlyph } from "./CheckGlyph";
import { WorkFold } from "./WorkFold";
import "./WorkRows.css";
import "./BranchTree.css";

export const TREE_FOLD = "work.branches";

const CHECK_WORD = {
  failed: "work_tab.tree.checks_failed",
  passed: "work_tab.tree.checks_passed",
  running: "work_tab.tree.checks_running",
} as const;

function whoName(who: TreeWho): string {
  return who.kind === "bot" ? who.name : who.title;
}

/** A Bot's face (an initial when it has no profile) or a chat glyph, named for a screen reader. */
function Who({ who }: { who: TreeWho }): ReactElement {
  const name = whoName(who);
  return (
    <span className="work-tree-who" title={name}>
      {who.kind === "chat" ? (
        <span role="img" aria-label={name} className="work-tree-chat">
          <Icon name="chat" size={14} />
        </span>
      ) : who.profileId !== null ? (
        <BotFace profileId={who.profileId} identity={who.identity} name={name} size={16} />
      ) : (
        <Avatar name={name} avatarId={null} accent="slate" shape="rounded" size={16} />
      )}
    </span>
  );
}

function rowTitle(row: TreeRow): string {
  if (row.here) return t("work_tab.tree.here_tip");
  const stage = STAGE_WORD[row.stage];
  return row.who === null
    ? stage
    : tf("work_tab.tree.works_here", { stage, who: whoName(row.who) });
}

function Cells({ row }: { row: TreeRow }): ReactElement {
  const checks = row.pull?.kind === "open" ? row.pull.checks : null;
  const facts = factsText(row);
  return (
    <>
      <span className="work-tree-elbow" aria-hidden="true">
        └
      </span>{" "}
      <span className="work-tree-mark">
        <StageMark stage={row.stage} quiet />
      </span>{" "}
      <span className="work-tree-name" title={row.name}>
        {row.name}
      </span>{" "}
      {row.here ? <span className="work-tree-here">{t("work_tab.tree.here")}</span> : null}{" "}
      <span className="work-tree-facts">
        <span className="work-tree-stage" aria-hidden="true">
          {STAGE_WORD[row.stage]}
          {facts !== "" || checks !== null ? " · " : ""}
        </span>
        {facts}
        {checks !== null ? (
          <>
            {" "}
            <CheckGlyph state={checks} label={t(CHECK_WORD[checks])} />
          </>
        ) : null}
      </span>{" "}
      {row.who !== null ? <Who who={row.who} /> : null}
    </>
  );
}

function BaseLine({ tree }: { tree: Tree }): ReactElement {
  return (
    <div className="work-tree-base">
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M5 4.5v7 M11 4.5V6c0 2.5-2 3.5-6 3.5 M5 2.5a1 1 0 1 1 0 2a1 1 0 1 1 0-2z M11 2.5a1 1 0 1 1 0 2a1 1 0 1 1 0-2z M5 11.5a1 1 0 1 1 0 2a1 1 0 1 1 0-2z" />
      </svg>
      {tree.baseName !== null ? <span className="work-tree-branch">{tree.baseName}</span> : null}
      <span className="work-tree-main">
        {tree.mainState !== null
          ? `${t("work_tab.tree.main_checkout")} · ${tree.mainState}`
          : t("work_tab.tree.main_checkout")}
      </span>
    </div>
  );
}

function Body({
  tree,
  terminal,
  onOpenChat,
  onOpenPage,
  onRetry,
}: {
  tree: Tree;
  terminal: boolean;
  onOpenChat: (sessionId: string) => void;
  onOpenPage: (worktreeId: string) => void;
  onRetry: () => void;
}): ReactElement {
  // The parent remounts this section per project, so the expansion needs no reset.
  const [all, setAll] = useState(false);
  if (tree.state === "untrusted") return <p className="work-note">{t("projects.why.untrusted")}</p>;
  if (tree.state === "protected") return <p className="work-note">{t("projects.why.protected")}</p>;
  if (tree.state === "gone") return <p className="work-note">{t("projects.folder_gone")}</p>;
  const count = all || tree.more === null ? tree.rows.length : tree.shown;
  return (
    <>
      <BaseLine tree={tree} />
      {tree.gitFailed ? (
        <p className="work-note">
          {t("projects.git_unknown")}{" "}
          <button type="button" className="work-more" onClick={onRetry}>
            {t("common.button.retry")}
          </button>
        </p>
      ) : null}
      {tree.rows.length === 0 && !tree.gitFailed ? (
        <p className="work-note">{t("projects.state.no_worktrees")}</p>
      ) : null}
      {tree.rows.length > 0 ? (
        <ul className="work-rows">
          {tree.rows.slice(0, count).map((row) => (
            <li key={row.worktreeId}>
              {row.here ? (
                <div
                  className="work-tree-row"
                  data-depth={row.depth}
                  title={terminal ? "This terminal started here" : rowTitle(row)}
                  aria-current="true"
                >
                  <Cells row={row} />
                </div>
              ) : (
                <button
                  type="button"
                  className="work-tree-row"
                  data-depth={row.depth}
                  title={rowTitle(row)}
                  onClick={() =>
                    row.openChat !== null ? onOpenChat(row.openChat) : onOpenPage(row.worktreeId)
                  }
                >
                  <Cells row={row} />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {tree.more !== null && !all ? (
        <button type="button" className="work-more" onClick={() => setAll(true)}>
          {tree.more}
        </button>
      ) : null}
    </>
  );
}

export function BranchTree({
  project,
  terminal = false,
  tree,
  open,
  onToggle,
  onOpenChat,
  onOpenPage,
  onRetry,
}: {
  project: string;
  terminal?: boolean;
  tree: Tree;
  open?: boolean | undefined;
  onToggle?: (() => void) | undefined;
  onOpenChat: (sessionId: string) => void;
  onOpenPage: (worktreeId: string) => void;
  onRetry: () => void;
}): ReactElement {
  return (
    <WorkFold
      title={tf("work_tab.tree.title", { project })}
      total={tree.state === "ok" ? String(tree.rows.length) : ""}
      open={open}
      onToggle={onToggle}
    >
      <Body
        tree={tree}
        terminal={terminal}
        onOpenChat={onOpenChat}
        onOpenPage={onOpenPage}
        onRetry={onRetry}
      />
    </WorkFold>
  );
}
