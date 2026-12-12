// §20: card background chosen by readability. Pure pixel math (no DOM), tested by test/logo-color.test.mjs.
export type RGB = [number, number, number];
export interface Pixels { data: Uint8ClampedArray; width: number; height: number }
export type LogoColorRule = "override" | "edge" | "outline" | "brand" | "white" | "dark" | "logo";
interface Candidate { color: string; rule: LogoColorRule; score: number }

/** Distance from the background at which a pixel counts as visible (see `distance`). */
const VISIBLE_MIN = 0.2;
/** Visible share of a part from which the part is fully recognizable. */
const PART_VISIBLE = 0.5;
/** The same when the background continues the outline of a plate (a badge with the name inside). */
const PART_OUTLINE = 0.1;
/** A part is a plate when it fills this share of its bounding box (circle: 0.785). */
const PLATE_FILL = 0.75;
/** Readability needed to accept a color. */
export const READABLE_MIN = 0.95;
const EDGE_OPAQUE = 0.6;
const EDGE_UNIFORM = 0.6;
const MAX_OPTIONS = 4;

const hexRgb = (hex: string): RGB => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const toHex = (c: RGB) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`.toUpperCase();

/** 5 bits per channel: enough for the choice and few distinct colors to compare. */
const keyOf = (r: number, g: number, b: number) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
const keyRgb = (k: number): RGB => {
  const expand = (v: number) => (v << 3) | (v >> 2);
  return [expand((k >> 10) & 31), expand((k >> 5) & 31), expand(k & 31)];
};

function oklab(rgb: RGB): RGB {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
/** OKLab distance with the hue counting less than the lightness (red on blue is visible but hard to read). */
const distance = (a: RGB, b: RGB) => Math.hypot(a[0] - b[0], 0.6 * (a[1] - b[1]), 0.6 * (a[2] - b[2]));
const colorDistance = (a: string, b: string) => distance(oklab(hexRgb(a)), oklab(hexRgb(b)));

/** Median color if most of the pixels are close to it, else null. */
function uniformColor(px: RGB[]): string | null {
  if (px.length < 8) return null;
  const median = (k: number) => px.map((c) => c[k]).sort((a, b) => a - b)[px.length >> 1];
  const c: RGB = [median(0), median(1), median(2)];
  const near = px.filter((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) <= 24).length;
  return near >= px.length * EDGE_UNIFORM ? toHex(c) : null;
}

interface Part { n: number; fill: number; colors: Map<number, number> }
interface Analysis {
  /** Uniform color of an opaque image border. */
  edge: string | null;
  /** Uniform color of the pixels next to the transparent ones. */
  outline: string | null;
  /** Groups of connected opaque pixels. */
  parts: Part[];
  total: number;
  /** Up to 3 main colors of the logo. */
  main: string[];
}

function analyze({ data: d, width: w, height: h }: Pixels): Analysis {
  const rgbAt = (i: number): RGB => [d[i], d[i + 1], d[i + 2]];
  const opaque = (p: number) => d[p * 4 + 3] >= 128;

  let borderCount = 0;
  const border: RGB[] = [];
  const addBorder = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    borderCount++;
    if (d[i + 3] >= 200) border.push(rgbAt(i));
  };
  for (let x = 0; x < w; x++) { addBorder(x, 0); addBorder(x, h - 1); }
  for (let y = 0; y < h; y++) { addBorder(0, y); addBorder(w - 1, y); }

  const seen = new Uint8Array(w * h);
  const parts: Part[] = [];
  const outline: RGB[] = [];
  const all = new Map<number, number>();
  let total = 0;
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || !opaque(start)) continue;
    const colors = new Map<number, number>();
    const stack = [start];
    seen[start] = 1;
    let n = 0;
    let [x0, x1, y0, y1] = [w, 0, h, 0];
    while (stack.length) {
      const p = stack.pop()!;
      const i = p * 4;
      const x = p % w;
      const y = (p - x) / w;
      n++;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      const key = keyOf(d[i], d[i + 1], d[i + 2]);
      colors.set(key, (colors.get(key) ?? 0) + 1);
      all.set(key, (all.get(key) ?? 0) + 1);
      let outer = false;
      const visit = (inside: boolean, q: number) => {
        if (!inside || !opaque(q)) outer = true;
        else if (!seen[q]) { seen[q] = 1; stack.push(q); }
      };
      visit(x > 0, p - 1);
      visit(x < w - 1, p + 1);
      visit(y > 0, p - w);
      visit(y < h - 1, p + w);
      if (outer && d[i + 3] >= 200) outline.push(rgbAt(i));
    }
    parts.push({ n, fill: n / ((x1 - x0 + 1) * (y1 - y0 + 1)), colors });
    total += n;
  }

  const main: string[] = [];
  for (const [key, n] of [...all].sort((a, b) => b[1] - a[1])) {
    if (main.length >= 3 || n < total * 0.06) break;
    const c = toHex(keyRgb(key));
    if (main.every((m) => colorDistance(m, c) > 0.12)) main.push(c);
  }
  return {
    edge: border.length >= borderCount * EDGE_OPAQUE ? uniformColor(border) : null,
    outline: uniformColor(outline), parts, total, main,
  };
}

/** 0..1: how much of the logo can be recognized on `bg`. */
function readability(a: Analysis, bg: string, plateShare = PART_VISIBLE): number {
  const b = oklab(hexRgb(bg));
  let sum = 0;
  for (const p of a.parts) {
    let visible = 0;
    for (const [key, n] of p.colors) if (distance(oklab(keyRgb(key)), b) >= VISIBLE_MIN) visible += n;
    sum += p.n * Math.min(1, visible / p.n / (p.fill >= PLATE_FILL ? plateShare : PART_VISIBLE));
  }
  return sum / a.total;
}

/** The color of the shop list is a guess: it decides only if the logo contains it, or if the logo is all white. */
function brandFits(a: Analysis, brand: string): boolean {
  if (a.main.some((m) => colorDistance(m, brand) < 0.1)) return true;
  return a.main.length > 0 && a.main.every((m) => {
    const [l, ca, cb] = oklab(hexRgb(m));
    return l > 0.9 && Math.hypot(ca, cb) < 0.04;
  });
}

export interface LogoColorChoice {
  color: string;
  rule: LogoColorRule;
  /** Up to 4 readable colors to suggest, the chosen one first. */
  options: string[];
}

/**
 * Background for a logo: the first candidate on which it is readable, in this order: the hand-picked
 * override (§21.1), its own background,
 * its outline, the brand color, white, near-black, its main colors. None → the most readable one.
 * Returns null for an empty (fully transparent) image.
 */
export function chooseLogoColor(px: Pixels, brand: string | null = null, override: string | null = null): LogoColorChoice | null {
  const a = analyze(px);
  if (!a.total) return null;
  const hexOf = (c: string | null) => (c && /^#[0-9a-f]{6}$/i.test(c) ? c.toUpperCase() : null);
  const brandHex = hexOf(brand);
  const overrideHex = hexOf(override);
  const candidate = (color: string, rule: LogoColorRule): Candidate => ({
    color, rule,
    score: rule === "edge" ? 1 : readability(a, color, rule === "outline" ? PART_OUTLINE : PART_VISIBLE),
  });
  const list: Candidate[] = [];
  // §21.1: a hand-picked color wins when the logo is readable on it.
  if (overrideHex) list.push(candidate(overrideHex, "override"));
  if (a.edge) list.push(candidate(a.edge, "edge"));
  if (a.outline) list.push(candidate(a.outline, "outline"));
  const brandCandidate = brandHex ? candidate(brandHex, "brand") : null;
  if (brandCandidate && brandFits(a, brandHex!)) list.push(brandCandidate);
  list.push(candidate("#FFFFFF", "white"), candidate("#1A1A1A", "dark"), ...a.main.map((m) => candidate(m, "logo")));
  const best = list.find((c) => c.score >= READABLE_MIN) ?? list.reduce((x, y) => (y.score > x.score ? y : x));

  // As a suggestion the brand is always welcome, if the logo is readable on it.
  const options = [best.color];
  const overrideCandidate = list.find((c) => c.rule === "override");
  for (const c of [...(overrideCandidate ? [overrideCandidate] : []), ...(brandCandidate ? [brandCandidate] : []), ...list]) {
    if (options.length >= MAX_OPTIONS) break;
    if (c.score >= READABLE_MIN && options.every((o) => colorDistance(o, c.color) > 0.08)) options.push(c.color);
  }
  return { color: best.color, rule: best.rule, options };
}
