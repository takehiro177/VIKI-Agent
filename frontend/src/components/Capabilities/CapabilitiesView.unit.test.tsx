import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { InventoryApi } from "../../clients/conversations/inventoryApi";
import type { NativeAssetsApi } from "../../clients/profiles/nativeAssetsApi";
import { readCss, ruleIn } from "../../testing/css";
import { CapabilitiesView } from "./CapabilitiesView";

const css = readCss(import.meta.url, "CapabilitiesView.css");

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

test("the eyebrow precedes a page-head holding the title and intro", () => {
  render(<CapabilitiesView {...props} />);
  const head = document.querySelector("header.page-head") as HTMLElement;
  expect(head.previousElementSibling?.className).toBe("capabilities-eyebrow");
  expect(head.querySelector("h1.page-title")?.textContent).toBe("Shape what comes next.");
  expect(head.querySelector("p.page-intro")).not.toBeNull();
});

test("the eyebrow is a block with 8px under it, so the page title does not sit flush on the label", () => {
  const rule = ruleIn(css, ".capabilities-eyebrow");
  expect(rule).toMatch(/display:\s*block/);
  expect(rule).toMatch(/margin:\s*0 0 8px/);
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

test("the intro names tools only", () => {
  render(<CapabilitiesView {...props} />);
  expect(document.querySelector("p.page-intro")?.textContent).toBe(
    "Explore your tools for your next session.",
  );
});

test("keyboard wraps tabs, tracks focus and panel association", () => {
  render(<CapabilitiesView {...props} />);
  const skills = screen.getByRole("tab", { name: "Skills" });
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
