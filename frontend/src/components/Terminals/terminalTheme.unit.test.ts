import { afterEach, expect, test, vi } from "vitest";
import { readCss } from "../../testing/css";
import { readTerminalTheme } from "./terminalTheme";

afterEach(() => {
  vi.restoreAllMocks();
});

const css = readCss(import.meta.url, "../../styles/tokens.css");
const declarations = (block: string) =>
  new Map([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2]]));

const darkBlock = css.match(/\.terminal-screen\s*\{([^}]+)\}/)?.[1];
const lightBlock = css.match(/\[data-theme="light"\] \.terminal-screen\s*\{([^}]+)\}/)?.[1];

const EXPECTED_DARK: Record<string, string> = {
  "--term-bg": "var(--s0)",
  "--term-fg": "var(--t0)",
  "--term-cursor": "var(--or)",
  "--term-selection": "#2a2a2a",
  "--term-black": "#000000",
  "--term-red": "#cd3131",
  "--term-green": "#0dbc79",
  "--term-yellow": "#e5e510",
  "--term-blue": "#2472c8",
  "--term-magenta": "#bc3fbc",
  "--term-cyan": "#11a8cd",
  "--term-white": "#e5e5e5",
  "--term-bright-black": "#666666",
  "--term-bright-red": "#f14c4c",
  "--term-bright-green": "#23d18b",
  "--term-bright-yellow": "#f5f543",
  "--term-bright-blue": "#3b8eea",
  "--term-bright-magenta": "#d670d6",
  "--term-bright-cyan": "#29b8db",
  "--term-bright-white": "#e5e5e5",
};

const EXPECTED_LIGHT: Record<string, string> = {
  ...EXPECTED_DARK,
  "--term-selection": "#d2d2d2",
  "--term-green": "#00bc00",
  "--term-yellow": "#949800",
  "--term-blue": "#0451a5",
  "--term-magenta": "#bc05bc",
  "--term-cyan": "#0598bc",
  "--term-white": "#555555",
  "--term-bright-red": "#cd3131",
  "--term-bright-green": "#14ce14",
  "--term-bright-yellow": "#b5ba00",
  "--term-bright-blue": "#0451a5",
  "--term-bright-magenta": "#bc05bc",
  "--term-bright-cyan": "#0598bc",
  "--term-bright-white": "#a5a5a5",
};

test("the dark .terminal-screen block defines its 20 token names and values", () => {
  expect(darkBlock).toBeDefined();
  const dark = declarations(darkBlock ?? "");
  expect(dark.size).toBe(20);
  for (const [token, value] of Object.entries(EXPECTED_DARK)) {
    expect(dark.get(token), token).toBe(value);
  }
});

test("the light twin defines exactly the dark block's 20 token names, with light values", () => {
  expect(lightBlock).toBeDefined();
  const dark = declarations(darkBlock ?? "");
  const light = declarations(lightBlock ?? "");
  expect(new Set(light.keys())).toEqual(new Set(dark.keys()));
  for (const [token, value] of Object.entries(EXPECTED_LIGHT)) {
    expect(light.get(token), token).toBe(value);
  }
});

function stubComputedStyle(values: Record<string, string>): void {
  vi.spyOn(window, "getComputedStyle").mockReturnValue({
    getPropertyValue: (name: string) => values[name] ?? "",
  } as unknown as CSSStyleDeclaration);
}

test("readTerminalTheme maps each --term-* token to its xterm ITheme field, trimmed", () => {
  stubComputedStyle({
    "--term-bg": " #111111 ",
    "--term-fg": "#ededed",
    "--term-cursor": "#f8f8ff",
    "--term-selection": "#2a2a2a",
    "--term-black": "#000000",
    "--term-red": "#cd3131",
    "--term-green": "#0dbc79",
    "--term-yellow": "#e5e510",
    "--term-blue": "#2472c8",
    "--term-magenta": "#bc3fbc",
    "--term-cyan": "#11a8cd",
    "--term-white": "#e5e5e5",
    "--term-bright-black": "#666666",
    "--term-bright-red": "#f14c4c",
    "--term-bright-green": "#23d18b",
    "--term-bright-yellow": "#f5f543",
    "--term-bright-blue": "#3b8eea",
    "--term-bright-magenta": "#d670d6",
    "--term-bright-cyan": "#29b8db",
    "--term-bright-white": "#e5e5e5",
  });
  expect(readTerminalTheme(document.createElement("div"))).toEqual({
    background: "#111111",
    foreground: "#ededed",
    cursor: "#f8f8ff",
    selectionBackground: "#2a2a2a",
    black: "#000000",
    red: "#cd3131",
    green: "#0dbc79",
    yellow: "#e5e510",
    blue: "#2472c8",
    magenta: "#bc3fbc",
    cyan: "#11a8cd",
    white: "#e5e5e5",
    brightBlack: "#666666",
    brightRed: "#f14c4c",
    brightGreen: "#23d18b",
    brightYellow: "#f5f543",
    brightBlue: "#3b8eea",
    brightMagenta: "#d670d6",
    brightCyan: "#29b8db",
    brightWhite: "#e5e5e5",
  });
});

test("an empty resolved value leaves its ITheme key out", () => {
  stubComputedStyle({ "--term-bg": "#111111", "--term-fg": "  ", "--term-red": "" });
  expect(readTerminalTheme(document.createElement("div"))).toEqual({ background: "#111111" });
});
