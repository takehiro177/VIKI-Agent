import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { OtherSession } from "../../protocol";
import { VaultBanner } from "./VaultBanner";

afterEach(cleanup);

const other = (over: Partial<OtherSession> = {}): OtherSession => ({
  session_id: "s9",
  entrypoint: "claude-vscode",
  pid: 20412,
  title: "retro H1-H4",
  ...over,
});

test("the banner is absent with the vault to ourselves, not an empty bar", () => {
  const { container } = render(<VaultBanner others={[]} />);
  expect(container.innerHTML).toBe("");
});

test("the banner says which other conversation is using this vault", () => {
  const { container } = render(<VaultBanner others={[other()]} />);
  const banner = container.querySelector(".vault-banner") as HTMLElement;
  expect(banner.textContent).toBe("Also using this vault: retro H1-H4");
  expect(banner.getAttribute("role")).toBe("status");
  expect(banner.getAttribute("aria-live")).toBe("polite");
  expect(banner.querySelector(".vault-banner-dot")).not.toBeNull();
});

test("a title from a transcript is text, whatever it holds", () => {
  const { container } = render(
    <VaultBanner others={[other({ title: '<img src=x onerror="window.__pwned=1">' })]} />,
  );
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain('<img src=x onerror="window.__pwned=1">');
});

test("the status explains what the session name means without implying file edits", () => {
  const { getByRole, getByText } = render(<VaultBanner others={[other()]} />);
  const explanation = getByText(
    "Another Claude Code session has this folder open. It may be idle.",
  );
  expect(getByRole("status").getAttribute("aria-describedby")).toBe(explanation.id);
  expect(explanation.id).toBeTruthy();
});

test("session details show all names as text, including long and untitled entries", () => {
  const long = "a".repeat(500);
  const others = [
    other({ title: "  " }),
    other({ pid: 20413, title: long }),
    other({ pid: 20414, title: "<img>" }),
  ];
  const { container, getByRole, getByText } = render(<VaultBanner others={others} />);
  expect(getByRole("status").textContent).toBe(
    "Also using this vault: Untitled session and 2 more",
  );
  getByText("3 other Claude Code sessions have this folder open. They may be idle.").click();
  expect(Array.from(getByRole("list").children, (item) => item.textContent)).toEqual([
    "Untitled session",
    long,
    "<img>",
  ]);
  expect(container.querySelector("img")).toBeNull();
});
