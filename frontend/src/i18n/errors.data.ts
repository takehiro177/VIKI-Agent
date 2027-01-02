/**
 * The data module's error codes: the export/import/reset codes, the reset-reason rows
 * `resetReasonText` falls back to, and the one import-unsupported reason.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "error.invalid_kind": "Unknown export kind.",
    "error.invalid_include": "Unknown export option.",
    "error.denied_destination":
      "Exports cannot be written inside a vault, the app data folder, ~/.claude, ~/.codex or ~/.copilot.",
    "error.preview_expired": "The preview expired; run it again.",
    "error.exists": "A file already exists at that path.",
    "error.invalid_format": "Not a VIKI settings export.",
    "error.unsupported_format": "This export was written by a newer version.",
    "error.invalid_selection": 'Only rows marked "apply" can be selected.',
    "error.invalid_id": "Unknown preview.",
    "error.invalid_confirmation": "Type RESET exactly.",
    "error.invalid_categories": "Unknown reset category.",

    "error.reset.in_use": "In use while VIKI runs; skipped.",
    "error.reset.read_only": "Settings are read-only; skipped.",
    "error.reset.not_deleted":
      "Some of it could not be deleted. A program may have a file open, or it is a link, which VIKI Agent does not follow.",
    "error.reset.unknown_category": "Unknown category; skipped.",
    "error.reset.generic": "Skipped: {code}.",

    "error.import.newer_format": "Written by a newer version; cannot be applied.",

    "error.backup.denied_destination":
      "Backups cannot go inside a vault, the app data folder, ~/.claude, ~/.codex or ~/.copilot.",
    "error.backup.invalid_path":
      "Enter the full path of an existing folder. Relative, device and network paths are not accepted.",
    "error.backup.too_large":
      "The vault is too large to back up. A backup holds at most 2,000 notes and 256 MB, from a vault of at most 20,000 files and folders.",
    "error.backup.no_answer":
      "There was no answer in time, and the work may still be running. Run it again with the same choices to see how it ended.",
    "error.backup.invalid_name": "That folder name cannot be used.",
    "error.backup.invalid_backup": "That folder is not a usable VIKI backup.",
    "error.backup.recovery_required":
      "A vault has an unfinished save or note operation, so a restore cannot register the copy yet. Resolve it in that vault's Vault view, then restore again.",
    "error.backup.invalid_request": "Fill in every path and name, then try again.",
    "error.backup.conflict":
      "A file or folder with that name is already there. Choose another folder or name, then try again.",
    "error.backup.restore_unfinished":
      "A restore that stopped left a folder with that name and .partial at the end. Look at it, and delete or rename it if you don't need it, or choose another name. Then restore again.",
    "error.backup.vault_locked":
      "Another save or operation is in progress in this vault. Try again in a moment.",
    "error.backup.unsupported_filesystem":
      "VIKI Agent can't back up a vault on this kind of drive. Move the vault to a drive with a supported file system, or copy its folder yourself.",
    "error.backup.unverified":
      "A copied file did not read back the same, so the backup was not finished. Check the destination drive, then try again.",
    "error.backup.restore_unverified":
      "A restored file did not read back the same, so nothing was added. Restore again under another folder name.",
  },
});
