import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { type ReactElement, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { type AssetsApi, AssetsApiError } from "../../clients/media/assetsApi";
import { CHAT_AGENTS, CHAT_CAPABILITIES, type ChatAgent } from "../../state/chatAgents";
import type { Attachment, UploadedAttachment } from "../../turnInput";
import type { KeepInVaultContext } from "../Attachments/KeepInVault";
import { MediaComposer } from "./MediaComposer";

/** Drains the sequential upload-then-patch microtask chain `useAttachmentPicker.addFiles` runs
 * per queued file; a plain `await Promise.resolve()` only advances one hop of it. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const uploaded = (n: number): UploadedAttachment => ({
  asset_id: `123e4567-e89b-12d3-a456-42661417400${n}`,
  media_type: "image/png",
  byte_size: 2,
  width: 2,
  height: 2,
  name: `file-${n}.png`,
});
const file = (n: number) =>
  new File([new Uint8Array([n, n])], `file-${n}.png`, { type: "image/png" });

function Parent({
  api,
  send = true,
  keepInVault,
}: {
  api: AssetsApi;
  send?: boolean;
  keepInVault?: KeepInVaultContext;
}): ReactElement {
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  return (
    <>
      <MediaComposer
        api={api}
        keepInVault={keepInVault}
        attachments={attachments}
        onAttachments={setAttachments}
        destinationLabel="Session"
        editorKey="s-1"
        running={false}
        onStop={vi.fn()}
        onSend={async () => {
          if (send) setAttachments([]);
          return send;
        }}
      />
      <output data-testid="ids">{attachments.map((item) => item.asset_id).join(",")}</output>
    </>
  );
}

/** A controlled editor, as App wires it: `value`/`onEdit` own the text, so a document-insert
 * append is visible in the textbox. */
function ControlledParent({
  api,
  agent = "claude",
  textOnly = !CHAT_CAPABILITIES[agent].images,
}: {
  agent?: ChatAgent;
  api: AssetsApi;
  textOnly?: boolean;
}): ReactElement {
  const [value, setValue] = useState("");
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  return (
    <MediaComposer
      api={api}
      destinationAgent={agent}
      {...(!api.capabilities && { limits: { maxFileBytes: 1024 } })}
      textOnly={textOnly}
      attachments={attachments}
      onAttachments={setAttachments}
      destinationLabel="Session"
      editorKey="s-1"
      running={false}
      onStop={vi.fn()}
      onSend={async () => true}
      value={value}
      onEdit={(text) => setValue(text)}
    />
  );
}

const kinds = [
  ["a.png", "image/png", "image"],
  ["a.jpg", "image/jpeg", "image"],
  ["a.webp", "image/webp", "image"],
  ["a.gif", "image/gif", "path"],
  ["a.heic", "image/heic", "path"],
  ["a.pdf", "", "offer"],
  ["a.docx", "", "offer"],
  ["a.pptx", "", "offer"],
  ["a.xlsx", "", "path"],
  ["a.csv", "", "offer"],
  ["a.txt", "", "offer"],
  ["a.md", "", "offer"],
  ["a.json", "", "offer"],
  ["a.py", "text/plain", "path"],
  ["a.zip", "", "path"],
  ["large.png", "image/png", "path"],
  ["large.txt", "text/plain", "path"],
] as const;

for (const agent of CHAT_AGENTS) {
  test.each([true, false])(`files for ${agent} with path %s`, async (disk) => {
    if (disk) vi.stubGlobal("vikiFilePath", (file: File) => `/my files/${file.name}`);
    for (const [name, type, kind] of kinds) {
      const source = new File([new Uint8Array(name.startsWith("large") ? 102401 : 2)], name, {
        type,
      });
      const api: AssetsApi = {
        upload: vi.fn(async () => uploaded(1)),
        read: vi.fn(async () => new Blob()),
        documentText: vi.fn(),
      };
      const { container, unmount } = render(<ControlledParent api={api} agent={agent} />);
      const input = container.querySelector("input[type=file]") as HTMLInputElement;
      const box = screen.getByRole("textbox", { name: "Message" });
      fireEvent.change(box, { target: { value: "Draft" } });
      await act(async () => fireEvent.change(input, { target: { files: [source] } }));
      if (disk) expect(input.accept).toBe("");
      const image = kind === "image" && CHAT_CAPABILITIES[agent].images;
      expect(api.upload, name).toHaveBeenCalledTimes(image ? 1 : 0);
      expect(api.documentText).not.toHaveBeenCalled();
      const attach = screen.queryByRole("button", { name: "Attach file" });
      expect(Boolean(attach), name).toBe(disk && kind === "offer");
      expect(Boolean(screen.queryByText("Insert into message")), name).toBe(kind === "offer");
      if (attach) fireEvent.click(attach);
      if (disk && !image) {
        expect(box, name).toHaveProperty("value", `Draft\nAttached file: "/my files/${name}"`);
        if (type.startsWith("image/") || name.startsWith("large"))
          expect(screen.getByRole("alert").textContent).toContain("path");
      } else {
        expect(box, name).toHaveProperty("value", "Draft");
        if (!image && kind !== "offer")
          expect(screen.getByRole("alert").textContent).toContain("desktop app");
      }
      unmount();
    }
  });
}

test("a batch keeps quoted paths on separate lines and refuses control characters", () => {
  vi.stubGlobal("vikiFilePath", (file: File) => `/work/${file.name}`);
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn() };
  const { container } = render(<ControlledParent api={api} />);
  const files = ['a"b.py', "bad\nname.zip", "bad\tname.txt", "b.zip"].map(
    (name) => new File(["x"], name),
  );
  fireEvent.change(container.querySelector("input[type=file]") as HTMLInputElement, {
    target: { files },
  });
  expect(screen.getByRole("textbox")).toHaveProperty(
    "value",
    'Attached file: "/work/a\\"b.py"\nAttached file: "/work/b.zip"',
  );
  expect(screen.getByRole("alert").textContent).toContain("control");
  expect(screen.queryByText("Insert into message")).toBeNull();
});

