/** The Claude account for the selected vault's Bot. The pick belongs to the Bot, not its profile. */
import type { ReactElement } from "react";
import type { BotRow } from "../../clients/messaging/botsApi";
import { t } from "../../i18n/t";
import { ClaudeAccountPicks } from "../Settings/ClaudeAccountPicks";
import type { AccountPicking } from "../Settings/claudeAccounts";

export function BotClaudeAccount({
  bot,
  picking,
}: {
  bot: BotRow | undefined;
  picking: AccountPicking;
}): ReactElement | null {
  if (!bot) return null;
  return (
    <ClaudeAccountPicks
      picking={picking}
      key={bot.bot_id}
      rows={[{ target: `bot:${bot.bot_id}`, label: t("accounts.pick.label") }]}
      defaultLabel={t("accounts.pick.bot_default")}
      hint={t("accounts.pick.bot_hint")}
    />
  );
}
