import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { NARROW_QUERY, narrowBlock, readCss, ruleIn } from "../../testing/css";
import { TopBar } from "./TopBar";

afterEach(cleanup);

// jsdom applies no CSS from stylesheets (only inline styles), so the box-sizing metrics
// this component is graded on (see e2e/layout.accept.test.ts, frozen) are checked here
// against the source instead of a computed style.
const css = readCss(import.meta.url, "TopBar.css");
// The page shell lives outside src/; read the same raw-text way as the stylesheet above.
const indexHtml = readCss(import.meta.url, "../../../index.html");

function rule(selector: string): string {
  const match = css.match(new RegExp(`${selector.replace(/[.:]/g, "\\$&")}\\s*\\{[^}]*\\}`));
  if (!match) throw new Error(`no ${selector} rule in TopBar.css`);
  return match[0];
}

// The narrower sub-band within S (at a content box of 455px or less, TopBar.css), read the same
// way narrowBlock reads the below-800px block: by balancing braces from the query, not by regex,
// since a nested rule's own `}` would otherwise close the match early.
const SUB_BAND_QUERY = "@container (max-width: 455px)";
function subBand(): string {
  const start = css.indexOf(SUB_BAND_QUERY);
  if (start < 0) throw new Error(`no "${SUB_BAND_QUERY}" block in TopBar.css`);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error(`unbalanced "${SUB_BAND_QUERY}" block in TopBar.css`);
}

// The bar's local-width action-sizing band, read the same brace-balancing way as subBand.
const CONTAINER_QUERY = "@container (max-width: 700px)";
const COMPACT_QUERY = "@container shell not (min-width: 800px)";
function containerBand(): string {
  const start = css.indexOf(CONTAINER_QUERY);
  if (start < 0) throw new Error(`no "${CONTAINER_QUERY}" block in TopBar.css`);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error(`unbalanced "${CONTAINER_QUERY}" block in TopBar.css`);
}

test("the top bar matches the design's box-sizing metrics (jsdom applies no CSS)", () => {
  // 48px + the 1px hairline: border-box needs the hairline folded into the declared height.
  expect(rule(".topbar")).toMatch(/min-height:\s*49px/);
  expect(rule(".topbar")).toMatch(/flex-wrap:\s*nowrap/);
  expect(rule(".topbar-right")).toMatch(/flex-wrap:\s*nowrap/);
});

test("the top bar names the app without repeating its decorative globe", () => {
  const { container } = render(<TopBar />);
  expect(container.querySelector('[data-region="wordmark"]')?.textContent).toBe("VIKI Agent");
  expect(container.querySelector(".brand-mark")).toBeNull();
  expect(container.querySelector('[data-region="topbar"] img')).toBeNull();
  expect(container.querySelector('[data-region="topbar"] .face')).toBeNull();
});

test("index.html keeps the window caption blank and points the icon at the favicon", () => {
  // An invisible WORD JOINER title: Electron keeps "VIKI Agent" as the accessible name.
  expect(indexHtml).toContain("<title>&#x2060;</title>");
  expect(indexHtml).not.toContain("<title>VIKI Agent</title>");
  // The ?v= cache key is scripts/brand_icons.py's, pinned by tests/app/test_brand_icons.py.
  expect(indexHtml).toMatch(
    /<link rel="icon" href="\/favicon\.ico\?v=[0-9a-f]{8}" sizes="any" \/>/,
  );
});

test("the bar holds the wordmark, the toggles and the app menu, last on the right", () => {
  const onToggle = vi.fn();
  const { container } = render(
    <TopBar
      appMenu={<button type="button">Help and settings</button>}
      rails={{ left: { open: false, onToggle }, right: { open: false, onToggle } }}
    />,
  );
  expect(container.querySelector('[data-region="wordmark"]')).not.toBeNull();
  const right = [...(container.querySelector(".topbar-right")?.children ?? [])];
  expect(right.at(-1)?.textContent).toBe("Help and settings");
  fireEvent.click(screen.getByRole("button", { name: "Sessions and agents" }));
  fireEvent.click(screen.getByRole("button", { name: "VIKI panel" }));
  expect(onToggle).toHaveBeenCalledTimes(2);
});

test("no drawer toggle is drawn for a rail that is docked", () => {
  render(<TopBar />);
  expect(screen.queryByRole("button", { name: "Sessions and agents" })).toBeNull();
  expect(screen.queryByRole("button", { name: "VIKI panel" })).toBeNull();
});

