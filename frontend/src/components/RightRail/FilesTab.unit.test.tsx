import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { FilesTab } from "./FilesTab";

afterEach(cleanup);

describe("FilesTab", () => {
  test("a shared thread in front shows the Files line", () => {
    render(<FilesTab thread sources={<i data-testid="src" />} />);
    const line = screen.getByText(
      "A shared thread lists no files: each Bot's turn keeps them in its own chat.",
    );
    expect(line.className).toBe("rail-empty");
    expect(screen.queryByTestId("src")).toBeNull();
  });

  test("without the prop the sources show as before", () => {
    render(<FilesTab sources={<i data-testid="src" />} />);
    expect(screen.getByTestId("src")).toBeTruthy();
  });

  test("without the prop and without sources the chat's empty line shows", () => {
    render(<FilesTab />);
    expect(screen.getByText("No files in this chat yet.").className).toBe("rail-empty");
  });

  test("the written section follows the sources", () => {
    render(<FilesTab sources={<i data-testid="src" />} written={<b data-testid="written" />} />);
    const src = screen.getByTestId("src");
    const written = screen.getByTestId("written");
    expect(src.compareDocumentPosition(written) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("the written section follows the empty line when the chat has no sources", () => {
    render(<FilesTab written={<b data-testid="written" />} />);
    const line = screen.getByText("No files in this chat yet.");
    const written = screen.getByTestId("written");
    expect(line.compareDocumentPosition(written) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("the explorer alone shows without the empty line", () => {
    render(<FilesTab explorer={<i data-testid="explorer" />} />);
    expect(screen.getByTestId("explorer")).toBeTruthy();
    expect(screen.queryByText("No files in this chat yet.")).toBeNull();
  });

  test("a Bot chat in a worktree shows its explorer, then the written section", () => {
    render(
      <FilesTab explorer={<i data-testid="explorer" />} written={<b data-testid="written" />} />,
    );
    const explorer = screen.getByTestId("explorer");
    const written = screen.getByTestId("written");
    expect(
      explorer.compareDocumentPosition(written) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText("No files in this chat yet.")).toBeNull();
  });

  test("a shared thread in front never draws the written section", () => {
    render(<FilesTab thread written={<b data-testid="written" />} />);
    expect(screen.queryByTestId("written")).toBeNull();
  });

  test("explorer before sources before written", () => {
    render(
      <FilesTab
        explorer={<i data-testid="explorer" />}
        sources={<i data-testid="src" />}
        written={<b data-testid="written" />}
      />,
    );
    const explorer = screen.getByTestId("explorer");
    const src = screen.getByTestId("src");
    const written = screen.getByTestId("written");
    expect(explorer.compareDocumentPosition(src) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(src.compareDocumentPosition(written) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText("No files in this chat yet.")).toBeNull();
  });
});
