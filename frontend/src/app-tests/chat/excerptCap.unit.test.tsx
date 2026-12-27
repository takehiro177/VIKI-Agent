import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import type { ExcerptApi } from "../../state/excerptApi";
import type { VaultApi } from "../../state/vaultApi";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  sessionStorage.clear();
});

const SELECTED = "11111111-1111-4111-8111-111111111111";
const NOTE_REF = "30-knowledge/note.md";
const NOTE_TEXT = "one\ntwo\nthree\n";
const EXCERPT_SHA = "e".repeat(64);
const scanned = (body: Record<string, unknown>): Record<string, unknown> => ({
  ...body,
  partial: false,
  partial_reasons: [],
  omitted: 0,
});

function excerptVaultApi(): VaultApi {
  const pending = () => new Promise<never>(() => {});
  return {
    entries: async () => scanned({ entries: [{ ref: NOTE_REF, title: "note.md" }] }),
    note: async (_id, ref) =>
      scanned({
        note: {
          ref,
          title: ref,
          text: NOTE_TEXT,
          source: NOTE_TEXT,
          sha256: "a".repeat(64),
          frontmatter_error: null,
        },
        resolved_links: [],
      }),
    backlinks: async () => scanned({ backlinks: [] }),
    history: async () => scanned({ commits: [], state: "ready" }),
    bookmarks: async () => ({ bookmarks: [] }),
    addBookmark: pending,
    removeBookmark: pending,
    createNote: pending,
    saveNote: pending,
    recovery: async () => [],
  };
}

const excerpts: ExcerptApi = {
  excerpt: async (_id, ref, start, end) => ({
    part: {
      kind: "vault_excerpt",
      vault_id: FAKE_WORKSPACE_ID,
      ref,
      start_line: start,
      end_line: end,
      sha256: EXCERPT_SHA,
    },
    text: "one",
    block: `[vault excerpt] ${ref}, lines ${start}-${end}\none`,
    block_bytes: 3,
    revision: "r1",
    modified_at: "2026-10-02T00:00:00.000Z",
  }),
};

const nav = () => screen.getByRole("navigation", { name: "Navigation and sessions" });

async function tick(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function attachExcerpt(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByText("Note actions"));
  });
  await tick();
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Attach excerpt" }));
  });
  await tick();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
  });
}

test("70 sends with excerpts are accepted and a later refusal restores a retained excerpt", async () => {
  const service = fakeDurable();
  let quotes = 0;
  const durable: typeof service = {
    ...service,
    saveDraft: async (key, revision, text, attachments, parts) => {
      if (parts?.length) quotes++;
      return service.saveDraft(key, revision, text, attachments, parts);
    },
    listCommands: async () => {
      // The seventh send is the oldest of the last 64 once all 70 are accepted.
      const sent = service.submissions[6];
      if (!sent) return { commands: [], next_after: null };
      const receipt = await service.getCommand(sent.command_id);
      return {
        commands: [{ ...receipt, state: "not_dispatched", reason: "excerpt_stale" }],
        next_after: null,
      };
    },
  };
  const rest = fakeRest({ sessions: [sessionRow({ session_id: SELECTED, title: "Selected" })] });
  const { viki, socket } = fakeViki();
  const shell = fakeShellApi({
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          kind: "vault",
          name: "My notes",
          policy: "ordinary",
          layout: "unknown",
          source: "created",
          aliased: false,
          root_available: true,
        },
        chat_only: false,
        shared_scratch: false,
      },
    }),
    settings: settingsFixture({ "onboarding.completed": true }),
    workspaces: {
      ...listingFixture([workspaceFixture()]),
      active_id: FAKE_WORKSPACE_ID,
      chat_only: false,
    },
  });
  const { container } = render(
    <App
      viki={viki}
      rest={rest}
      durable={durable}
      shell={shell}
      vaultApi={excerptVaultApi()}
      excerpts={excerpts}
    />,
  );
  act(() => socket.open());
  // Real timers until the list arrives, then the test's clock.
  const row = await waitFor(() => {
    const found = container.querySelector<HTMLElement>(`[data-session-id="${SELECTED}"]`);
    if (!found) throw new Error("the list has not arrived");
    return found;
  });
  await act(async () => {
    fireEvent.click(row);
  });
  vi.useFakeTimers();

  let refused: string | null = null;
  for (let i = 1; i <= 70; i++) {
    await act(async () => {
      fireEvent.click(within(nav()).getByRole("button", { name: "Vault" }));
    });
    await tick(300);
    if (!screen.queryByText("Note actions")) {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "note.md" }));
      });
      await tick();
    }
    await attachExcerpt();
    await act(async () => {
      fireEvent.click(within(nav()).getByRole("button", { name: "Chat" }));
    });
    await tick();
    const box = screen.getByLabelText("Message");
    fireEvent.change(box, { target: { value: `quote ${i}` } });
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    await tick();
    const note = document.querySelector(".composer-refusal")?.textContent ?? null;
    if (note?.includes("earlier excerpt sends")) {
      refused = `send #${i}: ${note}`;
      break;
    }
  }
  expect({ refused, submissions: service.submissions.length }).toEqual({
    refused: null,
    submissions: 70,
  });
  expect(quotes).toBe(70);
  expect(screen.queryByLabelText("Excerpts to send")).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByText("Send history", { selector: "summary" }));
  });
  await tick();
  expect(screen.getByLabelText("Excerpts to send").textContent).toContain(NOTE_REF);
  viki.client.close();
}, 240_000);

test("a new message that holds only an excerpt keeps a Draft tab, and a reload asks first", async () => {
  const chips = /^Excerpts (to send|in this draft)$/;
  const { viki, socket } = fakeViki();
  const { container } = render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: [sessionRow({ session_id: SELECTED, title: "Selected" })] })}
      durable={fakeDurable()}
      shell={fakeShellApi({
        capabilities: capabilitiesFixture({
          workspace: {
            active: {
              id: FAKE_WORKSPACE_ID,
              kind: "vault",
              name: "My notes",
              policy: "ordinary",
              layout: "unknown",
              source: "created",
              aliased: false,
              root_available: true,
            },
            chat_only: false,
            shared_scratch: false,
          },
        }),
        settings: settingsFixture({ "onboarding.completed": true }),
        workspaces: {
          ...listingFixture([workspaceFixture()]),
          active_id: FAKE_WORKSPACE_ID,
          chat_only: false,
        },
      })}
      vaultApi={excerptVaultApi()}
      excerpts={excerpts}
      organization={{
        list: async () => [],
        patch: async () => {
          throw new Error("unused");
        },
        remove: async () => true,
      }}
    />,
  );
  act(() => socket.open());
  const row = () =>
    container.querySelector<HTMLElement>(`.sess[data-session-id="${SELECTED}"]`) as HTMLElement;
  await waitFor(() => expect(row()).not.toBeNull());
  vi.useFakeTimers();
  await act(async () => {
    fireEvent.click(within(nav()).getByRole("button", { name: "Vault" }));
  });
  await tick(300);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "note.md" }));
  });
  await tick();
  await attachExcerpt();
  await tick();
  await act(async () => {
    fireEvent.click(within(nav()).getByRole("button", { name: "Chat" }));
  });
  await tick();
  expect(screen.getByLabelText(chips).textContent).toContain(NOTE_REF);
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);

  await act(async () => {
    fireEvent.click(row());
  });
  await tick();
  expect(screen.queryByLabelText(chips)).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("tab", { name: /^Draft 1/ }));
  });
  await tick();
  expect(screen.getByLabelText(chips).textContent).toContain(NOTE_REF);
  viki.client.close();
});
