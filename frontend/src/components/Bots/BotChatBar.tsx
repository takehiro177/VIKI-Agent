import type { BotRow } from "../../clients/messaging/botsApi";
import { t } from "../../i18n/t";
import { useIdentity } from "../Avatar/identity";
import { BotFace } from "./BotFace";
import type { TaskLabel } from "./botTaskLabel";
import { botName } from "./team";
import "./BotRoster.css";
import "./BotsView.css";

export function BotChatBar({
  bot,
  main,
  role,
  task,
}: {
  bot: BotRow;
  main: boolean;
  role?: string;
  task?: TaskLabel | null;
}) {
  const { profile, unresolved } = useIdentity();
  const revision = !unresolved && profile ? profile.revision : null;
  return (
    <nav className="bot-chat-bar" aria-label={t("bots.chat")}>
      <BotFace
        profileId={bot.profile_id}
        identity={bot.profile?.identity ?? null}
        name={botName(bot)}
        size={28}
        decorative
      />
      <span className="bot-chat-label">
        <span className="bot-chat-name">
          <strong>{botName(bot)}</strong>
          {role ? <span className="bots-role">{role}</span> : null}
          {!main && task ? <TaskName task={task} /> : null}
        </span>
        <span className="bot-chat-meta">
          <span>{t(main ? "bots.chat.main" : "bots.thread")}</span>
          {revision !== null ? ` · r${revision}` : null}
        </span>
      </span>
    </nav>
  );
}

// Only the title may ellipsize. Keep an existing PR reference in its original position.
function TaskName({ task }: { task: TaskLabel }) {
  const { title, pr, inlinePr } = task;
  const index = inlinePr ? title.indexOf(inlinePr) : -1;
  const label = (part: string) =>
    part && (
      <span className="bot-chat-task" title={title}>
        {part}
      </span>
    );
  if (inlinePr && index >= 0) {
    return (
      <>
        {label(title.slice(0, index))}
        <strong className="bot-chat-pr">{inlinePr}</strong>
        {label(title.slice(index + inlinePr.length))}
      </>
    );
  }
  return (
    <>
      {pr && <strong className="bot-chat-pr">{pr}</strong>}
      {label(title)}
    </>
  );
}
