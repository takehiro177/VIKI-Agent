/** The Claude account a Bot's new chats run on, chosen in Bot settings. The pick is keyed by the
 * Bot's own id (`bot:<bot_id>`), which is read from the Bots API for this profile and workspace;
 * every answer is dropped once either changes. Nothing renders until that Bot row is known. */
import { type ReactElement, useEffect, useState } from "react";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { t } from "../../i18n/t";
import { ClaudeAccountPicks } from "../Settings/ClaudeAccountPicks";
import type { AccountPicking } from "../Settings/claudeAccounts";

export function BotClaudeAccount({
  api,
  profileId,
  workspaceId,
  picking,
}: {
  api: BotsApi;
  profileId: string;
  workspaceId: string;
  picking: AccountPicking;
}): ReactElement | null {
  const [bot, setBot] = useState<{ scope: string; row: BotRow | null } | null>(null);
  const scope = `${profileId}:${workspaceId}`;

  useEffect(() => {
    const controller = new AbortController();
    api.list(controller.signal).then(
      (list) => {
        if (controller.signal.aborted) return;
        const row =
          list.bots.find(
            (item) => item.profile_id === profileId && item.workspace_id === workspaceId,
          ) ?? null;
        setBot({ scope: `${profileId}:${workspaceId}`, row });
      },
      () => {
        // Without a Bot row there is nothing to pick for; Add as Bot reports the same failed read.
      },
    );
    return () => controller.abort();
  }, [api, profileId, workspaceId]);

  const row = bot?.scope === scope ? bot.row : null;
  if (row === null) return null;
  return (
    <ClaudeAccountPicks
      picking={picking}
      rows={[{ target: `bot:${row.bot_id}`, label: t("accounts.pick.label") }]}
      defaultLabel={t("accounts.pick.bot_default")}
      hint={t("accounts.pick.bot_hint")}
    />
  );
}
