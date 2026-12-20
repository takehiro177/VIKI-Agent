import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { type CodeApi, CodeApiError, type CodeTree } from "../../clients/code/codeApi";
import { FileTree } from "./FileTree";

const WS = "00000000-0000-4000-8000-000000000001";
afterEach(cleanup);

const tree = (entries: CodeTree["entries"]): CodeTree => ({ path: "", entries, truncated: false });
const settle = () => act(async () => {});

function fakeApi(over: Partial<CodeApi>): CodeApi {
  return {
    tree: vi.fn(),
    file: vi.fn(),
    search: vi.fn(),
    changes: vi.fn(),
    diff: vi.fn(),
    save: vi.fn(),
    ...over,
  };
}

/** A folder `src` whose first listing fails and whose later listings succeed. */
function flaky() {
  let src = 0;
  return fakeApi({
    tree: vi.fn(async (_id: string, path: string) => {
      if (path === "") return tree([{ name: "src", type: "dir", size: null }]);
      src += 1;
      if (src === 1) throw new CodeApiError("overloaded");
      return tree([{ name: "a.ts", type: "file", size: 3 }]);
    }),
  });
}

test("a folder whose listing failed is read again when it is opened again", async () => {
  render(<FileTree api={flaky()} workspaceId={WS} selected={null} onSelectFile={vi.fn()} />);
  await settle();
  const dir = screen.getByRole("button", { name: "src" });
  fireEvent.click(dir);
  await settle();
  expect(screen.getByText("Couldn't read this folder.")).toBeTruthy();
  fireEvent.click(dir); // close
  fireEvent.click(dir); // open again
  await settle();
  expect(screen.queryByText("a.ts")).not.toBeNull();
});

test("Retry reads the failed folder again", async () => {
  render(<FileTree api={flaky()} workspaceId={WS} selected={null} onSelectFile={vi.fn()} />);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "src" }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await settle();
  expect(screen.queryByText("Couldn't read this folder.")).toBeNull();
  expect(screen.queryByText("a.ts")).not.toBeNull();
});
