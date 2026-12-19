import type { ReactElement, ReactNode } from "react";
import type { ProfileRuntimeV1 } from "../../clients/profiles/profileApi";
import type { ProviderModelView } from "../../clients/profiles/profileLaunchApi";
import { t, tf } from "../../i18n/t";
import { Field } from "../Field/Field";
import { type ConnectionLabels, modelLabel } from "./modelLabel";

const NO_CONNECTIONS: ConnectionLabels = { status: "loading", labels: [] };
export type ProfileModels = ProviderModelView | "loading" | "failed" | null;

export function profileDefaultHelp(defaultModel: string | null | undefined, models: ProfileModels) {
  const catalog = typeof models === "object" ? models : null;
  return typeof defaultModel === "string" && !defaultModel.startsWith("viki-llm/")
    ? tf("profiles.model.defaultHelp", { model: modelLabel(defaultModel, catalog) })
    : t("profiles.model.claudeDefaultHelp");
}

export function ProfileModelField({
  value,
  models,
  defaultModel,
  botSettings = false,
  connections = NO_CONNECTIONS,
  onChange,
  onRetry,
}: {
  value: string | null;
  models: ProfileModels;
  defaultModel?: string | null;
  /** Only Bot settings offers saved connections; Agents › Profiles just names a saved one. */
  botSettings?: boolean;
  connections?: ConnectionLabels;
  onChange(value: string | null): void;
  onRetry(): void;
}): ReactElement {
  return (
    <div className="profile-model-field">
      <Field label={t("profiles.model")} hint={profileDefaultHelp(defaultModel, models)}>
        {(control) => (
          <select
            {...control}
            value={value ?? ""}
            onChange={(event) => onChange(event.target.value || null)}
          >
            <ProfileModelOptions
              value={value}
              catalog={typeof models === "object" ? models : null}
              botSettings={botSettings}
              connections={connections}
            />
          </select>
        )}
      </Field>
      <ModelStatus
        value={value}
        models={models}
        connections={connections}
        showConnectionFailure={botSettings || !!value?.startsWith("viki-llm/")}
        onRetry={onRetry}
      />
    </div>
  );
}

function ModelStatus({
  value,
  models,
  connections,
  showConnectionFailure,
  inline = false,
  onRetry,
}: {
  value: string | null;
  models: ProfileModels;
  connections: ConnectionLabels;
  showConnectionFailure: boolean;
  inline?: boolean;
  onRetry: (() => void) | undefined;
}) {
  const catalog = typeof models === "object" ? models : null;
  const isConnection = value?.startsWith("viki-llm/");
  const connectionListed = connections.labels.some((row) => row.model_ref === value);
  const notice = (message: ReactNode, role: "status" | "alert" = "status") =>
    inline ? <span role={role}>{message}</span> : <p>{message}</p>;
  return (
    <>
      {isConnection &&
        connections.status === "loading" &&
        notice(t("profiles.model.connectionLoading"))}
      {showConnectionFailure &&
        connections.status === "failed" &&
        notice(t("profiles.model.connectionFailed"))}
      {isConnection &&
        connections.status === "ready" &&
        !connectionListed &&
        notice(t("profiles.model.connectionRemoved"), "alert")}
      {models === null && notice(t("profiles.model.notChecked"))}
      {models === "loading" && notice(t("profiles.model.loading"))}
      {models === "failed" &&
        notice(
          <>
            {t("profiles.model.failed")}{" "}
            {onRetry && (
              <button className="btn alt" type="button" onClick={onRetry}>
                {t("common.button.retry")}
              </button>
            )}
          </>,
        )}
      {catalog?.status === "unverified" && notice(t("profiles.model.unverified"))}
      {catalog?.status === "supported" &&
        !catalog.models.length &&
        notice(t("profiles.model.noneReported"))}
    </>
  );
}

export type ClaudeBotChange = Pick<ProfileRuntimeV1, "model"> | Pick<ProfileRuntimeV1, "effort">;

export function ClaudeBotSelects({
  runtime,
  name,
  models,
  connections,
  disabled,
  busy,
  error,
  onChange,
  onRetry,
}: {
  runtime: ProfileRuntimeV1;
  name: string;
  models: ProfileModels;
  connections: ConnectionLabels;
  disabled: boolean;
  busy: boolean;
  error: string;
  onChange(change: ClaudeBotChange): Promise<void>;
  onRetry?: () => void;
}) {
  const catalog = typeof models === "object" ? models : null;
  const { model, effort } = runtime;
  return (
    <>
      <div className="profile-agent">
        <dt>Model</dt>
        <dd>
          <select
            className="settings-select"
            aria-label={`Model for ${name}`}
            value={model ?? ""}
            disabled={
              busy || disabled || (!model && !catalog?.models.length && !connections.labels.length)
            }
            onChange={(e) => void onChange({ model: e.target.value || null })}
          >
            <ProfileModelOptions
              value={model}
              catalog={catalog}
              botSettings
              connections={connections}
            />
          </select>
          {/* Settings lists many Bots and reports a connection failure once per page. */}
          <ModelStatus
            inline
            value={model}
            models={models}
            connections={connections}
            showConnectionFailure={!!onRetry}
            onRetry={onRetry}
          />
          {error && <span role="alert">{error}</span>}
          {busy && <span role="status">Saving…</span>}
        </dd>
      </div>
      <div className="profile-agent">
        <dt>Thinking level</dt>
        <dd>
          <select
            className="settings-select"
            aria-label={`Thinking level for ${name}`}
            value={effort}
            disabled={busy || disabled}
            onChange={(e) =>
              void onChange({ effort: e.target.value as ProfileRuntimeV1["effort"] })
            }
          >
            <ProfileEffortOptions />
          </select>
        </dd>
      </div>
    </>
  );
}

function ProfileModelOptions({
  value,
  catalog,
  botSettings,
  connections,
}: {
  value: string | null;
  catalog: ProviderModelView | null;
  botSettings: boolean;
  connections: ConnectionLabels;
}) {
  const listed = catalog?.models.some((model) => model.value === value) ?? false;
  const isConnection = value?.startsWith("viki-llm/") ?? false;
  const choices = botSettings && connections.status === "ready" ? connections.labels : [];
  const connectionListed = connections.labels.some((row) => row.model_ref === value);
  const savedUnlisted = value !== null && !listed && !(botSettings && connectionListed);
  const unavailable = savedUnlisted && !isConnection && catalog?.status === "supported";
  const label = (ref: string) =>
    modelLabel(ref, catalog, connections.labels, t("profiles.model.connected"));
  return (
    <>
      <option value="">{t("profiles.model.appDefault")}</option>
      {savedUnlisted ? (
        <option value={value}>
          {label(value)}
          {unavailable ? ` (${t("profiles.model.unavailableSuffix")})` : ""}
        </option>
      ) : null}
      {catalog ? (
        <optgroup label={t("profiles.model.group")}>
          {catalog.models.map((model) => (
            <option key={model.value} value={model.value}>
              {model.label}
            </option>
          ))}
        </optgroup>
      ) : null}
      {choices.length > 0 ? (
        <optgroup label={t("profiles.model.connections")}>
          {choices.map((row) => (
            <option key={row.model_ref} value={row.model_ref}>
              {label(row.model_ref)}
            </option>
          ))}
        </optgroup>
      ) : null}
    </>
  );
}

export function ProfileEffortOptions() {
  return (["low", "medium", "high", "xhigh", "max"] as const).map((value) => (
    <option key={value} value={value}>
      {t(`profiles.effort.${value}`)}
    </option>
  ));
}
