/**
 * Self-test of the layout audit (e2e/layer/audit.ts) on inline fixtures at 400x300, no app and no
 * server. Each check has failing fixtures (the audit must name exactly that check and element) and
 * one fixed fixture (nothing flagged). Every fixture also holds the things the audit skips, so a
 * skip that stops working fails the fixed fixture of every check.
 */
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { launchEdge } from "../harness";
import { auditLayout, type CheckId } from "./audit";

const VIEWPORT = { width: 400, height: 300 };

// The app's own `.sr-only` rule (src/styles/base.css), so the skip is tried on the real pattern.
const SR_ONLY =
  ".sr-only{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}";

// What the audit must pass over, in every fixture: a visually hidden span whose child text is far
// wider than it, a closed <details>, an ellipsis label that is itself wider than its clipping
// parent, an ellipsis box whose span child overflows it, and an inert button off the page.
const SKIPS = [
  '<span class="sr-only"><b>Hidden words held in a visually hidden span</b></span>',
  "<details><summary>More</summary><p>Closed body text</p></details>",
  // The label stays inside its clipping parent, so it is the box that cuts and shows the dots.
  '<div style="width:100px;overflow:hidden"><div style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis"><span>An ellipsis label held in a span, longer than its box</span></div></div>',
  '<div style="width:100px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis"><span>An ellipsis label held in a span, longer than its box</span></div>',
  '<button inert style="position:absolute;left:-500px;top:0">Inert button</button>',
].join("");

function doc(body: string): string {
  return `<!doctype html><meta charset="utf-8"><style>html,body{margin:0}body{font:14px/20px sans-serif}${SR_ONLY}</style>${body}${SKIPS}`;
}

interface Fixtures {
  failing: { html: string; element: string }[];
  fixed: string[];
}

// A flex row that cuts what crosses it, holding an item that has `minWidth` and a nowrap ellipsis
// label. With the default `min-width: auto` the item grows to the label, so no dots appear.
function ellipsisRow(minWidth: string): string {
  return `<div data-region="row" style="display:flex;width:100px;overflow:hidden"><div style="min-width:${minWidth}"><div class="label" style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis">A long label that never fits the row</div></div></div>`;
}

// A toolbar of fixed height `height` that wraps two 150 px buttons in a 200 px row of 20 px lines.
function toolbar(height: number): string {
  return `<div data-region="bar" style="display:flex;flex-wrap:wrap;width:200px;height:${height}px;overflow:hidden"><button style="width:150px;height:20px;padding:0">First</button><button id="second" style="width:150px;height:20px;padding:0">Second</button></div>`;
}

const ABSOLUTE_ESCAPES =
  '<div id="out" style="position:relative;width:200px;height:70px"><div style="width:100px;height:20px;overflow:hidden"><button id="esc" style="position:absolute;left:150px;top:30px">Esc</button></div></div>';

// A label with an ellipsis and a nowrap span child, in a 100 px box that clips. Only an `overflow`
// that is not `visible` on the label makes it cut the span and show the dots.
function dotsLabel(overflow: string): string {
  return `<div style="width:100px;overflow:hidden"><div style="overflow:${overflow};white-space:nowrap;text-overflow:ellipsis"><span class="txt">A long label cut mid-letter without dots</span></div></div>`;
}

// A 100 px strip of tabs that cuts its second tab, with what `list` adds after the strip.
function tabStrip(list: string): string {
  const tab = (button: string) =>
    `<div class="session-tab" style="flex:none;width:90px">${button}</div>`;
  return `<div class="session-strip"><div style="display:flex;width:100px;overflow-x:auto">${tab("<button>Near</button>")}${tab('<button id="far">Far</button>')}</div>${list}</div>`;
}

