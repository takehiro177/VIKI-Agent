/**
 * The voice pack's own health notes, shown under the Natural voice picker (`PackVoicesField`)
 * once the pack is installed: an offer to add Kokoro-82M when it's missing, the
 * speed measured on this PC per model, two misconfiguration warnings — each with its own fix action
 * unless the add offer above already shows it — and the hands-free replies that recently fell back
 * to the system voice. A download's progress shows on the engine card, which reads the same status
 * (`packStatus.ts`). English literals only, same as `VoiceEngineField`.
 */

import type { ReactElement } from "react";
import {
  effectiveVoice,
  KOKORO_LANGUAGES,
  modelOf,
  parsePackVoices,
  SLOW_FACTOR,
  SYSTEM_VOICE,
} from "../../voice/packVoices";
import { voiceboxProblem } from "../../voice/voiceboxApi";
import {
  PACK_LANGUAGES,
  type PackAction,
  packFilesInstalled,
  type VoicePackStatus,
} from "../../voice/voicePackApi";
import { actionErrorSentence } from "./VoiceEngineField";
import "./PackVoiceNotes.css";

export interface PackVoiceNotesProps {
  status: VoicePackStatus | null;
  actionError?: string | null;
  map: Readonly<Record<string, string>>;
  /** Takes a function from the newest map (queued saves included) to the JSON to save. */
  onChange: (update: (current: unknown) => string | null) => void;
  act: (action: PackAction) => void;
}

const MODEL_NAME: Record<"kokoro" | "qwen", string> = { kokoro: "Kokoro", qwen: "Qwen3" };
const LANGUAGE_NAMES = new Intl.DisplayNames(["en"], { type: "language" });
/** Shared with `PackVoicesField`'s own language-list summaries. */
export const LANGUAGE_LIST = new Intl.ListFormat(["en"], { style: "long", type: "conjunction" });

/** A language's English name: shared with `PackVoicesField`'s own summaries. */
export function languageName(lang: string): string {
  return LANGUAGE_NAMES.of(lang) ?? lang;
}

/** A speech-time-over-audio-time factor in words: "40 times faster than speech" for 0.025,
 * "4.1 times slower than speech" for 4.1, "as fast as speech" around 1. */
function paceText(factor: number, than: string): string {
  const times = factor < 1 ? Math.round(1 / factor) : Number(factor.toFixed(1));
  if (times === 1) return `as fast as ${than}`;
  return `${times} times ${factor < 1 ? "faster" : "slower"} than ${than}`;
}

/** The languages `map` currently reads through `model`, defaults included — `effectiveVoice` per
 * language of `PACK_LANGUAGES`, same resolution the picker itself will show. */
function languagesOn(
  map: Readonly<Record<string, string>>,
  kokoroInstalled: boolean,
  model: "kokoro" | "qwen",
): string[] {
  return PACK_LANGUAGES.filter((lang) => {
    const voice = effectiveVoice(map, lang, kokoroInstalled);
    return voice !== null && modelOf(voice) === model;
  });
}

function withoutPicks(map: Readonly<Record<string, string>>, langs: readonly string[]): string {
  const next = { ...map };
  for (const lang of langs) delete next[lang];
  return JSON.stringify(next);
}

function withSystemVoice(map: Readonly<Record<string, string>>, langs: readonly string[]): string {
  const next = { ...map };
  for (const lang of langs) next[lang] = SYSTEM_VOICE;
  return JSON.stringify(next);
}

