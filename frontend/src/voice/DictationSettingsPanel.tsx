/**
 * Settings → Chat's dictation section: what the engine would do now, read from
 * `GET /api/v2/voice`, plus the microphone picker. The three `voice.*` keys are ordinary
 * `SettingRow`s; `voiceOptions` gives those rows the options that are installed.
 *
 * When `DictationApi.setup` exists, the panel also offers to install whichever `IN_APP_MODELS`
 * row is not yet installed: a sized Install button,
 * a progress bar and Cancel while one downloads, and Resume or Try again on a paused or failed
 * download — the same shape as the natural-voices pack card (`VoiceEngineField.tsx`). An installed
 * row offers Repair, the same install again: it checks the files and downloads a damaged one. A row
 * that finishes installing calls `onRefresh` so the caller re-reads `GET /api/v2/voice`, and a non-
 * `small-q8_0` model also calls `onChooseModel` so dictation switches to the model just installed
 * (not after a repair).
 */

import { type ReactElement, useCallback, useEffect, useId, useRef, useState } from "react";
import { visibleInterval } from "../state/visibility";
import { DictationApiError } from "./dictationApi";
import {
  type DictationApi,
  type DictationSetup,
  type DictationSetupModel,
  type DictationSetupState,
  MICROPHONE_KEY,
  type Microphone,
  type VoiceStatus,
} from "./dictationTypes";
import "../components/Settings/VoiceEngineField.css";

const SMALL_MODEL = "small-q8_0";
const POLL_MS = 5_000;
const INSTALLING_POLL_MS = 1_000;

const installing = (setup: DictationSetup) =>
  setup.models.some((row) => row.state === "installing");

const WORDS = {
  title: "Dictation",
  unread: "The dictation state could not be read.",
  setupUnread: "The dictation install state could not be read.",
  ready: "Ready",
  setup: "Speech files are not installed.",
  installHint: "Install a dictation model below.",
  backend: "The files for the selected CPU or GPU are missing.",
  engine: "Speech recognition is not available on this computer.",
  fallback: "Running on the CPU because the GPU failed:",
  retry: "Try GPU again",
  cpuModel: "No small model is installed for the CPU.",
  slow: "On the laptop used for measurement, this model takes about 10 seconds on the CPU to turn a short sentence into text, and shows no words until you stop speaking.",
  unavailableLanguage: "The saved language is not available for this model, so Auto is used.",
  language: "Dictation language:",
  auto: "Auto",
  privacy: "Audio stays on this computer. Text you send goes to your chat provider.",
  microphone: "Microphone",
  systemDefault: "System default",
  microphoneN: "Microphone",
  turboHint: "for Japanese and 13 more languages, slow without a GPU",
  paused: "The download is paused. It continues where it stopped.",
  resume: "Resume",
  tryAgain: "Try again",
  cancel: "Cancel",
  installing: "Installing…",
};

/** The status of `GET /api/v2/voice` while `enabled`, refetched by `refresh`, replaced by a
 * `retryGpu` reply. No `api` (no provider) reads nothing. */
export function useDictationStatus(
  api: DictationApi | null | undefined,
  enabled: boolean,
): {
  status: VoiceStatus | null;
  error: boolean;
  refresh(): void;
  retryGpu(): void;
} {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [error, setError] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!api || !enabled) return;
    const abort = new AbortController();
    void round;
    api.status(abort.signal).then(
      (next) => {
        setStatus(next);
        setError(false);
      },
      () => {
        if (!abort.signal.aborted) setError(true);
      },
    );
    return () => abort.abort();
  }, [api, enabled, round]);
  const refresh = useCallback(() => setRound((n) => n + 1), []);
  const retryGpu = useCallback(() => {
    api?.clearFallback().then(
      (next) => {
        setStatus(next);
        setError(false);
      },
      () => setError(true),
    );
  }, [api]);
  return { status, error, refresh, retryGpu };
}

/** The options a `voice.*` row lists: what is installed, so a choice cannot fail `setup_needed`.
 * `undefined` leaves the row on the key's own `allowed`. */
export function voiceOptions(
  status: VoiceStatus | null,
  key: string,
): readonly string[] | undefined {
  if (status === null) return undefined;
  if (key === "voice.model") return ["auto", ...status.models];
  if (key === "voice.backend") return ["auto", ...status.backends];
  if (key === "voice.dictation_language") return status.languages;
  return undefined;
}