const FIXTURES: Record<CheckId, Fixtures> = {
  "page-overflow": {
    failing: [
      { html: '<div style="width:600px">A row wider than the window</div>', element: "html" },
    ],
    fixed: ['<div style="width:200px">A row that fits</div>'],
  },
  "zero-size": {
    failing: [
      {
        html: '<section data-region="toolbar"><button id="save" class="btn primary extra" style="width:0;height:0;padding:0;border:0">Save</button></section>',
        element: "[data-region=toolbar] button#save.btn.primary",
      },
    ],
    fixed: [
      '<section data-region="toolbar"><button id="save" class="btn primary extra">Save</button></section>',
    ],
  },
  clipped: {
    failing: [
      {
        html: '<div style="width:100px;height:40px;padding:5px;border:5px solid #888;overflow:hidden"><div data-region="panel" class="label wide extra" style="width:200px">A label wider than its box</div></div>',
        element: "[data-region=panel] div.label.wide",
      },
      {
        html: '<div style="width:100px;height:20px;overflow:hidden"><div class="tall" style="width:50px;height:60px">Text</div></div>',
        element: "div.tall",
      },
      {
        html: '<div style="width:100px;overflow:clip"><div id="wide" style="width:200px">Text</div></div>',
        element: "div#wide",
      },
      // The item grew to the label, so the row cuts the text mid-letter and no dots appear.
      { html: ellipsisRow("auto"), element: "[data-region=row] div.label" },
      // The second button wrapped wholly out of the toolbar's fixed height.
      { html: toolbar(20), element: "[data-region=bar] button#second" },
      // Its containing block is the relative box inside the hidden one, so the hidden box clips it.
      {
        html: '<div style="width:100px;height:20px;overflow:hidden"><div id="rel" style="position:relative;width:50px;height:20px"><button id="far" style="position:absolute;left:150px;top:0">Far</button></div></div>',
        element: "button#far",
      },
      // A label with an ellipsis but no overflow cuts nothing: the hidden parent cuts its text.
      { html: dotsLabel("visible"), element: "span.txt" },
    ],
    fixed: [
      // The child is exactly the padding box of its clipping parent, whose border and padding are
      // in the parent's own pixels: at root zoom it only fits if they are scaled.
      '<div style="width:100px;height:40px;padding:5px;border:5px solid #888;overflow:hidden"><div class="label" style="width:110px;height:50px;margin:-5px">Fits exactly</div></div>',
      // `min-width: 0` lets the item shrink, so the label is the box that cuts and shows the dots.
      ellipsisRow("0"),
      // The toolbar is tall enough for both lines.
      toolbar(40),
      // With `overflow: hidden` the label is an ellipsis owner that stays inside its parent.
      dotsLabel("hidden"),
      // A fixed button, and a button in a fixed box, are drawn elsewhere: the hidden box does not
      // clip them.
      '<div style="width:100px;height:20px;overflow:hidden"><button id="pop" style="position:fixed;left:100px;top:100px">Pop</button><div style="position:fixed;left:100px;top:150px;width:80px"><button id="inner">Inner</button></div></div>',
      // An absolute button whose containing block lies outside the hidden box is not clipped by it.
      ABSOLUTE_ESCAPES,
    ],
  },
  "control-outside": {
    failing: [
      {
        html: '<button id="back" style="position:absolute;left:-30px;top:10px;width:60px">Back</button>',
        element: "button#back",
      },
      {
        html: '<button id="low" class="dock" style="position:fixed;left:10px;top:290px;height:30px">Low</button>',
        element: "button#low.dock",
      },
      {
        html: '<div data-region="rail" style="width:100px;height:60px;overflow:auto"><button id="wide" style="width:160px">Wide</button></div>',
        element: "[data-region=rail] button#wide",
      },
      { html: tabStrip(""), element: "button#far" },
    ],
    // The deep button is far below the window but inside a scroller on y.
    fixed: [
      '<button id="ok" style="margin:10px">Inside</button><div style="width:100px;height:60px;overflow-y:auto"><div style="height:400px"></div><button id="deep">Deep</button></div>',
      tabStrip('<button class="tab-list-button">All 2</button>'),
    ],
  },
  "second-scrollbar": {
    failing: [
      {
        html: '<div style="width:200px;height:100px;overflow:auto"><div class="inner scroll" style="height:50px;overflow:auto"><div style="height:200px"></div></div><div style="height:200px"></div></div>',
        element: "div.inner.scroll",
      },
      {
        html: '<div style="width:100px;overflow-x:auto"><div id="strip" style="width:50px;overflow-x:auto"><div style="width:200px;height:20px"></div></div><div style="width:300px;height:20px"></div></div>',
        element: "div#strip",
      },
    ],
    // A scroller on x inside a scroller on y: different axes.
    fixed: [
      '<div style="height:100px;overflow-y:auto"><div id="strip" style="width:100px;overflow-x:auto"><div style="width:300px;height:20px"></div></div><div style="height:200px"></div></div>',
    ],
  },
  "sideways-scroll": {
    failing: [
      // Only `overflow-y: auto` is authored, so the browser computes x to auto and the wide child
      // scrolls the pane sideways.
      {
        html: '<div data-region="pane" style="width:100px;height:60px;overflow-y:auto"><div class="wide" style="width:200px;height:20px"></div></div>',
        element: "[data-region=pane] div",
      },
      // A rule that asks for x only inside a media query that does not match asks for nothing.
      {
        html: '<style>.pane{width:100px;height:60px;overflow-y:auto}@media (max-width:1px){.pane{overflow-x:auto}}</style><div class="pane"><div style="width:200px;height:20px"></div></div>',
        element: "div.pane",
      },
    ],
    fixed: [
      // Scrolling on x is authored: inline `overflow-x`, inline `overflow`, a style rule, the same
      // rule inside a matching media query, and `overflow: scroll hidden` on x.
      '<div style="width:100px;height:60px;overflow-x:auto"><div style="width:200px;height:20px"></div></div>',
      '<div style="width:100px;height:60px;overflow:auto"><div style="width:200px;height:20px"></div></div>',
      '<style>.pane{width:100px;height:60px;overflow-x:auto}</style><div class="pane"><div style="width:200px;height:20px"></div></div>',
      '<style>.pane{width:100px;height:60px;overflow-y:auto}@media (min-width:1px){.pane{overflow-x:auto}}</style><div class="pane"><div style="width:200px;height:20px"></div></div>',
      '<style>.pane{width:100px;height:60px;overflow:scroll hidden}</style><div class="pane"><div style="width:200px;height:20px"></div></div>',
      // Only `overflow-y: auto`, and the content fits.
      '<div style="width:100px;height:60px;overflow-y:auto"><div style="width:50px;height:20px"></div></div>',
    ],
  },
};

