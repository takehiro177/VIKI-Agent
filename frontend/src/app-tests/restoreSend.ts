import { act, fireEvent, screen } from "@testing-library/react";
import type { VaultExcerptPart } from "../state/excerptApi";
import { FAKE_GENERATION, type FakeDurable } from "../testDurable";

/** Simulate recovery of a previous send without relying on draft UI. */
export async function restoreSend(
  durable: FakeDurable,
  text: string,
  parts?: readonly VaultExcerptPart[],
): Promise<void> {
  const id = "33333333-3333-4333-8333-333333333333";
  const at = "2026-09-14T00:00:00.000Z";
  durable.commands.set(id, {
    command_id: id,
    session_id: "77777777-7777-4777-8777-777777777777",
    generation: FAKE_GENERATION,
    draft_revision: 1,
    state: "accepted",
    reason: "",
    created_at: at,
    updated_at: at,
    bytes: new TextEncoder().encode(text).length,
    text,
    ...(parts ? { parts } : {}),
  });
  await act(async () =>
    fireEvent.click(
      screen.getByRole("button", { name: /^(Send history|Find, select and export)/ }),
    ),
  );
  const panel = screen.getByText("Send history", { selector: "summary" }).closest("details");
  if (!panel) throw new Error("Send history missing");
  panel.open = true;
  await act(async () => fireEvent(panel, new Event("toggle")));
  const restore = await screen.findByLabelText(`Restore text from send ${id}`);
  await act(async () => fireEvent.click(restore));
}
