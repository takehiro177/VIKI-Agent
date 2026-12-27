import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BotRow } from "../../clients/messaging/botsApi";
import { ProfileApiError, type ProfileDefinition } from "../../clients/profiles/profileApi";
import { TEAM } from "../Bots/team";
import { TeamTextCard } from "./TeamTextCard";

afterEach(cleanup);

const [chief, ops, research] = TEAM.filter((seat) => seat.starter && seat.profileId) as [
  (typeof TEAM)[number],
  (typeof TEAM)[number],
  (typeof TEAM)[number],
];

function bot(seat: (typeof TEAM)[number], archived = false): BotRow {
  return {
    bot_id: `bot-${seat.seat}`,
    profile_id: seat.profileId as string,
    profile: { revision: 1, archived, identity: { name: seat.name } },
  } as BotRow;
}

function definition(
  seat: (typeof TEAM)[number],
  over: { purpose?: string; instructions?: string; revision?: number } = {},
): ProfileDefinition {
  const starter = seat.starter as NonNullable<typeof seat.starter>;
  return {
    profile_id: seat.profileId,
    revision: over.revision ?? 1,
    archived: false,
    document: {
      identity: { name: seat.name, purpose: over.purpose ?? starter.purpose, accent: "blue" },
      instructions: over.instructions ?? starter.instructions,
      runtime: { provider: "claude", model: "opus", effort: "high" },
    },
  } as unknown as ProfileDefinition;
}

function apiOf(defs: ProfileDefinition[]) {
  return {
    get: vi.fn(async (id: string) => defs.find((d) => d.profile_id === id) as ProfileDefinition),
    revise: vi.fn().mockResolvedValue({ profile_id: "x", revision: 2, state_revision: 1 }),
  };
}

test("shows the saved seat name before updating the same profile to Verifier", async () => {
  const seat = TEAM.find((member) => member.seat === "verifier");
  if (!seat) throw new Error("missing Verifier");
  // The Bot list can be older than the full profile read on this page.
  const previous = { ...seat, name: "Checker" };
  const api = apiOf([definition(previous)]);
  render(<TeamTextCard bots={[bot(seat)]} profileApi={api} />);
  const rename = await screen.findByRole("checkbox", {
    name: `Rename ${previous.name} to Verifier and update its text`,
  });
  expect(screen.getByText(/any name change shown below/i)).toBeTruthy();
  fireEvent.click(rename);
  fireEvent.click(screen.getByRole("button", { name: "Update all" }));
  await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
  expect(api.revise).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Update all" }));
  await waitFor(() => expect(api.revise).toHaveBeenCalledTimes(1));
  expect(api.revise).toHaveBeenCalledWith(
    seat.profileId,
    expect.stringMatching(/^[0-9a-f-]{36}$/),
    1,
    definition(seat).document,
  );
});

