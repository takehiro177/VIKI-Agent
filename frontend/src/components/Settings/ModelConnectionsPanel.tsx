import { useContext, useEffect, useId, useRef, useState } from "react";
import { MAGPIE_BASE_URL } from "../../clients/app/magpieApi";
import {
  type ModelApiMode,
  type ModelConnection,
  type ModelConnectionDraft,
  ModelConnectionError,
  ModelConnectionsContext,
  type ModelConnectionsListing,
} from "../../clients/app/modelConnectionsApi";
import { t } from "../../i18n/t";
import { agentLabel, CHAT_CAPABILITIES, defaultChatAgent } from "../../state/chatAgents";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { AgentIcon } from "../AgentMark/AgentMark";
import { MagpiePanel } from "./MagpiePanel";
import "./ModelConnections.css";

type ConnectionSection = "summary" | "native" | "magpie" | "direct";
const MAX_CONNECTIONS = 8;

const EMPTY: ModelConnectionDraft = {
  name: "",
  base_url: "",
  api_mode: "chat_completions",
  model: "",
  api_key: "",
};

/** The server's own limits (`llm/connections.py`). */
const MAX_NAME = 80;
const MAX_URL = 2048;
const MAX_MODEL = 512;
const MAX_KEY = 4096;

/** What is sent: the server refuses a URL, model ID or key with a space in it, and a pasted
 * value often brings one at either end. */
function trimmed(draft: ModelConnectionDraft): ModelConnectionDraft {
  return {
    ...draft,
    name: draft.name.trim(),
    base_url: draft.base_url.trim(),
    model: draft.model.trim(),
    api_key: draft.api_key.trim(),
  };
}

function connectionError(code: string) {
  switch (code) {
    case "stale_revision":
      return t("llm.stale");
    case "tool_check_failed":
      return t("llm.tool_failed");
    case "empty_response":
      return t("llm.empty_response");
    case "discovery_failed":
      return t("llm.list_failed");
    case "invalid_response":
    case "incomplete_response":
      return t("llm.invalid_response");
    case "endpoint_unreachable":
      return t("llm.unreachable");
    case "authentication_failed":
      return t("llm.authentication_failed");
    case "upstream_failed":
      return t("llm.rejected");
    case "https_required":
      return t("llm.https_required");
    case "invalid_connection":
      return t("llm.invalid_connection");
    case "busy":
      return t("llm.busy");
    case "connection_limit":
      return t("llm.connection_limit");
    default:
      return t("llm.failed");
  }
}

