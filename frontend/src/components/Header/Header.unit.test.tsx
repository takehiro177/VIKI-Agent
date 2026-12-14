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
