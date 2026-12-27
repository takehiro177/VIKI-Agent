/**
 * The read-aloud settings App hands hands-free: the stored rate,
 * voices and notice flag, read off the effective settings, with the window's own controller. Also
 * today's Voicebox choice: an api and engine when a pack or Voicebox profile is chosen,
 * else null. `openVoiceSettings` is a stable way to open Settings › Chat regardless of how often
 * the caller's own callback changes.
 */
import { useContext, useMemo, useRef, useState } from "react";
import { packLanguages, parsePackVoices } from "./packVoices";
import { parseVoiceMap, type ReadAloud, readAloud } from "./readAloud";
import { VoiceboxContext, type VoiceboxSettings } from "./voiceboxApi";
import { speechEngine } from "./voicePackApi";

export interface ReadAloudSettings {
  controller: ReadAloud;
  rate: number;
  voices: Readonly<Record<string, string>>;
  noticeSeen: boolean;
  voicebox?: VoiceboxSettings | null;
  /** Opens Settings › Chat, where a voice pack or Voicebox profile is chosen and installed. */
  openVoiceSettings?(): void;
  acknowledge(): void;
}

export function useReadAloudSettings(
  effective: Readonly<Record<string, unknown>> | undefined,
  store: { patch(changes: Record<string, unknown>): Promise<unknown> },
  openVoiceSettings?: () => void,
): ReadAloudSettings {
  const rate = effective?.["voice.read_aloud_rate"];
  const voices = effective?.["voice.read_aloud_voices"];
  const noticeSeen = effective?.["voice.read_aloud_notice_seen"];
  const profile = effective?.["voice.voicebox_profile"];
  const speakWhileWriting = effective?.["voice.speak_while_writing"];
  const packVoices = effective?.["voice.pack_voices"];
  const engine = speechEngine(effective ?? {});
  const api = useContext(VoiceboxContext);
  // This window remembers a confirmed notice itself, so a lost save never asks again here.
  const [acked, setAcked] = useState(false);
  // Kept fresh every render so the memo below never has to depend on the caller's own closure
  // identity (a fresh arrow function each App render would otherwise churn it every time).
  const openVoiceSettingsRef = useRef(openVoiceSettings);
  openVoiceSettingsRef.current = openVoiceSettings;
  return useMemo<ReadAloudSettings>(
    () => ({
      controller: readAloud,
      rate: typeof rate === "number" ? rate : 1,
      voices: parseVoiceMap(voices),
      noticeSeen: noticeSeen === true || acked,
      voicebox:
        engine === "pack" && api !== null
          ? {
              api,
              speakWhileWriting: speakWhileWriting === true,
              engine: "pack",
              languages: packLanguages(parsePackVoices(packVoices)),
            }
          : engine === "voicebox" && api !== null && typeof profile === "string"
            ? { api, speakWhileWriting: speakWhileWriting === true, engine: "voicebox" }
            : null,
      openVoiceSettings: () => openVoiceSettingsRef.current?.(),
      acknowledge: () => {
        setAcked(true);
        void store.patch({ "voice.read_aloud_notice_seen": true }).catch(() => undefined);
      },
    }),
    [rate, voices, noticeSeen, acked, store, engine, api, profile, speakWhileWriting, packVoices],
  );
}
