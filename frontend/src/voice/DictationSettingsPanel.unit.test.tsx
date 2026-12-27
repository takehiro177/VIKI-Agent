import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DictationSettingsPanel, useDictationStatus, voiceOptions } from "./DictationSettingsPanel";
import { DictationApiError } from "./dictationApi";
import {
  type DictationApi,
  type DictationSetup,
  type DictationSetupApi,
  type DictationSetupModel,
  MICROPHONE_KEY,
  type VoiceStatus,
} from "./dictationTypes";

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

const READY: VoiceStatus = {
  state: "ready",
  running: false,
  model: "large-v3-turbo-q8_0",
  backend: "cuda",
  device: "RTX",
  languages: ["auto", "en", "ja"],
  language: "ja",
  language_unavailable: false,
  models: ["large-v3-turbo-q8_0", "small-q8_0"],
  backends: ["cpu", "cuda"],
  fallback: null,
  cpu_model: "small-q8_0",
  slow_on_cpu: false,
};

function fakeApi(status: VoiceStatus = READY): DictationApi {
  return {
    status: vi.fn(async () => status),
    clearFallback: vi.fn(async () => ({ ...status, fallback: null })),
    socket: vi.fn(),
    startCapture: vi.fn(),
    microphones: vi.fn(async () => [
      { deviceId: "a", label: "Desk mic" },
      { deviceId: "b", label: "" },
    ]),
    workletUrl: "/w.js",
  };
}

function setupModel(
  overrides: Partial<DictationSetupModel> & Pick<DictationSetupModel, "model" | "state">,
): DictationSetupModel {
  return { error: null, progress: null, downloadBytes: 0, ...overrides };
}

/** A `setup` facade whose `status` always answers `models`; `install`/`cancel` default to
 * echoing the same rows back, and can be overridden to simulate a transition. */
function fakeSetup(
  models: readonly DictationSetupModel[],
  overrides: Partial<DictationSetupApi> = {},
): DictationSetupApi {
  const data: DictationSetup = { models, freeBytes: null };
  return {
    status: vi.fn(async () => data),
    install: vi.fn(async () => data),
    cancel: vi.fn(async () => data),
    ...overrides,
  };
}

function panel(
  status: VoiceStatus | null,
  extra: {
    error?: boolean;
    retry?: () => void;
    api?: DictationApi;
    onRefresh?: () => void;
    onChooseModel?: (id: string) => void;
  } = {},
) {
  return render(
    <DictationSettingsPanel
      api={extra.api ?? fakeApi()}
      status={status}
      error={extra.error ?? false}
      onRetryGpu={extra.retry ?? (() => {})}
      onRefresh={extra.onRefresh ?? (() => {})}
      {...(extra.onChooseModel === undefined ? {} : { onChooseModel: extra.onChooseModel })}
    />,
  );
}

test("voiceOptions: null status keeps the key's own list, else installed options", () => {
  expect(voiceOptions(null, "voice.model")).toBeUndefined();
  expect(voiceOptions(READY, "voice.model")).toEqual(["auto", "large-v3-turbo-q8_0", "small-q8_0"]);
  expect(voiceOptions(READY, "voice.backend")).toEqual(["auto", "cpu", "cuda"]);
  expect(voiceOptions(READY, "voice.dictation_language")).toEqual(["auto", "en", "ja"]);
  expect(voiceOptions(READY, "chat.default_model")).toBeUndefined();
});

test("ready: the model, backend and device, the language named, the privacy sentence", async () => {
  panel(READY);
  expect(document.querySelector('[data-setting-key="voice.status"]')).not.toBeNull();
  expect(screen.getByText("Ready: large-v3-turbo-q8_0, cuda, RTX")).toBeTruthy();
  expect(screen.getByText("Dictation language: Japanese")).toBeTruthy();
  expect(screen.getByText(/Audio stays on this computer/)).toBeTruthy();
  expect(screen.queryByText(/No small model/)).toBeNull();
  expect(screen.queryByText(/15 seconds/)).toBeNull();
  await screen.findByRole("option", { name: "Desk mic" });
});

