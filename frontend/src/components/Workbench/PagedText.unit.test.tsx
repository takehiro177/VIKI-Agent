import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TEXT_PAGE_BYTES, type TextPage } from "../../clients/textPage";
import { readCss } from "../../testing/css";
import { PagedText } from "./PagedText";

afterEach(cleanup);

const SIZE = 3 * TEXT_PAGE_BYTES;
const ready = (start: number, end: number, text = "line", size = end): TextPage => ({
  size,
  start,
  end,
  text,
  reason: null,
});

test("shows the newest page with its byte range and steps Older then Newer exactly", async () => {
  const newest = ready(2 * TEXT_PAGE_BYTES, SIZE, "last\n");
  const middle = ready(TEXT_PAGE_BYTES, 2 * TEXT_PAGE_BYTES, "middle\n", SIZE);
  const load = vi.fn(async (before?: number) =>
    before === undefined || before === SIZE ? newest : middle,
  );
  const onKeep = vi.fn();
  render(<PagedText load={load} path="large.log" onKeep={onKeep} />);
  await screen.findByText(`Bytes ${2 * TEXT_PAGE_BYTES + 1}–${SIZE} of ${SIZE}`);
  expect(screen.getByText("last")).toBeTruthy();
  expect(screen.getByText("Newer").getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByText("Quote in chat")).toBeNull();
  expect(load.mock.calls[0]?.[0]).toBeUndefined();

  fireEvent.click(screen.getByText("Older"));
  await screen.findByText(`Bytes ${TEXT_PAGE_BYTES + 1}–${2 * TEXT_PAGE_BYTES} of ${SIZE}`);
  expect(load.mock.calls[1]?.[0]).toBe(2 * TEXT_PAGE_BYTES);
  expect(onKeep).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByText("Newer"));
  await screen.findByText("last");
  expect(load.mock.calls[2]?.[0]).toBe(SIZE);
});

test("Older is disabled on the first page", async () => {
  const size = TEXT_PAGE_BYTES + 5;
  const load = async (before?: number) =>
    before === undefined ? ready(5, size, "tail") : ready(0, 5, "start", size);
  render(<PagedText load={load} path="large.log" />);
  fireEvent.click(await screen.findByText("Older"));
  await screen.findByText(`Bytes 1–5 of ${size}`);
  expect(screen.getByText("Older").getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText("Newer").getAttribute("aria-disabled")).toBe("false");
});

test("a 404 says the file is gone and has no Retry", async () => {
  render(
    <PagedText
      load={async () => {
        throw new Error("not_found");
      }}
      path="large.log"
    />,
  );
  await screen.findByText("Can't find this file. It may have been deleted or moved.");
  expect(screen.queryByText("Retry")).toBeNull();
});

test("another error shows words and Retry loads again", async () => {
  const load = vi
    .fn<() => Promise<TextPage>>()
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce(ready(0, 4, "ok\n"));
  render(<PagedText load={load} path="large.log" />);
  await screen.findByText("Couldn't read this file.");
  fireEvent.click(screen.getByText("Retry"));
  await screen.findByText("ok");
  expect(load).toHaveBeenCalledTimes(2);
});

test("an empty file says so", async () => {
  const empty: TextPage = { size: 0, start: 0, end: 0, text: "", reason: null };
  render(<PagedText load={async () => empty} path="large.log" />);
  await screen.findByText("This file is empty.");
});

test("a reason page shows the reason copy and the size", async () => {
  const page: TextPage = { size: 50, start: 0, end: 50, text: null, reason: "binary" };
  render(<PagedText load={async () => page} path="x.bin" />);
  await screen.findByText("This file is binary, so it can't be shown as text.");
  expect(screen.getByText("50 bytes")).toBeTruthy();
});

test("text with markup stays text and no VS Code control exists", async () => {
  const { container } = render(
    <PagedText load={async () => ready(0, 30, "<script>x</script>")} path="a.txt" />,
  );
  await waitFor(() => expect(container.querySelector("pre")).not.toBeNull());
  expect(container.querySelector("script")).toBeNull();
  expect(screen.queryByText(/VS Code/)).toBeNull();
});

