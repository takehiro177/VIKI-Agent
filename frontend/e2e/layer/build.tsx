/**
 * What the fakes page mounts for each scene: the App's props over fakes, and an `after()` that
 * brings them to life (it must open the fake socket: the app is not ready before that). Runs in
 * the browser only, so nothing here may import `vitest` or a Node API. A builder holds no state
 * outside its own call: the page is new for every scene.
 */
import type { AppProps } from "../../src/App";
import { fakeRest, fakeViki, sessionRow } from "../../src/accept/m3b/fakes";
import type { KeySpec } from "../../src/clients/app/shellApi";
import { createFakeDecisionLoopApi } from "../../src/clients/decisionLoop/fake";
import type { EventMap } from "../../src/protocol";
import { serializeLayout } from "../../src/state/paneFormat";
import { moveTab, openTab, singlePane } from "../../src/state/panes";
import { PANES_STORAGE_KEY } from "../../src/state/usePanes";
import { fakeDurable } from "../../src/testDurable";
import { type FakeShellApi, fakeShellApi, settingsFixture } from "../../src/testShell";
import {
  botApp,
  cardVault,
  chiefBots,
  chiefCards,
  chiefDocument,
  SESSION,
  vaultShell,
} from "./fakes/bots";
import {
  ASKING_CHATS,
  BUSY_CHATS,
  type BusyChat,
  busyAnswers,
  busyRuns,
  busySessions,
  named,
  playBusyChat,
} from "./fakes/busy";
import { codeProps, withCodeProject } from "./fakes/code";
import { contextApi, feeder, frame, limitsApi, makeLive, until } from "./fakes/kit";
import type { SceneId, SceneMeta } from "./scenes";

export type Builder = (meta: SceneMeta) => {
  props: AppProps;
  after?: () => void | Promise<void>;
};

/** A fake shell whose settings carry the scene's theme and font scale and skip onboarding. */
export function settingsFor(meta: SceneMeta): FakeShellApi {
  return fakeShellApi({
    settings: settingsFixture({
      "onboarding.completed": true,
      "appearance.theme": meta.theme,
      "accessibility.font_scale": meta.scale,
    }),
  });
}

const CHAT = "00000000-0000-4000-8000-0000000000a1";

/** The chat in front, one finished turn: the composer sits at the bottom with a message above. */
const composerNarrowScale: Builder = (meta) => {
  window.sessionStorage.setItem("viki.selected", CHAT);
  const { viki, socket } = fakeViki();
  const rest = fakeRest({
    sessions: [sessionRow({ session_id: CHAT, title: "Composer at narrow width" })],
  });
  return {
    props: { viki, rest, durable: fakeDurable(), shell: settingsFor(meta) },
    after() {
      socket.open();
      viki.actions.openSession(CHAT);
      let seq = 0;
      const send = <K extends keyof EventMap>(type: K, data: EventMap[K]) =>
        socket.receive(frame(CHAT, ++seq, type, data));
      send("session.started", {
        model: "sonnet",
        mode: "auto",
        effort: "low",
        commands: [],
        agents: [],
        models: [{ value: "sonnet", label: "Sonnet", description: "" }],
        cli_version: "2.1.259",
        resumed: true,
      });
      send("user.message", { text: "Hello", command: "", at: "2026-12-03T09:50:00.000Z" });
      send("turn.started", { turn_id: "t1" });
      send("text.done", { block_id: "b1", text: "Hello. What shall we do next?" });
      send("turn.done", {
        status: "success",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
        context_percent: null,
        duration_ms: 1000,
      });
    },
  };
};

// An 80-character token with no break opportunity, and a 12-column table.
const LONG_TOKEN = "x".repeat(80);
const COLUMNS = Array.from({ length: 12 }, (_, index) => `Column ${index + 1}`);
const TABLE = [
  `| ${COLUMNS.join(" | ")} |`,
  `| ${COLUMNS.map(() => "---").join(" | ")} |`,
  `| ${COLUMNS.map((_, index) => `cell ${index + 1}`).join(" | ")} |`,
].join("\n");

/** One live chat whose reply holds the long token and the wide table. */
const chat: Builder = (meta) => {
  window.sessionStorage.setItem("viki.selected", CHAT);
  const { viki, socket } = fakeViki();
  const rest = fakeRest({
    sessions: [sessionRow({ session_id: CHAT, title: `Chat at ${meta.viewport.width} px` })],
  });
  return {
    props: { viki, rest, durable: fakeDurable(), shell: settingsFor(meta) },
    after() {
      socket.open();
      viki.actions.openSession(CHAT);
      makeLive(socket, [CHAT]);
      const feed = feeder(socket, CHAT);
      feed.started();
      feed.user("Show me the long token and the table", "2026-12-03T09:50:00.000Z");
      feed.turnStarted();
      feed.done(`Here is the token ${LONG_TOKEN} and the table.\n\n${TABLE}\n`);
      feed.turnDone();
    },
  };
};