function stateLine(status: VoiceStatus, canInstall: boolean): ReactElement {
  if (status.state === "ready")
    return (
      <>
        {WORDS.ready}: {[status.model, status.backend, status.device].filter(Boolean).join(", ")}
      </>
    );
  if (status.state === "engine_unavailable") return <>{WORDS.engine}</>;
  const missing = status.state === "setup_needed" ? WORDS.setup : WORDS.backend;
  return <>{canInstall ? `${missing} ${WORDS.installHint}` : missing}</>;
}

function languageName(code: string): string {
  if (code === "auto") return WORDS.auto;
  return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code;
}

/** "Install dictation (265 MB)"; decimal MB, as the existing `_mb`-style figures. */
function installLabel(downloadBytes: number): string {
  return `Install dictation (${Math.round(downloadBytes / 1_000_000)} MB)`;
}

function downloadingLabel(done: number, total: number): string {
  const mb = (bytes: number) => Math.round(bytes / 1_000_000);
  return `Downloading… ${mb(done)} of ${mb(total)} MB`;
}

function downloadFailedSentence(code: string): string {
  return `The download failed (${code}).`;
}

function setupActionErrorSentence(code: string): string {
  return `That didn't work (${code}). Try again.`;
}

const UNSET = "";

// The models under repair. Kept outside the card: leaving Settings and coming back while one runs
// must not make its end look like a first install, which chooses the model.
const repairs = new Set<string>();

