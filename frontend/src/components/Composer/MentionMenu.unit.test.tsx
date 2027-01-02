import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type ComponentProps, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { ProviderReadiness } from "../../clients/app/shellApi";
import { Composer, type ComposerProps } from "./Composer";
import {
  accountBlockedReason,
  claudeBlockedReason,
  handOverAgents,
  offersHandOver,
} from "./mention";

afterEach(cleanup);

const agents = handOverAgents("claude", { claude: undefined, codex: undefined });

function show(props: Partial<ComposerProps> = {}) {
  const onSend = vi.fn<ComposerProps["onSend"]>(async () => true);
  const onStop = vi.fn();
  const all: ComponentProps<typeof Composer> = {
    running: false,
    onSend,
    onStop,
    handOver: { own: "claude", agents },
    ...props,
  };
  const view = render(<Composer {...all} />);
  return {
    ...view,
    onSend,
    onStop,
    box: screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }),
    rerender: (next: Partial<ComposerProps>) => view.rerender(<Composer {...all} {...next} />),
  };
}

/** Types `value` with the caret at `caret`; `inputType` says how the text came. */
function type(box: HTMLTextAreaElement, value: string, caret = value.length, inputType?: string) {
  fireEvent.input(box, {
    target: { value, selectionStart: caret, selectionEnd: caret },
    ...(inputType ? { inputType } : {}),
  });
}

const rows = () => screen.queryAllByRole("option").map((row) => row.textContent);
const key = (box: HTMLElement, init: KeyboardEventInit) => fireEvent.keyDown(box, init);

test("@ lists the other agent, then another of the chat's own, and filters as typed", () => {
  const { box } = show();
  type(box, "Please @");
  expect(rows()).toEqual([
    "CodexHand a part to Codex",
    "Claude CodeHand a part to another Claude Code",
  ]);
  type(box, "Please @cod");
  expect(rows()).toHaveLength(2);
  type(box, "Please @code");
  expect(rows()).toHaveLength(2);
  type(box, "Please @codex");
  expect(rows()).toEqual(["CodexHand a part to Codex"]);
  type(box, "Please @claudec");
  expect(rows()).toEqual(["Claude CodeHand a part to another Claude Code"]);
});

test.each(["Enter", "Tab"])("%s writes the name at the caret and keeps the rest", (name) => {
  const { box, onSend } = show();
  type(box, "Ask @co to test", 7);
  key(box, { key: name });
  expect(box.value).toBe("Ask @Codex to test");
  expect(box.selectionStart).toBe("Ask @Codex ".length);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(onSend).not.toHaveBeenCalled();
});

test("arrows move the highlight the message box announces, and a click picks", () => {
  const { box } = show();
  type(box, "@");
  const active = () => document.getElementById(box.getAttribute("aria-activedescendant") ?? "");
  expect(box.getAttribute("aria-controls")).toBe(screen.getByRole("listbox").id);
  expect(active()?.textContent).toContain("Hand a part to Codex");
  key(box, { key: "ArrowDown" });
  expect(active()?.textContent).toContain("another Claude Code");
  expect(active()?.getAttribute("aria-selected")).toBe("true");
  key(box, { key: "ArrowUp" });
  key(box, { key: "ArrowUp" });
  key(box, { key: "Enter" });
  expect(box.value).toBe("@Claude Code ");
  expect(box.getAttribute("aria-activedescendant")).toBeNull();
  type(box, "@");
  fireEvent.click(screen.getByRole("option", { name: /^Codex/ }));
  expect(box.value).toBe("@Codex ");
});

test("a Japanese keyboard: ＠ opens the menu, an open IME keeps its Enter, the pick writes @", () => {
  const { box, onSend } = show();
  type(box, "これを ＠");
  expect(rows()).toHaveLength(2);
  key(box, { key: "Enter", isComposing: true });
  key(box, { key: "Enter", keyCode: 229 });
  expect(box.value).toBe("これを ＠");
  expect(onSend).not.toHaveBeenCalled();
  type(box, "これを ＠Ｃｏｄｅｘ");
  key(box, { key: "Enter" });
  expect(box.value).toBe("これを @Codex ");
  // Japanese puts no space before a name.
  type(box, "テストは@coに", 7);
  key(box, { key: "Enter" });
  expect(box.value).toBe("テストは@Codex に");
});

test.each([
  "user@host",
  "mail me at someone@example.com",
  "src/pkg@1.2",
  "https://example.com/@codex",
  "first.last+tag.@codex",
  "node_modules/@types",
  "install @types/node",
])("%s leaves no menu up, and Enter sends it", (text) => {
  const { box, onSend } = show();
  type(box, text);
  expect(screen.queryByRole("listbox")).toBeNull();
  key(box, { key: "Enter" });
  expect(onSend).toHaveBeenCalledExactlyOnceWith(text);
});

test.each(["insertFromPaste", "insertFromDrop", "historyUndo", "historyRedo"])(
  "text that came by %s opens nothing",
  (inputType) => {
    const { box } = show();
    type(box, "see @", 5, inputType);
    expect(screen.queryByRole("listbox")).toBeNull();
  },
);

