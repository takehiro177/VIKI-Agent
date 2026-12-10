import { describe, expect, it } from "vitest";
import { CARD_LINE_REFUSALS } from "../clients/code/cardLineApi";
import { en } from "./index";
import { tf } from "./t";

const words = en as Record<string, string | undefined>;

describe("kanban card-line words", () => {
  it("name the Start and Publish buttons and the waiting publish", () => {
    expect(en["kanban.card.start"]).toBe("Start");
    expect(en["kanban.card.publish"]).toBe("Publish");
    expect(en["kanban.card.publish_waiting"]).toBe("A publish is waiting");
  });

  it("show branch, base, title and the 12-hex commit in the Publish confirm", () => {
    const text = tf("kanban.publish.confirm", {
      branch: "viki/bot-20261205-a1b2c3",
      base: "main",
      title: "Fix login",
      commit: "0123456789ab",
    });
    expect(text).toBe(
      'Push viki/bot-20261205-a1b2c3 and open a draft pull request into main on GitHub, titled "Fix login", at commit 0123456789ab? Anyone who can see the repository can see it.',
    );
  });

  it("word a Publish timeout as maybe gone through", () => {
    expect(en["kanban.publish.timeout"]).toBe(
      "No answer came. The push or the pull request may have gone through; refresh the card to see.",
    );
  });

  it("word a refused Publish title apart from the generic line", () => {
    expect(en["kanban.publish.title_invalid"]).toBe(
      "This card's title can't be a pull request title. Keep it to 256 characters or fewer, with no hidden characters, then try again.",
    );
  });

  it("word every reason Start can be refused", () => {
    for (const reason of ["several_projects", "no_owner", "open_bots"]) {
      expect(words[`kanban.start.${reason}`], reason).toBeTruthy();
    }
    for (const gone of [
      "kanban.start.no_project",
      "kanban.start.no_project_no_seat_bot",
      "kanban.start.not_granted",
      "kanban.start.no_project_no_bot_project",
      "kanban.start.open_bot_settings",
      "kanban.refusal.not_granted",
      "kanban.refusal.card_ungranted",
    ]) {
      expect(words[gone], gone).toBeUndefined();
    }
    expect(en["kanban.check.ungranted"]).toBe(
      "This card's project isn't trusted any more, or was removed from VIKI Agent.",
    );
  });

  it("word every card-line refusal code in the kanban or the projects catalog", () => {
    for (const code of CARD_LINE_REFUSALS) {
      const word = words[`kanban.refusal.${code}`] ?? words[`projects.refusal.${code}`];
      expect(word, code).toBeTruthy();
    }
    expect(en["kanban.refusal.other"]).toBeTruthy();
  });

  it("word the codes Start and Publish can answer that had no words", () => {
    for (const code of [
      "card_worktree_stuck",
      "card_cleaning",
      "not_repository",
      "limit",
      "untrusted",
      "missing",
      "folder_busy",
      "failed",
      "git_settings_changed",
      "git_settings_unavailable",
      "baseline_changed",
      "vault_not_ordinary",
      "vault_unavailable",
      "card_not_found",
      "invalid_input",
      "main_chat",
      "push_unknown",
      "card_line",
    ]) {
      expect(CARD_LINE_REFUSALS.includes(code as never) || code === "card_line", code).toBe(true);
      expect(words[`kanban.refusal.${code}`], code).toBeTruthy();
    }
    expect(en["kanban.refusal.card_worktree_stuck"]).toBe(
      "This card's worktree couldn't be made. Remove it in Projects, then Start again.",
    );
    expect(en["kanban.refusal.card_line"]).toBe(
      "This card's work runs in its own worktree. Use Start on the card.",
    );
    expect(en["kanban.refusal.card_cleaning"]).toBe(
      "This card's earlier worktree is still being cleaned up.",
    );
  });

  it("word the vault switch refusal", () => {
    expect(CARD_LINE_REFUSALS).toContain("auto_vault_off");
    expect(en["kanban.refusal.auto_vault_off"]).toBe(
      "This vault doesn't let its Bots work on their own.",
    );
  });

  it("word the hand-off notes and the seat and budget refusals", () => {
    expect(tf("kanban.card.waiting", { card: "Write the brief" })).toBe(
      "Waiting for Write the brief",
    );
    expect(tf("kanban.card.handed", { bot: "Writer" })).toBe("Handed to Writer");
    expect(CARD_LINE_REFUSALS).toContain("card_seat");
    expect(CARD_LINE_REFUSALS).toContain("auto_budget");
    expect(en["kanban.refusal.card_seat"]).toBe(
      "This card's code stays with the Bot whose worktree it uses, so it waits for your Start.",
    );
    expect(en["kanban.refusal.auto_budget"]).toBe(
      "This card has started 8 times, so it waits for your Start.",
    );
  });

  it("word the hand-off and wait-over wake texts, with and without a project", () => {
    const tail = "{check}\n{card}";
    const handed =
      "Kanban: another seat handed you a card. Load /kanban, then continue the card named on the next line, a JSON string, from its newest Handoff line.";
    const waited =
      "Kanban: the cards your card waited for are ready. Load /kanban, read each card its waits line names, then continue the card named on the next line, a JSON string.";
    const worktree =
      "Work only in the worktree this chat names; commit on its branch. Never push or open a pull request; VIKI Agent publishes from the card.";
    const plain = "It has no project: work in this vault.";
    expect(en["kanban.wake.handoff_thread"]).toBe(`${handed} ${worktree} ${tail}`);
    expect(en["kanban.wake.handoff_plain_thread"]).toBe(`${handed} ${plain} ${tail}`);
    expect(en["kanban.wake.wait_over_thread"]).toBe(`${waited} ${worktree} ${tail}`);
    expect(en["kanban.wake.wait_over_plain_thread"]).toBe(`${waited} ${plain} ${tail}`);
  });

  it("word a code only once, so the two catalogs never disagree", () => {
    for (const code of CARD_LINE_REFUSALS) {
      expect(
        words[`kanban.refusal.${code}`] !== undefined &&
          words[`projects.refusal.${code}`] !== undefined,
        code,
      ).toBe(false);
    }
  });
});