let browser: Browser | undefined;

beforeAll(async () => {
  browser = await launchEdge();
});

afterAll(async () => {
  await browser?.close();
});

async function withPage(run: (page: Page) => Promise<void>): Promise<void> {
  if (!browser) throw new Error("Edge did not launch");
  const page = await browser.newPage({ viewport: VIEWPORT });
  try {
    await run(page);
  } finally {
    await page.close();
  }
}

async function setRootZoom(page: Page, zoom: number): Promise<void> {
  await page.evaluate((value) => {
    document.documentElement.style.zoom = String(value);
  }, zoom);
}

for (const check of Object.keys(FIXTURES) as CheckId[]) {
  test(`${check} flags its fixture and passes the fixed one`, () =>
    withPage(async (page) => {
      for (const { html, element } of FIXTURES[check].failing) {
        await page.setContent(doc(html));
        const found = (await auditLayout(page)).map((o) => ({
          check: o.check,
          element: o.element,
        }));
        expect(found, html).toEqual([{ check, element }]);
      }
      for (const html of FIXTURES[check].fixed) {
        await page.setContent(doc(html));
        expect(await auditLayout(page), html).toEqual([]);
      }
    }));
}

test("fixed fixtures stay clean at root zoom 1.5", () =>
  withPage(async (page) => {
    for (const check of Object.keys(FIXTURES) as CheckId[]) {
      for (const html of FIXTURES[check].fixed) {
        await page.setContent(doc(html));
        await setRootZoom(page, 1.5);
        expect(await auditLayout(page), check).toEqual([]);
      }
    }
  }));

test("sideways-scroll names the deepest box that sticks out", () =>
  withPage(async (page) => {
    await page.setContent(
      doc(
        '<div style="width:100px;height:60px;overflow-y:auto"><div class="wrap" style="width:50px"><div class="wide" style="width:200px;height:20px"></div></div></div>',
      ),
    );
    const found = await auditLayout(page);
    expect(found.map((o) => o.check)).toEqual(["sideways-scroll"]);
    expect(found[0]?.detail).toMatch(/^scrolls \d+ px sideways.*; div\.wide sticks out \d+ px$/);
    expect(found[0]?.size).toBe(100);
  }));