test("missing backend files point to model installation and an engine problem says so", () => {
  panel({ ...READY, state: "backend_missing" });
  expect(screen.getByText(/The files for the selected CPU or GPU are missing\./)).toBeTruthy();
  expect(screen.queryByText(/below/)).toBeNull();
  cleanup();
  panel({ ...READY, state: "engine_unavailable" });
  expect(screen.getByText(/Speech recognition is not available/)).toBeTruthy();
});

test("setup_needed with api.setup offers a sized Install per row", async () => {
  const setup = fakeSetup([
    setupModel({ model: "small-q8_0", state: "not_installed", downloadBytes: 265_000_000 }),
    setupModel({
      model: "large-v3-turbo-q8_0",
      state: "not_installed",
      downloadBytes: 875_000_000,
    }),
  ]);
  const api = { ...fakeApi({ ...READY, state: "setup_needed" }), setup };
  panel({ ...READY, state: "setup_needed" }, { api });
  expect(await screen.findByText(/Install a dictation model below\./)).toBeTruthy();
  expect(screen.queryByText(/uv run|scripts\//)).toBeNull();
  expect(screen.getByRole("button", { name: "Install dictation (265 MB)" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Install dictation (875 MB)" })).toBeTruthy();
  expect(screen.getByText("for Japanese and 13 more languages, slow without a GPU")).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Install dictation (265 MB)" }));
  });
  expect(setup.install).toHaveBeenCalledWith("small-q8_0");
});

test("the backend hint only points below when an installer is available", async () => {
  const setup = fakeSetup([
    setupModel({ model: "small-q8_0", state: "not_installed", downloadBytes: 265_000_000 }),
  ]);
  const status = { ...READY, state: "backend_missing" as const };
  panel(status, { api: { ...fakeApi(status), setup } });
  expect(await screen.findByRole("button", { name: "Install dictation (265 MB)" })).toBeTruthy();
  expect(screen.getByText(/Install a dictation model below\./)).toBeTruthy();
});

test("without api.setup, setup_needed never points to a missing installer", async () => {
  panel({ ...READY, state: "setup_needed" });
  expect(screen.getByText("Speech files are not installed.")).toBeTruthy();
  expect(screen.queryByText(/below/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Install dictation/ })).toBeNull();
});

test("a row still not installed keeps offering Install once the voice state is otherwise ready", async () => {
  const setup = fakeSetup([
    setupModel({ model: "small-q8_0", state: "installed", downloadBytes: 265_000_000 }),
    setupModel({
      model: "large-v3-turbo-q8_0",
      state: "not_installed",
      downloadBytes: 875_000_000,
    }),
  ]);
  const api = { ...fakeApi(READY), setup };
  panel(READY, { api });
  expect(await screen.findByRole("button", { name: "Install dictation (875 MB)" })).toBeTruthy();
  expect(screen.queryByText("Speech files are not installed.")).toBeNull();
  expect(screen.getByText("Ready: large-v3-turbo-q8_0, cuda, RTX")).toBeTruthy();
});

test("a rejecting first setup read shows the unread line and Try again recovers", async () => {
  const rows = [
    setupModel({ model: "small-q8_0", state: "not_installed", downloadBytes: 265_000_000 }),
  ];
  const statusFn = vi
    .fn()
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValue({ models: rows, freeBytes: null });
  const setup = fakeSetup(rows, { status: statusFn });
  const api = { ...fakeApi({ ...READY, state: "setup_needed" }), setup };
  panel({ ...READY, state: "setup_needed" }, { api });
  expect(await screen.findByText("The dictation install state could not be read.")).toBeTruthy();
  expect(screen.queryByText(/uv run|scripts\//)).toBeNull();
  expect(screen.queryByRole("button", { name: "Install dictation (265 MB)" })).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  });
  expect(await screen.findByRole("button", { name: "Install dictation (265 MB)" })).toBeTruthy();
  expect(screen.queryByText("The dictation install state could not be read.")).toBeNull();
});

test("a poll rejection mid-install keeps the last rows and the next tick retries", async () => {
  vi.useFakeTimers();
  const statusFn = vi
    .fn()
    .mockResolvedValueOnce({
      models: [
        setupModel({
          model: "small-q8_0",
          state: "installing",
          progress: { done: 1_000_000, total: 265_000_000 },
        }),
      ],
      freeBytes: null,
    })
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValue({
      models: [
        setupModel({
          model: "small-q8_0",
          state: "installing",
          progress: { done: 2_000_000, total: 265_000_000 },
        }),
      ],
      freeBytes: null,
    });
  const api = { ...fakeApi(READY), setup: fakeSetup([], { status: statusFn }) };
  panel(READY, { api });
  await act(async () => {});
  expect(screen.getByText("Downloading… 1 of 265 MB")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(statusFn).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Downloading… 1 of 265 MB")).toBeTruthy();
  expect(screen.queryByText(/could not be read/)).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(statusFn).toHaveBeenCalledTimes(3);
  expect(screen.getByText("Downloading… 2 of 265 MB")).toBeTruthy();
});

test("installing shows a progress bar and Cancel, polling every second until unmount", async () => {
  vi.useFakeTimers();
  const statusFn = vi.fn(async () => ({
    models: [
      setupModel({
        model: "small-q8_0",
        state: "installing",
        progress: { done: 1_000_000, total: 265_000_000 },
      }),
    ],
    freeBytes: null,
  }));
  const api = { ...fakeApi(READY), setup: fakeSetup([], { status: statusFn }) };
  const { unmount } = panel(READY, { api });
  await act(async () => {});
  expect(statusFn).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Downloading… 1 of 265 MB")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(statusFn).toHaveBeenCalledTimes(2);
  unmount();
  await vi.advanceTimersByTimeAsync(2000);
  expect(statusFn).toHaveBeenCalledTimes(2);
});

test("Cancel sends setup.cancel, and a cancelled download shows Resume", async () => {
  const cancel = vi.fn(async () => ({
    models: [setupModel({ model: "small-q8_0", state: "install_failed", error: "cancelled" })],
    freeBytes: null,
  }));
  const setup = fakeSetup(
    [
      setupModel({
        model: "small-q8_0",
        state: "installing",
        progress: { done: 1, total: 2 },
      }),
    ],
    { cancel },
  );
  const api = { ...fakeApi(READY), setup };
  panel(READY, { api });
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => {});
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(screen.getByText("The download is paused. It continues where it stopped.")).toBeTruthy();
  const resume = screen.getByRole("button", { name: "Resume" });
  await act(async () => {
    fireEvent.click(resume);
  });
  expect(setup.install).toHaveBeenCalledWith("small-q8_0");
});

test("an install_failed row with another code shows the failed sentence and Try again", async () => {
  const setup = fakeSetup([
    setupModel({ model: "small-q8_0", state: "install_failed", error: "disk_full" }),
  ]);
  const api = { ...fakeApi(READY), setup };
  panel(READY, { api });
  expect(await screen.findByText("The download failed (disk_full).")).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  });
  expect(setup.install).toHaveBeenCalledWith("small-q8_0");
});