test("each toggle says what it opens, that it opens a dialog, and whether it is open", () => {
  const onToggle = vi.fn();
  const { container, rerender } = render(
    <TopBar rails={{ left: { open: false, onToggle }, right: { open: true, onToggle } }} />,
  );

  const left = screen.getByRole("button", { name: "Sessions and agents" });
  const right = screen.getByRole("button", { name: "VIKI panel" });
  expect(left.getAttribute("aria-haspopup")).toBe("dialog");
  expect(right.getAttribute("aria-haspopup")).toBe("dialog");
  expect(left.getAttribute("aria-expanded")).toBe("false");
  expect(right.getAttribute("aria-expanded")).toBe("true");

  // The left toggle opens the rail that would stand at the window's left edge, so it stands
  // there too; the right one sits with the other right-hand controls.
  const bar = container.querySelector(".topbar") as HTMLElement;
  expect(bar.firstElementChild).toBe(left);
  const rightSide = container.querySelector(".topbar-right") as HTMLElement;
  expect(rightSide.firstElementChild).toBe(right);

  fireEvent.click(left);
  fireEvent.click(right);
  expect(onToggle).toHaveBeenCalledTimes(2);

  rerender(<TopBar rails={{ left: { open: true, onToggle } }} />);
  expect(screen.queryByRole("button", { name: "VIKI panel" })).toBeNull();
});

test("the left toggle's inward pull uses the child combinator, so it never reaches the right toggle", () => {
  // `.topbar-right`'s own first child is the right toggle when a rail toggle sits there; the
  // descendant form (`.topbar .rail-toggle:first-child`) would match that one too.
  expect(ruleIn(css, ".topbar > .rail-toggle:first-child")).toMatch(/margin-left:\s*-8px/);
  expect(css).not.toContain(".topbar .rail-toggle:first-child");
});

test("the toggle is a 32px icon button with a visible focus ring", () => {
  expect(rule(".rail-toggle")).toMatch(/width:\s*32px/);
  expect(rule(".rail-toggle")).toMatch(/height:\s*32px/);
  expect(rule(".rail-toggle:focus-visible")).toMatch(/outline:\s*1px solid var\(--or\)/);
});

