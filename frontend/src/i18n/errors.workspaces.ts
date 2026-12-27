/**
 * The workspaces module's error codes, the 8 path/name field codes, and the 6
 * `field.unsupported_location.<reason>` rows the create/open form reads from a 422's
 * `extra.reason` (`mount_point_posix` is read only off Windows, by its own per-OS key rather
 * than the reason string). `invalid_path` and `unknown_workspace` are also used by data routes;
 * they live here once since a catalog key is global.
 *
 * `not_found` has two meanings on the server: this row (workspaces, 400, "the folder does not
 * exist" — the one the path field's fallback uses) and a second one (data routes, 404, "unknown
 * operation") that no view calls through `errorText`. A flat `error.<code>` catalog cannot hold
 * two values under one key, so only this row exists.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "error.invalid_path": "Not a usable path.",
    "error.invalid_name": "Not a usable name.",
    "error.not_found": "The folder does not exist.",
    "error.not_directory": "The path is not a folder.",
    "error.invalid_transition": "That policy change is not allowed from the current policy.",
    "error.denied_location":
      "This location is not allowed for a vault (a whole drive, your home folder, or a temporary, system, cloud-synced or app folder).",
    "error.protected_overlap": "This folder lies inside, or contains, a protected vault.",
    /* The three protected refusals below are filled from the server's `extra.name` (the
     * protected vault's display name) and `extra.path` (its old path, or where it is now). */
    "error.protected_unresolved":
      "VIKI Agent can't tell whether this folder holds the protected vault {name}, which is no longer at {path}. Open that vault from where it is now. If you deleted it, make a folder at {path}, open it as a vault and confirm that it replaces the old one.",
    "error.protected_recreated":
      "A protected vault, {name}, was registered at this path, and the folder here now is a different one. If you moved that vault, open it from where it is now. If you deleted it, confirm that this folder takes its place and stays protected.",
    "error.protected_moved":
      "The protected vault {name} now lives at {path}. Open it from there, or move it back before you use this path.",
    /* The same refusal (code `protected_moved`) when `extra.in_bin` is true: the window shows
     * this row instead of `error.protected_moved`. */
    "error.protected_moved_in_bin":
      "The protected vault {name} is in the Recycle Bin. Restore it, or empty the Recycle Bin, then try again.",
    "error.protected_nested":
      "{name}, at {path}, holds this protected project, lies inside it or can't be checked for it. Removing the project would end its protection there. Move one folder out of the other, then remove the project.",
    "error.stale_inspection":
      "This folder changed since you read its trust page. Read it again before you trust it.",
    "error.protected_root": "A protected vault's policy cannot be changed.",
    "error.unknown_workspace": "No such registration.",
    "error.destination_not_empty": "The destination already has content.",
    "error.overlaps_registration": "This folder overlaps a registered vault.",
    "error.registered_folder_gone":
      "The folder of a registered vault or project is gone from {display}. Use another name or location, or make that folder again and open it.",
    "error.case_collision": "A folder differing only in letter case is already registered.",
    "error.acknowledgement_required": "Confirm every item first: {required}.",
    "error.root_unavailable": "The folder is not where it was registered.",
    "error.not_app_created": "The folder holds files this app did not create; nothing was removed.",
    "error.unsupported_location": "This volume or mount cannot hold a vault.",
    "error.kind_mismatch": "This folder is already registered as the other kind (vault or code).",
    "error.trust_required": "Trust this folder first.",
    "error.vault_required": "Only a vault can be the launch folder.",

    "field.invalid_path": "Not a usable path.",
    "field.invalid_name": "Not a usable name (1–256 characters).",
    /* `extra.field` is "folder": the folder's own limits, which are tighter than the name's. */
    "field.invalid_name.folder":
      "Not a usable folder name: 1 to 64 characters, and not one Windows keeps for itself, such as CON or AUX.",
    "field.denied_location":
      "Not allowed here (a whole drive, your home folder, or a temporary, system, cloud-synced or app folder). A folder inside a drive or your home folder is fine.",
    "field.unsupported_location": "This volume cannot hold a vault.",
    "field.overlaps_registration": "Overlaps a registered vault.",
    "field.protected_overlap": "Inside or around a protected vault.",
    "field.case_collision": "Differs only in letter case from a registered folder.",
    "field.destination_not_empty": "The folder already has content.",

    /* `extra.denied` category `install`: the app's own folder (`workspaces.py`'s `refuse_denied`,
     * 403 `denied_location`). The only `field.denied_location.<category>` row today; any other
     * category still falls back to the generic `field.denied_location` row above. */
    "field.denied_location.install":
      "This is VIKI Agent's own folder, so it can't be opened here. To work on VIKI Agent itself, open a Git worktree or a second checkout of it instead.",

    "field.unsupported_location.mount_point":
      "The folder sits on a mounted volume; use a drive-letter path.",
    "field.unsupported_location.mount_point_posix":
      "VIKI cannot tell what kind of volume this folder is on; choose a folder on a local disk.",
    "field.unsupported_location.cloud_sync":
      "Cloud-synced folders cannot hold a vault: OneDrive, and on a Mac iCloud Drive and the other cloud folders under ~/Library.",
    "field.unsupported_location.drive_type":
      "This drive type (network, optical, …) cannot hold a vault.",
    "field.unsupported_location.no_identity":
      "This volume cannot identify folders (FAT32 and the like).",
    "field.unsupported_location.network": "Network folders cannot hold a vault.",

    "error.not_removable": "Only projects can be removed from this list.",
    "error.worktrees_present": "This project still has worktrees. Remove them in Projects first.",
    "error.project_busy":
      "This project still has a running preview, check or terminal. Stop it, then remove the project.",
    "error.picker_unavailable": "This computer can't show a folder picker. Try again.",
    "error.vault_busy":
      "Finish active work and close other windows, terminals and previews, then try again.",
    "error.vault_unsaved": "Save your changes before switching vaults.",
    "error.vault_override":
      "VIKI_VAULT fixes the vault for this session. Remove that setting to switch vaults.",
    "error.picker_busy": "A folder picker is already open.",
    "error.picker_failed": "The folder picker couldn't open. Try again.",
  },
});