test("a picture from the clipboard has no path, so the desktop app says to save it", async () => {
  vi.stubGlobal("vikiFilePath", () => "");
  const api: AssetsApi = {
    capabilities: async () => ({ maxDimension: 100, maxFileBytes: 1, maxTurnBytes: 2048 }),
    upload: vi.fn(),
    read: vi.fn(async () => new Blob()),
  };
  const { container } = render(<ControlledParent api={api} />);
  const input = container.querySelector("input[type=file]") as HTMLInputElement;
  const pasted = new File(["xx"], "image.png", { type: "image/png" });
  await act(async () => {}); // the limits arrive
  await act(async () => fireEvent.change(input, { target: { files: [pasted] } }));
  const advice = screen.getByRole("alert").textContent;
  expect(advice).toContain("too large");
  expect(advice).toContain("Save it as a file");
  expect(advice).not.toContain("desktop app");
  expect(screen.getByRole("textbox")).toHaveProperty("value", "");
});

test("a scan, a rejected image and a picture over the side limit get their paths", async () => {
  vi.stubGlobal("vikiFilePath", (file: File) => `C:\\work\\${file.name}`);
  const api: AssetsApi = {
    capabilities: async () => ({ maxDimension: 100, maxFileBytes: 1024, maxTurnBytes: 2048 }),
    upload: vi.fn(async (file: File) => {
      if (file.name === "bad.png") throw new AssetsApiError(415, "decode_failed");
      return { ...uploaded(1), width: 101 };
    }),
    read: vi.fn(async () => new Blob()),
    documentText: vi.fn(async () => {
      throw new AssetsApiError(422, "no_text");
    }),
  };
  const { container } = render(<ControlledParent api={api} />);
  const input = container.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(["x"], "scan.pdf")] } });
  await act(async () => fireEvent.click(screen.getByText("Insert into message")));
  const files = ["bad.png", "wide.png"].map((name) => new File(["x"], name, { type: "image/png" }));
  await act(async () => fireEvent.change(input, { target: { files } }));
  expect(screen.getByRole("textbox")).toHaveProperty(
    "value",
    ["scan.pdf", "bad.png", "wide.png"]
      .map((name) => `Attached file: "C:\\work\\${name}"`)
      .join("\n"),
  );
  expect(container.querySelector(".attachment-item")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("path");
});

function deferredDocument(text = "document text", name = "notes.md") {
  let resolve!: (buffer: ArrayBuffer) => void;
  const pending = new Promise<ArrayBuffer>((done) => {
    resolve = done;
  });
  const file = new File([], name, { type: "text/markdown" });
  const arrayBuffer = vi.fn(() => pending);
  Object.defineProperty(file, "arrayBuffer", { value: arrayBuffer });
  return {
    file,
    arrayBuffer,
    resolve: () => resolve(new TextEncoder().encode(text).buffer),
  };
}

test("keeps typing during document insertion", async () => {
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()) };
  const document = deferredDocument();
  render(<ControlledParent api={api} />);
  const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
  fireEvent.change(textarea, { target: { value: "draft" } });
  const input = window.document.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [document.file] } });
  fireEvent.click(screen.getByRole("button", { name: "Insert into message" }));
  fireEvent.change(textarea, { target: { value: "draft with later typing" } });
  await act(async () => document.resolve());
  expect(textarea.value).toBe("draft with later typing\n\ndocument text");
});

test.each([
  { name: "another editor", remount: false, returnToOriginal: false },
  { name: "a remounted editor", remount: true, returnToOriginal: false },
  { name: "the original editor after switching away", remount: false, returnToOriginal: true },
])("does not insert into $name", async ({ remount, returnToOriginal }) => {
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()) };
  const document = deferredDocument();
  const onEdit = vi.fn();
  const composer = (editorKey: string) => (
    <MediaComposer
      key={remount ? editorKey : undefined}
      api={api}
      attachments={[]}
      onAttachments={vi.fn()}
      destinationLabel="Session"
      editorKey={editorKey}
      running={false}
      onStop={vi.fn()}
      onSend={async () => true}
      value={`${editorKey} draft`}
      onEdit={onEdit}
    />
  );
  const view = render(composer("s-1"));
  const input = window.document.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [document.file] } });
  fireEvent.click(screen.getByRole("button", { name: "Insert into message" }));
  view.rerender(composer("s-2"));
  if (returnToOriginal) view.rerender(composer("s-1"));
  await act(async () => document.resolve());
  expect(onEdit).not.toHaveBeenCalled();
  expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
    `${returnToOriginal ? "s-1" : "s-2"} draft`,
  );
  expect(screen.queryByRole("button", { name: "Insert into message" })).toBeNull();
});