test("a restored or edited draft with a name opens nothing and is sent as written", () => {
  const { box, onSend, rerender } = show({ value: "@Codex write tests" });
  expect(screen.queryByRole("listbox")).toBeNull();
  rerender({ value: "@Codex write more tests" });
  expect(screen.queryByRole("listbox")).toBeNull();
  key(box, { key: "Enter" });
  expect(onSend).toHaveBeenCalledExactlyOnceWith("@Codex write more tests");
});

test("a caret moved away closes the menu, and one moved into an old @word opens nothing", () => {
  const { box } = show();
  type(box, "Ask @co");
  box.setSelectionRange(1, 1);
  fireEvent.keyUp(box, { key: "ArrowLeft" });
  fireEvent.select(box);
  expect(screen.queryByRole("listbox")).toBeNull();
  box.setSelectionRange(7, 7);
  fireEvent.select(box);
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("Escape closes the menu and nothing else; the next letter opens it again", () => {
  const { box, onStop } = show({ running: true });
  const outside = vi.fn();
  window.addEventListener("keydown", outside);
  type(box, "@c");
  key(box, { key: "Escape" });
  window.removeEventListener("keydown", outside);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(onStop).not.toHaveBeenCalled();
  expect(outside).not.toHaveBeenCalled();
  expect(box.value).toBe("@c");
  type(box, "@co");
  expect(screen.getByRole("listbox")).toBeTruthy();
});

test("an agent that cannot take work stands greyed with the reason and is not picked", () => {
  const onMenu = vi.fn();
  const blocked = handOverAgents("claude", { claude: undefined, codex: "Not signed in" });
  const { box, onSend } = show({ handOver: { own: "claude", agents: blocked, onMenu } });
  type(box, "@");
  expect(onMenu).toHaveBeenLastCalledWith(true);
  const codex = screen.getByRole("option", { name: /^Codex/ });
  expect(codex.textContent).toBe("CodexNot signed in");
  expect(codex.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(codex);
  expect(box.value).toBe("@");
  type(box, "@codex");
  key(box, { key: "Enter" });
  expect(onSend).toHaveBeenCalledExactlyOnceWith("@codex");
  type(box, "done");
  expect(onMenu).toHaveBeenLastCalledWith(false);
});

test("a chat that cannot hand work over offers nothing", () => {
  const { box } = show({ handOver: undefined });
  type(box, "@");
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("who is offered: by the setting, the kind of chat and what each agent can do", () => {
  const chat = {
    settings: { effective: { "chat.worker_mode": "ask" } },
    fork: false,
    switching: false,
    ordinary: true,
    taken: false,
  };
  expect(offersHandOver(chat)).toBe(true);
  expect(offersHandOver({ ...chat, settings: { effective: { "chat.worker_mode": "off" } } })).toBe(
    false,
  );
  expect(offersHandOver({ ...chat, settings: { ...chat.settings, read_only: true } })).toBe(false);
  expect(offersHandOver({ ...chat, settings: null })).toBe(false);
  expect(offersHandOver({ ...chat, fork: true })).toBe(false);
  expect(offersHandOver({ ...chat, ordinary: false })).toBe(false);
  expect(offersHandOver({ ...chat, taken: true })).toBe(false);
  expect(offersHandOver({ ...chat, ordinary: false, switching: true })).toBe(true);

  expect(handOverAgents("codex", { claude: undefined, codex: undefined })).toEqual([
    { agent: "claude" },
    { agent: "codex" },
  ]);
  expect(handOverAgents("claude", { claude: undefined })).toEqual([{ agent: "claude" }]);
  expect(handOverAgents("claude", { claude: undefined, copilot: undefined })).toEqual([
    { agent: "claude" },
  ]);

  const claude: ProviderReadiness = {
    cli: "ready",
    version: "1",
    login: "signed_in",
    billing: "clear",
    last_checked_at: null,
    can_start: true,
    problems: [],
    source: "installed",
    version_status: "tested",
    tested: ["1", "1"],
  };
  expect(claudeBlockedReason(claude)).toBeUndefined();
  expect(claudeBlockedReason({ ...claude, cli: "missing" })).toBe("Not installed");
  expect(claudeBlockedReason({ ...claude, login: "signed_out" })).toBe("Not signed in");
  expect(claudeBlockedReason({ ...claude, billing: "blocked" })).toContain("Not ready");
  expect(accountBlockedReason("ready")).toBeUndefined();
  expect(accountBlockedReason(undefined)).toBeUndefined();
  expect(accountBlockedReason("outdated")).toBe("Not ready. Check Providers in Settings.");
  expect(accountBlockedReason("missing")).toBe("Not installed");
  expect(accountBlockedReason("signed_out")).toBe("Not signed in");
});

test("a row that turns grey hands the highlight to the next one", () => {
  function Changing() {
    const [codex, setCodex] = useState<string>();
    return (
      <>
        <button type="button" onClick={() => setCodex("Not installed")}>
          answer
        </button>
        <Composer
          running={false}
          onSend={async () => true}
          onStop={() => {}}
          handOver={{
            own: "claude",
            agents: handOverAgents("claude", { claude: undefined, codex }),
          }}
        />
      </>
    );
  }
  render(<Changing />);
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  type(box, "@");
  fireEvent.click(screen.getByRole("button", { name: "answer" }));
  key(box, { key: "Enter" });
  expect(box.value).toBe("@Claude Code ");
});