export function DictationSettingsPanel({
  api,
  status,
  error,
  onRetryGpu,
  onRefresh,
  onChooseModel,
}: {
  api: DictationApi;
  status: VoiceStatus | null;
  error: boolean;
  onRetryGpu(): void;
  onRefresh(): void;
  onChooseModel?(id: string): void;
}): ReactElement {
  const [mics, setMics] = useState<readonly Microphone[]>([]);
  const [chosen, setChosen] = useState(() => localStorage.getItem(MICROPHONE_KEY) ?? UNSET);
  const [setup, setSetup] = useState<DictationSetup | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [setupReadError, setSetupReadError] = useState(false);
  const base = useId();

  // The install callbacks read through refs so applySetup (called from the mount effect, the poll
  // effect and install/cancel) keeps a stable identity and never re-triggers either effect merely
  // because the caller passed a freshly created closure this render.
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const onChooseModelRef = useRef(onChooseModel);
  onChooseModelRef.current = onChooseModel;

  // Each model's state as of the last setup read, so a fresh one can tell which rows just turned
  // "installed" (never on the very first read: nothing "turned" anything before it).
  const modelStates = useRef(new Map<string, DictationSetupState>());

  const applySetup = useCallback((next: DictationSetup) => {
    setSetupReadError(false);
    const prev = modelStates.current;
    for (const row of next.models) {
      const was = prev.get(row.model);
      if (row.state === "installing" && was === "installed") repairs.add(row.model);
      const repaired = repairs.has(row.model);
      if (row.state === "installed" || row.state === "not_installed") repairs.delete(row.model);
      if (row.state === "installed" && was !== undefined && was !== "installed") {
        onRefreshRef.current();
        if (row.model !== SMALL_MODEL && !repaired) onChooseModelRef.current?.(row.model);
      }
    }
    modelStates.current = new Map(next.models.map((row) => [row.model, row.state]));
    setSetup(next);
  }, []);

  useEffect(() => {
    let live = true;
    api.microphones().then(
      (list) => {
        if (live) setMics(list);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api]);

  // Read the install status once; with no `setup` (no provider override) nothing is fetched.
  useEffect(() => {
    if (!api.setup) return;
    let live = true;
    api.setup.status().then(
      (next) => {
        if (live) applySetup(next);
      },
      () => {
        if (live) setSetupReadError(true);
      },
    );
    return () => {
      live = false;
    };
  }, [api, applySetup]);

  // Re-read every second during an install, and every five at rest: another window or
  // `viki-agent dictation install` can start or finish one.
  useEffect(() => {
    if (!api.setup || setup === null) return;
    let live = true;
    const stop = visibleInterval(
      () => {
        api.setup?.status().then(
          (next) => {
            if (live) applySetup(next);
          },
          () => {},
        );
      },
      installing(setup) ? INSTALLING_POLL_MS : POLL_MS,
    );
    return () => {
      live = false;
      stop();
    };
  }, [api, setup, applySetup]);

  function retrySetupRead(): void {
    if (!api.setup) return;
    api.setup.status().then(applySetup, () => setSetupReadError(true));
  }

  function installModel(model: string): void {
    if (!api.setup) return;
    setSetupError(null);
    const { setup: setupApi } = api;
    setupApi.install(model).then(applySetup, async (err) => {
      // Refused because an install already runs, the row shows that one instead of an error.
      const next = await setupApi.status().catch(() => null);
      if (next) applySetup(next);
      if (next && installing(next)) return;
      setSetupError(err instanceof DictationApiError ? err.code : "unavailable");
    });
  }

  function cancelInstall(): void {
    if (!api.setup) return;
    setSetupError(null);
    api.setup.cancel().then(applySetup, (err) => {
      setSetupError(err instanceof DictationApiError ? err.code : "unavailable");
    });
  }

  function choose(id: string): void {
    if (id === UNSET) localStorage.removeItem(MICROPHONE_KEY);
    else localStorage.setItem(MICROPHONE_KEY, id);
    setChosen(id);
  }

  function setupRow(row: DictationSetupModel): ReactElement {
    if (row.state === "installed")
      return (
        <div key={row.model} className="voice-pack-actions">
          <button type="button" className="btn txt sm" onClick={() => installModel(row.model)}>
            Repair {row.model}
          </button>
        </div>
      );
    const turbo = row.model !== SMALL_MODEL;
    if (row.state === "not_installed")
      return (
        <div key={row.model}>
          {turbo && <p className="voice-pack-sub">{WORDS.turboHint}</p>}
          <div className="voice-pack-actions">
            <button type="button" className="btn go sm" onClick={() => installModel(row.model)}>
              {installLabel(row.downloadBytes)}
            </button>
          </div>
        </div>
      );
    if (row.state === "installing") {
      const progress = row.progress;
      const textId = `${base}-setup-${row.model}-text`;
      return (
        <div key={row.model}>
          <p role="status" id={textId} className="voice-pack-status">
            {progress === null ? WORDS.installing : downloadingLabel(progress.done, progress.total)}
          </p>
          {progress !== null ? (
            <progress
              className="voice-pack-progress"
              value={progress.done}
              max={progress.total}
              aria-labelledby={textId}
            />
          ) : (
            <div
              className="voice-pack-progress-indet"
              role="progressbar"
              aria-labelledby={textId}
            />
          )}
          <div className="voice-pack-actions">
            <button type="button" className="btn alt sm" onClick={cancelInstall}>
              {WORDS.cancel}
            </button>
          </div>
        </div>
      );
    }
    const paused = row.error === "cancelled";
    return (
      <div key={row.model}>
        <p role="status" className="voice-pack-status">
          {paused ? WORDS.paused : downloadFailedSentence(row.error ?? "unavailable")}
        </p>
        <div className="voice-pack-actions">
          <button type="button" className="btn go sm" onClick={() => installModel(row.model)}>
            {paused ? WORDS.resume : WORDS.tryAgain}
          </button>
        </div>
      </div>
    );
  }

  const rows = setup?.models ?? [];
  const canInstall =
    !!api.setup && !setupReadError && rows.some((row) => row.state === "not_installed");
  return (
    <div className="settings-row" data-setting-key="voice.status">
      <div className="settings-row-label">
        <h3>{WORDS.title}</h3>
      </div>
      <div className="settings-row-control">
        {status === null ? (
          error && <p className="settings-error">{WORDS.unread}</p>
        ) : (
          <>
            <p>{stateLine(status, canInstall)}</p>
            {setupReadError && (
              <p className="settings-error">
                {WORDS.setupUnread}{" "}
                <button type="button" className="btn go sm" onClick={retrySetupRead}>
                  {WORDS.tryAgain}
                </button>
              </p>
            )}
            {rows.length > 0 && (
              <div className="voice-pack-card">
                {setupError !== null && (
                  <p className="settings-error" role="alert">
                    {setupActionErrorSentence(setupError)}
                  </p>
                )}
                {rows.map((row) => setupRow(row))}
              </div>
            )}
            {status.fallback !== null && (
              <p>
                {WORDS.fallback} {status.fallback.code}{" "}
                <button type="button" className="btn txt sm" onClick={onRetryGpu}>
                  {WORDS.retry}
                </button>
              </p>
            )}
            {status.backend !== "cpu" && status.cpu_model === null && <p>{WORDS.cpuModel}</p>}
            {status.slow_on_cpu && <p>{WORDS.slow}</p>}
            <p>
              {status.language_unavailable
                ? WORDS.unavailableLanguage
                : `${WORDS.language} ${languageName(status.language)}`}
            </p>
          </>
        )}
        <p>{WORDS.privacy}</p>
        <label>
          {WORDS.microphone}{" "}
          <select
            className="settings-select"
            value={chosen}
            onChange={(event) => choose(event.target.value)}
          >
            <option value={UNSET}>{WORDS.systemDefault}</option>
            {mics.map((mic, index) => (
              <option key={mic.deviceId} value={mic.deviceId}>
                {mic.label || `${WORDS.microphoneN} ${index + 1}`}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}