test("duplicate activation reads and inserts a document once", async () => {
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()) };
  const document = deferredDocument();
  render(<ControlledParent api={api} />);
  const input = window.document.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [document.file] } });
  const insert = screen.getByRole("button", { name: "Insert into message" });
  act(() => {
    fireEvent.click(insert);
    fireEvent.click(insert);
  });
  await act(async () => document.resolve());
  expect(document.arrayBuffer).toHaveBeenCalledTimes(1);
  expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
    "document text",
  );
});

test.each(["first", "second"])(
  "two documents completing together preserve both inserts when %s resolves first",
  async (firstToResolve) => {
    const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()) };
    const first = deferredDocument("first document", "first.md");
    const second = deferredDocument("second document", "second.md");
    render(<ControlledParent api={api} />);
    const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "draft" } });
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [first.file, second.file] } });
    for (const insert of screen.getAllByRole("button", { name: "Insert into message" })) {
      fireEvent.click(insert);
    }
    const documents = firstToResolve === "first" ? [first, second] : [second, first];
    await act(async () => {
      for (const document of documents) document.resolve();
    });
    expect(textarea.value).toBe(
      firstToResolve === "first"
        ? "draft\n\nfirst document\n\nsecond document"
        : "draft\n\nsecond document\n\nfirst document",
    );
    expect(screen.queryByRole("button", { name: "Insert into message" })).toBeNull();
  },
);

test("two uploads preserve order and do not duplicate when parent rerenders", async () => {
  const resolvers: Array<(asset: UploadedAttachment) => void> = [];
  const api: AssetsApi = {
    upload: vi.fn(
      (_file, _options): Promise<UploadedAttachment> =>
        new Promise((resolve) => resolvers.push(resolve)),
    ),
    read: vi.fn(async () => new Blob()),
  };
  render(<Parent api={api} />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file(1), file(2)] } });
    await Promise.resolve();
  });
  await act(async () => resolvers.shift()?.(uploaded(1)));
  await act(async () => {
    await Promise.resolve();
    resolvers.shift()?.(uploaded(2));
  });
  expect(screen.getByTestId("ids").textContent).toBe(
    `${uploaded(1).asset_id},${uploaded(2).asset_id}`,
  );
});

test("identifies the attachment destination without repeating provider boilerplate", async () => {
  const api: AssetsApi = {
    upload: vi.fn(async (_file, _options) => uploaded(1)),
    read: vi.fn(async () => new Blob()),
  };
  render(<Parent api={api} />);
  expect(screen.queryByText(/handled by the provider/)).toBeNull();
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file(1)] } });
    await Promise.resolve();
  });
  expect(screen.getByText("Send to: Session")).toBeTruthy();
  expect(screen.queryByText(/handled by the provider/)).toBeNull();
});

test("removing a ready local asset stays removed and retry keeps its position", async () => {
  let attempt = 0;
  const api: AssetsApi = {
    upload: vi.fn(async (_file, _options): Promise<UploadedAttachment> => {
      attempt += 1;
      if (attempt === 1) throw new Error("failed");
      return uploaded(1);
    }),
    read: vi.fn(async () => new Blob()),
  };
  render(<Parent api={api} />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file(1)] } });
    await Promise.resolve();
  });
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
  expect(screen.getByTestId("ids").textContent).toBe(uploaded(1).asset_id);
  const removeButton = screen.getAllByRole("button", { name: "Remove" })[0];
  if (!removeButton) throw new Error("remove button missing");
  fireEvent.click(removeButton);
  expect(screen.getByTestId("ids").textContent).toBe("");
});

test("successful send clears the submitted local batch before a later upload", async () => {
  const api: AssetsApi = {
    upload: vi.fn(async (_file, _options) => uploaded(1)),
    read: vi.fn(async () => new Blob()),
  };
  render(<Parent api={api} />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file(1)] } });
    await Promise.resolve();
  });
  await act(async () => Promise.resolve());
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await act(async () => Promise.resolve());
  expect(screen.getByTestId("ids").textContent).toBe("");
});