test("a custom name on the Verifier profile survives a text update", async () => {
  const seat = TEAM.find((member) => member.seat === "verifier");
  if (!seat) throw new Error("missing Verifier");
  const custom = { ...seat, name: "My reviewer" };
  const api = apiOf([definition(custom, { instructions: "old" })]);
  render(<TeamTextCard bots={[bot(custom)]} profileApi={api} />);
  expect(await screen.findByRole("checkbox", { name: custom.name })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Update all" }));
  await waitFor(() => expect(api.revise).toHaveBeenCalledTimes(1));
  expect(api.revise.mock.calls[0]?.[3]).toEqual(definition(custom).document);
});

test("lists only differing seats; Update all revises only purpose and instructions", async () => {
  const api = apiOf([
    definition(chief, { purpose: "old", instructions: "old" }),
    definition(ops),
    definition(research, { instructions: "old" }),
  ]);
  render(<TeamTextCard bots={[bot(chief), bot(ops), bot(research)]} profileApi={api} />);
  expect(await screen.findByText("New team text is ready for 2 Bots.")).toBeTruthy();
  expect(screen.getByText(chief.name)).toBeTruthy();
  expect(screen.queryByText(ops.name)).toBeNull();
  expect(screen.queryByRole("button", { name: "Compare" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: research.name }));
  fireEvent.click(screen.getByRole("button", { name: "Update all" }));
  expect(await screen.findByText("Updated 1 Bot.")).toBeTruthy();
  expect(api.revise).toHaveBeenCalledTimes(1);
  expect(api.revise).toHaveBeenCalledWith(
    chief.profileId,
    expect.stringMatching(/^[0-9a-f-]{36}$/),
    1,
    {
      ...definition(chief).document,
      identity: { name: chief.name, purpose: chief.starter?.purpose, accent: "blue" },
      instructions: chief.starter?.instructions,
    },
  );
});

test("a moved revision or a conflict is skipped and the loop goes on", async () => {
  const defs = [
    definition(chief, { purpose: "old" }),
    definition(ops, { purpose: "old" }),
    definition(research, { purpose: "old" }),
  ];
  const api = apiOf(defs);
  render(<TeamTextCard bots={[bot(chief), bot(ops), bot(research)]} profileApi={api} />);
  await screen.findByText("New team text is ready for 3 Bots.");
  defs[0] = definition(chief, { purpose: "old", revision: 2 });
  api.revise.mockImplementation(async (id: string) => {
    if (id === ops.profileId) throw new ProfileApiError(409, "conflict");
    return { profile_id: id, revision: 2, state_revision: 1 };
  });
  fireEvent.click(screen.getByRole("button", { name: "Update all" }));
  expect(await screen.findByText("Updated 1 Bot.")).toBeTruthy();
  expect(
    screen.getByText(`${chief.name} changed since this page read it. Open it to compare.`),
  ).toBeTruthy();
  expect(
    screen.getByText(`${ops.name} changed since this page read it. Open it to compare.`),
  ).toBeTruthy();
  expect(api.revise.mock.calls.map((call) => call[0])).toEqual([ops.profileId, research.profileId]);
});

test.each([
  ["saved all the same", true, "Updated 1 Bot."],
  ["not saved", false, `No answer came for ${chief.name}. The list shows what is there now.`],
])("an update with no answer that was %s says so", async (_name, stored, words) => {
  const defs = [definition(chief, { purpose: "old" })];
  const api = apiOf(defs);
  api.revise.mockImplementation(async () => {
    if (stored) defs[0] = definition(chief, { revision: 2 });
    throw new ProfileApiError(408, "intake_timeout");
  });
  render(<TeamTextCard bots={[bot(chief)]} profileApi={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "Update all" }));
  expect(await screen.findByText(words)).toBeTruthy();
  expect(screen.queryByText(/Couldn't update/)).toBeNull();
});

test("another error says it could not update that Bot; Compare opens the profile", async () => {
  const api = apiOf([definition(chief, { purpose: "old" })]);
  api.revise.mockRejectedValue(new Error("x"));
  const onOpenProfile = vi.fn();
  render(<TeamTextCard bots={[bot(chief)]} profileApi={api} onOpenProfile={onOpenProfile} />);
  fireEvent.click(await screen.findByRole("button", { name: "Compare" }));
  expect(onOpenProfile).toHaveBeenCalledWith(chief.profileId);
  expect(screen.getByText("New team text is ready for 1 Bot.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Update all" }));
  expect(await screen.findByText(`Couldn't update ${chief.name}.`)).toBeTruthy();
  expect(screen.getByText("Updated 0 Bots.")).toBeTruthy();
});

test("nothing shows when no seat differs, a profile is archived, or a read fails", async () => {
  const same = apiOf([definition(chief)]);
  const { container } = render(<TeamTextCard bots={[bot(chief)]} profileApi={same} />);
  await waitFor(() => expect(same.get).toHaveBeenCalled());
  expect(container.textContent).toBe("");
  cleanup();
  const old = apiOf([definition(chief, { purpose: "old" })]);
  const archived = render(<TeamTextCard bots={[bot(chief, true)]} profileApi={old} />);
  await Promise.resolve();
  expect(old.get).not.toHaveBeenCalled();
  expect(archived.container.textContent).toBe("");
  cleanup();
  const failing = { ...apiOf([]), get: vi.fn().mockRejectedValue(new Error("x")) };
  const failed = render(<TeamTextCard bots={[bot(chief), bot(ops)]} profileApi={failing} />);
  await waitFor(() => expect(failing.get).toHaveBeenCalled());
  expect(failed.container.textContent).toBe("");
});
