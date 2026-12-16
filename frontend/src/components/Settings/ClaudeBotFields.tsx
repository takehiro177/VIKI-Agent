import { useEffect, useRef, useState } from "react";
import type {
  ProfileApi,
  ProfileRuntimeV1,
  ProfileSummary,
} from "../../clients/profiles/profileApi";
import type { ProfileLaunchApi, ProviderModelView } from "../../clients/profiles/profileLaunchApi";
import { t } from "../../i18n/t";
import { useConnectionLabels } from "../Profiles/modelLabel";
import { ProfileEffortOptions, ProfileModelOptions } from "../Profiles/ProfileModelField";

type Profiles = Pick<ProfileApi, "get" | "revise"> & Partial<Pick<ProfileApi, "list">>;

// Load summaries and choices once for the vault. Only an edit needs the full document.
export function useClaudeBotModels(
  api: Profiles | null | undefined,
  launch: Pick<ProfileLaunchApi, "models"> | null | undefined,
  revision: number,
) {
  const [profiles, setProfiles] = useState<ProfileSummary[] | null>();
  const [catalog, setCatalog] = useState<ProviderModelView | null>();
  const canSelect =
    !!api?.list && !!profiles?.some((p) => !p.archived && p.runtime.provider === "claude");
  const connections = useConnectionLabels(canSelect);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh after a profile revision
  useEffect(() => {
    // Keep the other Bots' controls mounted while this vault refreshes.
    if (!api?.list) {
      setProfiles(undefined);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    api.list(false, signal).then(
      (rows) => {
        if (!signal.aborted) setProfiles(rows);
      },
      () => {
        if (!signal.aborted) setProfiles(null);
      },
    );
    return () => controller.abort();
  }, [api, revision]);
  useEffect(() => {
    setCatalog(undefined);
    if (!canSelect || !launch) return;
    const controller = new AbortController();
    const { signal } = controller;
    launch.models("claude", signal).then(
      (view) => {
        if (!signal.aborted) setCatalog(view);
      },
      () => {
        if (!signal.aborted) setCatalog(null);
      },
    );
    return () => controller.abort();
  }, [canSelect, launch]);
  return { profiles, catalog, connections };
}

export function ClaudeBotFields({
  api,
  choices,
  profileId,
  name,
  disabled,
  busy,
  setBusy,
  refresh,
}: {
  api: Profiles;
  choices: ReturnType<typeof useClaudeBotModels>;
  profileId: string;
  name: string;
  disabled: boolean;
  busy: boolean;
  setBusy(busy: boolean): void;
  refresh(): void;
}) {
  const { profiles, catalog, connections } = choices;
  const [saved, setSaved] = useState<{ revision: number; runtime: ProfileRuntimeV1 }>();
  const [error, setError] = useState("");
  const saving = useRef(false);
  const listed = profiles?.find((row) => row.profile_id === profileId && !row.archived);
  const profile = saved && listed && saved.revision > listed.revision ? saved : listed;
  if (profile?.runtime.provider !== "claude") {
    return (
      <div>
        <dt>Model</dt>
        <dd>{profiles === undefined ? "Loading…" : "Profile unavailable"}</dd>
      </div>
    );
  }
  const { runtime, revision } = profile;
  const model = runtime.model;
  const models = catalog?.models ?? [];
  const links = connections.labels;
  async function change(patch: Partial<Pick<ProfileRuntimeV1, "model" | "effort">>) {
    if (disabled || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const read = await api.get(profileId);
      if (
        read.archived ||
        read.revision !== revision ||
        read.document.runtime.provider !== "claude"
      ) {
        setError(t("settings.bots.switch_changed"));
        refresh();
        return;
      }
      const runtime = { ...read.document.runtime, ...patch };
      const result = await api.revise(profileId, crypto.randomUUID(), revision, {
        ...read.document,
        runtime,
      });
      setSaved({ revision: result.revision, runtime });
      refresh();
    } catch {
      setError("Couldn't save this profile. Check Bot settings and try again.");
      refresh();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <div>
        <dt>Model</dt>
        <dd>
          <select
            className="settings-select"
            aria-label={`Model for ${name}`}
            value={model ?? ""}
            disabled={busy || disabled || (!model && !models.length && !links.length)}
            onChange={(e) => void change({ model: e.target.value || null })}
          >
            <ProfileModelOptions
              value={model}
              catalog={catalog ?? null}
              botSettings
              connections={connections}
            />
          </select>
          {catalog === null && <span role="status">{t("profiles.model.failed")}</span>}
          {catalog?.status === "unverified" && (
            <span role="status">{t("profiles.model.unverified")}</span>
          )}
          {catalog?.status === "supported" && !models.length && (
            <span role="status">{t("profiles.model.noneReported")}</span>
          )}
          {model?.startsWith("viki-llm/") &&
            connections.status === "ready" &&
            !links.some((row) => row.model_ref === model) && (
              <span role="alert">{t("profiles.model.connectionRemoved")}</span>
            )}
          {error && <span role="alert">{error}</span>}
          {busy && <span role="status">Saving…</span>}
        </dd>
      </div>
      <div>
        <dt>Thinking level</dt>
        <dd>
          <select
            className="settings-select"
            aria-label={`Thinking level for ${name}`}
            value={runtime.effort}
            disabled={busy || disabled}
            onChange={(e) => void change({ effort: e.target.value as ProfileRuntimeV1["effort"] })}
          >
            <ProfileEffortOptions />
          </select>
        </dd>
      </div>
    </>
  );
}
