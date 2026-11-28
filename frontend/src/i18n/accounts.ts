/**
 * Several Claude accounts: Settings › Chat's list and Add form, the per-folder and per-Bot pick
 * selects, and the new chat's account select. The setting's own label and description rows are
 * `settings.key.chat_claude_accounts.*` in `settings.ts`, beside the other Chat keys.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "accounts.default": "Default (this computer's Claude Code home)",
    "accounts.restart_note":
      "Adding or removing an account takes effect after VIKI Agent restarts.",
    "accounts.remove": "Remove",
    "accounts.remove_label": "Remove {label}",
    "accounts.sign_in_label": "Sign in to {label}",
    "accounts.sign_in_opened": "Finish signing in in the window that opened.",
    "accounts.sign_in_unknown":
      "This account isn't in use in this launch. Restart VIKI Agent, then sign in.",
    "accounts.folder_missing": "Folder not found yet. Sign in creates it.",
    "accounts.not_active": "Not in use until VIKI Agent restarts.",
    "accounts.add.heading": "Add an account",
    "accounts.add.label": "Name",
    "accounts.add.folder": "Folder",
    "accounts.add.folder_hint":
      "A Claude Code home of its own, one per subscription. Sign in after VIKI Agent restarts.",
    "accounts.add.button": "Add account",
    "accounts.add.full": "You can add up to 8 accounts.",
    "accounts.add.label_required": "Enter a name.",
    "accounts.add.folder_relative": "Enter the folder's full path, starting with its drive letter.",
    "accounts.add.folder_relative_posix": "Enter the folder's full path, starting with /.",
    "accounts.add.folder_taken": "This folder is already listed.",
    "accounts.pick.label": "Claude account",
    "accounts.pick.gone": "An account that is no longer set up",
    "accounts.pick.bot_default": "Default: the folder's choice",
    "accounts.pick.bot_hint":
      "This Bot's new chats run on this account. Its choice comes before its folder's.",
    "accounts.pick.folders_heading": "Claude account per folder",
    "accounts.pick.folders_hint":
      "New chats in a folder run on the account chosen here, unless the chat or its Bot chooses another.",
    "accounts.new_chat.label": "Claude account for this chat",
    "accounts.new_chat.inherit": "Use the folder's or Bot's choice",
  },
});
