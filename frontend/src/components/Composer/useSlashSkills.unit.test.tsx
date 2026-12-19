import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { ToolInventory } from "../../clients/conversations/inventoryApi";
import { Composer } from "./Composer";
import type { SkillSource } from "./useSlashSkills";

afterEach(cleanup);

const inventory: ToolInventory = {
  observed_at: null,
  mcp_servers: [],
  mcp_tools: [],
  memory_files: [],
  system_tools: [],
  agents: [],
  skills: [],
  reasons: {},
};

test("the focused pane cancels the previous project's lookup and Escape cancels its own", async () => {
  const pending = Promise.withResolvers<ToolInventory>();
  const load = vi
    .fn<SkillSource["load"]>()
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(inventory);
  const pane = (focused: boolean, projectId: string) => (
    <Composer
      defaultValue="/"
      skillSource={{ load, sessionId: "draft", agent: "codex", projectId }}
      focused={focused}
      running={false}
      onSend={vi.fn()}
      onStop={vi.fn()}
    />
  );
  const { rerender } = render(pane(false, "one"));
  expect(load).not.toHaveBeenCalled();
  rerender(pane(true, "one"));
  rerender(pane(true, "two"));
  expect(load.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(load).toHaveBeenLastCalledWith(
    { sessionId: "draft", agent: "codex", projectId: "two" },
    expect.any(AbortSignal),
  );
  const box = screen.getByRole("textbox");
  fireEvent.keyDown(box, { key: "Escape" });
  expect(load.mock.calls[1]?.[1]?.aborted).toBe(true);
  await act(async () => pending.resolve({ ...inventory, skills: ["old"] }));
  expect(screen.queryByText("/old")).toBeNull();
  fireEvent.change(box, { target: { value: "" } });
  fireEvent.change(box, { target: { value: "/" } });
  await screen.findByText("Could not read skills.");
  fireEvent.keyDown(box, { key: "Escape" });
  fireEvent.change(box, { target: { value: "/filter" } });
  await screen.findByText("No skills returned");
  expect(load).toHaveBeenCalledTimes(4);
});

test("a picked Codex skill can steer a running reply as slash text", async () => {
  const send = vi.fn();
  const load = async () => ({ ...inventory, skills: ["audit"] });
  render(
    <Composer
      defaultValue="/"
      skillSource={{ load, sessionId: "chat", agent: "codex", projectId: undefined }}
      running
      steer
      onSend={send}
      onStop={vi.fn()}
    />,
  );
  const item = await screen.findByText("/audit");
  expect(item.title).toBe("/audit");
  fireEvent.click(item);
  expect(send).not.toHaveBeenCalled();
  await act(async () => fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" }));
  expect(send).toHaveBeenCalledWith("/audit ");
});

test("a picked Claude command cannot steer a running reply", async () => {
  const send = vi.fn();
  const load = async () => ({ ...inventory, skills: ["audit"] });
  render(
    <Composer
      defaultValue="/"
      skillSource={{ load, sessionId: "chat", agent: "claude", projectId: undefined }}
      running
      steer
      onSend={send}
      onStop={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByText("/audit"));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Steer" }).disabled).toBe(true);
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  expect(send).not.toHaveBeenCalled();
});
