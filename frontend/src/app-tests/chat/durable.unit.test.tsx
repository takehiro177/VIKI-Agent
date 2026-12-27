import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import { DurableApiError } from "../../clients/conversations/durableApi";
import { fakeDurable } from "../../testDurable";
import { FAKE_WORKSPACE_ID, fakeShellApi, settingsFixture } from "../../testShell";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  sessionStorage.clear();
});

const SOURCE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SAVED_AT = "2026-08-18T09:00:00.000Z";
async function forkEditor() {
  const api = fakeDurable();
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: [sessionRow({ session_id: SOURCE, title: "Source" })] })}
      durable={api}
    />,
  );
  await act(async () => {
    socket.open();
  });
  await act(async () => {
    fireEvent.click(screen.getByText("Source"));
  });
  act(() =>
    socket.receive({
      v: 2,
      type: "session.blocked",
      session_id: SOURCE,
      generation: GENERATION,
      request_id: "",
      seq: 2,
      data: {
        reason: "live_elsewhere",
        holder: { session_id: SOURCE, entrypoint: "cli", pid: 123, title: "Source" },
      },
    }),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Continue in a fork" }));
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "fork draft" },
  });
  return { api, viki, socket };
}

test("source closure leaves the independent fork draft visible", async () => {
  const { viki } = await forkEditor();
  act(() => viki.store.remove(SOURCE));
  expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
    "fork draft",
  );
  viki.client.close();
});

test("a lost fork receipt can adopt the already-created target on the next explicit send", async () => {
  const { api, viki } = await forkEditor();
  const create = viki.actions.createFork;
  const spy = vi.spyOn(viki.actions, "createFork").mockImplementationOnce(async (source, key) => {
    await create(source, key);
    return null;
  });
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
  });
  expect(api.submissions).toHaveLength(0);
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
  });
  expect(api.submissions).toHaveLength(1);
  expect(spy).toHaveBeenCalledTimes(1);
  viki.client.close();
});

test.each([
  ["its answer", 1],
  ["a second Reset, after a lost answer,", 0],
] as const)("%s empties the message box of the draft Reset removed", async (_name, count) => {
  const durable = fakeDurable();
  durable.drafts.set(SOURCE, { key: SOURCE, revision: 3, text: "old words", saved_at: SAVED_AT });
  const shell = fakeShellApi({ settings: settingsFixture({ "onboarding.completed": true }) });
  shell.reset = async () => {
    durable.drafts.clear();
    return { scope_of: FAKE_WORKSPACE_ID, results: { drafts: { status: "done", count } } };
  };
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: [sessionRow({ session_id: SOURCE, title: "Source" })] })}
      durable={durable}
      shell={shell}
    />,
  );
  await act(async () => socket.open());
  await act(async () => fireEvent.click(screen.getByText("Source")));
  const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await waitFor(() => expect(box().value).toBe("old words"));

  await act(async () => fireEvent.click(screen.getByRole("button", { name: "App menu" })));
  await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Data locations" })));
  fireEvent.click(screen.getByLabelText("Drafts"));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Reset" })));
  fireEvent.change(screen.getByLabelText("Type RESET to confirm."), { target: { value: "RESET" } });
  const dialog = within(screen.getByRole("alertdialog"));
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Reset" })));
  await act(async () => fireEvent.click(screen.getByText("Source")));
  await waitFor(() => expect(box().value).toBe(""));

  fireEvent.change(box(), { target: { value: "new words" } });
  await waitFor(() => expect(durable.drafts.get(SOURCE)?.text).toBe("new words"));
  expect(screen.queryByText(/changed in another window/)).toBeNull();
  viki.client.close();
});

test("an unsaved deletion still guards closing the window", async () => {
  vi.useFakeTimers();
  const api = fakeDurable();
  const { viki, socket } = fakeViki();
  render(<App viki={viki} rest={fakeRest()} durable={api} />);
  await act(async () => {
    socket.open();
  });
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: "saved draft" } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(401);
  });
  expect([...api.drafts.values()][0]?.text).toBe("saved draft");
  fireEvent.change(box, { target: { value: "" } });
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  viki.client.close();
});