test("a new path on the same mounted view restarts at the newest page", async () => {
  const size = 2 * TEXT_PAGE_BYTES;
  const pages = (name: string) => (before?: number) =>
    Promise.resolve(
      before === undefined
        ? ready(TEXT_PAGE_BYTES, size, `${name}-newest\n`)
        : ready(0, TEXT_PAGE_BYTES, `${name}-older\n`, size),
    );
  const { rerender } = render(<PagedText load={pages("A")} path="a.md" />);
  await screen.findByText("A-newest");
  fireEvent.click(screen.getByText("Older"));
  await screen.findByText("A-older");

  let resolveB: (page: TextPage) => void = () => undefined;
  const loadB = vi.fn(
    (_before?: number) => new Promise<TextPage>((resolve) => (resolveB = resolve)),
  );
  rerender(<PagedText load={loadB} path="b.md" />);
  expect(screen.queryByText("A-older")).toBeNull();
  expect(screen.getByText("Loading…")).toBeTruthy();
  expect(loadB.mock.calls[0]?.[0]).toBeUndefined();
  resolveB(ready(TEXT_PAGE_BYTES, size, "B-newest\n"));
  await screen.findByText("B-newest");
});

test("unmounting aborts the pending load", async () => {
  let signal: AbortSignal | undefined;
  const load = (_before?: number, s?: AbortSignal) => {
    signal = s;
    return new Promise<TextPage>(() => undefined);
  };
  const { unmount } = render(<PagedText load={load} path="large.log" />);
  expect(screen.getByText("Loading…")).toBeTruthy();
  unmount();
  expect(signal?.aborted).toBe(true);
});

test("reversing direction returns to the same UTF-8 window", async () => {
  const boundary = 2 * TEXT_PAGE_BYTES - 2;
  const load = vi.fn(async (before?: number) => {
    if (before === undefined) return ready(boundary, SIZE - 3, "tail");
    if (before === boundary) return ready(TEXT_PAGE_BYTES, boundary, "middle", SIZE - 3);
    if (before === TEXT_PAGE_BYTES) return ready(0, TEXT_PAGE_BYTES, "first", SIZE - 3);
    throw new Error("wrong byte offset");
  });
  render(<PagedText load={load} path="multibyte.txt" />);
  await screen.findByText("tail");
  fireEvent.click(screen.getByText("Older"));
  await screen.findByText("middle");
  fireEvent.click(screen.getByText("Older"));
  await screen.findByText("first");
  fireEvent.click(screen.getByText("Newer"));
  await screen.findByText("middle");
  expect(load.mock.calls[3]?.[0]).toBe(boundary);
});

test("a full page of short lines stays one block of selectable plain text", async () => {
  const body = "x\n".repeat(TEXT_PAGE_BYTES / 2);
  const { container } = render(
    <PagedText load={async () => ready(0, TEXT_PAGE_BYTES, body)} path="large.log" />,
  );
  await screen.findByText("Older");
  const text = container.querySelector("pre");
  expect(text?.textContent).toBe(body);
  expect(text?.childNodes.length).toBe(1);
});

test("a reason page has no navigation or misleading byte range", async () => {
  const reason: TextPage = {
    size: 42,
    start: 0,
    end: 0,
    text: null,
    reason: "unsupported_encoding",
  };
  render(<PagedText load={async () => reason} path="large.txt" />);
  await screen.findByText(/encoding/);
  expect(screen.queryByText("Newer")).toBeNull();
  expect(screen.queryByText(/Bytes 1/)).toBeNull();
});

test("a resized file offers to return to the latest page", async () => {
  const load = vi
    .fn<() => Promise<TextPage>>()
    .mockResolvedValueOnce(ready(2 * TEXT_PAGE_BYTES, SIZE, "last"))
    .mockResolvedValueOnce({ ...ready(0, 4, "old?"), size: 4 })
    .mockResolvedValueOnce({ ...ready(0, 4, "now!"), size: 4 });
  render(<PagedText load={load} path="a.log" />);
  await screen.findByText("last");
  fireEvent.click(screen.getByText("Older"));
  fireEvent.click(await screen.findByText("Reload"));
  expect(screen.queryByText("old?")).toBeNull();
  await screen.findByText("now!");
  expect(load).toHaveBeenLastCalledWith(undefined, expect.any(AbortSignal));
});

