/**
 * The colour a canvas edge should take, from the picture on its face.
 *
 * An icon's canvas wrap is one flat colour, so the whole picture stays on the
 * front (netlify/functions/_shared/print-file.mjs solidWrapFor for the stock
 * designs; build() in product-builder.js for a customer's own). The colour is
 * "a colour prominent in the design" -- prominent, not dominant: most of these
 * pictures are a figure on a dark background, and the dominant colour of almost
 * every one is near-black. So candidate colours are scored on how much of the
 * picture they are AND how much colour they carry, with near-black, near-white
 * and grey pushed far down -- the same rule as tools/mockup/edge_colour.py,
 * which picked the stock icons' colours. That one clusters with k-means; this
 * runs in a browser on every photo, so it bins instead: 3 bits a channel, the
 * mean of each bin as its colour, near-duplicate hues merged.
 *
 * Pure apart from coloursFromImage, which only draws the image small and hands
 * the pixels to prominentColours.
 */

export const EDGE_SAMPLE = 96;          // long side the picture is reduced to
const DARK_V = 0.20, LIGHT_V = 0.94, NEAR_WHITE_S = 0.25, MIN_S = 0.18, POP_POWER = 0.5;
const MIN_ALPHA = 128;

const hsv = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const v = mx / 255, s = mx ? (mx - mn) / mx : 0;
  let h = 0;
  if (mx !== mn) {
    const d = mx - mn;
    h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h, s, v };
};

/** How good an edge this colour makes (edge_colour.py _score). */
export function edgeScore(fraction, s, v) {
  const dull = v < DARK_V || (v > LIGHT_V && s < NEAR_WHITE_S) || s < MIN_S;
  if (dull) return (fraction ** POP_POWER) * 0.02;
  return (fraction ** POP_POWER) * (s ** 2) * Math.min(1, v / 0.6);
}

const hex = (r, g, b) => '#' + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');

/**
 * The best edge colours for these pixels, best first, as '#rrggbb'.
 * @param {Uint8ClampedArray|number[]} px  RGBA
 */
export function prominentColours(px, want = 3) {
  const bins = new Map();
  let total = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < MIN_ALPHA) continue;
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const k = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    let e = bins.get(k);
    if (!e) { e = { n: 0, r: 0, g: 0, b: 0 }; bins.set(k, e); }
    e.n++; e.r += r; e.g += g; e.b += b; total++;
  }
  if (!total) return [];
  const rows = [...bins.values()].map((e) => {
    const r = e.r / e.n, g = e.g / e.n, b = e.b / e.n, c = hsv(r, g, b);
    return { hex: hex(r, g, b), ...c, score: edgeScore(e.n / total, c.s, c.v) };
  }).sort((a, b) => b.score - a.score);
  /* Neighbouring bins of one colour are one choice, not three. */
  const out = [];
  for (const r of rows) {
    const near = out.some((o) => {
      const dh = Math.min(Math.abs(o.h - r.h), 360 - Math.abs(o.h - r.h));
      return dh < 18 && Math.abs(o.v - r.v) < 0.25 && Math.abs(o.s - r.s) < 0.3;
    });
    if (!near) out.push(r);
    if (out.length >= want) break;
  }
  return out.map((r) => r.hex);
}

/** prominentColours of an <img> (or canvas), drawn small; null when its pixels cannot be read. */
export function coloursFromImage(el, want = 3, doc = globalThis.document) {
  const w0 = el.naturalWidth || el.width, h0 = el.naturalHeight || el.height;
  if (!w0 || !h0 || !doc) return null;
  const k = EDGE_SAMPLE / Math.max(w0, h0);
  const w = Math.max(1, Math.round(w0 * Math.min(1, k))), h = Math.max(1, Math.round(h0 * Math.min(1, k)));
  const c = doc.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(el, 0, 0, w, h);
  let px;
  try { px = g.getImageData(0, 0, w, h).data; } catch (e) { return null; }
  const got = prominentColours(px, want);
  return got.length ? got : null;
}
