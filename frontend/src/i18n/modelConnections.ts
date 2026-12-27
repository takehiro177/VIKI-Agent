import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "magpie.title": "Magpie routing and providers",
    "magpie.help":
      "Use Magpie to route Claude Code requests to a provider or group. Manage providers, routing rules and usage in its dashboard.",
    "magpie.authority":
      "VIKI starts Magpie with subscription accounts turned off. Magpie doesn't read agent sign-ins. It can change agent settings, run installed plugins, retry requests or switch models. Claude Code runs chat tools and handles permissions.",
    "magpie.storage":
      "Magpie stores provider keys in its own files. VIKI encrypts the optional gateway key separately on this computer.",
    "magpie.version": "Magpie {version}",
    "magpie.desktop": "Dashboard follows VIKI's theme and navigation",
    "magpie.browser": "Dashboard opens in your browser",
    "magpie.open": "Open Magpie",
    "magpie.opening": "Opening Magpie…",
    "magpie.connect": "Choose a model or group",
    "magpie.connect_help":
      "Add providers in Magpie. Choose a model or routing group here, add it to VIKI, then select Use for new chats to make it the default. Magpie starts when that model is used.",
    "magpie.pick_model": "Magpie model or routing group",
    "magpie.add_model": "Add model to VIKI",
    "magpie.gateway_key": "Gateway access key",
    "magpie.gateway_key_help":
      "Optional access key for Magpie's local gateway. Manage provider API keys in Magpie.",
    "magpie.empty_models":
      "Magpie returned no models or routing groups. Add a provider in Magpie, then list models again.",
    "magpie.saved_model": "This model or group is already added to VIKI.",
    "magpie.update_key": "Update gateway key",
    "magpie.new_key": "New gateway access key",
    "magpie.save_key": "Save gateway key",
    "magpie.key_updated": "Gateway access key updated.",
    "magpie.missing":
      "Magpie is missing from this build. Installed copies of VIKI Agent include it.",
    "magpie.missing_source":
      "A copy run from source prepares it once with this command, run in the repository folder. Then open this page again.",
    "magpie.unread": "Couldn't read Magpie's status.",
    "magpie.reread": "Try again",
    "magpie.failed":
      "Couldn't open Magpie. Check that its local ports are free, then try Open Magpie again.",
    "llm.switch_agent": "Choosing a default here switches new chats to Claude Code.",
    "llm.current_default": "Current default",
    "llm.missing_default": "Unavailable saved connection",
    "llm.native_title": "Claude Code sign-in",
    "llm.native_help":
      "Use the Claude plan, API key or cloud provider set up in Claude Code. You can limit chats to your Claude subscription in Settings › Chat.",
    "llm.direct_title": "Direct connections",
    "llm.direct_label": "Direct connection",
    "llm.direct_help":
      "Connect directly to a local server or a cloud API. The model generates replies and can ask to use tools. Claude Code runs tools and handles permissions.",
    "llm.capacity":
      "VIKI can save up to 8 Magpie models and direct connections in total. Remove one before adding another.",
    "llm.model_review_required":
      "Review the model before sending. Your message has not been sent. Reopen this chat to check the current model.",
    "llm.reopen": "Reopen chat",
    "llm.setup": "Choose a model provider",
    "llm.help":
      "“Use for new chats” selects Claude Code and the chosen model. To chat through Magpie or a direct connection, use Claude Code 2.1.281 or later. Codex uses its own sign-in and models.",
    "llm.add": "Add connection",
    "llm.name": "Connection name",
    "llm.url": "API base URL",
    "llm.mode": "API format",
    "llm.model": "Model ID",
    "llm.key": "API key (optional for local servers)",
    "llm.update_key": "Update API key",
    "llm.new_key": "New API key",
    "llm.save_key": "Save API key",
    "llm.cancel_key": "Cancel",
    "llm.key_updated": "API key updated.",
    "llm.key_scope":
      "Open chats keep their current key until you close and reopen them. Leave the key empty for a local server that needs no key.",
    "llm.setup_local": "Connect a local model",
    "llm.lm_studio": "LM Studio",
    "llm.test_tools": "Test tool calling",
    "llm.testing_tools": "Testing tool calling...",
    "llm.tested_tools":
      "The model called the test tool and replied after receiving the simulated result.",
    "llm.tool_failed":
      "The model did not complete the simulated tool call. Check that the server and model support tool calling.",
    "llm.empty_response": "The model returned no complete text. Check the model and server logs.",
    "llm.list_failed": "Couldn't list models. Check the API base URL or enter a model ID manually.",
    "llm.invalid_response":
      "The server returned an invalid or incomplete stream. Check the API format and model.",
    "llm.unreachable":
      "Couldn't complete the connection. Check that the server is running and the URL is correct.",
    "llm.authentication_failed":
      "The server rejected authentication. Check the API key for this endpoint.",
    "llm.rejected":
      "The server rejected the request. Check the model ID, API format and tool support.",
    "llm.https_required": "Use HTTPS for servers outside this computer.",
    "llm.local": "Local server",
    "llm.cloud": "Cloud or custom API",
    "llm.local_help":
      "Start a model server with tool calling enabled. Local server fills in Ollama on port 11434. LM Studio uses port 1234. For a different server, enter the API base URL including its prefix, such as /v1. Changing the URL clears the model and key.",
    "llm.test": "Test connection",
    "llm.models": "List models",
    "llm.discovering": "Listing models…",
    "llm.test_help":
      "Test connection checks a short text reply. Test tool calling sends up to two synthetic requests with a simulated tool result. No tools run and no files are sent. Provider charges may apply. Save the connection, then choose Use for new chats.",
    "llm.testing": "Testing connection…",
    "llm.tested": "The endpoint returned a complete response.",
    "llm.save": "Save connection",
    "llm.saving": "Saving…",
    "llm.use": "Use for new chats",
    "llm.default": "Default for new chats",
    "llm.remove": "Remove connection",
    "llm.subscription": "Use Claude Code sign-in for new chats",
    "llm.scope":
      "Running chats keep their connection. Removing it keeps the history but prevents those chats from resuming. Profile chats, routines and inbox suggestions use native Claude Code models. Bots can use a connection pinned in Bot settings.",
    "llm.keys_help":
      "VIKI encrypts direct API keys on this computer and leaves them out of settings exports.",
    "llm.failed": "Couldn't complete this request. Check the connection and try again.",
    "llm.invalid_connection":
      "Check the name, URL, model ID and key. The URL, model ID and key can't contain spaces.",
    "llm.busy": "Two connection checks are already running. Try again when one finishes.",
    "llm.connection_limit":
      "The connection list is full. Remove a connection before adding another.",
    "llm.unreadable":
      "Saved model connections can't be opened on this computer, for example because they were made on another computer or account. To start again, reset Settings in Data › Reset: that removes the saved connections and their keys.",
    "llm.stale": "Settings changed in another window. Reload the connections before saving again.",
    "llm.reload": "Reload connections",
    "llm.settings_unavailable": "Settings unavailable",
    "llm.loading": "Loading model connections…",
    "llm.current_connection": "Saved connection",
    "llm.native": "Claude Code model",
    "llm.configure": "Manage connections in Settings → Providers.",
  },
});
