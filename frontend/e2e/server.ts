/**
 * The real backend, for the end-to-end run: `scripts/e2e_server.py --scratch`, which is the
 * launcher's own assembly minus its window, serving a throwaway vault and home so a test never
 * reads the user's transcripts.
 *
 * Everything awkward lives on the Python side on purpose — the scratch directories, the fake
 * CLI's wiring, the vault it needs to exist at all — so this file only spawns a process and
 * waits for it. The one thing node owns is the token, because the server refuses to start
 * without it and a test is the only thing that may choose one.
 *
 * A scratch run takes a free loopback port (`--port 0`, or the `port` option) and its own scratch
 * folder under `viki-e2e`, so it never meets the user's running app on the product's port and
 * several can run at once. The server prints its port and folder on its ready line; `startServer`
 * returns them, so a test names its own server (`server.origin`, `appUrl(server.port)`,
 * `server.scratch`) instead of assuming one. stop() removes that folder; a later server removes
 * what a killed run left.
 *
 * The product's port, 8765, is fixed with no fallback, and only the live smoke run uses it
 * (`live`: no `--scratch`, no `--port`). That is the one case where the port is checked BEFORE
 * spawning and where someone else's server may already answer, so stop() also waits for the port
 * to go quiet there.
 *
 * Readiness is the ready line plus a request: "listening" is printed only once the port is bound,
 * but it says nothing about the lifespan having finished or whose token the server holds.
 * Polling an authenticated route on the server's own origin settles both. A live run that
 * meets a real launch holding the port gets a 401 to our token, and that is worth saying plainly
 * rather than letting a test drive the user's live app.
 */
import { spawn } from "node:child_process";
// @ts-expect-error e2e/node.d.ts declares only what the harness needs; this is its one file-system use.
import { rm } from "node:fs/promises";
import { TEST_TOKEN } from "./harness";

/** The product's fixed port and origin, which only the live smoke run uses. Not exported: a test
 * names its own server through the `Server` that `startServer` returns, so no scenario can point
 * at the user's running app by a default. */
const PORT = 8765;
const ORIGIN = `http://127.0.0.1:${PORT}`;

/** The repo root, relative to frontend/, which is where vitest runs. PYTHON is resolved
 * against that cwd rather than against ours, which is why it carries no "../". */
const REPO = "..";
const PYTHON = process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python";

export interface Server {
  /** Kills the server, prints what it wrote to stderr and removes its scratch folder. On Windows the launcher's Job object kills its children too; on POSIX
   * each fake CLI exits when its stdin closes with the server. */
  stop(): Promise<void>;
  /** The loopback port the server listens on: the product's 8765 for a live run. */
  port: number;
  /** `http://127.0.0.1:<port>`. */
  origin: string;
  /** The server's own scratch folder, as its ready line gave it; empty for a live run. */
  scratch: string;
}

export interface StartOptions {
  /** A replay script under tests/fixtures/claude, repo-relative. Ignored when `live` is set. */
  fixture?: string;
  /** Make the scratch vault a real git repo with one uncommitted file. The only way to reach
   * anything that talks about uncommitted changes: rails.py runs real git, so with no repo
   * `dirty` is always 0 and the header's git chip has nothing dirty to show. */
  dirty?: boolean;
  /** Serve the running user's own vault, home and real CLI instead of a scratch one. Only the
   * live smoke run passes this: it spends real subscription quota and writes a real transcript. */
  live?: boolean;
  /** Register and select nothing, so the launch is chat-only and the onboarding view is
   * reachable — the shape of a first launch. The scratch vault folder is still created, so a
   * test can still open it as an existing folder. */
  noVault?: boolean;
  /** Leave an unreadable app store behind, so the launch serves the read-only recovery shell
   * instead of the app: no socket, no sessions, no rails, no data routes. */
  damagedStore?: boolean;
  /** Report git ready, so a code folder's Git routes (changes, diff, search) run real git instead
   * of answering 503 `git_unavailable`. The workspace service's identity probes stay off. */
  git?: boolean;
  /** Install fake dictation models and run the scripted voice worker (`--voice`, with scratch). */
  voice?: boolean;
  /** Bootstrap an ordinary scratch vault for Bot tests with a repository synthetic fixture. */
  bots?: boolean;
  /** With `bots`: bootstrap the Start with VIKI template, so the vault holds the Kanban pack. */
  team?: boolean;
  /** Run a synthetic Codex app-server against the ordinary scratch vault created by bots. */
  codex?: boolean;
  /** Play this script (tests/fake_acp.py) as GitHub Copilot in the same vault. */
  copilot?: Record<string, unknown>;
  /** Use the reviewed CLI version for a synthetic model connection fixture. */
  modelConnections?: boolean;
  /** A scratch run's loopback port; a free one is taken when omitted. Never with `live`, and
   * never the product's 8765. */
  port?: number;
  timeoutMs?: number;
}