test("delayed send keeps an attachment added after submission", async () => {
  let resolveSend!: (value: boolean) => void;
  const api: AssetsApi = {
    upload: vi.fn(async (incoming: File) => uploaded(incoming.name.includes("2") ? 2 : 1)),
    read: vi.fn(async () => new Blob()),
  };
  function Delayed(): ReactElement {
    const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
    return (
      <>
        <MediaComposer
          api={api}
          attachments={attachments}
          onAttachments={setAttachments}
          destinationLabel="Session"
          editorKey="s-1"
          running={false}
          onStop={vi.fn()}
          onSend={() => {
            const submitted = new Set(attachments.map((item) => item.asset_id));
            return new Promise((resolve) => {
              resolveSend = (value) => {
                if (value)
                  setAttachments((current) =>
                    current.filter((item) => !submitted.has(item.asset_id)),
                  );
                resolve(value);
              };
            });
          }}
        />
        <output data-testid="ids">{attachments.map((item) => item.asset_id).join(",")}</output>
      </>
    );
  }
  render(<Delayed />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file(1)] } });
    await Promise.resolve();
  });
  await act(async () => Promise.resolve());
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await act(async () => {
    fireEvent.change(input, { target: { files: [file(2)] } });
    await Promise.resolve();
  });
  await act(async () => Promise.resolve());
  resolveSend(true);
  await act(async () => Promise.resolve());
  expect(screen.getByTestId("ids").textContent).toBe(uploaded(2).asset_id);
});

test("an expired or removed restored attachment shows unavailable, disables send, and is never sent", async () => {
  const expiredRef: Attachment = {
    asset_id: "123e4567-e89b-12d3-a456-426614174010",
    media_type: "image/png",
    byte_size: 2,
    width: 2,
    height: 2,
    name: "expired.png",
    modified_at: null,
    source: "history",
  };
  const removedRef: Attachment = {
    asset_id: "123e4567-e89b-12d3-a456-426614174011",
    media_type: "image/png",
    byte_size: 2,
    width: 2,
    height: 2,
    name: "removed.png",
    modified_at: null,
    source: "history",
  };
  const onSend = vi.fn(async () => true);
  const api: AssetsApi = {
    upload: vi.fn(),
    read: vi.fn(async (assetId: string) => {
      if (assetId === expiredRef.asset_id) throw new AssetsApiError(410, "expired");
      throw new AssetsApiError(404, "read_failed");
    }),
  };
  function RestoredParent(): ReactElement {
    const [attachments, setAttachments] = useState<readonly Attachment[]>([expiredRef, removedRef]);
    return (
      <>
        <MediaComposer
          api={api}
          attachments={attachments}
          onAttachments={setAttachments}
          destinationLabel="Session"
          editorKey="s-1"
          running={false}
          onStop={vi.fn()}
          onSend={onSend}
        />
        <output data-testid="ids">{attachments.map((item) => item.asset_id).join(",")}</output>
      </>
    );
  }
  render(<RestoredParent />);
  await act(async () => flush());
  expect(screen.getAllByText("Unavailable")).toHaveLength(2);
  const sendButton = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
  expect(sendButton.disabled).toBe(true);
  fireEvent.click(sendButton);
  expect(onSend).not.toHaveBeenCalled();

  for (const removeButton of screen.getAllByRole("button", { name: "Remove" })) {
    fireEvent.click(removeButton);
  }
  expect(screen.getByTestId("ids").textContent).toBe("");
  expect(sendButton.disabled).toBe(false);
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "hello" },
  });
  fireEvent.click(sendButton);
  expect(onSend).toHaveBeenCalledTimes(1);
});

test("two drops before a re-render refuse the second batch one line per file", async () => {
  const api: AssetsApi = {
    upload: vi.fn(async () => uploaded(1)),
    read: vi.fn(async () => new Blob()),
  };
  render(<Parent api={api} />);
  const picker = document.querySelector(".attachment-picker") as HTMLElement;
  await act(async () => {
    fireEvent.drop(picker, {
      dataTransfer: { files: [file(1), file(2), file(3), file(4), file(5), file(6)] },
    });
    fireEvent.drop(picker, {
      dataTransfer: { files: [file(7), file(8), file(9), file(10), file(11)] },
    });
    await flush();
  });
  expect(api.upload).toHaveBeenCalledTimes(6);
  const alert = screen.getByRole("alert");
  expect(within(alert).getAllByRole("listitem")).toHaveLength(5);
  for (const n of [7, 8, 9, 10, 11]) {
    expect(alert.textContent).toContain(`file-${n}.png`);
  }
});

test("a drop on the picker does not also reach the composer's own drop handler", async () => {
  const api: AssetsApi = {
    upload: vi.fn(async () => uploaded(1)),
    read: vi.fn(async () => new Blob()),
  };
  render(<Parent api={api} />);
  const picker = document.querySelector(".attachment-picker") as HTMLElement;
  await act(async () => {
    fireEvent.drop(picker, { dataTransfer: { files: [file(1)] } });
    await flush();
  });
  expect(api.upload).toHaveBeenCalledTimes(1);
  expect(screen.getAllByText("file-1.png")).toHaveLength(1);
});

