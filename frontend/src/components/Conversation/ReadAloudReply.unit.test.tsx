import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { t } from "../../i18n/t";
import { emptyView, type Turn } from "../../state/view";
import { createReadAloud } from "../../voice/readAloud";
import { Conversation, Reply } from "./Conversation";
import { ReadAloudContext, type ReadAloudSettings } from "./ReadAloud";

afterEach(cleanup);

const turn: Turn = {
  id: "t1",
  user: null,
  blocks: [{ kind: "text", id: "b1", text: "Hello there.", done: true }],
  status: "success",
  usage: null,
  durationMs: 0,
  history: false,
};

/** A controller that is supported and has no voices: enough to show the controls. */
function provider(over: Partial<ReadAloudSettings> = {}): ReadAloudSettings {
  const synth = {
    getVoices: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as SpeechSynthesis;
  const controller = createReadAloud({
    synth,
    makeUtterance: () => ({}) as never,
    target: new EventTarget(),
    devices: null,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  return { controller, rate: 1, voices: {}, noticeSeen: true, acknowledge: () => {}, ...over };
}

const readName = () => t("readaloud.read.label" as never);

describe("Reply read aloud", () => {
  it.each([true, false])(
    "keeps reply actions out of the name row with speech enabled (notice seen %s)",
    (noticeSeen) => {
      render(
        <ReadAloudContext.Provider value={provider({ noticeSeen })}>
          <Reply turn={turn} onOpenUrl={() => {}} />
        </ReadAloudContext.Provider>,
      );
      expect(document.querySelector(".reply-name-row")).toBeTruthy();
      expect(document.querySelector(".reply-name-row .copy-btn")).toBeNull();
      expect(screen.queryByRole("button", { name: readName() })).toBeNull();
      expect(document.querySelector(".read-aloud-note")).toBeNull();
    },
  );

  it("offers copy on fenced code while keeping the full reply free of copy and speech actions", () => {
    const withCode: Turn = {
      ...turn,
      blocks: [{ kind: "text", id: "b1", text: "Example:\n\n```js\nlet n = 1;\n```", done: true }],
    };
    render(
      <ReadAloudContext.Provider value={provider()}>
        <Conversation
          view={{ ...emptyView("s1"), turns: [withCode] }}
          nowMs={0}
          onOpenUrl={() => {}}
        />
      </ReadAloudContext.Provider>,
    );
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: readName() })).toBeNull();
  });

  it("shows no read-aloud control without a provider (no speech synthesis here)", () => {
    render(<Reply turn={turn} onOpenUrl={() => {}} />);
    expect(screen.queryByRole("button", { name: readName() })).toBeNull();
  });
});