export async function startServer({
  fixture,
  dirty = false,
  live = false,
  noVault = false,
  damagedStore = false,
  git = false,
  voice = false,
  bots = false,
  team = false,
  codex = false,
  copilot,
  modelConnections = false,
  port: requestedPort,
  timeoutMs = 30_000,
}: StartOptions): Promise<Server> {
  if (bots && live) throw new Error("Bot tests require scratch mode; live + bots is refused.");
  if (team && !bots) throw new Error("Team vaults need bots mode.");
  if (codex && !bots) throw new Error("Synthetic Codex needs the ordinary Bot test vault.");
  if (copilot && !bots) throw new Error("Synthetic Copilot needs the ordinary Bot test vault.");
  if (modelConnections && (live || !fixture))
    throw new Error("Model connection tests require scratch mode and a synthetic fixture.");
  if (live && requestedPort !== undefined)
    throw new Error("A live run serves the product's port; it takes no port option.");
  if (
    requestedPort !== undefined &&
    (!Number.isInteger(requestedPort) || requestedPort < 1 || requestedPort > 65_535)
  )
    throw new Error(`Not a port: ${requestedPort}.`);
  if (requestedPort === PORT)
    throw new Error(`Port ${PORT} is the product's; only a live run uses it.`);
  // A live run is the one case with a fixed port, so nothing may be answering before we spawn.
  // A run starts a server per test file, so a previous one that outlived its stop() would
  // otherwise be adopted here: its 200 looks exactly like ours, the child we just spawned would
  // fail to bind and die unnoticed, and the test would drive the PREVIOUS file's fixture and fail
  // with something that reads like a UI bug. The port is fixed with no fallback (hard rule 7), so
  // "free before we start" is the only thing that makes a later 200 proof of our own server. A
  // scratch run owns its port by construction: the server bound it before it printed the ready
  // line, and nothing probes a port nobody listens on, which takes about 2 s on Windows.
  if (live) {
    const before = await probe(ORIGIN, damagedStore);
    if (before !== 0) {
      throw new Error(
        `Port ${PORT} is already serving (${before === 401 ? "someone else's VIKI" : "an earlier e2e server that did not exit"}) — ` +
          `close VIKI Agent, or let the previous test file's stop() finish, and run again.`,
      );
    }
  }
  const args = live
    ? ["scripts/e2e_server.py"]
    : [
        "scripts/e2e_server.py",
        "--scratch",
        "--port",
        String(requestedPort ?? 0),
        ...(dirty ? ["--dirty"] : []),
        ...(noVault ? ["--no-vault"] : []),
        ...(damagedStore ? ["--damaged-store"] : []),
        ...(git ? ["--git"] : []),
        ...(voice ? ["--voice"] : []),
        ...(bots ? ["--bots"] : []),
        ...(team ? ["--bots-team"] : []),
        ...(codex ? ["--codex"] : []),
        ...(copilot ? ["--copilot", JSON.stringify(copilot)] : []),
        ...(modelConnections ? ["--model-connections"] : []),
        "--fixture",
        fixture ?? "",
      ];
  const child = spawn(PYTHON, args, {
    cwd: REPO,
    env: { ...process.env, VIKI_TEST_TOKEN: TEST_TOKEN, PYTHONUTF8: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  let stdout = "";
  let stderr = "";
  let exited: number | null | undefined;
  child.stdout?.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  child.on("exit", (code) => {
    exited = code;
  });

  // A live run is the product's own port, with no scratch folder; a scratch run learns its port
  // and folder from the ready line, below.
  let port = PORT;
  let origin = ORIGIN;
  let scratch = "";

  const stop = async (): Promise<void> => {
    child.kill();
    // Wait for the process. Ten seconds is far longer than a kill takes.
    for (let i = 0; i < 100 && exited === undefined; i++) await sleep(100);
    // The only record of what the server refused; the live smoke run keeps its output as it was.
    if (!live && stderr.trim() !== "")
      console.error(`e2e server stderr (${fixture || "no fixture"}):\n${stderr.trimEnd()}`);
    if (!live) {
      // No other file will ever use this port, so there is no port to wait on. Only the folder
      // the ready line gave is removed. Windows releases the killed server's file handles a
      // moment after the exit, hence the retries; a failure is left for the next server, which
      // removes the folders of ports nobody holds.
      if (scratch !== "") {
        await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
          () => {},
        );
      }
      return;
    }
    // Wait for the port to go quiet. The exit alone is not enough: the next file's startServer
    // treats any 200 as its own server, so a socket still accepting here would be adopted there.
    // If it is still answering after ten seconds, the next file would fail confusingly, so fail
    // here where the cause is visible.
    for (let i = 0; i < 100; i++) {
      if ((await probe(origin, damagedStore)) === 0) return;
      await sleep(100);
    }
    throw new Error(`the e2e server on ${origin} did not stop answering after being killed`);
  };

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited !== undefined) {
      throw new Error(`e2e server exited with ${exited} before serving\n${stderr}`);
    }
    if (!live && scratch === "") {
      // A scratch server prints the line once it has bound its port.
      const ready = /^listening (\{.*\})\r?\n/m.exec(stdout);
      if (ready === null) {
        await sleep(50);
        continue;
      }
      const given = readyLine(ready[1] ?? "");
      if (given === null) {
        await stop().catch(() => {});
        throw new Error(`e2e server printed an unusable ready line: ${ready[0].trim()}`);
      }
      port = given.port;
      origin = `http://127.0.0.1:${port}`;
      scratch = given.scratch;
    }
    const status = await probe(origin, damagedStore);
    if (status === 200) return { stop, port, origin, scratch };
    if (status === 401 && live) {
      await stop().catch(() => {});
      throw new Error(
        `Something else is already serving ${ORIGIN} and it is not this harness — close ` +
          `VIKI Agent (or whatever holds port ${PORT}) and run the end-to-end suite again.`,
      );
    }
    await sleep(150);
  }
  await stop().catch(() => {});
  throw new Error(`e2e server did not answer within ${timeoutMs}ms\n${stderr}`);
}

