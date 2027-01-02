/** `@` in the message box: the word being typed, the agents it can name, and what keeps one of
 * them from taking work. The message stays plain text. */
import type { AccountState } from "../../clients/app/accountApi";
import type { ProviderReadiness } from "../../clients/app/shellApi";
import { t } from "../../i18n/t";
import { CHAT_AGENTS, CHAT_CAPABILITIES, type ChatAgent } from "../../state/chatAgents";

export interface Mention {
  start: number;
  end: number;
  /** The `@` or `＠` and what follows it, as typed. */
  typed: string;
}

export interface MentionAgent {
  agent: ChatAgent;
  /** Why it cannot take work now; absent when it can. */
  blocked?: string | undefined;
}

/** What an `@` that names an agent does not follow: it is then part of an address, a path or a
 * package. After a Japanese word, which ends without a space, it names one. */
export const NOT_AFTER = "(?<![\\w.+/@\\uFF20-])";
const TYPED = new RegExp(`${NOT_AFTER}[@\\uFF20][^\\s@\\uFF20]*$`);

/** The `@word` that ends at the caret; null inside a longer word. */
export function mentionAt(text: string, caret: number): Mention | null {
  const typed = TYPED.exec(text.slice(0, caret))?.[0];
  if (typed === undefined || /^[A-Za-z0-9_]/.test(text.slice(caret))) return null;
  return { start: caret - typed.length, end: caret, typed };
}

/** Whether `name` still matches what was typed; full-width letters count. */
export function mentionMatches(name: string, typed: string): boolean {
  const query = typed.slice(1).normalize("NFKC").toLowerCase();
  return name.replaceAll(" ", "").toLowerCase().includes(query);
}

export function claudeBlockedReason(claude: ProviderReadiness | undefined): string | undefined {
  if (!claude) return undefined;
  if (claude.cli === "missing") return t("chat.agent.mention.missing");
  if (claude.login === "signed_out") return t("chat.agent.mention.signed_out");
  if (!claude.can_start || claude.billing === "blocked") return t("chat.agent.mention.not_ready");
  return undefined;
}

export function accountBlockedReason(state: AccountState | undefined): string | undefined {
  if (state === "missing") return t("chat.agent.mention.missing");
  if (state === "signed_out") return t("chat.agent.mention.signed_out");
  if (state === "unavailable" || state === "outdated") return t("chat.agent.mention.not_ready");
  return undefined;
}

/** The agents a chat of `own` can hand work to: `ready` has an entry for each agent this launch
 * runs, holding why it cannot take work. The chat's own agent stands second. */
export function handOverAgents(
  own: ChatAgent,
  ready: Partial<Record<ChatAgent, string | undefined>>,
): MentionAgent[] {
  const available = CHAT_AGENTS.filter(
    (agent) => CHAT_CAPABILITIES[agent].worker && agent in ready,
  );
  const [first, ...rest] = available.filter((agent) => agent !== own);
  const order = [...(first ? [first] : []), ...(available.includes(own) ? [own] : []), ...rest];
  return order.map((agent) => ({ agent, blocked: ready[agent] }));
}

/** Whether this chat can hand work over, as the server gives chats the tools (session.py and
 * app/handover_tools.py). `ordinary`: not a Bot's or a profile's chat. `taken`: a routine run, a
 * worker or a chat that took work over. A chat about to start with another agent is new. */
export function offersHandOver(chat: {
  settings:
    | { read_only?: boolean; effective: Readonly<Record<string, unknown>> }
    | null
    | undefined;
  fork: boolean;
  switching: boolean;
  ordinary: boolean;
  taken: boolean;
}): boolean {
  const { settings } = chat;
  if (!settings || settings.read_only || settings.effective["chat.worker_mode"] === "off") {
    return false;
  }
  return !chat.fork && (chat.switching || (chat.ordinary && !chat.taken));
}
