/**
 * The layout audit: six geometry rules run over the page as it stands, in one `page.evaluate`.
 *
 *  1. page-overflow: the document (or body) can still scroll after being pushed past its end.
 *  2. zero-size: content whose box is under 1 px wide or high.
 *  3. clipped: on each axis, walking up from the element to the first scroller on that axis, a
 *     `hidden`/`clip` ancestor that cuts it. The walk follows containing blocks, so an ancestor
 *     only counts if it clips the element: a `position: fixed` box is clipped by nothing, and an
 *     absolute box only from its `offsetParent` on, so a popover nested under a small clipping
 *     box is not flagged. Content is cut when it crosses the edge of the ancestor while
 *     overlapping it, unless an ellipsis is meant to cut it: the ancestor itself owns
 *     `text-overflow: ellipsis`, or an owner at or below the content stays inside the ancestor's
 *     padding box, because that owner is the box that cuts and shows the dots. An owner needs an
 *     `overflow` that is not `visible`, or the dots never appear. An owner that crosses the edge
 *     is cut by the ancestor with no dots (a flex item with the default `min-width: auto` around
 *     a nowrap label), so it exempts nothing. A control whose box lies wholly outside the padding
 *     box of such an ancestor is cut too, and no ellipsis excuses it, because nothing is left to
 *     see or press.
 *  4. control-outside: a control off the window sideways, off it vertically with no scroller on y
 *     to reach it, or across the sideways edges of its nearest scroller. A control that is also
 *     wholly clipped is reported by rule 3 as well. A tab its strip has scrolled past is fine when
 *     the strip has its list of all tabs (`.tab-list-button`), which reaches every one.
 *  5. second-scrollbar: a scroller inside another scroller on the same axis.
 *  6. sideways-scroll: an element that scrolls on x (its `overflow-x` is `auto` or `scroll` and its
 *     content is wider than it) although no rule asked for that. The browser computes `overflow-x`
 *     to `auto` as soon as `overflow-y` is not `visible`, so a pane meant to scroll up and down
 *     starts to scroll sideways when one wide child or one unbreakable word sticks out. The
 *     computed style cannot tell that from a strip meant to scroll sideways, so the rule reads the
 *     authored ones: the inline style and the style rules of the readable stylesheets, where
 *     `overflow-x` or the `overflow` shorthand gives `auto` or `scroll` on x. The detail names the
 *     child that sticks out furthest. The document's own scroll is rule 1's. Limits:
 *       - A pane written with the shorthand `overflow: auto` (or `scroll`) counts as asking for x,
 *         even when its author only meant up and down. The app has dozens of such rules (a grep of
 *         frontend/src finds 38 lines of `overflow` or `overflow-x` set to `auto` or `scroll` in 33
 *         css files, such as `.right-rail-panel` and `.draft-recovery-body`). So the rule protects
 *         only panes written with `overflow-y` alone, such as `.conversation-scroll`.
 *       - Only `@media` is evaluated. A rule inside `@container`, `@supports` or a sheet with its
 *         own media condition is collected whether or not its condition holds, so the element
 *         counts as asking. The same goes for a later rule that takes an ask back. Each of these
 *         can only hide a fault, never flag one.
 *       - An ask the walk cannot read makes it flag a harmless strip: `overflow-x: var(--x)`, a
 *         scroller that scrolls from the browser's own stylesheet (`<textarea wrap="off">`,
 *         `<select multiple>`), a cross-origin sheet, a shadow root. A grep of frontend/src finds
 *         none of these in the app today. A nested selector that `matches` cannot take counts as
 *         no match, which flags the element.
 *
 * Terms. Rendered: the browser's `checkVisibility({ visibilityProperty: true })` is true, so the
 * element has a box, is not `visibility: hidden` and has no `content-visibility: hidden` ancestor.
 * A closed <details> body keeps its boxes, because Chromium hides it with `content-visibility:
 * hidden` on `::details-content`, so a test for a box alone would count it. Skipped: itself or an
 * ancestor is `[inert]` or an absolutely positioned box clipped to nothing (`.sr-only`). Control:
 * something a user can press or focus. Content: rendered, not skipped, with its own text or a
 * control. Rules 2 to 6 look only at rendered, non-skipped elements.
 *
 * Units. Rectangles, `innerWidth` and the root's `clientWidth` are in viewport pixels;
 * `clientLeft`, `clientWidth`, `offsetWidth` and the scroll sizes are in an element's own pixels.
 * Under `html { zoom: 1.5 }` the two differ, so an element's own pixels are multiplied by
 * `k = rect.width / offsetWidth` (1 when that is 0) before they meet a rectangle. The root itself
 * is already in viewport pixels. e2e/layer/audit.test.ts pins this with a measurement.
 *
 * An offender names its element as `[data-region=R] ` of the nearest region, the tag, `#id` and the
 * first two classes. The allowlist (allowlist.ts) matches that name exactly.
 */
