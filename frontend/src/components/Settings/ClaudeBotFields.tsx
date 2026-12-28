import { useEffect, useRef, useState } from "react";
import type {
  ProfileApi,
  ProfileRuntimeV1,
  ProfileSummary,
} from "../../clients/profiles/profileApi";
import type { ProfileLaunchApi } from "../../clients/profiles/profileLaunchApi";
import { t } from "../../i18n/t";
import { runsProfile } from "../../state/chatAgents";
import { useConnectionLabels } from "../Profiles/modelLabel";
import {
  type ClaudeBotChange,
  ClaudeBotSelects,
  type ProfileModels,
} from "../Profiles/ProfileModelField";

type Profiles = Pick<ProfileApi, "get" | "revise"> & Partial<Pick<ProfileApi, "list">>;

// Load summaries and choices once for the vault. Only an edit needs the full document.
export function useClaudeBotModels(
  api: Profiles | null | undefined,
  launch: Pick<ProfileLaunchApi, "models"> | null | undefined,
  revision: number,
) {
  const [profiles, setProfiles] = useState<ProfileSummary[] | null>();
  const [catalog, setCatalog] = useState<ProfileModels>(null);
  const canSelect =
    !!api?.list && !!profiles?.some((p) => !p.archived && runsProfile(p.runtime.provider));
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
        // A failed re-read keeps the rows, and with them any save error.
        if (!signal.aborted) setProfiles((was) => was ?? null);
      },
    );
    return () => controller.abort();
  }, [api, revision]);
  useEffect(() => {
    if (!canSelect || !launch) {
      setCatalog(null);
      return;
    }
    setCatalog("loading");
    const controller = new AbortController();
    const { signal } = controller;
    launch.models("claude", signal).then(
      (view) => {
        if (!signal.aborted) setCatalog(view);
      },
      () => {
        if (!signal.aborted) setCatalog("failed");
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
  if (profiles === null) {
    return (
      <div>
        <dt>Model</dt>
        <dd>
          <span role="alert">The profiles couldn't be read.</span>{" "}
          <button type="button" className="btn txt sm" onClick={refresh}>
            Retry
          </button>
        </dd>
      </div>
    );
  }
  if (!profile || !runsProfile(profile.runtime.provider)) {
    return (
      <div>
        <dt>Model</dt>
        <dd>{profiles === undefined ? "Loading…" : "Profile unavailable"}</dd>
      </div>
    );
  }
  const { runtime, revision } = profile;
  async function change(patch: ClaudeBotChange) {
    if (busy || disabled || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const read = await api.get(profileId);
      if (
        read.archived ||
        read.revision !== revision ||
        !runsProfile(read.document.runtime.provider)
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
    <ClaudeBotSelects
      runtime={runtime}
      name={name}
      models={catalog}
      connections={connections}
      disabled={disabled}
      busy={busy}
      error={error}
      onChange={change}
    />
  );
}
