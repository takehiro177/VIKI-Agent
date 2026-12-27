import { act, fireEvent, screen } from "@testing-library/react";

/** Opens Approvals as a user does: Decide under Needs you, then Open Approvals on the page. */
export async function openApprovals(): Promise<HTMLElement> {
  for (const name of ["Decide", "Open Approvals"]) {
    const button = await screen.findByRole("button", { name });
    await act(async () => void fireEvent.click(button));
  }
  return screen.findByRole("dialog", { name: "Approvals" });
}