/** The port and scratch folder a scratch server's ready line gives, or null when the line is not
 * usable. stop() removes the folder, so only the server's own is accepted: `viki-e2e/<port>`. */
function readyLine(json: string): { port: number; scratch: string } | null {
  let given: { port?: unknown; scratch?: unknown };
  try {
    given = JSON.parse(json) as { port?: unknown; scratch?: unknown };
  } catch {
    return null;
  }
  const { port, scratch } = given;
  if (typeof port !== "number" || typeof scratch !== "string") return null;
  const [parent, name] = scratch.split(/[\\/]/).slice(-2);
  return parent === "viki-e2e" && name === String(port) ? { port, scratch } : null;
}

/** 200 = ours, 401 = someone else's, 0 = nothing listening yet.
 *
 * `/api/rails` answers in both modes: with no vault it is served against the scratch working
 * directory the launch resolved for itself, exactly as a first launch does. */
async function probe(origin: string, recovery = false): Promise<number> {
  try {
    // A recovery app mounts no rails route; capabilities is the one authenticated read both
    // shells answer, so the "is it ours" question stays the same question in both modes.
    const response = await fetch(`${origin}${recovery ? "/api/v2/capabilities" : "/api/rails"}`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      // A harness that binds but then stalls would hold fetch open past the start deadline.
      signal: AbortSignal.timeout(2_000),
    });
    return response.status;
  } catch {
    return 0;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