// The audit reads `rule.style.overflowX` to see whether a rule asks for scrolling on x: empty when
// only `overflow-y` is set, the x half of the `overflow` shorthand otherwise.
test("rule.style.overflowX reads empty unless the rule sets overflow on x", () =>
  withPage(async (page) => {
    await page.setContent(
      doc(
        "<style>.a{overflow-y:auto}.b{overflow:auto}.c{overflow:hidden auto}.d{overflow-x:auto}</style>",
      ),
    );
    const read = await page.evaluate(() =>
      [...document.styleSheets]
        .flatMap((sheet) => [...sheet.cssRules])
        .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
        .filter((rule) => /^\.[abcd]$/.test(rule.selectorText))
        .map((rule) => [rule.selectorText, rule.style.overflowX, rule.style.overflowY]),
    );
    expect(read).toEqual([
      [".a", "", "auto"],
      [".b", "auto", "auto"],
      [".c", "hidden", "auto"],
      [".d", "auto", ""],
    ]);
  }));

// The audit takes `offsetParent` as the containing block of an absolute box and none for a fixed one.
test("offsetParent is the containing block in the absolute fixtures and null for a fixed box", () =>
  withPage(async (page) => {
    await page.setContent(doc(ABSOLUTE_ESCAPES));
    expect(await page.evaluate(() => document.getElementById("esc")?.offsetParent?.id)).toBe("out");
    await page.setContent(
      doc(
        '<div id="rel" style="position:relative;width:50px"><button id="far" style="position:absolute;left:150px">Far</button></div><button id="pop" style="position:fixed">Pop</button>',
      ),
    );
    expect(await page.evaluate(() => document.getElementById("far")?.offsetParent?.id)).toBe("rel");
    expect(await page.evaluate(() => document.getElementById("pop")?.offsetParent)).toBeNull();
  }));

test("in the fixed ellipsis row the label is cut by its own box and the dots engage", () =>
  withPage(async (page) => {
    await page.setContent(doc(ellipsisRow("0")));
    const read = await page.evaluate(() => {
      const label = document.querySelector(".label") as HTMLElement;
      return { box: label.clientWidth, text: label.scrollWidth };
    });
    expect(read.box).toBeLessThanOrEqual(100);
    expect(read.text).toBeGreaterThan(read.box);
  }));

test("at root zoom 1.5 a rect is 1.5 times the element's own pixels and the viewport is not scaled", () =>
  withPage(async (page) => {
    await page.setContent(
      doc(
        '<div id="box" style="width:100px;height:40px;border:5px solid #888;box-sizing:content-box"></div>',
      ),
    );
    await setRootZoom(page, 1.5);
    const read = await page.evaluate(() => {
      const box = document.getElementById("box") as HTMLElement;
      return {
        k: box.getBoundingClientRect().width / box.offsetWidth,
        ownBorder: box.clientLeft,
        ownWidth: box.clientWidth,
        rootWidth: document.documentElement.clientWidth,
        innerWidth: window.innerWidth,
      };
    });
    expect(read.k).toBeCloseTo(1.5, 2);
    expect(read.ownBorder).toBe(5);
    expect(read.ownWidth).toBe(100);
    expect(read.rootWidth).toBe(VIEWPORT.width);
    expect(read.innerWidth).toBe(VIEWPORT.width);
  }));

// A scroller on y that scrolls (tall sibling) and holds a <details> whose body is itself a scroller
// on y with overflowing content.
function nestedInDetails(open: boolean): string {
  return `<div style="width:200px;height:100px;overflow:auto"><details${open ? " open" : ""}><summary>Drafts</summary><div class="draft-body" style="height:50px;overflow:auto"><div style="height:200px"></div></div></details><div style="height:200px"></div></div>`;
}

test("a scroller inside a closed <details> is not a second scrollbar", () =>
  withPage(async (page) => {
    await page.setContent(doc(nestedInDetails(false)));
    expect(await auditLayout(page)).toEqual([]);
  }));

test("the same scroller inside an open <details> is a second scrollbar", () =>
  withPage(async (page) => {
    await page.setContent(doc(nestedInDetails(true)));
    const found = (await auditLayout(page)).map((o) => ({ check: o.check, element: o.element }));
    expect(found).toEqual([{ check: "second-scrollbar", element: "div.draft-body" }]);
  }));

test("the audit leaves the scroll position where it found it", () =>
  withPage(async (page) => {
    await page.setContent(doc(FIXTURES["page-overflow"].failing[0]?.html ?? ""));
    await page.evaluate(() => window.scrollTo({ left: 10, top: 0, behavior: "instant" }));
    await auditLayout(page);
    expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([10, 0]);
  }));
