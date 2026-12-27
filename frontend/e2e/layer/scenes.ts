/**
 * The scenes of the fakes page, as plain data: both the browser (`fakes.tsx`, which picks its
 * builder by id) and the tests (`open.ts`, `screens.test.ts`) read this file, so it imports
 * nothing from `src`. A scene's builder lives in `build.tsx`; add the id here and there.
 */
export type SceneId =
  | "composer-narrow-scale"
  | "chat-narrow"
  | "chat-wide"
  | "chat-wide-dark"
  | "settings-narrow-scale"
  | "panes-two"
  | "statusbar-mid"
  | "bot-home-rail"
  | "bot-home-drawer"
  | "bot-settings-mcp"
  | "kanban"
  | "projects-worktree"
  | "busy-window"
  | "decision-busy"
  | "decision-asking"
  | "decision-many"
  | "decision-one"
  | "decision-empty";

export interface SceneMeta {
  id: SceneId;
  viewport: { width: number; height: number };
  /** Reaches the page only as the fake shell's `appearance.theme` setting. */
  theme: "light" | "dark";
  /** Reaches the page only as the fake shell's `accessibility.font_scale` setting. */
  scale: 1 | 1.5;
  /** CSS selectors that must be visible, and still, before a measurement. */
  expects: readonly string[];
  /** Run in order once the app is ready: `press:<key>`, or a CSS selector that is clicked. */
  steps?: readonly string[];
}

const CHAT_LANDMARKS = ['[data-region="message-column"] table', '[data-region="composer"]'];

const BOT_HOME_LANDMARKS = [
  // The Bot Home region carries its name as an aria-label.
  'section[aria-label="Bot activity"]',
  // A card row from Chief's Kanban: the region holds cards, not only its header.
  'section[aria-label="Bot activity"] .bot-home-row',
];