test.each([
  [
    "unsupported_attachment",
    "Can't send because the attached image doesn't meet the size or format requirements. Remove the attachment, or replace it with an image that meets them.",
  ],
  [
    "attachment_unavailable",
    "Can't send because the attached image is no longer on this PC. Remove the attachment, or replace the image.",
  ],
] as const)(
  "a %s dispatch refusal keeps the draft and shows its own removal/replacement copy",
  async (code, sentence) => {
    // unsupported_attachment/attachment_unavailable are dispatch refusals like turn_running
    // -- the draft PUT already committed, so the status region must say why the send did not
    // happen, with the sentence specific to the refusal code.
    const rest = fakeRest({ sessions: [sessionRow({ session_id: "s1", title: "vault" })] });
    const { viki, socket } = fakeViki();
    const durable = fakeDurable();
    durable.submitCommand = async (input) => {
      durable.submissions.push(input);
      throw new DurableApiError(400, code);
    };
    render(<App durable={durable} viki={viki} rest={rest} />);
    await act(async () => {
      socket.open();
    });
    await act(async () => {
      fireEvent.click(screen.getByText("vault"));
    });
    const box = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "Send with an attachment" } });
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    expect(document.querySelector(".draft-status")?.textContent).toContain(sentence);
    expect((box as HTMLTextAreaElement).value).toBe("Send with an attachment");
    viki.client.close();
  },
);

test("a draft save refused as attachment_unavailable shows removal/replacement copy, not the generic one", async () => {
  // The draft PUT can answer 409 attachment_unavailable for a save whose image
  // expired. The editor keeps its buffer; only the copy is specific.
  vi.useFakeTimers();
  const durable = fakeDurable();
  durable.saveDraft = async () => {
    throw new DurableApiError(409, "attachment_unavailable");
  };
  const { viki, socket } = fakeViki();
  render(<App viki={viki} rest={fakeRest()} durable={durable} />);
  await act(async () => {
    socket.open();
  });
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: "saved draft" } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(401);
  });
  expect(document.querySelector(".draft-status")?.textContent).toContain(
    "Attachment unavailable. Remove or replace it.",
  );
  expect(document.querySelector(".draft-status")?.textContent).not.toContain(
    "Could not save this message. Your text is still here.",
  );
  viki.client.close();
});

test("the header never offers a command that replaces an unsent message", async () => {
  const api = fakeDurable();
  const { viki, socket } = fakeViki();
  render(<App viki={viki} rest={fakeRest()} durable={api} />);
  await act(async () => {
    socket.open();
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "my unsent work" },
  });
  expect(screen.queryByLabelText("Session actions")).toBeNull();
  expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
    "my unsent work",
  );
  expect(api.submissions).toHaveLength(0);
  viki.client.close();
});

test("Continue in a fork is off while the fork it armed waits for its message", async () => {
  const { viki } = await forkEditor();
  const button = screen.getByRole("button", { name: "Continue in a fork" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  viki.client.close();
});

test("an upload stopped by a chat switch is named in that chat's own box", async () => {
  const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const { viki, socket } = fakeViki();
  const assets = { upload: vi.fn(() => new Promise<never>(() => {})), read: vi.fn() };
  const { container } = render(
    <App
      viki={viki}
      rest={fakeRest({
        sessions: [
          sessionRow({ session_id: SOURCE, title: "Source" }),
          sessionRow({ session_id: OTHER, title: "Other" }),
        ],
      })}
      durable={fakeDurable()}
      assets={assets}
    />,
  );
  await act(async () => {
    socket.open();
  });
  const open = (id: string) =>
    act(async () => {
      fireEvent.click(container.querySelector(`[data-session-id="${id}"]`) as HTMLElement);
    });
  await open(SOURCE);
  await act(async () => {
    fireEvent.change(container.querySelector(".attachment-picker-input") as HTMLInputElement, {
      target: { files: [new File([new Uint8Array([1])], "shot.png", { type: "image/png" })] },
    });
  });
  await open(OTHER);
  expect(container.querySelector(".composer-refusal")).toBeNull();
  await open(SOURCE);
  expect(container.querySelector(".composer-refusal")?.textContent).toBe(
    "“shot.png” was not attached: the message box closed before it was ready. Add it again.",
  );
  viki.client.close();
});
