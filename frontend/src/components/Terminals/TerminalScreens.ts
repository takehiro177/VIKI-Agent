/**
 * One xterm `Terminal` per terminal id, created once and kept alive across view switches: moving
 * a terminal between a split layout, a maximized pane and back never recreates it or loses its
 * scrollback. `unmount` reparents the terminal's DOM into a single hidden holder under
 * `document.body` instead of destroying it; `mount` reparents it back into the caller's `host`.
 * Only `dispose` actually tears a terminal down.
 *
 * jsdom cannot render xterm, so the `create` factory is the test seam: production code relies on
 * the default, which constructs a real `Terminal`; tests pass a fake that implements just enough
 * of xterm's surface to exercise this module's own logic.
 */
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { type ITerminalOptions, Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { isMac } from "../../platform";
import { MAX_COLS, MAX_ROWS } from "../../state/terminalProtocol";
import { type TerminalStreams, validTerminalSize } from "../../state/terminalStreams";
import { isComposingKeydown } from "../Composer/ime";
import { isAppChord } from "./appKeys";
import { readTerminalTheme } from "./terminalTheme";

export interface TerminalScreensOptions {
  fontSize: number;
  /** Set only on Windows; turns on xterm's ConPTY resize heuristics. */
  windowsBuild?: number;
  /** Opens a link found in terminal output; called only for an http(s) URI. */
  openUrl: (uri: string) => void;
}

/** The test seam: production code relies on the default, tests pass a fake `Terminal` factory. */
type CreateTerminal = (options: ITerminalOptions) => Terminal;

interface Screen {
  readonly term: Terminal;
  readonly holder: HTMLElement;
  readonly fit: FitAddon;
  readonly detach: () => void;
  fitFrame: number | null;
}

/** `fit`'s resize-and-recheck loop stops once a frame finds nothing to change, but never runs
 * longer than this many `proposeDimensions` calls, in case the size never settles. */
const MAX_FIT_FRAMES = 8;

/** The size the holder's box fits, held to what the server takes: it drops a larger one. */
function proposedSize(fit: FitAddon): { cols: number; rows: number } | undefined {
  const size = fit.proposeDimensions();
  return size && { cols: Math.min(size.cols, MAX_COLS), rows: Math.min(size.rows, MAX_ROWS) };
}

/** A link's scheme, or `null` for text xterm's own link matcher fed it that `new URL` rejects. */
function linkProtocol(uri: string): string | null {
  try {
    return new URL(uri).protocol;
  } catch {
    return null;
  }
}

export class TerminalScreens {
  private readonly streams: TerminalStreams;
  private readonly openUrl: (uri: string) => void;
  private readonly windowsBuild: number | undefined;
  private readonly create: CreateTerminal;
  /** Every unmounted screen's holder lives here instead of being destroyed, so its xterm instance
   * keeps its state (scrollback, cursor) and `applyTheme`/`setFontSize` still reach it. */
  private readonly park: HTMLElement;
  private readonly screens = new Map<string, Screen>();
  private fontSize: number;

  constructor(
    streams: TerminalStreams,
    options: TerminalScreensOptions,
    create: CreateTerminal = (termOptions) => new Terminal(termOptions),
  ) {
    this.streams = streams;
    this.openUrl = options.openUrl;
    this.windowsBuild = options.windowsBuild;
    this.fontSize = options.fontSize;
    this.create = create;
    this.park = document.createElement("div");
    this.park.hidden = true;
    document.body.appendChild(this.park);
    new MutationObserver(() => this.applyTheme()).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  }

  /** Creates the screen on the first call for `id`; every call places its holder into `host`. */
  mount(id: string, host: HTMLElement): void {
    const existing = this.screens.get(id);
    if (existing) {
      host.appendChild(existing.holder);
      return;
    }
    const holder = document.createElement("div");
    holder.className = "terminal-screen";
    // Connected before anything reads a computed style from it: the `--term-*` theme tokens
    // (scoped to `.terminal-screen`) and `host`'s `--font-mono` only resolve once connected.
    host.appendChild(holder);
    this.screens.set(id, this.build(id, host, holder));
  }

  /** Keeps the terminal alive off-screen; `mount` reattaches the very same instance later. */
  unmount(id: string): void {
    const screen = this.screens.get(id);
    if (screen) this.park.appendChild(screen.holder);
  }

  /** Resizes to fit the holder's current box, rechecking on later frames until stable. */
  fit(id: string): void {
    const screen = this.screens.get(id);
    if (!screen) return;
    if (screen.fitFrame !== null) {
      cancelAnimationFrame(screen.fitFrame);
      screen.fitFrame = null;
    }
    this.stepFit(screen, id, 1);
  }

  /** `row` is the pty's size: another window of this terminal may have set its own. */
  claim(id: string, row: { cols: number; rows: number }): void {
    this.streams.claim(id, row.cols, row.rows);
  }

  focus(id: string): void {
    this.screens.get(id)?.term.focus();
  }

  /** Tears the terminal down: detaches its stream, disposes xterm, and drops its holder. */
  dispose(id: string): void {
    const screen = this.screens.get(id);
    if (!screen) return;
    this.screens.delete(id);
    if (screen.fitFrame !== null) cancelAnimationFrame(screen.fitFrame);
    screen.detach();
    screen.term.dispose();
    screen.holder.remove();
  }

  retain(ids: readonly string[]): void {
    const keep = new Set(ids);
    for (const id of [...this.screens.keys()]) if (!keep.has(id)) this.dispose(id);
  }

  setFontSize(px: number): void {
    this.fontSize = px;
    for (const [id, screen] of this.screens) {
      screen.term.options.fontSize = px;
      // A shown screen gets no resize event of its own; a parked one is fitted when mounted.
      // biome-ignore lint/suspicious/noFocusedTests: `fit` here sizes a screen; it is no test.
      if (screen.holder.parentElement !== this.park) this.fit(id);
    }
  }

  /** Re-reads every screen's holder for `--term-*` tokens; the constructor's `MutationObserver`
   * calls this whenever the document's `data-theme` changes. */
  applyTheme(): void {
    for (const screen of this.screens.values()) {
      screen.term.options.theme = readTerminalTheme(screen.holder);
    }
  }

  private stepFit(screen: Screen, id: string, frame: number): void {
    const dims = proposedSize(screen.fit);
    const changed =
      dims !== undefined &&
      validTerminalSize(dims.cols, dims.rows) &&
      (dims.cols !== screen.term.cols || dims.rows !== screen.term.rows);
    if (changed) {
      screen.term.resize(dims.cols, dims.rows);
      this.streams.resize(id, dims.cols, dims.rows);
    }
    if (!changed || frame >= MAX_FIT_FRAMES) {
      screen.fitFrame = null;
      return;
    }
    screen.fitFrame = requestAnimationFrame(() => this.stepFit(screen, id, frame + 1));
  }

  private build(id: string, host: HTMLElement, holder: HTMLElement): Screen {
    const fontFamily = getComputedStyle(host).getPropertyValue("--font-mono").trim();
    const options: ITerminalOptions = {
      allowProposedApi: true,
      scrollback: 5000,
      cursorBlink: true,
      cursorStyle: "block",
      fontFamily,
      fontSize: this.fontSize,
      theme: readTerminalTheme(holder),
      linkHandler: {
        activate: (_event, uri) => {
          const protocol = linkProtocol(uri);
          if (protocol === "http:" || protocol === "https:") this.openUrl(uri);
        },
        allowNonHttpProtocols: false,
      },
    };
    // `exactOptionalPropertyTypes` forbids `windowsPty: undefined`; set the key only when it
    // applies instead of spelling out its absence.
    if (this.windowsBuild !== undefined) {
      options.windowsPty = { backend: "conpty", buildNumber: this.windowsBuild };
    }

    const term = this.create(options);
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    // Marks every OSC 52 clipboard-set sequence handled without acting on it: terminal output
    // never writes the real clipboard (AGENTS.md hard rule 7).
    term.parser.registerOscHandler(52, () => true);

    // Counts replay writes (`write`'s `replay` true) whose `term.write` callback has not yet
    // fired. `reset()` always precedes the first such write in the same synchronous call, so it
    // is never observably ahead of this count; a later reset mid-replay (a ring overrun during
    // an already-in-flight replay) only adds another write to count, so dropping still ends only
    // once every counted write — old and new — has finished parsing. xterm's own reply to a query
    // embedded in replayed scrollback (cursor position, DECRQSS, DA, focus/mouse/colour reports,
    // …) must not be echoed back to the live pty as if the user had just typed it.
    let replayWritesInFlight = 0;
    const send = (data: string) => this.streams.input(id, new TextEncoder().encode(data));
    // The screen can already have focus during the first replay. xterm emits onKey before
    // onData for a keystroke, but never for a parser reply. Use only one source at a time.
    term.onKey(({ key }) => {
      if (replayWritesInFlight > 0) send(key);
    });
    term.onData((data) => {
      if (replayWritesInFlight === 0) send(data);
    });
    term.onBinary((data) => {
      this.streams.input(
        id,
        Uint8Array.from(data, (char) => char.charCodeAt(0)),
      );
    });

    const mac = isMac();
    term.attachCustomKeyEventHandler((event) => {
      // Checked for keyup too: xterm sees only the key events this handler lets through, and a
      // chord whose keydown went to the app must not leave a lone keyup for the shell.
      if (isAppChord(event, mac)) return false;
      if (event.type !== "keydown") return true;
      // A key that confirms a conversion is the input method's: xterm leaves it alone.
      if (isComposingKeydown(event)) return true;
      const key = event.key.toLowerCase();
      // A soft newline, indistinguishable from plain Enter once xterm reduces both to "\r".
      if (
        event.shiftKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        event.key === "Enter"
      ) {
        event.preventDefault();
        // This custom chord bypasses xterm's onKey.
        if (replayWritesInFlight > 0) send("\x1b\r");
        else term.input("\x1b\r");
        return false;
      }
      // Chromium has no copy on Ctrl+Shift+C (in a browser it opens the inspector): copy here.
      if (event.ctrlKey && event.shiftKey && !event.altKey && key === "c") {
        event.preventDefault();
        if (term.hasSelection())
          navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
        return false;
      }
      // These three chords return false and touch nothing else: left alone, the browser's own
      // copy and paste run and reach xterm, instead of xterm reading Ctrl+C as SIGINT or Ctrl+V
      // as "insert literally". On a Mac copy and paste are Cmd's, so Ctrl stays the program's.
      const copies = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey;
      if (copies && !event.shiftKey && !event.altKey && key === "c" && term.hasSelection()) {
        // Cleared once the browser's copy has read it, so the next Ctrl+C reaches the program.
        if (!mac) setTimeout(() => term.clearSelection());
        return false;
      }
      if (event.ctrlKey && !mac && !event.altKey && key === "v") return false;
      return true;
    });

    term.open(holder);
    // Fitted before the attach, so the pty starts at the shown size rather than at xterm's 80x24
    // and a resize after it. A hidden host can yield NaN.
    const fitted = proposedSize(fit);
    if (fitted && validTerminalSize(fitted.cols, fitted.rows))
      term.resize(fitted.cols, fitted.rows);
    const detach = this.streams.attach(
      id,
      {
        reset() {
          term.reset();
        },
        write(data, replay, done) {
          if (replay) replayWritesInFlight += 1;
          term.write(data, () => {
            if (replay) replayWritesInFlight -= 1;
            done();
          });
        },
      },
      { cols: term.cols, rows: term.rows },
    );

    return { term, holder, fit, detach, fitFrame: null };
  }
}
