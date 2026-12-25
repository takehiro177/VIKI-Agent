import { expect, test } from "vitest";
import { linkTarget, looksLikeAddress } from "./linkTarget";

test("the destination keeps the original address and compares the browser's hostname", () => {
  const href = "HTTPS://Bücher.Example:8443/Index";
  expect(linkTarget(href)).toEqual({ href, host: "xn--bcher-kva.example", refused: false });
});

test.each([
  "https://good.example\\@evil.example/",
  "https://good.example@other.example.org/",
  "viki-note:abc",
  "http:evil.example",
])("a refused address stays text for %s", (href) => {
  expect(linkTarget(href)?.refused).toBe(true);
});

test("an email address has no web host", () => {
  const href = "mailto:reader@example.com";
  expect(linkTarget(href)).toEqual({ href, host: "", refused: false });
});

test("a relative address has no target", () => {
  expect(linkTarget("docs/index.html")).toBeNull();
});

test.each([
  ["Read https://Docs.Example:8443/guide for details", "docs.example"],
  ["See (Bücher.Example) or docs.example", "xn--bcher-kva.example"],
  ["docs.example/guide", "docs.example"],
  ["Read the guide", null],
])("the first address in %s determines the label host", (label, host) => {
  expect(looksLikeAddress(label)).toBe(host);
});
