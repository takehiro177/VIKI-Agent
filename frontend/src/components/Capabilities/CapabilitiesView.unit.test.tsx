import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { InventoryApi } from "../../clients/conversations/inventoryApi";
import type { NativeAssetsApi } from "../../clients/profiles/nativeAssetsApi";
import { CapabilitiesView } from "./CapabilitiesView";

vi.mock("./NativeCapabilities", () => ({ NativeCapabilities: () => <p>Native list</p> }));
vi.mock("./InventoryCapabilities", () => ({
  InventoryCapabilities: ({ category }: { category: string }) => <p>Inventory {category}</p>,
}));
afterEach(cleanup);
const props = {
  nativeApi: {} as NativeAssetsApi,
  inventoryApi: {} as InventoryApi,
  chats: [],
};

test("one plain page title precedes the categories", () => {
  render(<CapabilitiesView {...props} />);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Capabilities");
  expect(document.querySelector(".capabilities-eyebrow")).toBeNull();
});

test("four category panels mount only when visited", () => {
  render(<CapabilitiesView {...props} />);
  expect(screen.getAllByRole("tab").map((node) => node.textContent)).toEqual([
    "Skills",
    "Subagents",
    "Tools",
    "Plugins",
  ]);
  expect(screen.getByText("Native list")).toBeTruthy();
  expect(screen.queryByText("Inventory tools")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Tools" }));
  expect(screen.getByText("Inventory tools")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Plugins" }));
  expect(screen.getByText("Inventory plugins")).toBeTruthy();
});

test("keyboard wraps tabs, tracks focus and panel association", () => {
  render(<CapabilitiesView {...props} />);
  const skills = screen.getByRole("tab", { name: "Skills" });
  for (const tab of screen.getAllByRole("tab")) {
    expect(tab.getAttribute("aria-controls")).toBe(screen.getByRole("tabpanel").id);
  }
  skills.focus();
  fireEvent.keyDown(skills, { key: "ArrowLeft" });
  const plugins = screen.getByRole("tab", { name: "Plugins" });
  expect(document.activeElement).toBe(plugins);
  expect(plugins.getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tabpanel").id).toBe(plugins.getAttribute("aria-controls"));
  fireEvent.keyDown(plugins, { key: "Home" });
  expect(document.activeElement).toBe(skills);
  fireEvent.keyDown(skills, { key: "End" });
  expect(document.activeElement).toBe(plugins);
  fireEvent.keyDown(plugins, { key: "ArrowRight" });
  expect(document.activeElement).toBe(skills);
});

test("missing services give explicit unknown availability", () => {
  render(<CapabilitiesView chats={[]} />);
  expect(
    screen.getByText("Native skill discovery is unavailable in this environment."),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Tools" }));
  expect(screen.getByText("Session inventory is unavailable in this environment.")).toBeTruthy();
});

test("management and browsing move focus to the corresponding tab", () => {
  render(<CapabilitiesView {...props} native={<div>Manage</div>} canManageNative />);
  fireEvent.click(screen.getByRole("tab", { name: "Subagents" }));
  fireEvent.click(screen.getByRole("button", { name: "Browse Skills" }));
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Skills" }));
});

test("a chat whose agent lists nothing is not read, even when it was the last one used", async () => {
  const get = vi.fn(async () => {
    throw new Error("none");
  });
  render(
    <CapabilitiesView
      inventoryApi={{ get }}
      preferredChatId="copilot-chat"
      chats={[
        { sessionId: "codex-chat", agent: "codex", title: "Code" },
        { sessionId: "copilot-chat", agent: "copilot", title: "Pilot" },
      ]}
    />,
  );
  await vi.waitFor(() => expect(get).toHaveBeenCalled());
  expect(get).toHaveBeenCalledExactlyOnceWith("codex-chat", expect.anything());
});

test("with only a Copilot chat running the page is as it is without a chat", () => {
  const get = vi.fn();
  render(
    <CapabilitiesView
      nativeApi={props.nativeApi}
      inventoryApi={{ get }}
      chats={[{ sessionId: "copilot-chat", agent: "copilot", title: "Pilot" }]}
    />,
  );
  expect(screen.getByText("Native list")).toBeTruthy();
  expect(get).not.toHaveBeenCalled();
});
