import type { BotRow } from "../../clients/messaging/botsApi";
import { t } from "../../i18n/t";
import { useIdentity } from "../Avatar/identity";
import { BotFace } from "./BotFace";
import { botName } from "./team";
import "./BotRoster.css";
import "./BotsView.css";

export function BotChatBar({ bot, main, role }: { bot: BotRow; main: boolean; role?: string }) {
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
        </span>
        <span className="bot-chat-meta">
          <span>{t(main ? "bots.chat.main" : "bots.thread")}</span>
          {revision !== null ? ` · r${revision}` : null}
        </span>
      </span>
    </nav>
  );
}
