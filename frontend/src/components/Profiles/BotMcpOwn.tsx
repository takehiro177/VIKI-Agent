/** The "Only this Bot" group of the MCP servers section and its "Add a server" field. `BotMcpServers`
 * draws it through `renderOwn`, so it shares that section's live read and look. Every Add, Remove
 * and Edit details sends exactly one revise call whose document is the saved profile's with only
 * `tools.mcp_configuration` changed; the caller rebases its form from the receipt `onRevised`
 * gets. A failed save changes nothing on screen but its reason. Pasted text is sent to the
 * server's parser and never shown back. */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, useEffect, useRef, useState } from "react";
import {
  type ProfileApi,
  ProfileApiError,
  type ProfileDefinition,
  type ProfileReceipt,
} from "../../clients/profiles/profileApi";
import type { Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import { ConfirmDialog } from "../Dialog/ConfirmDialog";
import "./BotMcpOwn.css";
import type { BotMcpLive } from "./BotMcpServers";
import { botMcpStateText, ownRows } from "./botMcpRows";
import {
  MAX_MCP_SERVERS,
  type McpServerDraft,
  readConfiguration,
  writeConfiguration,
} from "./mcpServersModel";

const OWN_PREFIX = "viki_";

/** Claude Code's documented forms for adding a server with a key. Commands, not sentences, so
 * they stay out of the catalog. */
const KEY_COMMAND_STDIO =
  "claude mcp add --env API_KEY=your-key --transport stdio my-server -- npx -y my-mcp-server";
const KEY_COMMAND_HTTP =
  'claude mcp add --transport http my-server https://example.com/mcp --header "Authorization: Bearer your-key"';

const REFUSALS: Readonly<Record<string, Key>> = {
  needs_key: "mcp.bot.own.refusal.needs_key",
  sse_unsupported: "mcp.bot.own.refusal.sse_unsupported",
  unrecognized: "mcp.bot.own.refusal.unrecognized",
  duplicate_name: "mcp.bot.own.refusal.duplicate_name",
  invalid_name: "mcp.bot.own.refusal.invalid_name",
  invalid_count: "mcp.bot.own.refusal.invalid_count",
  invalid_url: "mcp.bot.own.refusal.invalid_url",
  invalid_length: "mcp.bot.own.refusal.invalid_length",
  invalid_json: "mcp.bot.own.refusal.invalid_json",
  unknown_key: "mcp.bot.own.refusal.unknown_key",
  unsupported_import: "mcp.bot.own.refusal.unsupported_import",
  forbidden_text: "mcp.bot.own.refusal.forbidden_text",
  secret_value: "mcp.bot.own.refusal.secret_value",
  invalid_type: "mcp.bot.own.refusal.invalid_type",
  invalid_transport: "mcp.bot.own.refusal.invalid_transport",
  invalid_combination: "mcp.bot.own.refusal.invalid_combination",
  missing_key: "mcp.bot.own.refusal.missing_key",
};

type Busy = "add" | "remove" | "edit";

const BUSY_TEXT: Readonly<Record<Busy, Key>> = {
  add: "mcp.bot.own.adding",
  remove: "mcp.bot.own.removing",
  edit: "mcp.bot.own.edit_saving",
};

/** Where focus goes once a save is over and the control is usable again. `from` is what had focus
 * when the save started: focus moves only if it is still there or nowhere (the page body). */
interface FocusWant {
  to: { field: true } | { menu: string };
  from: Element | null;
  attempts: number;
}

interface Editing {
  index: number;
  name: string;
  args: string;
  url: string;
}

/** The reason a failed parse or save is shown for; a stale profile has its own plain sentence. */
function failureKey(error: unknown): Key {
  if (error instanceof ProfileApiError) {
    if (error.code === "conflict") return "mcp.bot.own.error.stale";
    if (error.code === "invalid_document") {
      return (error.reason && REFUSALS[error.reason]) || "mcp.bot.own.refusal.general";
    }
  }
  return "mcp.bot.own.error.failed";
}

function runs(draft: McpServerDraft): string {
  return draft.transport === "http"
    ? draft.url
    : [draft.command, ...draft.args.split("\n")].join(" ");
}

export function BotMcpOwn({
  live,
  api,
  definition,
  disabled = false,
  onRevised,
  onBusy,
}: {
  live: BotMcpLive;
  api: ProfileApi;
  /** The saved profile on screen, never the form's unsaved edits. */
  definition: ProfileDefinition;
  disabled?: boolean;
  /** Awaited after a save: the caller's re-read, so the row stays busy until it is over. */
  onRevised: (receipt: ProfileReceipt) => void | Promise<void>;
  /** True from the click of Add, Remove or Edit until the save and `onRevised` are over, false
   * when it ends in any way (a refusal, a failure, this row unmounting). The caller holds its own
   * actions off for that whole time. */
  onBusy?: (busy: boolean) => void;
}): ReactElement {
  const [profileId, setProfileId] = useState(definition.profile_id);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<Busy | null>(null);
  const [failure, setFailure] = useState<Key | null>(null);
  // The pasted text of a refusal for a key, kept only so a `claude mcp add` line can be copied.
  const [keyPaste, setKeyPaste] = useState<string | null>(null);
  const [copied, setCopied] = useState<Key | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [asking, setAsking] = useState<number | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const reported = useRef(false);
  const startedFrom = useRef<Element | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const menus = useRef(new Map<string, HTMLButtonElement>());
  const focusWant = useRef<FocusWant | null>(null);
  const onBusyRef = useRef(onBusy);
  onBusyRef.current = onBusy;

  /** Tells the caller once per row save; `end` is safe to call again. */
  function begin(): void {
    if (reported.current) return;
    reported.current = true;
    startedFrom.current = window.document.activeElement;
    setSaved(false);
    onBusyRef.current?.(true);
  }
  function wantFocus(to: FocusWant["to"], from: Element | null = startedFrom.current): void {
    focusWant.current = { to, from, attempts: 0 };
  }
  function end(): void {
    if (!reported.current) return;
    reported.current = false;
    onBusyRef.current?.(false);
  }
  // The control a finished save asked focus for, once it is drawn and usable.
  useEffect(() => {
    const want = focusWant.current;
    if (!want || busy !== null) return;
    const target = "field" in want.to ? fieldRef.current : menus.current.get(want.to.menu);
    if (!target || target.disabled) {
      want.attempts += 1;
      if (want.attempts > 2) focusWant.current = null;
      return;
    }
    focusWant.current = null;
    const active = window.document.activeElement;
    if (
      active === null ||
      active === window.document.body ||
      active === want.from ||
      !active.isConnected
    )
      target.focus();
  });
  // A row that goes away mid-save must not leave its caller busy.
  // biome-ignore lint/correctness/useExhaustiveDependencies: end only reads refs
  useEffect(() => end, []);

  if (profileId !== definition.profile_id) {
    setProfileId(definition.profile_id);
    setText("");
    setName("");
    setFailure(null);
    setKeyPaste(null);
    setCopied(null);
    setEditing(null);
    setAsking(null);
  }

  const configuration = definition.document.tools.mcp_configuration;
  const read = configuration === null ? [] : readConfiguration(configuration);
  const drafts = read ?? [];
  const names = drafts.map((draft) => draft.name);
  // A lasting state really disables a control. While this row saves it only reads as disabled
  // (aria-disabled) and ignores use, so the keyboard stays where it was. The `disabled` prop is the
  // caller's own busy state, which this save raised itself, so it does not count then.
  const hard = (disabled && busy === null) || read === null;
  const locked = disabled || busy !== null || read === null;
  const waiting = busy !== null ? true : undefined;
  const full = drafts.length >= MAX_MCP_SERVERS;
  const rows = ownRows(live.servers, names);

  /** One revise call with the list `next`; true once it was saved and `onRevised` was told. */
  async function save(next: readonly McpServerDraft[], kind: Busy): Promise<boolean> {
    const tools = definition.document.tools;
    const document = {
      ...definition.document,
      tools: { ...tools, mcp_configuration: writeConfiguration([...next]) },
    };
    begin();
    setBusy(kind);
    setSaved(false);
    setFailure(null);
    let receipt: ProfileReceipt;
    try {
      receipt = await api.revise(
        definition.profile_id,
        crypto.randomUUID(),
        definition.revision,
        document,
      );
    } catch (error) {
      setBusy(null);
      setFailure(failureKey(error));
      end();
      return false;
    }
    try {
      await onRevised(receipt);
    } finally {
      setBusy(null);
      setSaved(true);
      end();
    }
    return true;
  }

  async function add(): Promise<void> {
    if (locked || full || text.trim() === "" || !api.parseMcpServers) return;
    const pasted = text;
    begin();
    setBusy("add");
    setFailure(null);
    setKeyPaste(null);
    setCopied(null);
    let added: McpServerDraft[] | null;
    try {
      const answer = await api.parseMcpServers(
        pasted,
        names,
        name.trim() === "" ? null : name.trim(),
      );
      added = readConfiguration(answer);
    } catch (error) {
      setBusy(null);
      const key = failureKey(error);
      setFailure(key);
      if (key === REFUSALS.needs_key || key === REFUSALS.secret_value) {
        setText("");
        setKeyPaste(pasted);
      }
      end();
      return;
    }
    if (added === null) {
      setBusy(null);
      setFailure("mcp.bot.own.refusal.general");
      end();
      return;
    }
    if (drafts.length + added.length > MAX_MCP_SERVERS) {
      setBusy(null);
      setFailure("mcp.bot.own.refusal.invalid_count");
      end();
      return;
    }
    if (await save([...drafts, ...added], "add")) {
      setText("");
      setName("");
      wantFocus({ field: true });
    }
  }

  async function remove(index: number): Promise<void> {
    setAsking(null);
    setRemoving(drafts[index]?.name ?? null);
    const done = await save(
      drafts.filter((_, at) => at !== index),
      "remove",
    );
    setRemoving(null);
    if (done) wantFocus({ field: true });
  }

  async function saveEdit(): Promise<void> {
    if (!editing) return;
    const { index } = editing;
    const next = drafts.map((draft, at) => {
      if (at !== index) return draft;
      return draft.transport === "http"
        ? { ...draft, name: editing.name, url: editing.url }
        : { ...draft, name: editing.name, args: editing.args };
    });
    if (await save(next, "edit")) {
      setEditing(null);
      wantFocus({ menu: editing.name });
    }
  }

  async function copyLine(): Promise<void> {
    setCopied(null);
    try {
      if (keyPaste === null || typeof navigator.clipboard?.writeText !== "function")
        throw Error("unavailable");
      await navigator.clipboard.writeText(keyPaste);
      setCopied("mcp.bot.own.copied");
    } catch {
      setCopied("mcp.bot.own.copy_failed");
    }
  }

  const isCommandLine = keyPaste !== null && /^\s*claude\s+mcp\s+add\b/.test(keyPaste);

  function renderRow(row: ReturnType<typeof ownRows>[number]): ReactElement | null {
    const shown = row.name.slice(OWN_PREFIX.length);
    const index = drafts.findIndex((draft) => draft.name === shown);
    const draft = drafts[index];
    if (!draft) return null;
    const open = editing?.index === index;
    return (
      <li key={row.name} className="bot-mcp-row bot-mcp-own-row" data-state={row.state}>
        <span className="bot-mcp-name mono">{shown}</span>
        <span className="bot-mcp-state">
          {busy === "remove" && removing === shown
            ? t("mcp.bot.own.removing")
            : botMcpStateText(row.state)}
        </span>
        <Dropdown.Root modal={false}>
          <Dropdown.Trigger
            ref={(element) => {
              if (element) menus.current.set(shown, element);
              else menus.current.delete(shown);
            }}
            className="btn txt sm bot-mcp-own-menu"
            aria-label={tf("mcp.bot.own.menu", { name: shown })}
            title={tf("mcp.bot.own.menu", { name: shown })}
            disabled={locked}
          >
            ⋯
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content className="menu-panel bot-mcp-own-panel" align="end" sideOffset={6}>
              <Dropdown.Item
                className="mi"
                onSelect={() =>
                  setEditing({ index, name: draft.name, args: draft.args, url: draft.url })
                }
              >
                {t("mcp.bot.own.edit")}
              </Dropdown.Item>
              <Dropdown.Item className="mi" onSelect={() => setAsking(index)}>
                {t("mcp.bot.own.remove")}
              </Dropdown.Item>
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
        <span className="bot-mcp-note bot-mcp-own-runs mono">{runs(draft)}</span>
        {asking === index ? (
          <ConfirmDialog
            className="bot-mcp-own-confirm"
            label={tf("mcp.bot.own.confirm_title", { name: shown })}
            body={tf("mcp.bot.own.confirm_body", { name: shown })}
            confirmLabel={t("mcp.bot.own.remove")}
            destructive
            onConfirm={() => void remove(index)}
            onCancel={() => setAsking(null)}
          />
        ) : null}
        {open && editing ? (
          <form
            className="bot-mcp-own-edit"
            onSubmit={(event) => {
              event.preventDefault();
              if (!locked) void saveEdit();
            }}
          >
            <label>
              {t("mcp.bot.own.name_label")}
              <input
                type="text"
                value={editing.name}
                disabled={hard}
                aria-disabled={waiting}
                readOnly={busy !== null}
                onChange={(event) => setEditing({ ...editing, name: event.target.value })}
              />
            </label>
            {draft.transport === "http" ? (
              <label>
                {t("mcp.bot.own.edit_url")}
                <input
                  type="text"
                  value={editing.url}
                  disabled={hard}
                  aria-disabled={waiting}
                  readOnly={busy !== null}
                  onChange={(event) => setEditing({ ...editing, url: event.target.value })}
                />
              </label>
            ) : (
              <label>
                {t("mcp.bot.own.edit_args")}
                <textarea
                  rows={3}
                  value={editing.args}
                  disabled={hard}
                  aria-disabled={waiting}
                  readOnly={busy !== null}
                  onChange={(event) => setEditing({ ...editing, args: event.target.value })}
                />
              </label>
            )}
            <div className="bot-mcp-own-actions">
              <button type="submit" className="btn alt sm" disabled={hard} aria-disabled={waiting}>
                {busy === "edit" ? t("mcp.bot.own.edit_saving") : t("mcp.bot.own.edit_save")}
              </button>
              <button
                type="button"
                className="btn txt sm"
                disabled={busy !== null}
                onClick={() => {
                  setEditing(null);
                  wantFocus({ menu: shown }, null);
                }}
              >
                {t("mcp.bot.own.edit_cancel")}
              </button>
            </div>
          </form>
        ) : null}
      </li>
    );
  }

  const groupId = `bot-mcp-own-${definition.profile_id}`;
  return (
    <section className="bot-mcp-group bot-mcp-own" aria-labelledby={groupId}>
      <div className="bot-mcp-head">
        <h4 id={groupId}>{t("mcp.bot.own.group")}</h4>
      </div>
      <p role="status" className="sr-only">
        {busy !== null ? t(BUSY_TEXT[busy]) : saved && !failure ? t("mcp.bot.saved") : ""}
      </p>
      {read === null ? <p className="bot-mcp-note">{t("mcp.bot.own.unreadable")}</p> : null}
      {rows.length > 0 ? (
        <ul className="bot-mcp-list">{rows.map(renderRow)}</ul>
      ) : (
        <p className="bot-mcp-note">{t("mcp.bot.own.empty")}</p>
      )}
      <form
        className="bot-mcp-own-add"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <label className="bot-mcp-own-field">
          {t("mcp.bot.own.add_label")}
          <input
            type="text"
            className="mono"
            ref={fieldRef}
            value={text}
            placeholder={t("mcp.bot.own.add_placeholder")}
            disabled={hard || full}
            aria-disabled={waiting}
            readOnly={busy !== null}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setKeyPaste(null);
              setCopied(null);
              setText(event.target.value);
            }}
          />
        </label>
        <details className="bot-mcp-own-details">
          <summary>{t("mcp.bot.own.details")}</summary>
          <label>
            {t("mcp.bot.own.name_label")}
            <input
              type="text"
              value={name}
              disabled={hard || full}
              aria-disabled={waiting}
              readOnly={busy !== null}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <span className="bot-mcp-note">{t("mcp.bot.own.name_hint")}</span>
        </details>
        <button
          type="submit"
          className="btn alt sm"
          disabled={hard || full || text.trim() === ""}
          aria-disabled={waiting}
          aria-busy={busy === "add"}
        >
          {busy === "add" ? t("mcp.bot.own.adding") : t("mcp.bot.own.add")}
        </button>
      </form>
      {full ? <p className="bot-mcp-note">{t("mcp.bot.own.full")}</p> : null}
      {failure ? (
        <p role="alert" className="bot-mcp-error">
          {t(failure)}
        </p>
      ) : null}
      {keyPaste !== null && isCommandLine ? (
        <div className="bot-mcp-own-actions">
          <button type="button" className="btn txt sm" onClick={() => void copyLine()}>
            {t("mcp.bot.own.copy_line")}
          </button>
          {copied ? <span role="status">{t(copied)}</span> : null}
        </div>
      ) : null}
      {keyPaste !== null && !isCommandLine ? (
        <details className="bot-mcp-signin">
          <summary>{t("mcp.bot.own.setup")}</summary>
          <ol>
            <li>{t("mcp.bot.own.key.step1")}</li>
            <li>
              {t("mcp.bot.own.key.step2")}
              <code className="bot-mcp-own-command mono">{KEY_COMMAND_STDIO}</code>
              <code className="bot-mcp-own-command mono">{KEY_COMMAND_HTTP}</code>
            </li>
            <li>{t("mcp.bot.own.key.step3")}</li>
          </ol>
        </details>
      ) : null}
    </section>
  );
}