/** The App with no chat open: the settings view opens over it by keyboard. */
const settings: Builder = (meta) => {
  const { viki, socket } = fakeViki();
  return {
    props: { viki, rest: fakeRest(), durable: fakeDurable(), shell: settingsFor(meta) },
    after() {
      socket.open();
    },
  };
};

const PANE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PANE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** A finished turn in one chat, its context ring reading `percent`. */
function oneTurn(feed: ReturnType<typeof feeder>, reply: string, percent: number): void {
  feed.started();
  feed.user("Hello", "2026-12-03T09:50:00.000Z");
  feed.turnStarted();
  feed.done(reply);
  feed.turnDone("success", percent);
}

/** Two chats side by side, laid out through the panes' own storage key. */
const panesTwo: Builder = (meta) => {
  const layout = moveTab(openTab(singlePane(), PANE_A), PANE_B, { group: "g1", zone: "right" });
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
  const { viki, socket } = fakeViki();
  const rest = fakeRest({
    sessions: [
      sessionRow({ session_id: PANE_A, title: "Alpha" }),
      sessionRow({ session_id: PANE_B, title: "Beta" }),
    ],
  });
  return {
    props: {
      viki,
      rest,
      durable: fakeDurable(),
      shell: settingsFor(meta),
      // Panes are drawn only where session organisation exists.
      organization: {
        list: async () => [],
        patch: async () => {
          throw new Error("not used by the scene");
        },
        remove: async () => true,
      },
    },
    async after() {
      socket.open();
      // The panes open their chats by themselves once the socket is up.
      const opened = () =>
        new Set(socket.sent.filter((m) => m.type === "session.open").map((m) => m.session_id));
      await until(
        "both panes opened their chat",
        () => opened().has(PANE_A) && opened().has(PANE_B),
      );
      makeLive(socket, [PANE_A, PANE_B]);
      oneTurn(feeder(socket, PANE_A), "Alpha answers here.", 12);
      oneTurn(feeder(socket, PANE_B), "Beta answers here.", 34);
    },
  };
};

/** One live chat, a context client that answers 42 % and a plan-limit reading in the status bar. */
const statusbarMid: Builder = (meta) => {
  window.sessionStorage.setItem("viki.selected", CHAT);
  const { viki, socket } = fakeViki();
  const rest = fakeRest({ sessions: [sessionRow({ session_id: CHAT, title: "Status bar" })] });
  return {
    props: {
      viki,
      rest,
      durable: fakeDurable(),
      shell: settingsFor(meta),
      contextApi: contextApi(42),
      limitsApi: limitsApi(),
    },
    after() {
      socket.open();
      viki.actions.openSession(CHAT);
      makeLive(socket, [CHAT]);
      oneTurn(feeder(socket, CHAT), "The status bar is at the bottom.", 42);
    },
  };
};

/** Chief's chat in front with Home showing its Kanban: Open Chief in the sidebar, as a user does. */
const botHome: Builder = (meta) => {
  const rest = fakeRest({
    sessions: [sessionRow({ session_id: SESSION, title: "Chief", bot: true } as never)],
  });
  const { props, socket } = botApp({
    bots: chiefBots(),
    vaultApi: cardVault(chiefCards()),
    shell: vaultShell({
      "appearance.theme": meta.theme,
      "accessibility.font_scale": meta.scale,
    }),
    rest,
    document: chiefDocument(),
  });
  return {
    props,
    async after() {
      socket.open();
      const open = () => document.querySelector<HTMLElement>('button[aria-label="Open Chief"]');
      await until("the sidebar's Open Chief button", () => open() !== null);
      open()?.click();
      await until("Chief's chat opened", () =>
        socket.sent.some((m) => m.type === "session.open" && m.session_id === SESSION),
      );
      makeLive(socket, [SESSION]);
      oneTurn(feeder(socket, SESSION), "Good morning. Two cards need you.", 42);
    },
  };
};

/** The Bots app with Chief's cards in the vault and no chat open: the scene's steps navigate. */
const botPage: Builder = (meta) => {
  const { props, socket } = botApp({
    bots: chiefBots(),
    vaultApi: cardVault(chiefCards()),
    shell: vaultShell({
      "appearance.theme": meta.theme,
      "accessibility.font_scale": meta.scale,
    }),
    rest: fakeRest(),
    document: chiefDocument(),
  });
  return {
    props,
    after() {
      socket.open();
    },
  };
};