export function ModelConnectionsPanel({
  store,
  snapshot,
}: {
  store: ShellStore;
  snapshot: ShellSnapshot;
}) {
  const api = useContext(ModelConnectionsContext);
  const [listing, setListing] = useState<ModelConnectionsListing | null>(null);
  const [draft, setDraft] = useState(EMPTY);
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ card: ConnectionSection; code: string } | null>(null);
  const [tested, setTested] = useState<"text" | "tools" | null>(null);
  const advanced = useRef<HTMLDetailsElement>(null);
  const local = useRef<HTMLButtonElement>(null);
  const [keyEdit, setKeyEdit] = useState<{ id: string; key: string } | null>(null);
  const [keyResult, setKeyResult] = useState<{ id: string; error: string | null } | null>(null);
  const [picker, setPicker] = useState(false);
  const [magpieModels, setMagpieModels] = useState<string[] | null>(null);
  const [magpieModel, setMagpieModel] = useState("");
  const [gatewayKey, setGatewayKey] = useState("");
  const alive = useRef(true);
  const initialList = useRef<AbortController | null>(null);
  const testAbort = useRef<AbortController | null>(null);
  const keyAbort = useRef<AbortController | null>(null);
  const id = useId();
  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    initialList.current = controller;
    if (api)
      void api
        .list(controller.signal)
        .then((next) => {
          if (!controller.signal.aborted) setListing(next);
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted)
            setError({
              card: "summary",
              code: error instanceof ModelConnectionError ? error.code : "unavailable",
            });
        });
    return () => {
      alive.current = false;
      controller.abort();
      testAbort.current?.abort();
      keyAbort.current?.abort();
    };
  }, [api]);
  if (!api) return null;
  const settingsUnavailable = !snapshot.settings && snapshot.settingsStatus === "error";
  const disabled = busy !== null || snapshot.settings?.read_only !== false;
  const active = defaultChatAgent(snapshot.settings?.effective["chat.default_agent"]);
  const defaultModel = CHAT_CAPABILITIES[active].connectedModels
    ? snapshot.settings?.effective["chat.default_model"]
    : null;
  const qualifiedDefault = typeof defaultModel === "string" && defaultModel.startsWith("viki-llm/");
  const currentDefault = listing?.connections.find(
    (connection) => connection.model_ref === defaultModel,
  );
  const isMagpie = (connection: ModelConnection) => connection.base_url === MAGPIE_BASE_URL;
  const savedMagpie = listing?.connections.filter(isMagpie) ?? [];
  const duplicate = savedMagpie.some((connection) => connection.model === magpieModel);
  const capacity = listing !== null && listing.connections.length >= MAX_CONNECTIONS;
  const unreadable = error?.code === "connections_unavailable";
  /** A connection in `next` that the shown list lacks and that matches what was sent:
   * an earlier save whose answer was lost. The key is never compared. */
  const alreadySaved = (next: ModelConnectionsListing, sent: ModelConnectionDraft) =>
    next.connections.some(
      (row) =>
        !listing?.connections.some((old) => old.id === row.id) &&
        row.name === sent.name &&
        // The server drops a trailing slash.
        row.base_url === sent.base_url.replace(/\/+$/, "") &&
        row.model === sent.model &&
        row.api_mode === sent.api_mode &&
        row.has_api_key === (sent.api_key !== ""),
    );
  const write = async (
    revision: number,
    target: ModelConnection | ModelConnectionDraft,
    apply: (revision: number) => Promise<ModelConnectionsListing>,
    signal?: AbortSignal,
    done = (next: ModelConnectionsListing) => !("id" in target) && alreadySaved(next, target),
  ) => {
    try {
      return await apply(revision);
    } catch (error) {
      if (!(error instanceof ModelConnectionError)) throw error;
      // No answer that can be read: the list says whether the change was stored.
      if (error.code === "unavailable" || error.code === "invalid_response") {
        const next = await api.list().catch(() => null);
        if (next && done(next)) return next;
      }
      if (error.code !== "stale_revision") throw error;
      if (!alive.current || signal?.aborted) throw error;
      const next = await api.list(signal);
      if (!alive.current || signal?.aborted) throw error;
      if (done(next)) return next;
      if ("id" in target) {
        const current = next.connections.find((row) => row.id === target.id);
        if (
          !current ||
          !Object.entries(target).every(
            ([key, value]) => current[key as keyof ModelConnection] === value,
          )
        )
          throw error;
      } else if (
        next.connections.length >= MAX_CONNECTIONS ||
        (target.base_url === MAGPIE_BASE_URL &&
          next.connections.some((row) => isMagpie(row) && row.model === target.model))
      )
        throw error;
      return apply(next.revision);
    }
  };
  function change(patch: Partial<ModelConnectionDraft>) {
    if (error?.card === "direct") setError(null);
    setDraft((current) => ({
      ...current,
      ...patch,
      ...(patch.base_url !== undefined && patch.base_url !== current.base_url
        ? { api_key: "", model: "" }
        : {}),
    }));
    setTested(null);
    setModels([]);
  }
  async function run(card: ConnectionSection, kind: string, work: () => Promise<void>) {
    if (busy !== null) return;
    setBusy(kind);
    if (kind === "test" || kind === "test-tools") setTested(null);
    setError(null);
    try {
      await work();
    } catch (error) {
      if (alive.current) {
        setError({
          card,
          code: error instanceof ModelConnectionError ? error.code : "unavailable",
        });
      }
    } finally {
      if (alive.current) setBusy(null);
    }
  }
  async function reload() {
    if (!api) return;
    initialList.current?.abort();
    const next = await api.list();
    if (alive.current) setListing(next);
    await store.refreshSettings();
  }
  function field(key: "name" | "base_url" | "model" | "api_key", label: string, max: number) {
    return (
      <label className="llm-field">
        <span>{label}</span>
        <input
          className="input"
          type={key === "api_key" ? "password" : "text"}
          value={draft[key]}
          maxLength={max}
          autoComplete="off"
          spellCheck={false}
          required={key !== "api_key"}
          list={key === "model" && models.length ? `${id}-models` : undefined}
          onChange={(event) => {
            if (key === "model") {
              const model = event.target.value;
              if (error?.card === "direct") setError(null);
              setDraft((value) => ({ ...value, model }));
              setTested(null);
            } else change({ [key]: event.target.value });
          }}
        />
      </label>
    );
  }

  function connectionRow(connection: ModelConnection) {
    if (!listing || !api) return null;
    const managed = isMagpie(connection);
    const card = managed ? "magpie" : "direct";
    return (
      <div className="llm-connection" key={connection.id}>
        <div>
          <strong>{connection.name}</strong>
          <div className="mono">{connection.model}</div>
          {!managed && <div className="settings-row-desc">{connection.base_url}</div>}
        </div>
        <div className="settings-actions">
          <button
            type="button"
            className="btn txt sm"
            disabled={disabled}
            aria-label={`${t(managed ? "magpie.update_key" : "llm.update_key")}: ${connection.name}`}
            onClick={() => {
              setKeyEdit({ id: connection.id, key: "" });
              setKeyResult(null);
            }}
          >
            {t(managed ? "magpie.update_key" : "llm.update_key")}
          </button>
          {defaultModel === connection.model_ref ? (
            <span className="settings-pill" data-tone="ready">
              {t("llm.default")}
            </span>
          ) : (
            <button
              type="button"
              className="btn alt sm"
              disabled={disabled}
              onClick={() =>
                void run(card, "default", async () => {
                  await store.patch({
                    "chat.default_agent": "claude",
                    "chat.default_model": connection.model_ref,
                  });
                  await reload();
                })
              }
            >
              {t("llm.use")}
            </button>
          )}
          <button
            type="button"
            className="btn txt sm"
            disabled={disabled}
            aria-label={`${t("llm.remove")}: ${connection.name}`}
            onClick={() =>
              void run(card, "remove", async () => {
                const next = await write(
                  listing.revision,
                  connection,
                  (revision) => api.remove(revision, connection.id),
                  undefined,
                  (now) => !now.connections.some((row) => row.id === connection.id),
                );
                if (alive.current) setListing(next);
                await store.refreshSettings();
              })
            }
          >
            {t("llm.remove")}
          </button>
        </div>
        {keyEdit?.id === connection.id && (
          <form
            className="llm-key-update"
            onSubmit={(event) => {
              event.preventDefault();
              if (disabled) return;
              const controller = new AbortController();
              keyAbort.current = controller;
              setBusy("key");
              setKeyResult(null);
              const key = keyEdit.key.trim();
              void write(
                listing.revision,
                connection,
                (revision) => api.updateKey(connection.id, revision, key, controller.signal),
                controller.signal,
              )
                .then(
                  (next) => {
                    if (!alive.current || controller.signal.aborted) return;
                    setListing(next);
                    setKeyEdit(null);
                    setKeyResult({ id: connection.id, error: null });
                  },
                  (error: unknown) => {
                    if (!alive.current || controller.signal.aborted) return;
                    setKeyEdit({ id: connection.id, key: "" });
                    if (
                      error instanceof ModelConnectionError &&
                      error.code === "connections_unavailable"
                    ) {
                      setError({ card: "summary", code: error.code });
                      return;
                    }
                    setKeyResult({
                      id: connection.id,
                      error: error instanceof ModelConnectionError ? error.code : "unavailable",
                    });
                  },
                )
                .finally(() => {
                  if (alive.current && !controller.signal.aborted) setBusy(null);
                });
            }}
          >
            <label className="llm-field">
              <span>
                {t(managed ? "magpie.new_key" : "llm.new_key")}: {connection.name}
              </span>
              <input
                className="input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={keyEdit.key}
                maxLength={MAX_KEY}
                disabled={disabled}
                onChange={(event) => setKeyEdit({ id: connection.id, key: event.target.value })}
              />
            </label>
            <p className="settings-row-desc">{t("llm.key_scope")}</p>
            <div className="settings-actions">
              <button type="submit" className="btn alt sm" disabled={disabled}>
                {t(managed ? "magpie.save_key" : "llm.save_key")}
              </button>
              <button
                type="button"
                className="btn txt sm"
                disabled={disabled}
                onClick={() => {
                  setKeyEdit(null);
                  setKeyResult(null);
                }}
              >
                {t("llm.cancel_key")}
              </button>
            </div>
          </form>
        )}
        {keyResult?.id === connection.id &&
          (keyResult.error === null ? (
            <p role="status">{t(managed ? "magpie.key_updated" : "llm.key_updated")}</p>
          ) : (
            <p role="alert">{connectionError(keyResult.error)}</p>
          ))}
        {keyResult?.id === connection.id && keyResult.error === "stale_revision" && (
          <button
            type="button"
            className="btn txt sm"
            disabled={disabled}
            onClick={() =>
              void run(card, "reload", async () => {
                await reload();
                if (alive.current) {
                  setKeyEdit(null);
                  setKeyResult(null);
                }
              })
            }
          >
            {t("llm.reload")}
          </button>
        )}
      </div>
    );
  }
  function errorNotice(card: ConnectionSection) {
    if (unreadable)
      return card === "summary" ? (
        <p className="settings-error" role="alert">
          {t("llm.unreadable")}
        </p>
      ) : null;
    if (error?.card !== card && !(card === "summary" && settingsUnavailable)) return null;
    return (
      <>
        {error?.card === card && (
          <p className="settings-error" role="alert">
            {card === "summary" && listing === null ? t("llm.failed") : connectionError(error.code)}
          </p>
        )}
        <button
          type="button"
          className="btn txt sm"
          disabled={busy !== null}
          onClick={() => void run(card, "reload", reload)}
        >
          {t("llm.reload")}
        </button>
      </>
    );
  }

  return (
    <>
      <section className="llm-summary" aria-labelledby={`${id}-current`} aria-busy={busy !== null}>
        <div className="llm-current" role="status">
          <span id={`${id}-current`}>{t("llm.current_default")}</span>
          <strong>
            {!snapshot.settings
              ? t(settingsUnavailable ? "llm.settings_unavailable" : "llm.loading")
              : active !== "claude"
                ? agentLabel(active)
                : currentDefault
                  ? currentDefault.name
                  : qualifiedDefault
                    ? listing === null && !error
                      ? t("llm.loading")
                      : t("llm.missing_default")
                    : t("llm.native_title")}
          </strong>
          {currentDefault && (
            <span className="chip dim">
              {isMagpie(currentDefault) ? "Magpie" : t("llm.direct_label")}
            </span>
          )}
          {currentDefault ? (
            <span className="mono">{currentDefault.model}</span>
          ) : (
            typeof defaultModel === "string" && <span className="mono">{defaultModel}</span>
          )}
          {active !== "claude" && <span>{t("llm.switch_agent")}</span>}
        </div>
        {listing === null && !error && <p role="status">{t("llm.loading")}</p>}
        {errorNotice("summary")}
        <p className="settings-row-desc">{t("llm.help")}</p>
        <p className="settings-row-desc">{t("llm.scope")}</p>
      </section>
      <section className="settings-card" aria-labelledby={`${id}-native`} aria-busy={busy !== null}>
        <div className="settings-card-head">
          <h3 className="settings-card-title" id={`${id}-native`}>
            <AgentIcon agent="claude" size={20} />
            {t("llm.native_title")}
          </h3>
          <div className="settings-actions">
            {snapshot.settings && active === "claude" && !qualifiedDefault ? (
              <span className="settings-pill" data-tone="ready">
                {t("llm.default")}
              </span>
            ) : (
              <button
                type="button"
                className="btn alt sm"
                disabled={disabled}
                onClick={() =>
                  void run("native", "default", async () => {
                    await store.patch({
                      "chat.default_agent": "claude",
                      "chat.default_model": null,
                    });
                    await reload();
                  })
                }
              >
                {t("llm.subscription")}
              </button>
            )}
          </div>
        </div>
        <p className="settings-row-desc">{t("llm.native_help")}</p>
        {errorNotice("native")}
      </section>
      {(api.magpie || savedMagpie.length > 0) && (
        <section
          className="settings-card llm-choice"
          aria-labelledby={`${id}-magpie`}
          aria-busy={busy !== null}
        >
          <div className="settings-card-head">
            <h3 className="settings-card-title" id={`${id}-magpie`}>
              {t("magpie.title")}
            </h3>
          </div>
          <MagpiePanel
            connectionDisabled={disabled || listing === null || capacity || unreadable}
            onConnect={() => {
              setPicker(true);
              setMagpieModels(null);
              setMagpieModel("");
              setGatewayKey("");
            }}
          />
          {picker && !unreadable && (
            <form
              className="llm-magpie-picker"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  !listing ||
                  disabled ||
                  capacity ||
                  !magpieModels?.includes(magpieModel) ||
                  duplicate
                )
                  return;
                void run("magpie", "magpie-save", async () => {
                  const connection: ModelConnectionDraft = {
                    name: [...`Magpie \u00b7 ${magpieModel}`].slice(0, 80).join(""),
                    base_url: MAGPIE_BASE_URL,
                    api_mode: "anthropic",
                    model: magpieModel,
                    api_key: gatewayKey.trim(),
                  };
                  const next = await write(listing.revision, connection, (revision) =>
                    api.save(revision, connection),
                  );
                  if (alive.current) {
                    setListing(next);
                    setPicker(false);
                    setGatewayKey("");
                    setMagpieModels(null);
                    setMagpieModel("");
                  }
                  await store.refreshSettings();
                });
              }}
            >
              <fieldset className="llm-fields" disabled={disabled || listing === null || capacity}>
                <legend>{t("magpie.connect")}</legend>
                <details className="llm-gateway-key">
                  <summary>{t("magpie.gateway_key")}</summary>
                  <label className="llm-field">
                    <span>{t("magpie.gateway_key")}</span>
                    <input
                      className="input"
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={4096}
                      value={gatewayKey}
                      onChange={(event) => setGatewayKey(event.target.value)}
                    />
                  </label>
                  <p className="settings-row-desc">{t("magpie.gateway_key_help")}</p>
                </details>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="btn alt sm"
                    onClick={() =>
                      void run("magpie", "magpie-discover", async () => {
                        const controller = new AbortController();
                        testAbort.current = controller;
                        setMagpieModels(null);
                        setMagpieModel("");
                        try {
                          const found = await api.discover(
                            {
                              name: "Magpie",
                              base_url: MAGPIE_BASE_URL,
                              api_mode: "anthropic",
                              model: "",
                              api_key: gatewayKey.trim(),
                            },
                            controller.signal,
                          );
                          if (alive.current) {
                            setMagpieModels(found);
                            setMagpieModel(found[0] ?? "");
                          }
                        } catch (failure) {
                          if (alive.current) setGatewayKey("");
                          throw failure;
                        }
                      })
                    }
                  >
                    {busy === "magpie-discover" ? t("llm.discovering") : t("llm.models")}
                  </button>
                  <button
                    type="button"
                    className="btn txt sm"
                    onClick={() => {
                      setPicker(false);
                      setGatewayKey("");
                      setMagpieModels(null);
                      setMagpieModel("");
                    }}
                  >
                    {t("llm.cancel_key")}
                  </button>
                </div>
                {magpieModels !== null &&
                  (magpieModels.length === 0 ? (
                    <p role="status" className="settings-row-desc">
                      {t("magpie.empty_models")}
                    </p>
                  ) : (
                    <>
                      <div className="llm-field">
                        <label htmlFor={`${id}-magpie-model`}>{t("magpie.pick_model")}</label>
                        <select
                          id={`${id}-magpie-model`}
                          className="input"
                          value={magpieModel}
                          onChange={(event) => setMagpieModel(event.target.value)}
                        >
                          {magpieModels.map((model) => (
                            <option key={model} value={model}>
                              {model}
                            </option>
                          ))}
                        </select>
                      </div>
                      {duplicate ? (
                        <p role="status" className="settings-row-desc">
                          {t("magpie.saved_model")}
                        </p>
                      ) : null}
                      <button
                        type="submit"
                        className="btn alt sm"
                        disabled={duplicate || !magpieModel}
                      >
                        {busy === "magpie-save" ? t("llm.saving") : t("magpie.add_model")}
                      </button>
                    </>
                  ))}
              </fieldset>
            </form>
          )}
          {capacity && <p className="settings-row-desc">{t("llm.capacity")}</p>}
          {!unreadable && savedMagpie.map(connectionRow)}
          {errorNotice("magpie")}
        </section>
      )}
      {directCard()}
    </>
  );

  function directCard() {
    if (!api || unreadable) return null;
    return (
      <section
        className="settings-card llm-direct"
        aria-labelledby={`${id}-direct`}
        aria-busy={busy !== null}
      >
        <div className="settings-card-head">
          <h3 className="settings-card-title" id={`${id}-direct`}>
            {t("llm.direct_title")}
          </h3>
          <div className="settings-actions">
            <button
              type="button"
              className="btn alt sm"
              disabled={disabled || listing === null || capacity}
              aria-controls={`${id}-advanced`}
              onClick={() => {
                if (!advanced.current) return;
                advanced.current.open = true;
                local.current?.focus();
              }}
            >
              {t("llm.setup_local")}
            </button>
          </div>
        </div>
        <p className="settings-row-desc">{t("llm.direct_help")}</p>
        <p className="settings-row-desc">{t("llm.keys_help")}</p>
        {capacity && <p className="settings-row-desc">{t("llm.capacity")}</p>}
        {listing?.connections.filter((connection) => !isMagpie(connection)).map(connectionRow)}
        <details ref={advanced} id={`${id}-advanced`} className="llm-advanced settings-details">
          <summary id={`${id}-add`}>{t("llm.add")}</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!listing || disabled || capacity) return;
              void run("direct", "save", async () => {
                const connection = trimmed(draft);
                const next = await write(listing.revision, connection, (revision) =>
                  api.save(revision, connection),
                );
                if (alive.current) {
                  setListing(next);
                  setDraft(EMPTY);
                  setModels([]);
                  setTested(null);
                }
                await store.refreshSettings();
              });
            }}
          >
            <fieldset
              className="llm-fields"
              disabled={disabled || listing === null || capacity}
              aria-labelledby={`${id}-add`}
            >
              <div className="settings-actions">
                <button
                  ref={local}
                  type="button"
                  className="btn txt sm"
                  onClick={() =>
                    change({ base_url: "http://127.0.0.1:11434/v1", api_mode: "chat_completions" })
                  }
                >
                  {t("llm.local")}
                </button>
                <button
                  type="button"
                  className="btn txt sm"
                  onClick={() =>
                    change({ base_url: "http://127.0.0.1:1234/v1", api_mode: "chat_completions" })
                  }
                >
                  {t("llm.lm_studio")}
                </button>
                <button
                  type="button"
                  className="btn txt sm"
                  onClick={() =>
                    change({ base_url: "https://api.openai.com/v1", api_mode: "responses" })
                  }
                >
                  {t("llm.cloud")}
                </button>
              </div>
              <p className="settings-row-desc">{t("llm.local_help")}</p>
              {field("name", t("llm.name"), MAX_NAME)}
              {field("base_url", t("llm.url"), MAX_URL)}
              <label className="llm-field">
                <span>{t("llm.mode")}</span>
                <select
                  className="input"
                  value={draft.api_mode}
                  onChange={(event) => change({ api_mode: event.target.value as ModelApiMode })}
                >
                  <option value="chat_completions">Chat Completions</option>
                  <option value="responses">Responses API</option>
                  <option value="anthropic">Anthropic Messages</option>
                </select>
              </label>
              {field("model", t("llm.model"), MAX_MODEL)}
              <datalist id={`${id}-models`}>
                {models.map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
              {field("api_key", t("llm.key"), MAX_KEY)}
              <p className="settings-row-desc">{t("llm.test_help")}</p>
              <div className="settings-actions">
                <button
                  type="button"
                  className="btn alt sm"
                  disabled={!draft.base_url}
                  onClick={() =>
                    void run("direct", "discover", async () => {
                      const controller = new AbortController();
                      testAbort.current = controller;
                      const found = await api.discover(trimmed(draft), controller.signal);
                      if (alive.current) {
                        setModels(found);
                        const first = found[0];
                        if (!draft.model && first)
                          setDraft((current) => ({ ...current, model: first }));
                      }
                    })
                  }
                >
                  {busy === "discover" ? t("llm.discovering") : t("llm.models")}
                </button>
                <button
                  type="button"
                  className="btn alt sm"
                  disabled={!draft.name.trim() || !draft.base_url || !draft.model}
                  onClick={() =>
                    void run("direct", "test", async () => {
                      const controller = new AbortController();
                      testAbort.current = controller;
                      const found = await api.test(trimmed(draft), controller.signal);
                      if (alive.current) {
                        setModels(found);
                        setTested("text");
                      }
                    })
                  }
                >
                  {busy === "test" ? t("llm.testing") : t("llm.test")}
                </button>
                {api.testTools && (
                  <button
                    type="button"
                    className="btn alt sm"
                    disabled={!draft.name.trim() || !draft.base_url || !draft.model}
                    onClick={() => {
                      const test = api.testTools;
                      if (!test) return;
                      void run("direct", "test-tools", async () => {
                        const controller = new AbortController();
                        testAbort.current = controller;
                        await test(trimmed(draft), controller.signal);
                        if (alive.current && !controller.signal.aborted) setTested("tools");
                      });
                    }}
                  >
                    {busy === "test-tools" ? t("llm.testing_tools") : t("llm.test_tools")}
                  </button>
                )}
                <button type="submit" className="btn alt sm">
                  {busy === "save" ? t("llm.saving") : t("llm.save")}
                </button>
              </div>
            </fieldset>
          </form>
          {tested && (
            <p role="status">{t(tested === "tools" ? "llm.tested_tools" : "llm.tested")}</p>
          )}
        </details>
        {errorNotice("direct")}
      </section>
    );
  }
}
