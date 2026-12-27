/**
 * `useReadAloudSettings`: the read-aloud settings the window hands
 * hands-free, read off the effective settings, and a confirmed notice the window remembers itself
 * even when saving it fails.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { useReadAloudSettings } from "./useReadAloudSettings";
import { type VoiceboxApi, VoiceboxContext } from "./voiceboxApi";
import { PACK_LANGUAGES } from "./voicePackApi";

afterEach(() => {
  cleanup();
});

test("reads the rate and the notice off the effective settings", () => {
  const store = { patch: vi.fn(async () => undefined) };
  const { result } = renderHook(() =>
    useReadAloudSettings(
      { "voice.read_aloud_rate": 1.5, "voice.read_aloud_notice_seen": true },
      store,
    ),
  );
  expect(result.current.rate).toBe(1.5);
  expect(result.current.noticeSeen).toBe(true);
  expect(renderHook(() => useReadAloudSettings(undefined, store)).result.current).toMatchObject({
    rate: 1,
    voices: {},
    noticeSeen: false,
  });
});

test("a confirmed notice is remembered by the window even when saving it fails", async () => {
  const patch = vi.fn(async () => {
    throw new Error("offline");
  });
  const store = { patch };
  const { result } = renderHook(() => useReadAloudSettings(undefined, store));
  await act(async () => result.current.acknowledge());
  expect(patch).toHaveBeenCalledWith({ "voice.read_aloud_notice_seen": true });
  expect(result.current.noticeSeen).toBe(true);
});

test("maps a chosen Voicebox profile to its api and speak-while-writing, else null", () => {
  const store = { patch: vi.fn(async () => undefined) };
  const api: VoiceboxApi = {
    status: async () => ({ state: "ready", gpu: null, profiles: [] }),
    speech: async () => new ArrayBuffer(0),
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <VoiceboxContext.Provider value={api}>{children}</VoiceboxContext.Provider>
  );

  const chosen = renderHook(
    () =>
      useReadAloudSettings(
        {
          "voice.voicebox_profile": "profile-1",
          "voice.speak_while_writing": true,
        },
        store,
      ),
    { wrapper },
  );
  expect(chosen.result.current.voicebox).toMatchObject({
    speakWhileWriting: true,
    engine: "voicebox",
  });
  expect(chosen.result.current.voicebox?.api.status).toBe(api.status);

  const defaulted = renderHook(
    () => useReadAloudSettings({ "voice.voicebox_profile": "profile-1" }, store),
    { wrapper },
  );
  expect(defaulted.result.current.voicebox).toMatchObject({
    speakWhileWriting: false,
    engine: "voicebox",
  });

  expect(
    renderHook(() => useReadAloudSettings(undefined, store), { wrapper }).result.current.voicebox,
  ).toBeNull();
  expect(
    renderHook(() => useReadAloudSettings({ "voice.voicebox_profile": "profile-1" }, store)).result
      .current.voicebox,
  ).toBeNull();
});

test('maps engine "pack" to the pack\'s languages, over the same Voicebox api', () => {
  const store = { patch: vi.fn(async () => undefined) };
  const api: VoiceboxApi = {
    status: async () => ({ state: "ready", gpu: null, profiles: [] }),
    speech: async () => new ArrayBuffer(0),
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <VoiceboxContext.Provider value={api}>{children}</VoiceboxContext.Provider>
  );

  const { result } = renderHook(
    () => useReadAloudSettings({ "voice.speech_engine": "pack" }, store),
    { wrapper },
  );
  expect(result.current.voicebox).toMatchObject({
    speakWhileWriting: false,
    engine: "pack",
    languages: PACK_LANGUAGES,
  });
  expect(result.current.voicebox?.api.status).toBe(api.status);

  expect(
    renderHook(() => useReadAloudSettings({ "voice.speech_engine": "pack" }, store)).result.current
      .voicebox,
  ).toBeNull();
});

test('drops a language set to "system" from the pack\'s languages', () => {
  const store = { patch: vi.fn(async () => undefined) };
  const api: VoiceboxApi = {
    status: async () => ({ state: "ready", gpu: null, profiles: [] }),
    speech: async () => new ArrayBuffer(0),
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <VoiceboxContext.Provider value={api}>{children}</VoiceboxContext.Provider>
  );

  const { result } = renderHook(
    () =>
      useReadAloudSettings(
        { "voice.speech_engine": "pack", "voice.pack_voices": '{"ja":"system"}' },
        store,
      ),
    { wrapper },
  );
  expect(result.current.voicebox?.languages).toEqual(
    PACK_LANGUAGES.filter((lang) => lang !== "ja"),
  );
});

test("keeps the latest openVoiceSettings callback stable across renders", () => {
  const store = { patch: vi.fn(async () => undefined) };
  const first = vi.fn();
  const second = vi.fn();
  const { result, rerender } = renderHook(
    ({ open }: { open: () => void }) => useReadAloudSettings(undefined, store, open),
    { initialProps: { open: first } },
  );
  const stableFn = result.current.openVoiceSettings;

  rerender({ open: second });

  expect(result.current.openVoiceSettings).toBe(stableFn);
  result.current.openVoiceSettings?.();
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
});
