/** The line where a chat's agent sends another chat a message: to which, and what came of it. */
import type { ReactElement } from "react";
import { en, type Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import type { MessageBlock } from "../../state/view";
import { Icon } from "../Icon/Icon";
import { StateMark } from "../LeftRail/StateMark";
import "./Handover.css";

/** How it stands; `running`: the reply that sends it goes on. */
export function messageState(block: MessageBlock, running: boolean): string {
  if (block.status === "sent") return t(block.joined ? "chat_message.joined" : "chat_message.sent");
  if (block.status === "asking")
    return t(running ? "chat_message.waits" : "chat_message.no_answer");
  const key = `chat_message.refused.${block.refusal}`;
  if (!Object.hasOwn(en, key)) return t("chat_message.not_sent");
  const why = t(key as Key);
  // Of this one nobody can say that it was not sent.
  return block.refusal === "unknown" ? why : tf("chat_message.not_sent_why", { why });
}

export function MessageLine({
  block,
  running,
  onOpen,
}: {
  block: MessageBlock;
  running: boolean;
  onOpen?: (() => void) | undefined;
}): ReactElement {
  const to = block.title
    ? tf("chat_message.to", { title: block.title })
    : t("chat_message.to_unnamed");
  return (
    <div className="handback">
      {block.status === "asking" && running ? (
        <StateMark state="needs" word="" />
      ) : (
        <span className="state-mark">
          <Icon name="chat" size={14} />
        </span>
      )}
      <span>{`${to} · ${messageState(block, running)}`}</span>
      {block.childId && onOpen ? (
        <button
          type="button"
          className="btn txt sm"
          aria-label={tf("handover.open.label", { title: block.title })}
          onClick={onOpen}
        >
          {t("handover.open")}
        </button>
      ) : null}
    </div>
  );
}