/** Keyed by id, so an id without meta fails typecheck (as `BUILDERS` does). */
export const SCENES: Record<SceneId, SceneMeta> = {
  "composer-narrow-scale": {
    id: "composer-narrow-scale",
    viewport: { width: 400, height: 800 },
    theme: "light",
    scale: 1.5,
    expects: [
      '[data-region="composer"]',
      // The finished reply: the message column holds the turn, not only the composer under it.
      '[data-region="message-column"] .reply-body',
      // A user can reach message history from the chat header without a row above the box.
      '[data-region="conversation-header"] .header-tools-button',
      '[data-region="composer"] textarea',
    ],
  },
  "chat-narrow": {
    id: "chat-narrow",
    viewport: { width: 400, height: 800 },
    theme: "light",
    scale: 1,
    expects: CHAT_LANDMARKS,
  },
  "chat-wide": {
    id: "chat-wide",
    viewport: { width: 1440, height: 900 },
    theme: "light",
    scale: 1,
    expects: [...CHAT_LANDMARKS, '[data-region="right-rail"]'],
  },
  "chat-wide-dark": {
    id: "chat-wide-dark",
    viewport: { width: 1440, height: 900 },
    theme: "dark",
    scale: 1,
    expects: [...CHAT_LANDMARKS, '[data-region="right-rail"]'],
  },
  "settings-narrow-scale": {
    id: "settings-narrow-scale",
    viewport: { width: 400, height: 800 },
    theme: "light",
    scale: 1.5,
    steps: ["press:Control+Comma"],
    expects: ['[data-region="settings"]'],
  },
  "panes-two": {
    id: "panes-two",
    viewport: { width: 1280, height: 800 },
    theme: "light",
    scale: 1,
    // A split holds the two panes as its first and last cell (a sash sits between them).
    expects: [".pane-cell:first-child .pane", ".pane-cell:last-child .pane"],
  },
  "statusbar-mid": {
    id: "statusbar-mid",
    viewport: { width: 1100, height: 900 },
    theme: "light",
    scale: 1,
    // The context ring is a button in the composer's actions, not in the status bar.
    expects: [
      '[data-region="statusbar"]',
      '[data-region="composer"] button.context-ring',
      // Drawn only once the limits client answered: the reading the scene exists for.
      '[data-region="statusbar"] .statusbar-limit',
    ],
  },
  "bot-home-rail": {
    id: "bot-home-rail",
    viewport: { width: 1440, height: 900 },
    theme: "light",
    scale: 1,
    expects: BOT_HOME_LANDMARKS,
  },
  "bot-home-drawer": {
    id: "bot-home-drawer",
    viewport: { width: 900, height: 900 },
    theme: "light",
    scale: 1,
    steps: ['[data-region="right-rail-toggle"]'],
    expects: [...BOT_HOME_LANDMARKS, '[role="dialog"]'],
  },
  "bot-settings-mcp": {
    id: "bot-settings-mcp",
    viewport: { width: 1440, height: 900 },
    theme: "light",
    scale: 1,
    // The rail's Bots menu, Manage Bots, its "Bot settings" section, the Chief profile, then the
    // MCP section's own-server details.
    steps: [
      'button[aria-label="Add or manage Bots"]',
      '[role="menuitem"]:has-text("Manage Bots")',
      'nav[aria-label="Bots sections"] button:has-text("Bot settings")',
      "button.profile-summary",
      ".bot-mcp-own-details > summary",
    ],
    expects: [
      "details.bot-mcp-own-details[open]",
      // The fake profile's one own server: the list is not the "No servers of its own yet" note.
      ".bot-mcp-own .bot-mcp-own-row",
    ],
  },
  kanban: {
    id: "kanban",
    viewport: { width: 900, height: 900 },
    theme: "light",
    scale: 1,
    steps: ['button.rail-icon[aria-label^="Kanban"]'],
    // A card inside a lane: the lanes also render with `.kanban-empty` beside them and no card.
    expects: [".kanban-page .kanban-lanes", ".kanban-page .kanban-lane .kanban-card"],
  },
  "projects-worktree": {
    id: "projects-worktree",
    viewport: { width: 1000, height: 800 },
    theme: "light",
    scale: 1,
    // The Projects icon, then the worktree's row in the tree; its page opens beside the tree.
    steps: [
      'button.rail-icon[aria-label^="Projects"]',
      "nav.projects-tree button.projects-row-name",
    ],
    expects: [
      "nav.projects-tree",
      "section.worktree-page .worktree-head h2",
      // A row of the tree: the tree holds a project and its worktree, not only its frame.
      "nav.projects-tree li.projects-row",
      // A changed-file row on the page's Changes tab, from the fake review client.
      "section.worktree-page .review-entries .review-entry",
    ],
  },
  // 18 chats in tabs (`live-list.test.ts` opens it at more sizes).
  "busy-window": {
    id: "busy-window",
    viewport: { width: 1440, height: 860 },
    theme: "dark",
    scale: 1,
    expects: [
      '[data-region="left-rail"] .live-now-group[data-group="needs"] [data-kind="card"]',
      ".session-strip .tab-list-button",
      '[data-region="right-rail"] .needs-you',
    ],
  },
  // The Decision page on that day, opened from the right sidebar's Decide
  // (`decision-page.test.ts` uses these five).
  "decision-busy": {
    id: "decision-busy",
    viewport: { width: 1440, height: 860 },
    theme: "light",
    scale: 1,
    steps: ['.needs-you button:has-text("Decide")'],
    expects: [".dqueue-pane .card", ".dqueue-list li:nth-child(7)"],
  },
  // Four chats that ask, one after the other.
  "decision-asking": {
    id: "decision-asking",
    viewport: { width: 1440, height: 860 },
    theme: "dark",
    scale: 1,
    steps: ['.needs-you button:has-text("Decide")'],
    expects: [".dqueue-pane .card", ".dqueue-list li:nth-child(4)"],
  },
  // 50 things that wait, the four chats among them.
  "decision-many": {
    id: "decision-many",
    viewport: { width: 1000, height: 800 },
    theme: "dark",
    scale: 1,
    steps: ['button.rail-icon[aria-label^="Decision"]'],
    expects: [".dqueue-pane .dqueue-line", ".dqueue-list li:nth-child(50)"],
  },
  "decision-one": {
    id: "decision-one",
    viewport: { width: 780, height: 800 },
    theme: "light",
    scale: 1.5,
    steps: ['[data-region="left-rail-toggle"]', 'button.rail-icon[aria-label^="Decision"]'],
    expects: [".dqueue-pane .card", ".dqueue-list li"],
  },
  "decision-empty": {
    id: "decision-empty",
    viewport: { width: 1440, height: 860 },
    theme: "light",
    scale: 1,
    steps: ['button.rail-icon[aria-label^="Decision"]'],
    expects: [".dqueue-empty"],
  },
};
