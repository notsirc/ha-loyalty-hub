// §20: readability rule on drawn logos (no real brand). Run: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseLogoColor } from "../src/logo-color.ts";

const S = 64;
/** paint(x, y) → "#RRGGBB" or null (transparent). */
function draw(paint) {
  const data = new Uint8ClampedArray(S * S * 4);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const c = paint(x, y);
    if (!c) continue;
    const n = parseInt(c.slice(1), 16);
    data.set([n >> 16, (n >> 8) & 255, n & 255, 255], (y * S + x) * 4);
  }
  return { data, width: S, height: S };
}
const box = (x, y, x0, y0, x1, y1) => x >= x0 && x < x1 && y >= y0 && y < y1;
/** Three separate bars, like letters. */
const bars = (x, y) => box(x, y, 8, 20, 16, 44) || box(x, y, 26, 20, 34, 44) || box(x, y, 44, 20, 52, 44);

test("opaque background: the tile continues it, whatever the brand", () => {
  const c = chooseLogoColor(draw((x, y) => (bars(x, y) ? "#C01020" : "#F0E8D0")), "#C01020");
  assert.deepEqual([c.color, c.rule], ["#F0E8D0", "edge"]);
});

test("letters of the brand color never go on that color", () => {
  const c = chooseLogoColor(draw((x, y) => (bars(x, y) ? "#E30613" : null)), "#E30613");
  assert.equal(c.color, "#FFFFFF");
  assert.ok(!c.options.includes("#E30613"));
});

test("white letters: brand color, or near-black without a brand", () => {
  const logo = draw((x, y) => (bars(x, y) ? "#FFFFFF" : null));
  assert.equal(chooseLogoColor(logo, "#00594f").color, "#00594F");
  assert.equal(chooseLogoColor(logo).color, "#1A1A1A");
  assert.equal(chooseLogoColor(logo, "#FFFFFF").color, "#1A1A1A");
});

test("badge with the name inside: the tile continues the badge", () => {
  const c = chooseLogoColor(draw((x, y) => (bars(x, y) ? "#FFFFFF" : Math.hypot(x - 31.5, y - 31.5) < 31 ? "#D80041" : null)), "#E30613");
  assert.deepEqual([c.color, c.rule], ["#D80041", "outline"]);
});

test("a solid letter with small details is not a badge", () => {
  // Triangle (fills half of its box) with two yellow eyes.
  const c = chooseLogoColor(draw((x, y) => (box(x, y, 24, 36, 29, 44) || box(x, y, 35, 36, 40, 44) ? "#FFD000"
    : Math.abs(x - 32) < y / 2 ? "#000000" : null)), "#E30613");
  assert.equal(c.color, "#FFFFFF");
});

test("white and red parts: neither white nor red hides one of them", () => {
  const c = chooseLogoColor(draw((x, y) => (bars(x, y) ? (x < 30 ? "#FFFFFF" : "#E30613") : null)), "#E30613");
  assert.equal(c.color, "#1A1A1A");
});

test("a brand color missing from the logo is only suggested", () => {
  const c = chooseLogoColor(draw((x, y) => (bars(x, y) ? "#000000" : null)), "#FFD100");
  assert.deepEqual(c.options.slice(0, 2), ["#FFFFFF", "#FFD100"]);
  assert.ok(c.options.length <= 4);
});

test("empty image → null; bad brand ignored", () => {
  assert.equal(chooseLogoColor(draw(() => null)), null);
  assert.equal(chooseLogoColor(draw((x, y) => (bars(x, y) ? "#000000" : null)), "red").color, "#FFFFFF");
});

test("§21.1 override: first candidate when the logo is readable on it", () => {
  const logo = draw((x, y) => (bars(x, y) ? "#FFFFFF" : "#2040A0"));
  const c = chooseLogoColor(logo, null, "#C01020");
  assert.deepEqual([c.color, c.rule], ["#C01020", "override"]);
  assert.equal(c.options[0], "#C01020");
  assert.ok(c.options.includes("#2040A0"));
});

test("§21.1 override ignored when the logo is not readable on it", () => {
  const logo = draw((x, y) => (bars(x, y) ? "#C01020" : null));
  const c = chooseLogoColor(logo, null, "#C01020");
  assert.notEqual(c.rule, "override");
  assert.ok(!c.options.includes("#C01020"));
});

test("§21.1 the override list holds only valid codes", async () => {
  const { COLOR_OVERRIDES, colorOverride } = await import("../src/data/color-overrides.ts");
  for (const [d, c] of Object.entries(COLOR_OVERRIDES)) {
    assert.match(c, /^#[0-9A-F]{6}$/);
    assert.equal(d, d.toLowerCase());
  }
  assert.equal(colorOverride("LIDL.IT"), COLOR_OVERRIDES["lidl.it"]);
  assert.equal(colorOverride("nowhere.example"), null);
});