test("a rerender with an inline loader keeps the visible page", async () => {
  const load = vi.fn(async () => ready(2 * TEXT_PAGE_BYTES, SIZE, "tail"));
  const { rerender } = render(<PagedText load={() => load()} path="a.txt" />);
  await screen.findByText("tail");
  rerender(<PagedText load={() => load()} path="a.txt" />);
  expect(load).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("region", { name: "a.txt" }).textContent).toBe("tail");
});

test.each([false, true])("the code preview applies Wrap lines set to %s", async (wrap) => {
  render(
    <div className="code-preview" data-wrap={wrap || undefined}>
      <style>{readCss(import.meta.url, "PagedText.css")}</style>
      <PagedText load={async () => ready(0, 10, "singleline")} path="a.log" />
    </div>,
  );
  const text = await screen.findByText("singleline");
  expect(getComputedStyle(text).whiteSpace).toBe(wrap ? "pre-wrap" : "pre");
  if (wrap) expect(getComputedStyle(text).overflowWrap).toBe("anywhere");
});

test("moving the UTF-8 boundary of a live file offers Reload before a gap", async () => {
  const size = TEXT_PAGE_BYTES + 3;
  const load = vi
    .fn<() => Promise<TextPage>>()
    .mockResolvedValueOnce({ ...ready(3, size, "last"), size })
    .mockResolvedValueOnce({ ...ready(0, 2, "ab"), size })
    .mockResolvedValueOnce({ ...ready(5, size, "new"), size });
  render(<PagedText load={load} path="log.txt" />);
  await screen.findByText("last");
  fireEvent.click(screen.getByText("Older"));
  fireEvent.click(await screen.findByText("Reload"));
  await screen.findByText("new");
  expect(load).toHaveBeenLastCalledWith(undefined, expect.any(AbortSignal));
});

test("a changed start offset on the way back also asks to reload", async () => {
  const size = TEXT_PAGE_BYTES + 3;
  const load = vi
    .fn<() => Promise<TextPage>>()
    .mockResolvedValueOnce({ ...ready(3, size, "last"), size })
    .mockResolvedValueOnce({ ...ready(0, 3, "abc"), size })
    .mockResolvedValueOnce({ ...ready(5, size, "changed"), size });
  render(<PagedText load={load} path="log.txt" />);
  await screen.findByText("last");
  fireEvent.click(screen.getByText("Older"));
  await screen.findByText("abc");
  fireEvent.click(screen.getByText("Newer"));
  await screen.findByText("Reload");
  expect(screen.queryByText("changed")).toBeNull();
});

test("a short newest read asks to reload instead of skipping the missing tail", async () => {
  render(<PagedText load={async () => ready(SIZE - 8, SIZE - 4, "part", SIZE)} path="a.txt" />);
  await screen.findByText("Reload");
  expect(screen.queryByText("part")).toBeNull();
});

test("Older keeps the focus while it loads and on the first page, and a press while off does nothing", async () => {
  const size = TEXT_PAGE_BYTES + 5;
  let answer: (page: TextPage) => void = () => undefined;
  const load = vi.fn((before?: number) =>
    before === undefined
      ? Promise.resolve(ready(5, size, "tail"))
      : new Promise<TextPage>((resolve) => (answer = resolve)),
  );
  render(<PagedText load={load} path="large.log" />);
  const older = await screen.findByText("Older");
  const status = screen.getByRole("status");
  older.focus();
  fireEvent.click(older);
  expect(status.textContent).toBe("Loading…");
  expect(document.activeElement).toBe(older);
  fireEvent.click(older);
  await act(async () => answer(ready(0, 5, "start", size)));
  expect(status.textContent).toBe(`Bytes 1–5 of ${size}`);
  expect(screen.getByText("start")).toBeTruthy();
  expect(document.activeElement).toBe(older);
  fireEvent.click(older);
  expect(load).toHaveBeenCalledTimes(2);
});

test("Retry hands the focus to the reader's first button that works", async () => {
  const size = TEXT_PAGE_BYTES + 5;
  const load = vi
    .fn<() => Promise<TextPage>>()
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce(ready(5, size, "tail"));
  render(<PagedText load={load} path="large.log" />);
  const retry = await screen.findByText("Retry");
  retry.focus();
  fireEvent.click(retry);
  const older = await screen.findByText("Older");
  expect(document.activeElement).toBe(older);
});
