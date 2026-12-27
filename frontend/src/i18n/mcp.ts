import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "mcp.setup.title": "Add an MCP server",
    "mcp.setup.back": "Back to servers",
    "mcp.dialog.managed": "Added in Bot settings",
    "mcp.setup.inherited":
      "VIKI Agent uses the MCP servers configured in your own Claude Code. Claude Code manages their authentication and tool permissions.",
    "mcp.setup.atlassian": "Atlassian · Jira and Confluence",
    "mcp.setup.scope": "Use this server in",
    "mcp.setup.scope.local": "This folder, for me",
    "mcp.setup.scope.user": "All my folders",
    "mcp.setup.scope.project": "This project, shared through .mcp.json",
    "mcp.setup.folder":
      "Run the command in a terminal in the folder used by your chat. Use the same Claude Code installation as VIKI Agent. The first two choices add it to the Claude account that terminal uses; chats on another account don't see it.",
    "mcp.setup.authorize":
      "Run claude in that folder, open /mcp, and follow the server's approval and sign-in steps.",
    "mcp.setup.restart":
      "Start a new VIKI chat in the same folder and send a message. Open MCP to check the connection and available servers.",
    "mcp.setup.refresh":
      "Refresh checks the running chat; it does not load newly added configuration.",
    "mcp.setup.copy_command": "Copy Atlassian setup command",
    "mcp.setup.json": "Custom servers and JSON",
    "mcp.setup.json_help":
      "For project servers, use .mcp.json in the chat's folder with a top-level mcpServers object. Claude Code does not use VS Code's .vscode/mcp.json as its project configuration.",
    "mcp.setup.http": "Remote HTTP server",
    "mcp.setup.http_help": "Replace the example name and URL with your server's setup details.",
    "mcp.setup.stdio": "Local command server (stdio)",
    "mcp.setup.stdio_help":
      "Use an installed executable and a separate list of arguments. Claude Code starts it when loading the server.",
    "mcp.setup.copy_http": "Copy HTTP server JSON",
    "mcp.setup.copy_stdio": "Copy stdio server JSON",
    "mcp.where.title": "Where to put .mcp.json",
    "mcp.where.copy_path": "Copy folder path",
    "mcp.where.start": "Claude Code reads .mcp.json in this chat's starting folder.",
    "mcp.where.start_unknown":
      "The starting folder is unavailable. Check which folder this chat uses before adding .mcp.json.",
    "mcp.where.chat_only":
      "In chat-only mode, chats start in VIKI Agent's own folder. Choose All my folders below, or set a vault in Settings › Vault.",
    "mcp.where.code":
      "A chat in a project starts in that folder, or in its worktree, and reads the .mcp.json there.",
    "mcp.where.added":
      "Projects shared with vault chats, and a Bot's worktree, add their files, skills, commands, agents and plugin choices. Claude Code doesn't read their .mcp.json.",
    "mcp.where.new_chat":
      "A running chat keeps the servers it started with. After you add or change .mcp.json, start a new chat.",
    "mcp.where.switches":
      "The switches in a chat's MCP servers dialog turn a server on or off for that chat's folder. Claude Code saves that choice in its own settings; VIKI Agent writes nothing there.",
    "mcp.where.profile":
      "Servers named viki_… are a Bot's own, added in Bots › Bot settings. VIKI Agent starts them for that Bot's chats in any vault.",
    "mcp.bot.title": "MCP servers",
    "mcp.bot.hint":
      "On means this Bot may use the server. A change counts from its next tool call.",
    "mcp.bot.group": "From your Claude Code",
    "mcp.bot.group_switch": "Use servers from your Claude Code",
    "mcp.bot.group_off":
      "Every server from your Claude Code is off for this Bot. The servers you turned off one by one stay as they are.",
    "mcp.bot.read_only": "These switches can't be changed right now.",
    "mcp.bot.state.connected": "Connected",
    "mcp.bot.state.needs_auth": "Needs sign-in",
    "mcp.bot.state.failed": "Won't start",
    "mcp.bot.state.pending": "Starting…",
    "mcp.bot.state.disabled": "Off in this vault",
    "mcp.bot.state.on": "On",
    "mcp.bot.state.off": "Off",
    "mcp.bot.state.unchecked": "Not checked yet",
    "mcp.bot.state.new_chat": "Starts in a new chat",
    "mcp.bot.saving": "Saving…",
    "mcp.bot.saved": "Saved.",
    "mcp.bot.unread": "This Bot's details could not be read, so its MCP servers can't be shown.",
    "mcp.bot.disabled_note": "Turn it on in a chat's MCP servers.",
    "mcp.bot.stale":
      "As of when this chat started. Servers you add to Claude Code show in a new chat.",
    "mcp.bot.empty": "Open this Bot's chat to see the servers from your Claude Code.",
    "mcp.bot.open_chat": "Open chat",
    "mcp.bot.none_listed": "This chat lists no servers from your Claude Code.",
    "mcp.bot.check_again": "Check again",
    "mcp.bot.checking": "Checking…",
    "mcp.bot.retry": "Retry",
    "mcp.bot.signin.title": "How to sign in",
    "mcp.bot.signin.step1": "Open a terminal in your vault folder.",
    "mcp.bot.signin.copy": "Copy folder path",
    "mcp.bot.signin.copied": "Folder path copied",
    "mcp.bot.signin.copy_failed": "Copy failed",
    "mcp.bot.signin.step2": "Run claude, type /mcp, pick the server and sign in.",
    "mcp.bot.signin.step3": "Come back here and press Check again.",
    "mcp.bot.try_again": "Try again",
    "mcp.bot.error.stale": "These switches changed in another window.",
    "mcp.bot.error.failed": "Could not save this change.",
    "mcp.bot.error.too_large":
      "The app's settings are full, so this change was not saved. Turning another server back on makes room.",
    "mcp.bot.error.read_only": "Settings are read only right now, so this change can't be saved.",
    "mcp.bot.error.refused": "Settings refused this change, so it was not saved.",
    "mcp.bot.error.limit_bots":
      "Switches are already saved for 64 Bots, the most that can be kept.",
    "mcp.bot.error.limit_names":
      "This Bot already has 64 servers turned off, the most that can be kept.",
    "mcp.bot.error.limit_name":
      "A server name here is empty, too long or has control characters, so it can't be saved.",
    "mcp.bot.error.limit_length": "The saved switches are too long to add this change.",
    "mcp.bot.own.group": "Only this Bot",
    "mcp.bot.own.empty": "No servers of its own yet.",
    "mcp.bot.own.unreadable": "This Bot's server list can't be edited here.",
    "mcp.bot.own.add_label": "Add a server",
    "mcp.bot.own.add_placeholder": "https://… or npx …",
    "mcp.bot.own.add": "Add",
    "mcp.bot.own.adding": "Adding…",
    "mcp.bot.own.removing": "Removing…",
    "mcp.bot.own.details": "Details",
    "mcp.bot.own.name_label": "Name",
    "mcp.bot.own.name_hint": "Optional. Left empty, the name comes from the address or command.",
    "mcp.bot.own.full": "This Bot has 8 servers, the most it can have. Remove one to add another.",
    "mcp.bot.own.menu": "Actions for {name}",
    "mcp.bot.own.edit": "Edit details",
    "mcp.bot.own.remove": "Remove",
    "mcp.bot.own.edit_args": "Arguments, one per line",
    "mcp.bot.own.edit_url": "URL",
    "mcp.bot.own.edit_save": "Save",
    "mcp.bot.own.edit_saving": "Saving…",
    "mcp.bot.own.edit_cancel": "Cancel",
    "mcp.bot.own.confirm_title": "Remove {name}?",
    "mcp.bot.own.confirm_body":
      "Remove {name}? Chats that already use it will stop and need a new chat.",
    "mcp.bot.own.copy_line": "Copy the line",
    "mcp.bot.own.copied": "Line copied",
    "mcp.bot.own.copy_failed": "Copy failed",
    "mcp.bot.own.setup": "How to add a key in Claude Code",
    "mcp.bot.own.key.step1": "Open a terminal in your vault folder.",
    "mcp.bot.own.key.step2":
      "Run claude mcp add with the key. A command takes --env, an address takes --header:",
    "mcp.bot.own.key.step3":
      "Start a new chat with this Bot. The server then shows under From your Claude Code.",
    "mcp.bot.own.error.stale":
      "This Bot changed elsewhere, so this was not saved. The list is the saved one now: make your change again.",
    "mcp.bot.own.error.stale_unread":
      "This Bot changed elsewhere, so this was not saved, and it could not be read again. Try again in a moment.",
    "mcp.bot.own.error.failed": "Could not save this change.",
    "mcp.bot.own.error.unanswered":
      "No answer came. It may be saved: make the same change again to see.",
    "mcp.bot.own.saved_unread":
      "Saved, but the list here is old: the profile could not be read again.",
    "mcp.bot.own.read_again": "Read it again",
    "mcp.bot.own.reading": "Reading the profile…",
    "mcp.bot.own.refusal.general":
      "Could not add this server. Check what you pasted and try again.",
    "mcp.bot.own.refusal.needs_key":
      "This server needs a key. Keys stay in Claude Code: add it there instead.",
    "mcp.bot.own.refusal.sse_unsupported": "SSE servers aren't supported. Use an HTTP server.",
    "mcp.bot.own.refusal.unrecognized":
      "That isn't a URL, a claude mcp add line, a command or an MCP JSON block.",
    "mcp.bot.own.refusal.duplicate_name":
      "This Bot already has a server with that name. Give it another name under Details.",
    "mcp.bot.own.refusal.invalid_name":
      "A name has 1 to 26 lowercase letters, digits, - or _, and starts with a letter.",
    "mcp.bot.own.refusal.invalid_count": "A Bot can have at most 8 servers of its own.",
    "mcp.bot.own.refusal.invalid_url":
      "Use an https:// URL, or http:// for a server on this computer.",
    "mcp.bot.own.refusal.invalid_length": "Part of this server is too long to save.",
    "mcp.bot.own.refusal.invalid_json": "Use valid JSON with no duplicate keys.",
    "mcp.bot.own.refusal.unknown_key":
      "This block has a setting that isn't supported here. Only command, args, type and url are.",
    "mcp.bot.own.refusal.unsupported_import":
      "Only command, args, type and url can be added here. Set up anything else in Claude Code.",
    "mcp.bot.own.refusal.forbidden_text": "The text has characters that can't be saved here.",
    "mcp.bot.own.refusal.secret_value":
      "This looks like it holds a secret. Keys stay in Claude Code: add it there instead.",
    "mcp.bot.own.refusal.invalid_type": "A server's type must be http or stdio.",
    "mcp.bot.own.refusal.invalid_transport":
      "This kind of connection isn't supported. Use http or stdio.",
    "mcp.bot.own.refusal.invalid_combination":
      "A server is either a URL or a command with arguments, not both.",
    "mcp.bot.own.refusal.missing_key": "A server needs a URL or a command.",
  },
});