test("a mixed batch keeps its images and refuses a PDF by name", async () => {
  const api: AssetsApi = {
    upload: vi.fn(async () => uploaded(1)),
    read: vi.fn(async () => new Blob()),
  };
  render(<Parent api={api} />);
  const picker = document.querySelector(".attachment-picker") as HTMLElement;
  const pdf = new File([new Uint8Array(4)], "doc.pdf", { type: "application/pdf" });
  await act(async () => {
    fireEvent.drop(picker, { dataTransfer: { files: [file(1), pdf] } });
    await flush();
  });
  expect(api.upload).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toContain("doc.pdf");
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a .md file inserts its text into the editor and makes no chip", async () => {
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()) };
  render(<ControlledParent api={api} />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  const md = new File([new TextEncoder().encode("hello world")], "notes.md", {
    type: "text/markdown",
  });
  await act(async () => {
    fireEvent.change(input, { target: { files: [md] } });
    await flush();
  });
  expect(api.upload).not.toHaveBeenCalled();
  expect(screen.getByText("notes.md")).toBeTruthy();
  expect(screen.getByText("notes.md").closest(".attachment-document-offers")).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Insert into message" }));
    await flush();
  });
  expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
    "hello world",
  );
  expect(screen.queryByText("notes.md")).toBeNull();
});

test("a non-UTF-8 .txt is offered, then refused only once the insert is attempted", async () => {
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()) };
  render(<ControlledParent api={api} />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  const bad = new File([new Uint8Array([0xff, 0xff])], "bad.txt", { type: "text/plain" });
  await act(async () => {
    fireEvent.change(input, { target: { files: [bad] } });
    await flush();
  });
  expect(screen.getByRole("button", { name: "Insert into message" })).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Insert into message" }));
    await flush();
  });
  expect(screen.queryByRole("button", { name: "Insert into message" })).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain(
    '"bad.txt" isn\'t UTF-8 text. Save it as UTF-8, then add it again.',
  );
});

test("a 101 KiB .md file is refused outright, never offered as a document", async () => {
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()) };
  render(<Parent api={api} />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  const big = new File([new Uint8Array(101 * 1024)], "big.md", { type: "text/markdown" });
  await act(async () => {
    fireEvent.change(input, { target: { files: [big] } });
    await flush();
  });
  expect(screen.queryByRole("button", { name: "Insert into message" })).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain(
    '"big.md" is too large (100 KiB per text file). Paste the part you need',
  );
});

test("a count overflow refuses only the extra image, by name", async () => {
  const api: AssetsApi = {
    upload: vi.fn(async () => uploaded(1)),
    read: vi.fn(async () => new Blob()),
  };
  render(<Parent api={api} />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  const files = Array.from({ length: 11 }, (_, index) => file(index + 1));
  await act(async () => {
    fireEvent.change(input, { target: { files } });
    await flush();
  });
  expect(api.upload).toHaveBeenCalledTimes(10);
  expect(screen.getByRole("alert").textContent).toContain("file-11.png");
});

test("the size-refusal copy uses the capabilities' effective per-image limit", async () => {
  const api: AssetsApi = {
    upload: vi.fn(async () => uploaded(1)),
    read: vi.fn(async () => new Blob()),
    capabilities: vi.fn(async () => ({
      maxAttachments: 10,
      maxFileBytes: 5 * 1024 * 1024,
      maxTurnBytes: 50 * 1024 * 1024,
      maxDimension: 8000,
    })),
  };
  render(<Parent api={api} />);
  await act(async () => flush());
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  const big = new File([new Uint8Array(6 * 1024 * 1024)], "big.png", { type: "image/png" });
  await act(async () => {
    fireEvent.change(input, { target: { files: [big] } });
    await flush();
  });
  expect(screen.getByRole("alert").textContent).toContain("5 MiB");
});

test("blockedReason names an in-flight upload as the reason a blocked Enter did nothing", async () => {
  const api: AssetsApi = {
    upload: vi.fn(() => new Promise<UploadedAttachment>(() => {})),
    read: vi.fn(async () => new Blob()),
  };
  render(<Parent api={api} />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file(1)] } });
    await flush();
  });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
  expect(screen.getByText("Wait for the attachments to finish uploading.")).toBeTruthy();
});

test("a batch is not refused for six attachments the parent already dropped from persisted", async () => {
  let nextId = 0;
  const api: AssetsApi = {
    upload: vi.fn(async (): Promise<UploadedAttachment> => {
      nextId += 1;
      return {
        asset_id: `asset-${nextId}`,
        media_type: "image/png",
        byte_size: 2,
        width: 2,
        height: 2,
        name: `file-${nextId}.png`,
      };
    }),
    read: vi.fn(async () => new Blob()),
  };
  function ClearParent(): ReactElement {
    const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
    return (
      <>
        <MediaComposer
          api={api}
          attachments={attachments}
          onAttachments={setAttachments}
          destinationLabel="Session"
          editorKey="s-1"
          running={false}
          onStop={vi.fn()}
          onSend={async () => true}
        />
        <button type="button" onClick={() => setAttachments([])}>
          clear
        </button>
      </>
    );
  }
  render(<ClearParent />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, {
      target: { files: [file(1), file(2), file(3), file(4), file(5), file(6)] },
    });
    await flush();
  });
  expect(api.upload).toHaveBeenCalledTimes(6);
  fireEvent.click(screen.getByRole("button", { name: "clear" }));
  await act(async () => {
    fireEvent.change(input, {
      target: { files: [file(7), file(8), file(9), file(10), file(11)] },
    });
    await flush();
  });
  // The six delivered rows are invisible in the strip once `persisted` drops them (the user
  // sees none of them), so a limit of 10 must not count them against the five new files.
  expect(api.upload).toHaveBeenCalledTimes(11);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("inserting a document adds a blank line when the value doesn't end with a newline", async () => {
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()) };
  render(<ControlledParent api={api} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "a" } });
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  const md = new File([new TextEncoder().encode("hello")], "notes.md", { type: "text/markdown" });
  await act(async () => {
    fireEvent.change(input, { target: { files: [md] } });
    await flush();
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Insert into message" }));
    await flush();
  });
  expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
    "a\n\nhello",
  );
});

