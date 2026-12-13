import { t } from "../i18n/t";
import { rejoinPrompt, type Turn } from "./view";

const MAX_TURNS = 4;
const MAX_MESSAGE = 2400;

function excerpt(text: string): string {
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text;
}

/** An editable draft from displayed, finished messages. Tool output and reasoning stay in the source. */
export function chatHandoff(turns: readonly Turn[]): string {
  const lines = turns
    .filter((turn) => turn.status !== "running")
    .slice(-MAX_TURNS)
    .flatMap((turn) => {
      const user = turn.user ? rejoinPrompt(turn.user).trim() : "";
      const assistant = turn.blocks
        .flatMap((block) => (block.kind === "text" && block.done ? [block.text] : []))
        .join("\n\n")
        .trim();
      return [
        ...(user ? [`${t("codex.handoff.user")}\n${excerpt(user)}`] : []),
        ...(assistant ? [`${t("codex.handoff.assistant")}\n${excerpt(assistant)}`] : []),
      ];
    });
  return lines.length ? [t("codex.handoff.intro"), ...lines, ""].join("\n\n") : "";
}
