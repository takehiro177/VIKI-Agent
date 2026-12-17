import { expect, test } from "vitest";
import { workspaceFixture } from "../../../src/testShell";
import { appUrl, launchEdge } from "../../harness";
import { startServer } from "../../server";
import { navigateSidebar } from "../../sidebar-navigation";

test("the Bot task header shows its worktree PR and title at narrow width", async () => {
  const server = await startServer({
    bots: true,
    fixture: "tests/fixtures/claude/text-two-turns.jsonl",
  });
  const browser = await launchEdge();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const project = crypto.randomUUID();
    const tree = crypto.randomUUID();
    const stamp = "2026-12-05T12:00:00.000Z";
    const title = "Repair search and verify results across every project and archive for PR #41";
    const branch = "viki/repair-search";
    // Keep the real scratch Bot and session. Only the project's worktree and PR are synthetic.
    let task: { vault_id: string; session_ids: string[] } | undefined;
    await page.route("**/api/v2/profiles/*/start-preview", async (route) => {
      const { workspace_id, session_id } = route.request().postDataJSON();
      task = { vault_id: workspace_id, session_ids: [session_id] };
      await route.continue();
    });
    await page.route("**/api/v2/workspaces", async (route) => {
      const response = await route.fetch();
      const listing = await response.json();
      listing.workspaces.push(
        workspaceFixture({ workspace_id: project, kind: "code", name: "Demo", root: "C:/demo" }),
      );
      await route.fulfill({ response, json: listing });
    });
    await page.route("**/api/v2/worktrees", (route) =>
      route.fulfill({
        json: {
          truncated: false,
          worktrees: task
            ? [
                {
                  worktree_id: tree,
                  workspace_id: project,
                  branch,
                  base_oid: "a".repeat(40),
                  path: "C:/demo-copy",
                  state: "ready",
                  created_at: stamp,
                  updated_at: stamp,
                  origin: "bot",
                  card: { vault_id: task.vault_id, ref: `kanban/${title}.md` },
                  bot_copy: {
                    kind: "task",
                    bot_name: "Chief",
                    title: null,
                    released: false,
                    tasks: task,
                  },
                },
              ]
            : [],
        },
      }),
    );
    await page.route(`**/api/v2/code/${project}/pulls`, (route) =>
      route.fulfill({
        json: {
          workspace_id: project,
          worktrees: [
            {
              worktree_id: tree,
              head_matches: true,
              others: [],
              pull: {
                number: 41,
                title: "Synthetic change",
                url: new URL("demo/sample/pull/41", "https://github.com").href,
                state: "OPEN",
                is_draft: false,
                head_ref_name: branch,
                head_ref_oid: "a".repeat(40),
                checks: [],
                review_decision: null,
                updated_at: null,
              },
            },
          ],
        },
      }),
    );
    await page.goto(appUrl(server.port));
    await navigateSidebar(page, "Bots");
    await page.getByRole("button", { name: "Chief", exact: true }).click();
    await page.getByRole("button", { name: "Open conversation", exact: true }).click();
    await page
      .getByRole("region", { name: "Bot activity" })
      .getByRole("button", { name: "Settings for Chief", exact: true })
      .click();
    await page.getByRole("button", { name: "New task thread", exact: true }).click();
    const bar = page.getByRole("navigation", { name: "Bot chat" });
    await bar.getByText(/Repair search/).waitFor();
    await page.setViewportSize({ width: 400, height: 760 });
    const badge = bar.getByText("PR #41", { exact: true });
    await badge.waitFor();
    expect(
      await badge.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return (
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          rect.top >= 0 &&
          rect.bottom <= innerHeight &&
          el.scrollWidth <= el.clientWidth
        );
      }),
    ).toBe(true);
    expect(await bar.locator(".bot-chat-task").getAttribute("title")).toBe(title);
    expect((await bar.textContent())?.match(/PR #41/g)).toHaveLength(1);
    expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally {
    await browser.close();
    await server.stop();
  }
});