test("blockedReason shows the failed-chip reason on a blocked Enter", async () => {
  const api: AssetsApi = {
    upload: vi.fn(async () => {
      throw new Error("boom");
    }),
    read: vi.fn(async () => new Blob()),
  };
  render(<Parent api={api} />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file(1)] } });
    await flush();
  });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
  expect(screen.getByText("Remove or retry the attachments that failed.")).toBeTruthy();
});

test("blockedReason names a cancelled attachment on a blocked Enter", async () => {
  const api: AssetsApi = {
    upload: vi.fn(() => new Promise<never>(() => {})),
    read: vi.fn(async () => new Blob()),
  };
  render(<Parent api={api} />);
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file(1)] } });
    await flush();
  });
  fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
  expect(screen.getByText("Remove the attachments you cancelled.")).toBeTruthy();
});

test("blockedReason shows the outside-limits reason on a blocked Enter", async () => {
  const ref1: Attachment = {
    asset_id: "123e4567-e89b-12d3-a456-426614174020",
    media_type: "image/png",
    byte_size: 2,
    width: 2,
    height: 2,
    name: "one.png",
    modified_at: null,
    source: "history",
  };
  const ref2: Attachment = {
    asset_id: "123e4567-e89b-12d3-a456-426614174021",
    media_type: "image/png",
    byte_size: 2,
    width: 2,
    height: 2,
    name: "two.png",
    modified_at: null,
    source: "history",
  };
  const api: AssetsApi = {
    upload: vi.fn(),
    read: vi.fn(async () => new Blob()),
    capabilities: vi.fn(async () => ({
      maxAttachments: 1,
      maxFileBytes: 20 * 1024 * 1024,
      maxTurnBytes: 50 * 1024 * 1024,
      maxDimension: 8000,
    })),
  };
  function LimitsParent(): ReactElement {
    const [attachments, setAttachments] = useState<readonly Attachment[]>([ref1, ref2]);
    return (
      <MediaComposer
        api={api}
        attachments={attachments}
        onAttachments={setAttachments}
        destinationLabel="Session"
        editorKey="s-1"
        running={false}
        onStop={vi.fn()}
        onSend={async () => true}
      />
    );
  }
  render(<LimitsParent />);
  await act(async () => flush());
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
  expect(screen.getByText("The attachments exceed the destination's limits.")).toBeTruthy();
});

test("the keep-in-vault context reaches a ready attachment, and its absence leaves no keep control", async () => {
  const api: AssetsApi = {
    upload: vi.fn(async (_file, _options) => uploaded(1)),
    read: vi.fn(async () => new Blob()),
  };
  const keepInVault: KeepInVaultContext = {
    api: { keepAttachment: vi.fn() },
    workspaceId: "w-1",
    policyRevision: 1,
    rootPhysicalId: "12:34",
  };
  const attach = async () => {
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [file(1)] } });
      await Promise.resolve();
    });
  };
  render(<Parent api={api} />);
  await attach();
  expect(screen.queryByRole("button", { name: "Save to vault" })).toBeNull();
  cleanup();
  render(<Parent api={api} keepInVault={keepInVault} />);
  await attach();
  expect(screen.getByRole("button", { name: "Save to vault" })).toBeTruthy();
});

test("document insertion keeps a Japanese filename and text, without interpreting markup", async () => {
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()) };
  const text = "日本語 <img src=x onerror=alert(1)>";
  const doc = deferredDocument(text, "資料.md");
  const { container } = render(<ControlledParent api={api} />);
  const input = container.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [doc.file] } });
  expect(screen.getByText("資料.md")).toBeTruthy();
  expect(doc.arrayBuffer).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Insert into message" }));
  await act(async () => doc.resolve());
  expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe(
    text,
  );
  expect(container.querySelector("img")).toBeNull();
  expect(doc.arrayBuffer).toHaveBeenCalledTimes(1);
  expect(api.upload).not.toHaveBeenCalled();
  expect(api.read).not.toHaveBeenCalled();
});

test("a refusal keeps a Japanese filename literal and Dismiss does not upload it", () => {
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()) };
  const { container } = render(<Parent api={api} />);
  const name = "<img src=x onerror=alert(1)>資料.pdf";
  const pdf = new File([new Uint8Array(4)], name, { type: "application/pdf" });
  const input = container.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [pdf] } });
  expect(screen.getByRole("alert").textContent).toContain(
    `"${name}" can't be read. Choose a PDF, DOCX or PPTX up to 10 MiB.`,
  );
  expect(container.querySelector("img")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.upload).not.toHaveBeenCalled();
  expect(api.read).not.toHaveBeenCalled();
});

