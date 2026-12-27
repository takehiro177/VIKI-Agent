/**
 * HandsFreeControls: the toggle, its first-use notice and the strip, which also
 * shows the one-line notice the loop leaves behind when Enter is refused or the mode exits
 * mid-loop (without it the toggle looked dead with nothing on screen explaining why).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as platformModule from "../platform";
import { HandsFreeNotice, HandsFreeStrip, HandsFreeToggle } from "./HandsFreeControls";
import type {
  HandsFreeComposerEvent,
  HandsFreeState,
  HandsFreeNotice as NoticeReason,
} from "./handsFree";
import type { UseHandsFree } from "./useHandsFree";
import type { VoicePackApi, VoicePackServices } from "./voicePackApi";
import { VoicePackContext } from "./voicePackApi";

vi.mock("../platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../platform")>();
  return { ...actual, platformKind: vi.fn(actual.platformKind) };
});

afterEach(() => {
  cleanup();
});
beforeEach(() => {
  vi.mocked(platformModule.platformKind).mockReturnValue("windows");
});

const OFF: HandsFreeState = { phase: "off", noticeOpen: false, notice: null, turnId: null };

function pack(overrides: Partial<VoicePackApi> = {}): VoicePackServices {
  const api: VoicePackApi = {
    status: vi.fn(),
    act: vi.fn(),
    openSpeechSettings: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return { api, openUrl: vi.fn() };
}

function hf(
  state: HandsFreeState,
  handlers: Partial<
    Pick<
      UseHandsFree,
      | "toggle"
      | "confirmNotice"
      | "cancelNotice"
      | "dismissNotice"
      | "interrupt"
      | "note"
      | "preparing"
      | "sounding"
      | "transcribing"
      | "openSettings"
    >
  > = {},
): UseHandsFree {
  return {
    state,
    bridge: {
      active: state.phase !== "off",
      listening: state.phase === "listening",
      dispatch: vi.fn((_event: HandsFreeComposerEvent) => undefined),
    },
    toggle: vi.fn(),
    confirmNotice: vi.fn(),
    cancelNotice: vi.fn(),
    dismissNotice: vi.fn(),
    interrupt: vi.fn(),
    ...handlers,
  };
}

test("the toggle names itself and tracks the phase with aria-pressed", () => {
  const toggle = vi.fn();
  const { rerender } = render(<HandsFreeToggle handsFree={hf(OFF, { toggle })} />);
  const button = () => screen.getByRole("button", { name: "Hands-free" });
  expect(button().getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(button());
  expect(toggle).toHaveBeenCalledTimes(1);
  rerender(<HandsFreeToggle handsFree={hf({ ...OFF, phase: "listening" }, { toggle })} />);
  expect(button().getAttribute("aria-pressed")).toBe("true");
});

const SHORTCUT = { aria: "Alt+T", label: "Alt+T" };

const TIP_CASES: ReadonlyArray<{
  name: string;
  phase: HandsFreeState["phase"];
  shortcut?: { aria: string; label: string };
  tip: string;
  ariaKeyshortcuts: string | null;
}> = [
  {
    name: "off, no shortcut",
    phase: "off",
    tip: "Start voice conversation",
    ariaKeyshortcuts: null,
  },
  {
    name: "listening, no shortcut",
    phase: "listening",
    tip: "End voice conversation (Esc)",
    ariaKeyshortcuts: null,
  },
  {
    name: "off, with shortcut",
    phase: "off",
    shortcut: SHORTCUT,
    tip: "Start voice conversation (Alt+T)",
    ariaKeyshortcuts: "Alt+T",
  },
  {
    name: "listening, with shortcut",
    phase: "listening",
    shortcut: SHORTCUT,
    tip: "End voice conversation (Esc or Alt+T)",
    ariaKeyshortcuts: "Alt+T",
  },
];

test.each(TIP_CASES)(
  "the toggle's tip and aria-keyshortcuts, $name",
  ({ phase, shortcut, tip, ariaKeyshortcuts }) => {
    const { container } = render(
      <HandsFreeToggle handsFree={hf({ ...OFF, phase })} {...(shortcut ? { shortcut } : {})} />,
    );
    expect(
      screen.getByRole("button", { name: "Hands-free" }).getAttribute("aria-keyshortcuts"),
    ).toBe(ariaKeyshortcuts);
    expect(container.querySelector(".hands-free-tip")?.textContent).toBe(tip);
  },
);

test("the tip puts the shortcut ahead of the engine suffix", () => {
  render(
    <HandsFreeToggle
      handsFree={hf({ ...OFF, phase: "listening" })}
      shortcut={SHORTCUT}
      engine="natural voice"
    />,
  );
  expect(screen.getByRole("tooltip").textContent).toBe(
    "End voice conversation (Esc or Alt+T) — natural voice",
  );
});

test("the first-use notice renders nothing when it is not open", () => {
  render(<HandsFreeNotice handsFree={hf(OFF)} />);
  expect(screen.queryByRole("group")).toBeNull();
});

test("the first-use notice focuses its confirm on open, and Confirm/Cancel call back", () => {
  const confirmNotice = vi.fn();
  const cancelNotice = vi.fn();
  render(
    <HandsFreeNotice
      handsFree={hf({ ...OFF, noticeOpen: true }, { confirmNotice, cancelNotice })}
    />,
  );
  const confirm = screen.getByRole("button", { name: "Start hands-free" });
  expect(document.activeElement).toBe(confirm);
  fireEvent.click(confirm);
  expect(confirmNotice).toHaveBeenCalledTimes(1);
  const cancel = screen.getByRole("button", { name: "Cancel" });
  // Not a bare browser button: a styled class.
  expect(cancel.className).toContain("hands-free-notice-cancel");
  fireEvent.click(cancel);
  expect(cancelNotice).toHaveBeenCalledTimes(1);
});

test("the strip names each phase, and only Speaking offers the interrupt", () => {
  const interrupt = vi.fn();
  const toggle = vi.fn();
  const { container, rerender } = render(
    <HandsFreeStrip handsFree={hf({ ...OFF, phase: "listening" }, { interrupt, toggle })} />,
  );
  expect(screen.getByRole("status").textContent).toContain("Listening");
  expect(container.querySelector(".hands-free-interrupt")).toBeNull();
  rerender(<HandsFreeStrip handsFree={hf({ ...OFF, phase: "speaking" }, { interrupt, toggle })} />);
  expect(screen.getByRole("status").textContent).toContain("Speaking");
  fireEvent.click(container.querySelector(".hands-free-interrupt") as HTMLButtonElement);
  expect(interrupt).toHaveBeenCalledTimes(1);
  fireEvent.click(container.querySelector(".hands-free-end") as HTMLButtonElement);
  expect(toggle).toHaveBeenCalledTimes(1);
});

test("the strip says Getting the voice ready and offers the interrupt", () => {
  const interrupt = vi.fn();
  const { container } = render(
    <HandsFreeStrip
      handsFree={hf({ ...OFF, phase: "thinking" }, { interrupt, preparing: true })}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("Getting the voice ready");
  fireEvent.click(container.querySelector(".hands-free-interrupt") as HTMLButtonElement);
  expect(interrupt).toHaveBeenCalledTimes(1);
});

test("listening after the speech ended says Transcribing, and only while listening", () => {
  const { rerender } = render(
    <HandsFreeStrip handsFree={hf({ ...OFF, phase: "listening" }, { transcribing: true })} />,
  );
  const label = () => screen.getByRole("status").firstElementChild?.textContent;
  expect(label()).toBe("Transcribing");
  rerender(<HandsFreeStrip handsFree={hf({ ...OFF, phase: "listening" })} />);
  expect(label()).toBe("Listening");
  rerender(<HandsFreeStrip handsFree={hf({ ...OFF, phase: "sending" }, { transcribing: true })} />);
  expect(label()).toBe("Sending");
});

test("thinking without a voice being prepared keeps Thinking and no interrupt", () => {
  const { container } = render(<HandsFreeStrip handsFree={hf({ ...OFF, phase: "thinking" })} />);
  expect(screen.getByRole("status").textContent).toContain("Thinking");
  expect(container.querySelector(".hands-free-interrupt")).toBeNull();
});

test("the strip shows the note while on", () => {
  const { container } = render(
    <HandsFreeStrip handsFree={hf({ ...OFF, phase: "listening" }, { note: "voice_fallback" })} />,
  );
  expect(container.querySelector(".hands-free-note")?.textContent).toBe(
    "The chosen voice did not answer, so the system voice read this reply.",
  );
});

test("a no_voice_for note while on shows the OS steps too, but no other note skips them", () => {
  const { rerender } = render(
    <HandsFreeStrip handsFree={hf({ ...OFF, phase: "listening" }, { note: "no_voice_for" })} />,
  );
  expect(screen.getByRole("status").textContent).toContain("To add one, open Windows Settings");
  rerender(
    <HandsFreeStrip handsFree={hf({ ...OFF, phase: "listening" }, { note: "voice_fallback" })} />,
  );
  expect(screen.getByRole("status").textContent).not.toContain("To add one, open Windows Settings");
});

test("a no_voice_for note on Windows with a pack context also offers Windows voice settings", () => {
  const services = pack();
  render(
    <VoicePackContext.Provider value={services}>
      <HandsFreeStrip handsFree={hf({ ...OFF, phase: "listening" }, { note: "no_voice_for" })} />
    </VoicePackContext.Provider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open Windows voice settings" }));
  expect(services.api.openSpeechSettings).toHaveBeenCalledTimes(1);
});

test('the strip shows "AI voice" in listening and speaking, but not off with a notice', () => {
  const { container, rerender } = render(
    <HandsFreeStrip handsFree={hf({ ...OFF, phase: "listening" })} />,
  );
  const chip = container.querySelector(".chip.dim");
  expect(chip?.tagName).toBe("SPAN");
  expect(chip?.textContent).toBe("AI voice");
  rerender(<HandsFreeStrip handsFree={hf({ ...OFF, phase: "speaking" })} />);
  expect(container.querySelector(".chip.dim")?.textContent).toBe("AI voice");
  rerender(<HandsFreeStrip handsFree={hf({ ...OFF, notice: "nothing_heard" })} />);
  expect(container.querySelector(".chip.dim")).toBeNull();
});

test("off with no notice renders nothing", () => {
  render(<HandsFreeStrip handsFree={hf(OFF)} />);
  expect(screen.queryByRole("status")).toBeNull();
});

const NOTICE_TEXT: Record<NoticeReason, string> = {
  dictation_unavailable: "Dictation is not ready, so hands-free did not start.",
  no_voice:
    "No system voice for your dictation language is installed, so hands-free did not start.",
  busy: "A reply is still running or a card is waiting, so hands-free did not start.",
  other_window: "Another window is in a voice conversation, so hands-free did not start.",
  nothing_heard: "Hands-free heard nothing, so it stopped.",
  capture_failed: "Dictation could not listen, so hands-free stopped.",
  send_blocked: "The message could not be sent, so hands-free stopped.",
  draft_kept: "The message box already had text, so nothing was sent and hands-free stopped.",
  turn_failed: "The reply failed, so hands-free stopped.",
  turn_stopped: "The reply was stopped, so hands-free stopped.",
  speech_failed: "Reading the reply aloud failed, so hands-free stopped.",
  window_hidden: "Hands-free stopped because this window was covered.",
  session_switched: "Hands-free stopped because you switched chats.",
};

test.each(Object.entries(NOTICE_TEXT) as [NoticeReason, string][])(
  "a %s notice shows its text, and Dismiss calls dismissNotice",
  (reason, text) => {
    const dismissNotice = vi.fn();
    render(<HandsFreeStrip handsFree={hf({ ...OFF, notice: reason }, { dismissNotice })} />);
    expect(screen.getByRole("status").textContent).toContain(text);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(dismissNotice).toHaveBeenCalledTimes(1);
  },
);

test("a no_voice notice shows the OS steps, with no Windows button without a pack context", () => {
  render(<HandsFreeStrip handsFree={hf({ ...OFF, notice: "no_voice" })} />);
  expect(screen.getByRole("status").textContent).toContain("To add one, open Windows Settings");
  expect(screen.queryByRole("button", { name: "Open Windows voice settings" })).toBeNull();
});

test("a no_voice notice on Windows with a pack context offers Windows voice settings", () => {
  const services = pack();
  render(
    <VoicePackContext.Provider value={services}>
      <HandsFreeStrip handsFree={hf({ ...OFF, notice: "no_voice" })} />
    </VoicePackContext.Provider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open Windows voice settings" }));
  expect(services.api.openSpeechSettings).toHaveBeenCalledTimes(1);
});

test("a no_voice notice on mac shows its own OS steps and offers no Windows button, pack context or not", () => {
  vi.mocked(platformModule.platformKind).mockReturnValue("mac");
  render(
    <VoicePackContext.Provider value={pack()}>
      <HandsFreeStrip handsFree={hf({ ...OFF, notice: "no_voice" })} />
    </VoicePackContext.Provider>,
  );
  expect(screen.getByRole("status").textContent).toContain("System Settings");
  expect(screen.queryByRole("button", { name: "Open Windows voice settings" })).toBeNull();
});

test("a dictation_unavailable notice offers Set up dictation…, calling openSettings", () => {
  const openSettings = vi.fn();
  render(
    <HandsFreeStrip
      handsFree={hf({ ...OFF, notice: "dictation_unavailable" }, { openSettings })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Set up dictation…" }));
  expect(openSettings).toHaveBeenCalledTimes(1);
});

test("a dictation_unavailable notice's Set up dictation… is safe with no openSettings handler", () => {
  render(<HandsFreeStrip handsFree={hf({ ...OFF, notice: "dictation_unavailable" })} />);
  expect(() =>
    fireEvent.click(screen.getByRole("button", { name: "Set up dictation…" })),
  ).not.toThrow();
});

test("no other off notice offers Set up dictation… or the OS steps", () => {
  render(<HandsFreeStrip handsFree={hf({ ...OFF, notice: "nothing_heard" })} />);
  expect(screen.queryByRole("button", { name: "Set up dictation…" })).toBeNull();
  expect(screen.getByRole("status").textContent).not.toContain("To add one, open Windows Settings");
});

test("speech that sounds while the turn runs reads Speaking and offers the interrupt", () => {
  const interrupt = vi.fn();
  render(
    <HandsFreeStrip handsFree={hf({ ...OFF, phase: "thinking" }, { sounding: true, interrupt })} />,
  );
  expect(screen.getByRole("status").textContent).toContain("Speaking");
  expect(screen.queryByText("Thinking")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Press the mic to interrupt" }));
  expect(interrupt).toHaveBeenCalledTimes(1);
});
