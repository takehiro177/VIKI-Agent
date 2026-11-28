import type { ITheme } from "@xterm/xterm";

/** `ITheme` colour fields this module sets, paired with the `--term-*` custom property
 * styles/tokens.css defines for each on `.terminal-screen` (and its light-theme twin). */
const TERM_VARS: readonly [Exclude<keyof ITheme, "extendedAnsi">, string][] = [
  ["background", "--term-bg"],
  ["foreground", "--term-fg"],
  ["cursor", "--term-cursor"],
  ["selectionBackground", "--term-selection"],
  ["black", "--term-black"],
  ["red", "--term-red"],
  ["green", "--term-green"],
  ["yellow", "--term-yellow"],
  ["blue", "--term-blue"],
  ["magenta", "--term-magenta"],
  ["cyan", "--term-cyan"],
  ["white", "--term-white"],
  ["brightBlack", "--term-bright-black"],
  ["brightRed", "--term-bright-red"],
  ["brightGreen", "--term-bright-green"],
  ["brightYellow", "--term-bright-yellow"],
  ["brightBlue", "--term-bright-blue"],
  ["brightMagenta", "--term-bright-magenta"],
  ["brightCyan", "--term-bright-cyan"],
  ["brightWhite", "--term-bright-white"],
];

/** `element`'s resolved `.terminal-screen` palette (styles/tokens.css) as an xterm `ITheme`. A
 * token that resolves empty (the rule out of scope) leaves its field out, so xterm keeps its own
 * default instead of painting an empty string. */
export function readTerminalTheme(element: Element): ITheme {
  const style = getComputedStyle(element);
  const theme: ITheme = {};
  for (const [key, cssVar] of TERM_VARS) {
    const value = style.getPropertyValue(cssVar).trim();
    if (value) theme[key] = value;
  }
  return theme;
}