import type { Page } from "playwright-core";

export type CheckId =
  | "page-overflow"
  | "zero-size"
  | "clipped"
  | "control-outside"
  | "second-scrollbar"
  | "sideways-scroll";

export interface Offender {
  check: CheckId;
  element: string;
  detail: string;
  /** How big the fault is in viewport pixels, for the rules that have a measure (rule 6: how far it scrolls). */
  size?: number;
}

export function auditLayout(page: Page): Promise<Offender[]> {
  // Self-contained: this function is serialized into the page.
  return page.evaluate((): Offender[] => {
    const CONTROLS =
      'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=menuitem], [role=switch], [role=checkbox], [tabindex]:not([tabindex="-1"])';
    // One tolerance for every edge comparison: rounding in the browser's integer own-pixel sizes.
    const SLACK = 1;
    const AXES = [
      {
        overflow: "overflowX",
        lo: "left",
        hi: "right",
        scroll: "scrollWidth",
        client: "clientWidth",
      },
      {
        overflow: "overflowY",
        lo: "top",
        hi: "bottom",
        scroll: "scrollHeight",
        client: "clientHeight",
      },
    ] as const;
    type Box = { left: number; top: number; right: number; bottom: number };

    const found: Offender[] = [];
    const root = document.documentElement;
    const everything = [...document.querySelectorAll("*")];
    const style = (el: Element) => getComputedStyle(el);

    const nameOf = (el: Element): string => {
      const region = el.closest("[data-region]")?.getAttribute("data-region");
      const id = el.id && !/[:«»]/.test(el.id) ? `#${el.id}` : "";
      const classes = [...el.classList]
        .slice(0, 2)
        .map((name) => `.${name}`)
        .join("");
      return `${region === undefined ? "" : `[data-region=${region}] `}${el.localName}${id}${classes}`;
    };
    const add = (check: CheckId, el: Element, detail: string, size?: number): void => {
      found.push(
        size === undefined
          ? { check, element: nameOf(el), detail }
          : { check, element: nameOf(el), detail, size },
      );
    };

    const rendered = (el: Element): boolean => el.checkVisibility({ visibilityProperty: true });

    const skips = new Map<Element, boolean>();
    const skipped = (el: Element): boolean => {
      const known = skips.get(el);
      if (known !== undefined) return known;
      const s = style(el);
      const positioned = s.position === "absolute" || s.position === "fixed";
      const hidden = s.clip === "rect(0px, 0px, 0px, 0px)" || s.clipPath === "inset(50%)";
      const result =
        el.hasAttribute("inert") ||
        (positioned && hidden) ||
        (el.parentElement !== null && skipped(el.parentElement));
      skips.set(el, result);
      return result;
    };

    const isControl = (el: Element): boolean => el.matches(CONTROLS);
    const hasText = (el: Element): boolean =>
      [...el.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && (node.nodeValue ?? "").trim() !== "",
      );
    const live = everything.filter((el) => rendered(el) && !skipped(el));
    const content = live.filter((el) => hasText(el) || isControl(el));

    const paddingBox = (el: Element): Box => {
      if (el === root) return { left: 0, top: 0, right: el.clientWidth, bottom: el.clientHeight };
      const rect = el.getBoundingClientRect();
      const own = el instanceof HTMLElement ? el.offsetWidth : 0;
      const k = own === 0 ? 1 : rect.width / own;
      const left = rect.left + el.clientLeft * k;
      const top = rect.top + el.clientTop * k;
      return { left, top, right: left + el.clientWidth * k, bottom: top + el.clientHeight * k };
    };
    const scrolls = (mode: string): boolean => mode === "auto" || mode === "scroll";

    // 1. page-overflow
    for (const el of new Set<Element>([document.scrollingElement ?? root, document.body])) {
      const was = { left: el.scrollLeft, top: el.scrollTop };
      el.scrollTo({ left: 1e6, top: 1e6, behavior: "instant" });
      const now = { left: el.scrollLeft, top: el.scrollTop };
      el.scrollTo({ ...was, behavior: "instant" });
      if (now.left > 0 || now.top > 0) {
        add(
          "page-overflow",
          el,
          `scrolls to left ${now.left}, top ${now.top} when pushed to its end`,
        );
      }
    }

    // 2. zero-size
    for (const el of content) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) {
        add("zero-size", el, `box is ${rect.width} x ${rect.height} px`);
      }
    }

    // 3. clipped: per axis, up to the first scroller. Content that overlaps a clipping ancestor
    // and crosses its edge is cut, unless an ellipsis is meant to: the ancestor owns it, or an
    // owner at or below the element stays inside the ancestor's padding box (that owner cuts the
    // text and shows the dots; one that crosses the edge is cut by the ancestor with no dots).
    // An owner needs an overflow that is not `visible`, or `text-overflow` does nothing.
    // A control wholly outside a clipping ancestor cannot be reached, whatever owns an ellipsis.
    const ellipsisOn = (el: Element): boolean => style(el).textOverflow.includes("ellipsis");
    // The box that clips `n` is the one that contains it, so the walk follows containing blocks.
    // A fixed box has none to walk: nothing above it clips it. An absolute box is clipped from its
    // `offsetParent` on, and not by the boxes between (null there ends the walk). That
    // approximates the containing block: it is wrong where a `transform`, `filter`, `contain` or
    // `will-change` ancestor makes an absolute or fixed box clip after all, where `offsetParent`
    // still names the nearest positioned ancestor, and for an absolute box in `<body>` that has no
    // positioned ancestor, whose block is the initial one.
    const clippedBy = (n: Element): Element | null => {
      const position = style(n).position;
      if (position === "fixed") return null;
      if (position === "absolute") return n instanceof HTMLElement ? n.offsetParent : null;
      return n.parentElement;
    };
    for (const el of content) {
      const rect = el.getBoundingClientRect();
      const control = isControl(el);
      let why = "";
      for (const axis of AXES) {
        const cuts = (n: Element): boolean =>
          ellipsisOn(n) && style(n)[axis.overflow] !== "visible";
        const owners: Element[] = cuts(el) ? [el] : [];
        for (let a = clippedBy(el); a && !why; a = clippedBy(a)) {
          const s = style(a);
          const mode = s[axis.overflow];
          if (scrolls(mode)) break;
          const owns = cuts(a);
          if (mode === "hidden" || mode === "clip") {
            const box = paddingBox(a);
            const overlaps = rect[axis.lo] < box[axis.hi] && rect[axis.hi] > box[axis.lo];
            const crosses =
              rect[axis.lo] < box[axis.lo] - SLACK || rect[axis.hi] > box[axis.hi] + SLACK;
            const inside = (x: Element): boolean => {
              const r = x.getBoundingClientRect();
              return r[axis.lo] >= box[axis.lo] - SLACK && r[axis.hi] <= box[axis.hi] + SLACK;
            };
            if (control && !overlaps) {
              why = `lies wholly outside ${nameOf(a)} on ${axis.lo === "left" ? "x" : "y"}`;
            } else if (overlaps && crosses && !owns && !owners.some(inside)) {
              why = `crosses the ${axis.lo} or ${axis.hi} edge of ${nameOf(a)}`;
            }
          }
          if (owns) owners.push(a);
        }
      }
      if (why) add("clipped", el, why);
    }

    // 4. control-outside
    for (const el of live) {
      if (!isControl(el) || el.matches(".session-strip:has(> .tab-list-button) .session-tab *"))
        continue;
      const rect = el.getBoundingClientRect();
      let nearest: Element | null = null;
      let onY = false;
      for (let a = el.parentElement; a; a = a.parentElement) {
        const s = style(a);
        const any = scrolls(s.overflowX) || scrolls(s.overflowY);
        if (any && nearest === null) nearest = a;
        if (scrolls(s.overflowY)) onY = true;
      }
      const box = nearest === null ? null : paddingBox(nearest);
      if (rect.left < -SLACK || rect.right > innerWidth + SLACK) {
        add(
          "control-outside",
          el,
          `spans ${rect.left} to ${rect.right} of a ${innerWidth} px window`,
        );
      } else if (!onY && (rect.top < -SLACK || rect.bottom > innerHeight + SLACK)) {
        add(
          "control-outside",
          el,
          `spans ${rect.top} to ${rect.bottom} of a ${innerHeight} px window`,
        );
      } else if (
        nearest &&
        box &&
        (rect.left < box.left - SLACK || rect.right > box.right + SLACK)
      ) {
        add(
          "control-outside",
          el,
          `spans ${rect.left} to ${rect.right} across the sides of ${nameOf(nearest)}`,
        );
      }
    }

    // 5. second-scrollbar: the document's own scroll is rule 1's.
    const scrollsOn = (el: Element, axis: (typeof AXES)[number]): boolean =>
      scrolls(style(el)[axis.overflow]) && el[axis.scroll] > el[axis.client] + SLACK;
    for (const el of live) {
      if (el === root || el === document.body) continue;
      for (const axis of AXES) {
        if (!scrollsOn(el, axis)) continue;
        for (
          let a = el.parentElement;
          a && a !== document.body && a !== root;
          a = a.parentElement
        ) {
          if (!scrollsOn(a, axis)) continue;
          add(
            "second-scrollbar",
            el,
            `scrolls on ${axis.lo === "left" ? "x" : "y"} inside ${nameOf(a)}`,
          );
          break;
        }
      }
    }

    // 6. sideways-scroll: a scroller on x that no rule asked to scroll on x. CSS computes
    // `overflow-x: visible` to `auto` once `overflow-y` is not `visible`, so the computed style
    // cannot tell a pane meant to scroll up and down from a strip meant to scroll sideways. The
    // authored rules can: the inline style, and every style rule of every readable sheet whose
    // `overflowX` (the x half of the `overflow` shorthand too) is `auto` or `scroll`. Rules are
    // read through `@media` (only when it matches), `@layer`, `@supports`, `@import` and nested
    // rules. The limits are in the header: a rule under any other condition, or one that a later
    // rule takes back, counts as asking (a fault can hide, none is invented); what the walk cannot
    // read (a cross-origin sheet, a shadow root, `var()`, the browser's own styles) is flagged.
    let askers: CSSStyleRule[] | null = null;
    const collectAskers = (rules: CSSRuleList, into: CSSStyleRule[]): void => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule && !matchMedia(rule.media.mediaText).matches) continue;
        if (rule instanceof CSSImportRule) {
          try {
            if (rule.styleSheet) collectAskers(rule.styleSheet.cssRules, into);
          } catch {
            // unreadable sheet
          }
          continue;
        }
        if (rule instanceof CSSStyleRule && scrolls(rule.style.overflowX)) into.push(rule);
        const inner = (rule as CSSGroupingRule).cssRules;
        if (inner) collectAskers(inner, into);
      }
    };
    const asked = (el: Element): boolean => {
      if (scrolls((el as HTMLElement).style.overflowX)) return true;
      if (askers === null) {
        const into: CSSStyleRule[] = [];
        for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
          if (sheet.disabled) continue;
          try {
            collectAskers(sheet.cssRules, into);
          } catch {
            // cross-origin sheet
          }
        }
        askers = into;
      }
      return askers.some((rule) => {
        try {
          return el.matches(rule.selectorText);
        } catch {
          return false;
        }
      });
    };
    for (const el of live) {
      if (el === root || el === document.body || !scrollsOn(el, AXES[0]) || asked(el)) continue;
      const box = paddingBox(el);
      // The box that sticks out furthest on the right (the deepest on a tie), below any box that
      // cuts its own content.
      let widest: Element | null = null;
      let over = 0;
      const furthest = (parent: Element): void => {
        for (const child of parent.children) {
          const past = child.getBoundingClientRect().right - box.right;
          if (past > 0 && past >= over) {
            over = past;
            widest = child;
          }
          if (style(child).overflowX === "visible") furthest(child);
        }
      };
      furthest(el);
      const own = el instanceof HTMLElement ? el.offsetWidth : 0;
      const k = own === 0 ? 1 : el.getBoundingClientRect().width / own;
      add(
        "sideways-scroll",
        el,
        `scrolls ${el.scrollWidth - el.clientWidth} px sideways with no rule asking for it${widest ? `; ${nameOf(widest)} sticks out ${Math.round(over)} px` : ""}`,
        (el.scrollWidth - el.clientWidth) * k,
      );
    }

    return found;
  });
}
