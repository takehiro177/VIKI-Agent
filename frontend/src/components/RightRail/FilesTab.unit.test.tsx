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
});