test("a row that turns installed calls onRefresh, and a non-small model also calls onChooseModel", async () => {
  vi.useFakeTimers();
  const onRefresh = vi.fn();
  const onChooseModel = vi.fn();
  const statusFn = vi
    .fn()
    .mockResolvedValueOnce({
      models: [
        setupModel({
          model: "large-v3-turbo-q8_0",
          state: "installing",
          progress: { done: 1, total: 2 },
        }),
      ],
      freeBytes: null,
    })
    .mockResolvedValue({
      models: [setupModel({ model: "large-v3-turbo-q8_0", state: "installed" })],
      freeBytes: null,
    });
  const api = { ...fakeApi(READY), setup: fakeSetup([], { status: statusFn }) };
  panel(READY, { api, onRefresh, onChooseModel });
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(onRefresh).toHaveBeenCalledTimes(1);
  expect(onChooseModel).toHaveBeenCalledWith("large-v3-turbo-q8_0");
});

test("an installed model can be repaired, which never changes the chosen model", async () => {
  vi.useFakeTimers();
  const onRefresh = vi.fn();
  const onChooseModel = vi.fn();
  const rows = (state: DictationSetupModel["state"]) => ({
    models: [setupModel({ model: "large-v3-turbo-q8_0", state })],
    freeBytes: null,
  });
  const setup = fakeSetup([], {
    status: vi.fn(async () => rows("installed")),
    install: vi.fn(async () => rows("installing")),
  });
  panel(READY, { api: { ...fakeApi(READY), setup }, onRefresh, onChooseModel });
  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Repair large-v3-turbo-q8_0" }));
  });
  expect(setup.install).toHaveBeenCalledWith("large-v3-turbo-q8_0");
  expect(screen.getByRole("progressbar")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(onRefresh).toHaveBeenCalledTimes(1);
  expect(onChooseModel).not.toHaveBeenCalled();
});

