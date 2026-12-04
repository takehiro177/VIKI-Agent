import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { CodeApi } from "../../clients/code/codeApi";
import { GitChip, type GitChipProps, type GitStatus } from "./GitChip";

afterEach(cleanup);

function codeApi(): CodeApi {
  return {
    tree: vi.fn(),
    file: vi.fn(),
    search: vi.fn(),
    save: vi.fn(),
    diff: vi.fn(),
    changes: vi.fn(),
  };
}

/** Reads a popover's `<dl>` as {term: value}, the same shape every row test asserts against. */
function dlEntries(dialog: HTMLElement): Record<string, string> {
  const children = [...(dialog.querySelector("dl")?.children ?? [])];
  const result: Record<string, string> = {};
  for (let i = 0; i < children.length; i += 2) {
    result[children[i]?.textContent ?? ""] = children[i + 1]?.textContent ?? "";
  }
  return result;
}

// --- vault only ---

test("renders nothing without a vault status", () => {
  const { container } = render(<GitChip />);
  expect(container.firstChild).toBeNull();
});

test("a legacy code prop is ignored: the vault shows and no code folder is read", () => {
  const api = codeApi();
  const props = {
    vault: { branch: "main", dirty: false, sha: "abc1234" },
    code: { api, workspaceId: "w1", name: "Alpha", onOpen: vi.fn() },
  };
  vi.useFakeTimers();
  try {
    render(<GitChip {...props} />);
    screen.getByRole("button", { name: "main · clean · abc1234" });
    vi.advanceTimersByTime(5 * 60_000);
    expect(api.changes).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("a code prop alone renders nothing", () => {
  const props = { code: { api: codeApi(), workspaceId: "w1", name: "Alpha", onOpen: vi.fn() } };
  const { container } = render(<GitChip {...(props as unknown as GitChipProps)} />);
  expect(container.firstChild).toBeNull();
});

// --- vault label ---

test.each<[GitStatus, string]>([
  [{ branch: "main", dirty: false, sha: "abc1234" }, "main · clean · abc1234"],
  [{ branch: "main", dirty: true, sha: "abc1234" }, "main · dirty · abc1234"],
  [{ branch: "main", dirty: null, sha: "" }, "main · status unknown"],
  [{ branch: "main", dirty: null, sha: "", checking: true }, "main · checking"],
  [{ branch: "", dirty: false, sha: "", refState: "detached" }, "detached HEAD · clean"],
])("vault label for %j is %j", (vault, label) => {
  render(<GitChip vault={vault} />);
  screen.getByRole("button", { name: label });
});

// --- the hidden description and the title ---

test("a last commit names a hidden description, pointed at by aria-describedby, folded into the title", () => {
  render(
    <GitChip
      vault={{ branch: "main", dirty: false, sha: "abc1234" }}
      lastCommit={{ sha: "abc1234", time: "19:16" }}
      vaultName="VIKI"
    />,
  );
  const button = screen.getByRole("button", { name: "main · clean · abc1234" });
  const descId = button.getAttribute("aria-describedby");
  expect(descId).toBeTruthy();
  const desc = descId ? document.getElementById(descId) : null;
  expect(desc?.textContent).toBe("last commit abc1234 19:16");
  expect(desc?.hasAttribute("hidden")).toBe(true);
  expect(button.getAttribute("title")).toBe("Git: VIKI · last commit abc1234 19:16");
});

test("without a last commit there is no description, and the title names only the vault", () => {
  render(<GitChip vault={{ branch: "main", dirty: false, sha: "abc1234" }} vaultName="VIKI" />);
  const button = screen.getByRole("button", { name: "main · clean · abc1234" });
  expect(button.hasAttribute("aria-describedby")).toBe(false);
  expect(button.getAttribute("title")).toBe("Git: VIKI");
});

test("without a vaultName the vault defaults to 'vault' in the title", () => {
  render(<GitChip vault={{ branch: "main", dirty: false, sha: "abc1234" }} />);
  expect(screen.getByRole("button", { name: /main/ }).getAttribute("title")).toBe("Git: vault");
});

// --- popover rows ---

test("the popover reports the vault's repository, branch, state, HEAD and last commit", () => {
  render(
    <GitChip
      vault={{ branch: "main", dirty: true, sha: "abc1234" }}
      lastCommit={{ sha: "abc1234", time: "19:16" }}
      vaultName="VIKI"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "main · dirty · abc1234" }));
  const dialog = screen.getByRole("dialog", { name: "Git" });
  expect(dlEntries(dialog)).toEqual({
    Repository: "VIKI (vault)",
    Branch: "main",
    State: "dirty",
    HEAD: "abc1234",
    "Last commit": "19:16",
  });
});

test("the popover omits HEAD and Last commit rows when there is nothing to show", () => {
  render(<GitChip vault={{ branch: "main", dirty: false, sha: "" }} />);
  fireEvent.click(screen.getByRole("button", { name: "main · clean" }));
  const dialog = screen.getByRole("dialog", { name: "Git" });
  expect(dlEntries(dialog)).toEqual({
    Repository: "vault (vault)",
    Branch: "main",
    State: "clean",
  });
});

// --- Escape, outside click ---

test("Escape closes the popover and refocuses the chip", () => {
  render(<GitChip vault={{ branch: "main", dirty: false, sha: "abc1234" }} />);
  const button = screen.getByRole("button", { name: "main · clean · abc1234" });
  fireEvent.click(button);
  expect(document.activeElement).not.toBe(button);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(button);
});

test("a mousedown outside the popover closes it", () => {
  render(
    <div>
      <GitChip vault={{ branch: "main", dirty: false, sha: "abc1234" }} />
      <button type="button">elsewhere</button>
    </div>,
  );
  fireEvent.click(screen.getByRole("button", { name: "main · clean · abc1234" }));
  fireEvent.mouseDown(screen.getByText("elsewhere"));
  expect(screen.queryByRole("dialog")).toBeNull();
});