export function PackVoiceNotes({
  status,
  actionError = null,
  map,
  onChange,
  act,
}: PackVoiceNotesProps): ReactElement | null {
  const errorLine =
    actionError !== null ? (
      <p role="alert" className="settings-error">
        {actionErrorSentence(actionError)}
      </p>
    ) : null;
  if (status === null || !packFilesInstalled(status)) return errorLine;
  const kokoroInstalled = status.kokoro;

  const addOffer = !kokoroInstalled && status.state !== "installing" && (
    <>
      <p>
        {
          "Add the fast voice: Kokoro (0.35 GB) reads English, Chinese, French, Portuguese, Spanish and Italian much faster than Qwen3."
        }
      </p>
      <div className="voice-pack-actions">
        <button type="button" className="btn go sm" onClick={() => act("install")}>
          Add the fast voice
        </button>
      </div>
    </>
  );

  // Warning (b)'s own languages per model: SLOW_FACTOR exceeded and something currently resolves
  // to it. Computed ahead of the speed lines so a warned model's own line (it already carries the
  // figure) can be skipped below instead of repeating it.
  const slowModels = (["kokoro", "qwen"] as const).flatMap((model) => {
    const factor = status.speed[model];
    if (factor === null || factor <= SLOW_FACTOR) return [];
    const langs = languagesOn(map, kokoroInstalled, model);
    return langs.length > 0 ? [{ model, factor, langs }] : [];
  });
  const warnedModels = new Set(slowModels.map((entry) => entry.model));

  const speedLines = (["kokoro", "qwen"] as const).flatMap((model) => {
    if (warnedModels.has(model)) return [];
    const factor = status.speed[model];
    if (factor === null) return [];
    return [
      <p key={model}>{`${MODEL_NAME[model]}: about ${paceText(factor, "speech")} on this PC.`}</p>,
    ];
  });
  // "Not measured yet" means neither model has a figure at all — not just that `speedLines` is
  // empty, which also happens when a measured model's only line moved into its warning sentence.
  const speedBlock =
    status.speed.kokoro === null && status.speed.qwen === null ? (
      <p>Speed on this PC: not measured yet. Preview a voice to measure it.</p>
    ) : (
      speedLines
    );

  const missingKokoroPick = Object.values(map).some((voice) => modelOf(voice) === "kokoro");
  const warningA = !kokoroInstalled && missingKokoroPick && (
    <p className="pack-voice-warning">
      {
        "Some languages are set to the fast voice, which isn't downloaded, so the system voice reads them."
      }
    </p>
  );

  const warningB = slowModels.map(({ model, factor, langs }) => {
    const englishAffected = langs.includes("en");
    const waitClause =
      langs.length === PACK_LANGUAGES.length
        ? "every reply waits for it"
        : `replies in ${LANGUAGE_LIST.format(langs.map(languageName))} wait for it`;
    const sentence = `${MODEL_NAME[model]} makes speech about ${paceText(factor, "it plays")} on this PC, so ${waitClause}${englishAffected ? ", and hands-free answers come from the system voice" : ""}.`;
    const kokoroLangs = langs.filter((lang) => KOKORO_LANGUAGES.includes(lang));

    // "Use the fast voice" drops those picks when Kokoro is installed and covers some affected
    // language. When Kokoro is missing, the add offer above handles installation.
    // For languages Kokoro cannot read, or when Kokoro itself is the slow one, offer the system
    // voice instead.
    let action: ReactElement | null;
    if (model === "kokoro" || kokoroLangs.length === 0) {
      action = (
        <button
          type="button"
          className="btn alt sm"
          onClick={() => onChange((current) => withSystemVoice(parsePackVoices(current), langs))}
        >
          Use the system voice for them
        </button>
      );
    } else if (kokoroInstalled) {
      action = (
        <button
          type="button"
          className="btn alt sm"
          onClick={() => onChange((current) => withoutPicks(parsePackVoices(current), kokoroLangs))}
        >
          Use the fast voice
        </button>
      );
    } else {
      action = null;
    }

    return (
      <div key={model}>
        <p className="pack-voice-warning">{sentence}</p>
        {action && <div className="voice-pack-actions">{action}</div>}
      </div>
    );
  });

  const fallbackReason = (code: string): string => {
    if (code === "voicebox_timeout")
      return "The natural voice took too long to start, so the system voice read it.";
    return code.startsWith("voicebox_") ? voiceboxProblem(code) : "The natural voice didn't play.";
  };
  const fallbackBlock = status.fallbacks.length > 0 && (
    <>
      <p>Recent hands-free answers the system voice read:</p>
      <ul className="pack-voice-fallbacks">
        {status.fallbacks.map((fallback, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two in one second share a time.
          <li key={`${fallback.at}:${index}`}>
            {`${new Date(fallback.at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })} · ${fallbackReason(fallback.code)}`}
          </li>
        ))}
      </ul>
    </>
  );

  return (
    <div className="pack-voice-notes">
      {errorLine}
      {addOffer}
      {speedBlock}
      {warningA}
      {warningB}
      {fallbackBlock}
    </div>
  );
}
