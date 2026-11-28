/** A new chat's Claude account, chosen before it starts. The first option sends nothing, so the
 * chat follows its Bot's or folder's pick; any other choice is held and written with the chat's
 * prefs before its first `session.open`. */
import type { ReactElement } from "react";
import type { ClaudeAccountView } from "../../clients/app/shellApi";
import { t } from "../../i18n/t";
import { accountName } from "../Settings/claudeAccounts";
import "./NewChatAccount.css";

export function NewChatAccount({
  accounts,
  value,
  onChange,
}: {
  /** The extra accounts this launch runs; the default is always offered too. */
  accounts: readonly ClaudeAccountView[];
  /** "" for the folder's or Bot's choice, else "default" or an account id. */
  value: string;
  onChange: (value: string) => void;
}): ReactElement {
  return (
    <select
      className="new-chat-account"
      aria-label={t("accounts.new_chat.label")}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{t("accounts.new_chat.inherit")}</option>
      <option value="default">{t("accounts.default")}</option>
      {accounts.map((account) => (
        <option key={account.id} value={account.id}>
          {accountName(account)}
        </option>
      ))}
    </select>
  );
}
