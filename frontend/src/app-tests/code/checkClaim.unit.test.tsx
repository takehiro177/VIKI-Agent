import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CardLineApi } from "../../clients/code/cardLineApi";
import type { BotsApi } from "../../clients/messaging/botsApi";
import * as botTasks from "../../state/botTasks";
import { fakeDurable } from "../../testDurable";
import {
  bot,
  decideKanbanVault,
  document,
  prepared,
  settled,
  setup,
  writableKanbanShell,
} from "../messaging/botsHarness";

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const CHECK_REF = "kanban/check-me.md";
const CHECK_LINE = "- 2026-11-20 · research · review · this card · ready for review · none";
const CHECK_MODIFIED_S = Math.floor(Date.parse("2026-11-20T10:00:00.000Z") / 1000);
const SOURCE = `---
type: card
status: review
created: 2026-11-19
modified: 2026-11-20
---

## Summary
What: Ship the thing.

## Handoff
${CHECK_LINE}
`;
const VERIFIER_BOT = "00000000-0000-4000-8000-0000000000c1";

function vault() {
  const { vaultApi } = decideKanbanVault(CHECK_REF);
  vaultApi.entries = vi.fn().mockResolvedValue({
    entries: [{ ref: CHECK_REF, title: "Check me", modified: CHECK_MODIFIED_S }],
    partial: false,
    partial_reasons: [],
    omitted: 0,
  });
  vaultApi.metadata = vi.fn().mockImplementation(async (_id, refs: string[]) => ({
    items: refs.map((ref) => ({
      ref,
      state: "ready",
      reason: null,
      read_bytes: 1,
      display_metadata: {
        state: "ready",
        frontmatter_state: "ready",
        heading_state: "absent",
        display_title: "Check me",
        title_source: "title",
        tags: ["owner/research"],
        type: "card",
        status: "review",
      },
    })),
    partial: false,
    partial_reasons: [],
    read_bytes: refs.length,
    omitted: 0,
  }));
  vaultApi.note = vi.fn().mockResolvedValue({ note: { source: SOURCE, sha256: "4".repeat(64) } });
  return vaultApi;
}

function teamList() {
  return vi.fn().mockResolvedValue({
    bots: [
      { ...bot, profile: { ...bot.profile, identity: { ...document.identity, name: "Research" } } },
      {
        ...bot,
        bot_id: VERIFIER_BOT,
        profile_id: "00000000-0000-4000-8000-0000000000c3",
        chat_session_id: "00000000-0000-4000-8000-0000000000c2",
        profile: { ...bot.profile, identity: { ...document.identity, name: "Verifier" } },
      },
    ],
    scheduler: { state: "running", attended: true, paused: false },
  });
}

test("the Verifier's thread opens on its profile as it is now, not as the list read it", async () => {
  const list = teamList();
  const verifier = (await list()).bots[1];
  const app = setup(
    {
      vaultApi: vault(),
      shell: writableKanbanShell(true, { "bots.max_tasks": 5, "decision.enabled": true }),
      durable: fakeDurable(),
    },
    (bots) => {
      bots.list = list;
      bots.get = vi.fn().mockResolvedValue({
        bot: { ...verifier, profile: { ...verifier.profile, revision: 2 } },
        chat_status: { state: "prepared", blockers: [] },
      });
      bots.cardRun = vi.fn().mockResolvedValue({
        run_id: "44444444-4444-4444-8444-444444444444",
        replayed: false,
      });
    },
  );
  app.launch.prepare = vi.fn(async (profileId, _command, sessionId) => ({
    ...prepared,
    profile_id: profileId,
    profile_revision: 2,
    session_id: sessionId,
    draft: { ...prepared.draft, key: sessionId },
  }));
  await settled();
  await waitFor(() => expect(app.launch.prepare).toHaveBeenCalledTimes(1));
  expect(vi.mocked(app.launch.prepare).mock.calls[0]?.[3]).toBe(2);
});

test.each(["blocked", "throws", "started"] as const)(
  "a Verifier claim is given back only if its task thread did not start (%s)",
  async (outcome) => {
    const cardRun = vi.fn<NonNullable<BotsApi["cardRun"]>>().mockResolvedValue({
      run_id: "44444444-4444-4444-8444-444444444444",
      replayed: false,
    });
    const unclaim = vi.fn<CardLineApi["unclaim"]>().mockResolvedValue(true);
    const durable = fakeDurable();
    if (outcome === "throws")
      vi.spyOn(botTasks, "startTaskThreads").mockRejectedValueOnce(new Error("unavailable"));
    const app = setup(
      {
        vaultApi: vault(),
        shell: writableKanbanShell(true, { "bots.max_tasks": 5, "decision.enabled": true }),
        durable,
        cardLineApi: {
          start: vi.fn(),
          publish: vi.fn(),
          release: vi.fn(),
          check: vi.fn(),
          ops: vi.fn(),
          unclaim,
        },
      },
      (bots) => {
        bots.list = teamList();
        bots.cardRun = cardRun;
      },
    );
    app.launch.prepare = vi.fn(async (profileId, _command, sessionId) => ({
      ...prepared,
      profile_id: profileId,
      session_id: sessionId,
      draft: { ...prepared.draft, key: sessionId },
      launchable: outcome === "started",
    }));
    await settled();
    await waitFor(() => expect(cardRun).toHaveBeenCalledTimes(1));
    await settled();
    const claim = cardRun.mock.calls[0]?.[1];
    expect(claim).toMatchObject({ ref: CHECK_REF, kind: "check" });
    if (outcome === "started") {
      await waitFor(() => expect(durable.commands.size).toBe(1));
      expect([...durable.commands.values()][0]?.session_id).toBe(claim?.session_id);
      expect(unclaim).not.toHaveBeenCalled();
    } else {
      if (outcome === "blocked") expect(app.launch.prepare).toHaveBeenCalledTimes(1);
      else expect(botTasks.startTaskThreads).toHaveBeenCalledTimes(1);
      expect(unclaim).toHaveBeenCalledExactlyOnceWith(bot.workspace_id, {
        ref: CHECK_REF,
        session_id: claim?.session_id,
      });
      expect(durable.submissions).toEqual([]);
    }
  },
);