test.each(["report.pdf", "plan.docx", "deck.pptx"])(
  "%s is inserted as editable text only after confirmation in a text-only chat",
  async (name) => {
    const api: AssetsApi = {
      upload: vi.fn(),
      read: vi.fn(),
      capabilities: vi.fn(),
      documentText: vi.fn(async () => "A proposal"),
    };
    const { container } = render(<ControlledParent api={api} textOnly />);
    const input = container.querySelector("input[type=file]") as HTMLInputElement;
    expect(input.accept).toContain(name.slice(name.indexOf(".")));
    const source = new File(["file"], name);
    fireEvent.change(input, { target: { files: [source] } });
    expect(api.documentText).not.toHaveBeenCalled();
    expect(screen.getByText(name)).toBeTruthy();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Insert into message" })),
    );
    expect(api.documentText).toHaveBeenCalledWith(source);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveProperty("value", "A proposal");
    expect(api.upload).not.toHaveBeenCalled();
    expect(api.capabilities).not.toHaveBeenCalled();
  },
);

test.each([
  [429, "overloaded", `Couldn't read "notes.pdf" right now. Wait a moment and try again.`],
  [408, "intake_timeout", `Couldn't read "notes.pdf" right now. Wait a moment and try again.`],
  [401, "unauthorized", `Couldn't read "notes.pdf". Open VIKI Agent again, then retry.`],
  [413, "too_large", '"notes.pdf" is too large to read as a document.'],
  [422, "no_text", 'Could not read "notes.pdf". Try a text export or a smaller document.'],
] as const)(
  "document refusal %i %s gives the next step and keeps the draft",
  async (status, code, message) => {
    const api: AssetsApi = {
      upload: vi.fn(),
      read: vi.fn(),
      documentText: vi.fn().mockRejectedValue(new AssetsApiError(status, code)),
    };
    const { container } = render(<ControlledParent api={api} />);
    const input = container.querySelector("input[type=file]") as HTMLInputElement;
    const box = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "Keep me" } });
    fireEvent.change(input, { target: { files: [new File(["file"], "notes.pdf")] } });
    fireEvent.click(screen.getByRole("button", { name: "Insert into message" }));
    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(box).toHaveProperty("value", "Keep me");
    expect(screen.queryByRole("button", { name: "Insert into message" })).toBeNull();
  },
);

test("removing a document cancels insertion of a late extraction", async () => {
  let done!: (text: string) => void;
  const api: AssetsApi = {
    upload: vi.fn(),
    read: vi.fn(),
    documentText: () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  };
  const { container } = render(<ControlledParent api={api} />);
  const input = container.querySelector("input[type=file]") as HTMLInputElement;
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: "Keep me" } });
  fireEvent.change(input, { target: { files: [new File(["file"], "plan.docx")] } });
  fireEvent.click(screen.getByRole("button", { name: "Insert into message" }));
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await act(async () => done("discarded"));
  expect(box).toHaveProperty("value", "Keep me");
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false);
});

test("a document that does not fit the box's limit keeps its offer and says so", async () => {
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()) };
  const document = deferredDocument("a".repeat(41));
  const onEdit = vi.fn();
  render(
    <MediaComposer
      api={api}
      attachments={[]}
      onAttachments={vi.fn()}
      destinationLabel="Bot"
      editorKey="t-1"
      maxLength={40}
      value=""
      onEdit={onEdit}
      running={false}
      onStop={vi.fn()}
      onSend={async () => true}
    />,
  );
  const input = window.document.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [document.file] } });
  fireEvent.click(screen.getByRole("button", { name: "Insert into message" }));
  await act(async () => document.resolve());
  expect(onEdit).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain('"notes.md" would exceed');
  expect(screen.getByRole("button", { name: "Insert into message" })).toBeTruthy();
});

function leaving(api: AssetsApi, onLeftBehind: (note: string) => void, onSend = async () => true) {
  return render(
    <MediaComposer
      api={api}
      attachments={[]}
      onAttachments={vi.fn()}
      destinationLabel="Session"
      editorKey="s-1"
      running={false}
      onStop={vi.fn()}
      onSend={onSend}
      onLeftBehind={onLeftBehind}
    />,
  );
}

test("closing the box names the uploads and document offers it drops", async () => {
  const upload = vi.fn(() => new Promise<UploadedAttachment>(() => {}));
  const onLeftBehind = vi.fn();
  const view = leaving({ upload, read: vi.fn(async () => new Blob()) }, onLeftBehind);
  const input = window.document.querySelector("input[type=file]") as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, {
      target: { files: [file(1), deferredDocument().file] },
    });
  });
  view.unmount();
  expect(onLeftBehind).toHaveBeenCalledExactlyOnceWith(
    "“file-1.png”, “notes.md” were not attached: the message box closed before they were ready. Add them again.",
  );
});

