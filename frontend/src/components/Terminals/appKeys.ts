/**
 * The window chords a focused terminal must not swallow. xterm consumes every key typed into its
 * textarea, so `TerminalScreens`' custom key handler asks `isAppChord` first and returns false for
 * a match: xterm leaves the event alone and it reaches App's window keydown listener (and
 * `useLauncherShortcuts` for Alt+V and Alt+T).
 *
 * Each rule mirrors how those listeners match today (`event.key` for some chords, the physical
 * `event.code` for others), so a chord passes through exactly when the app acts on it and no
 * wider. Everything else (Escape, Ctrl+C, Ctrl+\, Ctrl+F, ...) stays with the terminal.
 */

/** Alt+Shift+N is read by physical key: Alt changes the character a layout produces. */
function isNewTerminal(event: KeyboardEvent): boolean {
  return (
    event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === "KeyN"
  );
}

/**
 * Whether `event` is one of the app's window chords. It looks at modifiers and keys only, so a
 * keyup, a held-key repeat and a keydown of the same chord all answer alike and the shell never
 * sees half a chord. `mac` decides whether Cmd counts as the primary key (it does not elsewhere).
 * AltGr reports itself as Ctrl+Alt on Windows and is never a chord.
 */
export function isAppChord(event: KeyboardEvent, mac: boolean): boolean {
  if (event.ctrlKey && event.altKey) return false;
  const key = event.key.toLowerCase();
  const primary = event.ctrlKey || (mac && event.metaKey);

  if (primary && !event.altKey) {
    // Ctrl/Cmd+K search, Ctrl/Cmd+, settings, Ctrl+Shift+O new chat; Ctrl/Cmd+1..4 focus a pane.
    if (!event.shiftKey && (key === "k" || key === ",")) return true;
    if (event.shiftKey && key === "o") return true;
    if (!event.shiftKey && /^Digit[1-4]$/.test(event.code)) return true;
    return false;
  }

  // Every Alt chord needs Alt alone: App's Alt matches refuse Ctrl, and Cmd+Option is not one.
  if (!event.altKey || event.ctrlKey || event.metaKey) return false;
  if (isNewTerminal(event)) return true;
  if (/^Digit[1-9]$/.test(event.code) || event.code === "KeyW") return true;
  if (!event.shiftKey && (event.code === "KeyV" || event.code === "KeyT")) return true;
  // Alt+N new chat: by letter, and on macOS by code because Option+N is a dead key there.
  return !event.shiftKey && (key === "n" || (mac && event.code === "KeyN"));
}