test("a repair that was running when Settings opened again changes no choice", async () => {
  vi.useFakeTimers();
  const onRefresh = vi.fn();
  const onChooseModel = vi.fn();
  const rows = (state: DictationSetupModel["state"]) => ({
    models: [setupModel({ model: "large-v3-turbo-q8_0", state })],
    freeBytes: null,
  });
  const setup = fakeSetup([], {
    status: vi
      .fn(async () => rows("installed"))
      .mockResolvedValueOnce(rows("installed"))
      .mockResolvedValueOnce(rows("installing")),
    install: vi.fn(async () => rows("installing")),
  });
  const props = { api: { ...fakeApi(READY), setup }, onRefresh, onChooseModel };
  panel(READY, props);
  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Repair large-v3-turbo-q8_0" }));
  });
  cleanup();
  panel(READY, props);
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(onRefresh).toHaveBeenCalledTimes(1);
  expect(onChooseModel).not.toHaveBeenCalled();
});

test("an install refused because another window's runs shows that one", async () => {
  const row = setupModel({ model: "small-q8_0", state: "not_installed" });
  const statusFn = vi
    .fn()
    .mockResolvedValueOnce({ models: [row], freeBytes: null })
    .mockResolvedValue({
      models: [{ ...row, state: "installing", progress: { done: 1_000_000, total: 265_000_000 } }],
      freeBytes: null,
    });
  const install = vi.fn(async () => {
    throw new DictationApiError("dictation_busy");
  });
  const setup = fakeSetup([], { status: statusFn, install });
  panel(READY, { api: { ...fakeApi(READY), setup } });
  const button = await screen.findByRole("button", { name: /Install dictation/ });
  await act(async () => {
    fireEvent.click(button);
  });
  expect(screen.getByText("Downloading… 1 of 265 MB")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an install refused for another reason keeps its error", async () => {
  const install = vi.fn(async () => {
    throw new DictationApiError("overloaded");
  });
  const setup = fakeSetup([setupModel({ model: "small-q8_0", state: "not_installed" })], {
    install,
  });
  panel(READY, { api: { ...fakeApi(READY), setup } });
  const button = await screen.findByRole("button", { name: /Install dictation/ });
  await act(async () => {
    fireEvent.click(button);
  });
  expect(screen.getByRole("alert").textContent).toContain("overloaded");
});

test("a card at rest finds an install made elsewhere", async () => {
  vi.useFakeTimers();
  const onRefresh = vi.fn();
  const rows = (state: DictationSetupModel["state"]) => ({
    models: [setupModel({ model: "small-q8_0", state })],
    freeBytes: null,
  });
  const statusFn = vi
    .fn()
    .mockResolvedValueOnce(rows("not_installed"))
    .mockResolvedValue(rows("installed"));
  const api = { ...fakeApi(READY), setup: fakeSetup([], { status: statusFn }) };
  panel(READY, { api, onRefresh });
  await act(async () => {});
  expect(screen.getByRole("button", { name: /Install dictation/ })).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(screen.queryByRole("button", { name: /Install dictation/ })).toBeNull();
  expect(onRefresh).toHaveBeenCalledTimes(1);
});

test("a small-q8_0 row that turns installed calls onRefresh only", async () => {
  vi.useFakeTimers();
  const onRefresh = vi.fn();
  const onChooseModel = vi.fn();
  const statusFn = vi
    .fn()
    .mockResolvedValueOnce({
      models: [
        setupModel({ model: "small-q8_0", state: "installing", progress: { done: 1, total: 2 } }),
      ],
      freeBytes: null,
    })
    .mockResolvedValue({
      models: [setupModel({ model: "small-q8_0", state: "installed" })],
      freeBytes: null,
    });
  const api = { ...fakeApi(READY), setup: fakeSetup([], { status: statusFn }) };
  panel(READY, { api, onRefresh, onChooseModel });
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(onRefresh).toHaveBeenCalledTimes(1);
  expect(onChooseModel).not.toHaveBeenCalled();
});

test("a fallback names its code and Try GPU again calls onRetryGpu", () => {
  const retry = vi.fn();
  panel(
    { ...READY, fallback: { backend: "cuda", code: "backend_missing", detail: null } },
    { retry },
  );
  expect(screen.getByText(/backend_missing/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try GPU again" }));
  expect(retry).toHaveBeenCalledTimes(1);
});

test("the CPU-model hint shows off the CPU when none is installed", () => {
  panel({ ...READY, cpu_model: null });
  expect(screen.getByText(/No small model is installed for the CPU\./)).toBeTruthy();
  expect(screen.queryByText(/below/)).toBeNull();
  cleanup();
  panel({ ...READY, backend: "cpu", cpu_model: null });
  expect(screen.queryByText(/No small model/)).toBeNull();
});

test("the slow-on-CPU line and the unavailable-language note", () => {
  panel({ ...READY, slow_on_cpu: true, language_unavailable: true, language: "auto" });
  expect(
    screen.getByText(/takes about 10 seconds on the CPU to turn a short sentence into text/),
  ).toBeTruthy();
  expect(screen.getByText(/shows no words until you stop speaking/)).toBeTruthy();
  expect(screen.getByText(/saved language is not available/)).toBeTruthy();
  expect(screen.queryByText(/Dictation language:/)).toBeNull();
});

test("auto language reads Auto, and an unread state shows the error line", () => {
  panel({ ...READY, language: "auto" });
  expect(screen.getByText("Dictation language: Auto")).toBeTruthy();
  cleanup();
  panel(null, { error: true });
  expect(screen.getByText(/could not be read/)).toBeTruthy();
});

test("the microphone select saves and removes the key", async () => {
  panel(READY);
  await screen.findByRole("option", { name: "Desk mic" });
  expect(screen.getByRole("option", { name: "Microphone 2" })).toBeTruthy();
  const select = screen.getByRole("combobox") as HTMLSelectElement;
  fireEvent.change(select, { target: { value: "a" } });
  expect(localStorage.getItem(MICROPHONE_KEY)).toBe("a");
  fireEvent.change(select, { target: { value: "" } });
  expect(localStorage.getItem(MICROPHONE_KEY)).toBeNull();
});

test("the select starts on the saved microphone", async () => {
  localStorage.setItem(MICROPHONE_KEY, "a");
  panel(READY);
  await screen.findByRole("option", { name: "Desk mic" });
  expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("a");
});

test("useDictationStatus reads, refreshes and replaces the status on retryGpu", async () => {
  const api = fakeApi();
  const { result } = renderHook(() => useDictationStatus(api, true));
  await waitFor(() => expect(result.current.status).toEqual(READY));
  expect(api.status).toHaveBeenCalledTimes(1);
  act(() => result.current.refresh());
  await waitFor(() => expect(api.status).toHaveBeenCalledTimes(2));
  await act(async () => result.current.retryGpu());
  expect(api.clearFallback).toHaveBeenCalledTimes(1);
});

test("useDictationStatus reads nothing when disabled or without an api, and flags a failure", async () => {
  const api = fakeApi();
  renderHook(() => useDictationStatus(api, false));
  renderHook(() => useDictationStatus(null, true));
  expect(api.status).not.toHaveBeenCalled();
  const failing = fakeApi();
  failing.status = vi.fn(async () => {
    throw new Error("down");
  });
  const { result } = renderHook(() => useDictationStatus(failing, true));
  await waitFor(() => expect(result.current.error).toBe(true));
  expect(result.current.status).toBeNull();
});