test.each([
  { name: "an upload that finished", upload: async () => uploaded(1) },
  {
    name: "an upload whose failure is on screen",
    upload: async (): Promise<UploadedAttachment> => {
      throw new AssetsApiError(422, "decode_failed");
    },
  },
])("closing the box says nothing about $name", async ({ upload }) => {
  const onLeftBehind = vi.fn();
  const view = leaving({ upload, read: vi.fn(async () => new Blob()) }, onLeftBehind);
  const input = window.document.querySelector("input[type=file]") as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file(1)] } });
    await flush();
  });
  view.unmount();
  expect(onLeftBehind).not.toHaveBeenCalled();
});

/** A message box whose image limits come when the test gives them. */
function awaitingLimits(onLeftBehind = vi.fn()) {
  const reads: PromiseWithResolvers<Awaited<ReturnType<LimitsRead>>>[] = [];
  const upload = vi.fn(async () => uploaded(1));
  const capabilities: LimitsRead = () => {
    const read = Promise.withResolvers<Awaited<ReturnType<LimitsRead>>>();
    reads.push(read);
    return read.promise;
  };
  const onSend = vi.fn(async () => true);
  const view = leaving(
    { upload, read: vi.fn(async () => new Blob()), capabilities, documentText: vi.fn() },
    onLeftBehind,
    onSend,
  );
  const add = () =>
    act(async () => {
      const input = window.document.querySelector("input[type=file]") as HTMLInputElement;
      fireEvent.change(input, { target: { files: [file(1)] } });
      await flush();
    });
  /** The newest read of the limits ends. Without a number it fails. */
  const limits = (maxFileBytes?: number) =>
    act(async () => {
      const read = reads.at(-1);
      if (maxFileBytes === undefined) read?.reject(new Error("offline"));
      else read?.resolve({ maxAttachments: 10, maxFileBytes, maxTurnBytes: 99, maxDimension: 99 });
      await flush();
    });
  return { view, upload, onSend, reads, add, limits };
}
type LimitsRead = NonNullable<AssetsApi["capabilities"]>;
const CHECKING = "Checking the image limits…";

test("an image that comes before the limits goes in once they are known", async () => {
  const { upload, onSend, add, limits } = awaitingLimits();
  await add();
  expect(upload).not.toHaveBeenCalled();
  expect(screen.getByText(CHECKING)).toBeTruthy();
  const send = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Send" })));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Look" } });
  await send();
  expect(onSend).not.toHaveBeenCalled(); // it would go out without its image
  await limits(99);
  expect(upload).toHaveBeenCalledOnce();
  expect(screen.queryByText(CHECKING)).toBeNull();
  await send();
  expect(onSend).toHaveBeenCalledOnce();
});

test("an image that comes before the limits has to keep to them", async () => {
  const { upload, add, limits } = awaitingLimits();
  await add();
  await limits(1);
  expect(upload).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain('"file-1.png" is too large');
});

test("adding an image after the limits could not be read reads them again", async () => {
  const { upload, reads, add, limits } = awaitingLimits();
  for (const again of [1, 2]) {
    await limits();
    expect(screen.getByText(/Add an image to try again/)).toBeTruthy();
    expect(screen.queryByText(CHECKING)).toBeNull();
    expect(reads).toHaveLength(again);
    await add();
    expect(reads).toHaveLength(again + 1);
  }
  await limits(99);
  expect(upload).toHaveBeenCalledOnce(); // the first one was dropped, and the box said so
});

test("closing the box names an image that still waits for the limits", async () => {
  const onLeftBehind = vi.fn();
  const { view, add } = awaitingLimits(onLeftBehind);
  await add();
  view.unmount();
  expect(onLeftBehind).toHaveBeenCalledExactlyOnceWith(
    "“file-1.png” was not attached: the message box closed before it was ready. Add it again.",
  );
});

test("a box for text alone says nothing of image limits while the draft holds an image", async () => {
  const capabilities = vi.fn(async () => ({
    maxAttachments: 10,
    maxFileBytes: 1,
    maxTurnBytes: 1,
    maxDimension: 1,
  }));
  const api: AssetsApi = { upload: vi.fn(), read: vi.fn(async () => new Blob()), capabilities };
  const image: Attachment = {
    asset_id: "123e4567-e89b-12d3-a456-426614174022",
    media_type: "image/png",
    byte_size: 2,
    width: 2,
    height: 2,
    name: "one.png",
    modified_at: null,
    source: "history",
  };
  render(
    <MediaComposer
      api={api}
      textOnly
      destinationAgent="codex"
      attachments={[image]}
      onAttachments={vi.fn()}
      destinationLabel="Session"
      editorKey="s-1"
      running={false}
      onStop={vi.fn()}
      onSend={async () => true}
    />,
  );
  await act(async () => flush());
  expect(screen.getByText("Send to: Session")).toBeTruthy();
  expect(capabilities).not.toHaveBeenCalled();
  expect(screen.queryByText(/Image limits/)).toBeNull();
  expect(screen.queryByText(/choose a smaller/)).toBeNull();
});
