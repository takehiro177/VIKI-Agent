import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { readCss } from "../../testing/css";
import { RailSection } from "./RailSection";
import { RightRail } from "./RightRail";

afterEach(cleanup);

// jsdom applies no CSS from stylesheets, so this checks the source.
const css = readCss(import.meta.url, "RightRail.css");
const drawerCss = readCss(import.meta.url, "../Shell/RailDrawer.css");

test("Routines gets a 16px gap, not the default 18px .rail-section margin", () => {
  const rule = css.match(/\.rail-section--routines\s*\{[^}]*\}/)?.[0];
  expect(rule).toMatch(/margin-top:\s*16px/);
});

test("the rail keeps the shell's --g0 under the presence ring (the design's #0B0B0B there)", () => {
  expect(css).not.toMatch(/--face-ring/);
});

test("no header: no .right-rail-header, no .identity-name, no .chip", () => {
  const { container } = render(
    <RightRail>
      <p>Details</p>
    </RightRail>,
  );
  expect(container.querySelector(".right-rail-header")).toBeNull();
  expect(container.querySelector(".identity-name")).toBeNull();
  expect(container.querySelector(".chip")).toBeNull();
});

test("100 rows scroll in the details", () => {
  const rows = Array.from({ length: 100 }, (_, index) => `Row ${index}`);
  const { container } = render(
    <RightRail>
      <RailSection title="Needs you" count={100}>
        {rows.map((row) => (
          <div className="row" key={row}>
            {row}
          </div>
        ))}
      </RailSection>
    </RightRail>,
  );
  const details = container.querySelector(".right-rail-details");
  expect(details).not.toBeNull();
  expect(details?.querySelectorAll(".row")).toHaveLength(100);
  expect(details?.querySelector(".rail-section-count")?.textContent).toBe("100");
});

test("pinned content is the first child and precedes the detail scroller", () => {
  const { container } = render(
    <RightRail pinned={<button type="button">Pinned</button>}>
      <p>Details</p>
    </RightRail>,
  );
  const rail = container.querySelector(".right-rail");
  const pinned = rail?.querySelector(".right-rail-pinned");
  const details = rail?.querySelector(".right-rail-details");
  expect(rail?.firstElementChild).toBe(pinned);
  expect(pinned?.nextElementSibling ?? null).toBe(details ?? null);
  expect(details?.contains(pinned ?? null)).toBe(false);
  const pinnedRule = css.match(/\.right-rail-pinned\s*\{[^}]*\}/)?.[0];
  expect(pinnedRule).toMatch(/max-height:\s*40%/);
  expect(pinnedRule).toMatch(/overflow-y:\s*auto/);
});

test("an About line shows the chat's title below the details", () => {
  const { container } = render(
    <RightRail pinned={<button type="button">Pinned</button>} about="Plan the retry">
      <p>Details</p>
    </RightRail>,
  );
  const rail = container.querySelector(".right-rail");
  const about = rail?.querySelector(".file-tab-about");
  const title = about?.querySelector(".file-tab-about-title");
  expect(about?.querySelector(".file-tab-about-label")?.textContent).toBe("About");
  expect(title?.textContent).toBe("Plan the retry");
  expect(title?.getAttribute("title")).toBe("Plan the retry");
  const order = [...(rail?.children ?? [])].map((node) => node.className);
  // The line appears between the two clicks of a double click; below the tabs it moves nothing under the pointer.
  expect(order).toEqual(["right-rail-pinned", "right-rail-details", "file-tab-about"]);
});

test("the About line is absent for null and an empty string", () => {
  for (const about of [null, ""]) {
    const { container, unmount } = render(
      <RightRail about={about}>
        <p>Details</p>
      </RightRail>,
    );
    expect(container.querySelector(".file-tab-about")).toBeNull();
    unmount();
  }
});

test("the About line holds one line and truncates its title", () => {
  const rule = css.match(/\.file-tab-about\s*\{[^}]*\}/)?.[0];
  const titleRule = css.match(/\.file-tab-about-title\s*\{[^}]*\}/)?.[0];
  expect(rule).toMatch(/flex:\s*none/);
  expect(rule).toMatch(/margin-top:\s*10px/);
  expect(rule).toMatch(/white-space:\s*nowrap/);
  expect(titleRule).toMatch(/min-width:\s*0/);
  expect(titleRule).toMatch(/overflow:\s*hidden/);
  expect(titleRule).toMatch(/text-overflow:\s*ellipsis/);
  expect(titleRule).toMatch(/white-space:\s*nowrap/);
});

test("details can scroll within the rail", () => {
  const rail = css.match(/\.right-rail\s*\{[^}]*\}/)?.[0];
  const details = css.match(/\.right-rail-details\s*\{[^}]*\}/)?.[0];
  expect(rail).toMatch(/min-height:\s*0/);
  expect(rail).toMatch(/overflow:\s*hidden/);
  expect(details).toMatch(/flex:\s*1/);
  expect(details).toMatch(/min-height:\s*0/);
  expect(details).toMatch(/overflow-y:\s*auto/);
});

test("the mobile drawer scrolls the right rail at its natural height", () => {
  expect(css).not.toMatch(/\.rail-drawer\s+\.right-rail(?:\[data-region="right-rail"\])?\s*\{/);

  const drawer = drawerCss.match(/\.rail-drawer\s*\{[^}]*\}/)?.[0];
  const rightRail = [...drawerCss.matchAll(/\.rail-drawer\s+\.right-rail\s*\{[^}]*\}/g)].at(
    -1,
  )?.[0];
  expect(drawer).toMatch(/overflow-y:\s*auto/);
  expect(rightRail).toMatch(/flex:\s*none/);
  const pinned = css.match(/\.rail-drawer\s+\.right-rail-pinned\s*\{[^}]*\}/)?.[0];
  expect(pinned).toMatch(/max-height:\s*none/);
  expect(pinned).toMatch(/overflow:\s*visible/);
});