test("below 800px the bar's gutter narrows and its height stays the floor", () => {
  expect(narrowBlock(css)).toMatch(/\.topbar\s*\{\s*padding:\s*0 12px/);
  // The design's height remains the floor when a narrow bar needs additional rows.
  expect(rule(".topbar")).toMatch(/min-height:\s*49px/);
});

test("at a content box of 455px or less the right-hand cluster gives up its own gap and padding", () => {
  // At a content box of 455px or less the right-hand cluster's own gap and New session's padding
  // make the fit at 400 CSS px. See e2e/scenarios/shell/narrow-layout.test.ts and
  // e2e/scenarios/shell/narrow-views.test.ts for the measured proof, and TopBar.css for the width
  // band each rule pins.
  const narrow = narrowBlock(css, COMPACT_QUERY);
  expect(narrow).not.toMatch(/new-session/);

  const sub = subBand();
  expect(sub).toMatch(/\.topbar-right\s*\{\s*gap:\s*2px/);
  expect(sub).toMatch(/\.new-session\s*\{\s*padding:\s*0 4px/);
});

test("at a content box of 455px or less the rail toggle narrows to 28px, the app menu toggle stays 32px", () => {
  // The app menu toggle (AppMenu.css) stays 32px, which e2e/scenarios/shell/narrow-views.test.ts pins.
  // The rail toggle narrows to 28px.
  const sub = subBand();
  expect(sub).toMatch(/\.rail-toggle\s*\{\s*width:\s*28px;\s*\n\s*\}/);
});

test("Help is not hidden in narrow bars", () => {
  expect(css).not.toMatch(/\.help-menu-toggle\s*\{[^}]*display:\s*none/);
});

test("the bar is its own query container, so a rule can key off its local width under zoom", () => {
  // A real-viewport media query cannot see this: at font scale 1.5 a 900px window lays the bar
  // out in 600 local CSS px, well past the S band's own 800px `min-width` check. Only a query on
  // the bar's own rendered size catches that — `container-type: inline-size`, on the base rule so
  // it applies at every width, not only inside some other band.
  expect(rule(".topbar")).toMatch(/container-type:\s*inline-size/);
});

test("the shared 800 local px cutoff lets the bar and its controls wrap", () => {
  const container = narrowBlock(css, COMPACT_QUERY);
  expect(ruleIn(narrowBlock(css, "@container (max-width: 1000px)"), ".topbar")).toMatch(
    /flex-wrap:\s*wrap/,
  );
  expect(ruleIn(container, ".topbar-right")).toMatch(/flex-wrap:\s*wrap/);
  expect(ruleIn(container, ".topbar-right")).toMatch(/gap:\s*6px/);
  expect(ruleIn(containerBand(), ".new-session")).toMatch(/padding:\s*0 8px/);
});

test("the 700px local-width band is declared before the S band and the 455px one, so 400px follows cascade order and 480px keeps only the 700px block's trims", () => {
  // At a real 400px viewport (scale 1) all three bands are true at once (local width equals real
  // width there): declaration order is what lets the sub-band's narrower values win the cascade
  // on New session's padding rather than the 700px block's looser value taking over. At
  // 480px the sub-band no longer applies, so the 700px block's values stand alone.
  const containerIndex = css.indexOf(CONTAINER_QUERY);
  const sBandIndex = css.indexOf(NARROW_QUERY);
  const subBandIndex = css.indexOf(SUB_BAND_QUERY);
  expect(containerIndex).toBeGreaterThan(-1);
  expect(containerIndex).toBeLessThan(sBandIndex);
  expect(containerIndex).toBeLessThan(subBandIndex);
});

test("topbar-right can shrink and New session never does", () => {
  expect(rule(".topbar-right")).toMatch(/min-width:\s*0/);
  expect(rule(".new-session")).toMatch(/flex:\s*none/);
});

test("renders no Approvals button", () => {
  render(<TopBar appMenu={<button type="button">menu</button>} />);
  expect(screen.queryByRole("button", { name: /^Approvals/ })).toBeNull();
});

test("TopBar.css declares no color-scheme", () => {
  expect(css).not.toContain("color-scheme");
});

test("the right rail toggle shows a dot when attention is above 0", () => {
  const onToggle = vi.fn();
  const { rerender } = render(
    <TopBar rails={{ right: { open: false, onToggle, attention: 0 } }} />,
  );

  let toggle = screen.getByRole("button", { name: "VIKI panel" });
  expect(toggle.querySelector("svg")).not.toBeNull();
  expect(toggle.querySelector(".rail-toggle-dot")).toBeNull();

  rerender(<TopBar rails={{ right: { open: false, onToggle, attention: 3 } }} />);
  toggle = screen.getByRole("button", { name: "VIKI panel" });
  // The CSS and the design put the dot over the icon (absolutely positioned in the
  // toggle's corner), never in place of it: the icon stays for attention 0 and above alike.
  expect(toggle.querySelector("svg")).not.toBeNull();
  expect(toggle.querySelector(".rail-toggle-dot")).not.toBeNull();
  expect(toggle.querySelector(".rail-toggle-dot")?.getAttribute("aria-hidden")).toBe("true");
});

test("the right rail toggle describes its waiting count accessibly", () => {
  const onToggle = vi.fn();
  const { rerender } = render(
    <TopBar rails={{ right: { open: false, onToggle, attention: 0 } }} />,
  );
  const toggle = screen.getByRole("button", { name: "VIKI panel" });
  expect(toggle.getAttribute("aria-describedby")).toBeNull();
  expect(screen.queryByText("0 waiting for you")).toBeNull();

  rerender(<TopBar rails={{ right: { open: false, onToggle, attention: 5 } }} />);
  const describedToggle = screen.getByRole("button", { name: "VIKI panel" });
  expect(screen.getByRole("button", { name: "VIKI panel", description: "5 waiting for you" })).toBe(
    describedToggle,
  );
  const description = screen.getByText("5 waiting for you");
  expect(description.className).toContain("sr-only");
  expect(describedToggle.getAttribute("aria-describedby")).toBe(description.id);
  expect(describedToggle.getAttribute("title")).toBe("5 waiting for you");
  expect(describedToggle.querySelector(".rail-toggle-dot")).not.toBeNull();
  expect(describedToggle.getAttribute("aria-label")).toBe("VIKI panel");
});

test("the right rail toggle's title reflects the attention count", () => {
  const onToggle = vi.fn();
  const { rerender } = render(
    <TopBar rails={{ right: { open: false, onToggle, attention: 0 } }} />,
  );

  let toggle = screen.getByRole("button", { name: "VIKI panel" });
  expect(toggle.getAttribute("title")).toBeNull();

  rerender(<TopBar rails={{ right: { open: false, onToggle, attention: 5 } }} />);
  toggle = screen.getByRole("button", { name: "VIKI panel" });
  expect(toggle.getAttribute("title")).toBe("5 waiting for you");

  rerender(<TopBar rails={{ right: { open: false, onToggle, attention: 1 } }} />);
  toggle = screen.getByRole("button", { name: "VIKI panel" });
  expect(toggle.getAttribute("title")).toBe("1 waiting for you");
});

test("the right rail toggle's aria-label stays 'VIKI panel' when attention changes", () => {
  const onToggle = vi.fn();
  const { rerender } = render(
    <TopBar rails={{ right: { open: false, onToggle, attention: 0 } }} />,
  );

  let toggle = screen.getByRole("button", { name: "VIKI panel" });
  expect(toggle.getAttribute("aria-label")).toBe("VIKI panel");

  rerender(<TopBar rails={{ right: { open: false, onToggle, attention: 10 } }} />);
  toggle = screen.getByRole("button", { name: "VIKI panel" });
  expect(toggle.getAttribute("aria-label")).toBe("VIKI panel");
});

test("the left rail toggle mirrors the right one: dot, description and title follow attention", () => {
  const onToggle = vi.fn();
  const { rerender } = render(
    <TopBar
      rails={{
        left: { open: false, onToggle, attention: 0 },
        right: { open: false, onToggle, attention: 2 },
      }}
    />,
  );
  let left = screen.getByRole("button", { name: "Sessions and agents" });
  expect(left.getAttribute("aria-describedby")).toBeNull();
  expect(left.getAttribute("title")).toBeNull();
  expect(left.querySelector(".rail-toggle-dot")).toBeNull();

  rerender(
    <TopBar
      rails={{
        left: { open: false, onToggle, attention: 4 },
        right: { open: false, onToggle, attention: 2 },
      }}
    />,
  );
  left = screen.getByRole("button", { name: "Sessions and agents" });
  const right = screen.getByRole("button", { name: "VIKI panel" });
  const description = screen.getByText("4 waiting for you");
  expect(description.className).toContain("sr-only");
  expect(left.getAttribute("aria-describedby")).toBe(description.id);
  expect(left.getAttribute("title")).toBe("4 waiting for you");
  expect(left.querySelector(".rail-toggle-dot")?.getAttribute("aria-hidden")).toBe("true");
  expect(left.getAttribute("aria-label")).toBe("Sessions and agents");
  // Each button owns its own description element, so the two never share an id.
  const rightDescription = screen.getByText("2 waiting for you");
  expect(right.getAttribute("aria-describedby")).toBe(rightDescription.id);
  expect(rightDescription.id).not.toBe(description.id);
});

test("the rail toggle dot is styled with position absolute", () => {
  expect(rule(".rail-toggle-dot")).toMatch(/position:\s*absolute/);
  expect(rule(".rail-toggle-dot")).toMatch(/top:\s*5px/);
  expect(rule(".rail-toggle-dot")).toMatch(/right:\s*5px/);
  expect(rule(".rail-toggle-dot")).toMatch(/width:\s*6px/);
  expect(rule(".rail-toggle-dot")).toMatch(/height:\s*6px/);
  expect(rule(".rail-toggle-dot")).toMatch(/border-radius:\s*50%/);
  expect(rule(".rail-toggle-dot")).toMatch(/background:\s*var\(--or\)/);
});

test("the rail toggle is positioned relative to contain the dot", () => {
  expect(rule(".rail-toggle")).toMatch(/position:\s*relative/);
});

test("under forced colours the rail toggle dot uses Highlight", () => {
  const forced = narrowBlock(css, "@media (forced-colors: active)");
  expect(ruleIn(forced, ".rail-toggle-dot")).toMatch(/background:\s*Highlight/);
});

test("index.html asks page translators to leave the window alone", () => {
  // A translator replaces text nodes that React later removes, which throws.
  expect(indexHtml).toContain('<html lang="en" translate="no">');
});
