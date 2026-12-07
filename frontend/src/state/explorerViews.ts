/** Which views the right rail's Explorer offers for a chat, which one opens first, and the
 * per-chat choice App keeps for the window. Pure: App builds `ViewInput` from what it knows. */

import { t } from "../i18n/t";

export type ExplorerView = "chat" | "project" | "vault" | "bot";

export interface ViewInput {
  chat: boolean;
  project: boolean;
  vault: boolean;
  bot: boolean;
}

export interface ExplorerViewState {
  id: ExplorerView;
  label: string;
  enabled: boolean;
  reason: string | null;
}

export interface ExplorerChoice {
  view: ExplorerView | null;
  changedOnly: boolean;
}

type Memory = ReadonlyMap<string, Partial<ExplorerChoice>>;

export function explorerViews(input: ViewInput): ExplorerViewState[] {
  const make = (id: ExplorerView, reason: string): ExplorerViewState => ({
    id,
    label: t(`explorer.view.${id}`),
    enabled: input[id],
    reason: input[id] ? null : reason,
  });
  return [
    make("chat", t("explorer.reason.chat")),
    make("project", t("explorer.reason.project")),
    make("vault", t("explorer.reason.vault")),
    make("bot", t("explorer.reason.bot")),
  ];
}

/** The mock's defRoot: the chat's own folder, else the Bot, else the vault, else the project. */
export function defaultView(input: ViewInput): ExplorerView | null {
  if (input.chat) return "chat";
  if (input.bot) return "bot";
  if (input.vault) return "vault";
  if (input.project) return "project";
  return null;
}

export function explorerChoice(memory: Memory, chatId: string, input: ViewInput): ExplorerChoice {
  const saved = memory.get(chatId);
  const view = saved?.view && input[saved.view] ? saved.view : defaultView(input);
  return { view, changedOnly: saved?.changedOnly ?? false };
}

export function rememberChoice(
  memory: Memory,
  chatId: string,
  patch: Partial<ExplorerChoice>,
): Map<string, Partial<ExplorerChoice>> {
  const next = new Map(memory);
  next.set(chatId, { ...memory.get(chatId), ...patch });
  return next;
}