/** The Projects app: the "app" code project and its worktree, no chat open; steps navigate. */
const projectsPage: Builder = (meta) => {
  const shell = vaultShell({
    "appearance.theme": meta.theme,
    "accessibility.font_scale": meta.scale,
  });
  withCodeProject(shell);
  const { viki, socket } = fakeViki();
  return {
    props: { viki, rest: fakeRest(), durable: fakeDurable(), shell, ...codeProps() },
    after() {
      socket.open();
    },
  };
};

const RAIL_WIDTH: KeySpec = {
  scope: "app",
  applies: "now",
  kind: "number",
  allowed: null,
  default: null,
  personal: false,
};

/** `chats` in tabs, the one named `front` on screen, beside `cards` in the vault. On a wide window
 * the user has dragged both sidebars wider. */
function day(
  meta: SceneMeta,
  chats: readonly BusyChat[],
  frontTitle: string,
  { cards = [], ideas = false }: { cards?: ReturnType<typeof chiefCards>; ideas?: boolean } = {},
): ReturnType<Builder> {
  const front = chats.find((chat) => chat.title === frontTitle);
  if (!front) throw new Error(`${meta.id}: no chat in front`);
  const layout = [...chats, front].reduce((tree, chat) => openTab(tree, chat.id), singlePane());
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
  window.sessionStorage.setItem("viki.selected", front.id);
  const wide = window.innerWidth > 2000;
  const decisionApi = createFakeDecisionLoopApi();
  if (!ideas) decisionApi.data.launcher.items = [];
  const { props, socket } = botApp({
    bots: chiefBots(),
    vaultApi: cardVault(cards),
    shell: vaultShell(
      {
        "appearance.theme": meta.theme,
        "accessibility.font_scale": meta.scale,
        ...(wide ? { "layout.left_rail_width": 426, "layout.right_rail_width": 435 } : {}),
      },
      { "layout.left_rail_width": RAIL_WIDTH, "layout.right_rail_width": RAIL_WIDTH },
    ),
    rest: fakeRest({ sessions: busySessions(chats) }),
    document: chiefDocument(),
  });
  return {
    props: {
      ...props,
      durable: busyAnswers(socket, chats, () =>
        decisionApi.requests.flatMap(({ method, args: [event, keys] }) =>
          method === "observe" && event === "shown" ? (keys as string[]) : [],
        ),
      ),
      decisionApi,
      runsApi: busyRuns(chats),
      organization: {
        list: async () => [],
        patch: async () => {
          throw new Error("not used by the scene");
        },
        remove: async () => true,
      },
    },
    async after() {
      socket.open();
      for (const chat of chats) props.viki.actions.openSession(chat.id);
      await until("every tab opened its chat", () =>
        chats.every((chat) =>
          socket.sent.some((m) => m.type === "session.open" && m.session_id === chat.id),
        ),
      );
      makeLive(
        socket,
        chats.map((chat) => chat.id),
      );
      for (const chat of chats) playBusyChat(socket, chat);
    },
  };
}

/** 18 chats, seven things that need the user, and the chat in front working. */
const busyWindow: Builder = (meta) =>
  day(meta, BUSY_CHATS, "Retry only the failed rows", { cards: chiefCards(), ideas: true });

/** One entry per scene; a scene without one fails typecheck. */
export const BUILDERS: Record<SceneId, Builder> = {
  "composer-narrow-scale": composerNarrowScale,
  "chat-narrow": chat,
  "chat-wide": chat,
  "chat-wide-dark": chat,
  "settings-narrow-scale": settings,
  "panes-two": panesTwo,
  "statusbar-mid": statusbarMid,
  "bot-home-rail": botHome,
  "bot-home-drawer": botHome,
  "bot-settings-mcp": botPage,
  kanban: botPage,
  "projects-worktree": projectsPage,
  "busy-window": busyWindow,
  "decision-busy": busyWindow,
  "decision-asking": (meta) => day(meta, ASKING_CHATS, "Tag the 1.4 release"),
  "decision-many": (meta) => {
    const cards = Array.from({ length: 46 }, (_, index) => ({
      ref: `kanban/step-${index + 1}.md`,
      title: `Check step ${index + 1} of the move to the new cloud`,
      status: "review",
      owner: "chief",
      minutes: index + 1,
    }));
    return day(meta, ASKING_CHATS, "Tag the 1.4 release", { cards });
  },
  "decision-one": (meta) => {
    const title = "Move the portal to the new cloud";
    return day(meta, named([[title, "question", 3]]), title);
  },
  "decision-empty": (meta) => {
    const title = "Weekly review draft";
    return day(meta, named([[title, "quiet", 73]]), title);
  },
};
