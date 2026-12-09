/**
 * cover-text.js
 * ---------------------------------------------------------------------------
 * The cover's text that has to fit a SHAPE rather than a rectangle: the two
 * caption lines, the date boxes under the 92 panel and the masthead words
 * between the 92 panel and the stamp. Pure arithmetic, shared by the builder
 * (studio and customer), compose (through the builder) and the tests, so the
 * size the proof shows is the size the press gets: the builder writes the
 * resolved size and position into the SVG and nothing downstream refits.
 *
 * Everything is measured on the GLYPH OUTLINES, not the line box: each
 * glyph's ink box comes from the font file (metrics.json `ink`, written by
 * tools/builder/font-ink.mjs), and a line's ink is the union of its glyphs'
 * boxes laid out on their advances. Chewy has no kerning, so the advances are
 * exact. A "g" or "y" therefore counts all the way down its descender, and the
 * black key line (a stroke drawn behind the fill, half of it outside the
 * glyph) is added on every side.
 *
 * Coordinates: canvas units, y down. A line is drawn with text-anchor
 * "middle" at (x, baseline y); `x` here is that anchor, chosen so the line's
 * INK is centred where it should be, which is not the same place as its
 * advance when the first and last glyphs have different side bearings.
 */

/* -------------------------------------------------------------- names */

/** The en dash the name line is wrapped in. */
export const NAME_DASH = '–';
/* Any dash a sheet or a customer might already have put round a name -- hyphen,
   the Unicode dashes, minus -- and U+FFFD, which is what an en dash typed in
   one encoding and read in another arrives as. */
const DASHES = '\\s\\-\\u2010-\\u2015\\u2212\\uFFFD';
const TRIM_DASHES = new RegExp(`^[${DASHES}]+|[${DASHES}]+$`, 'g');

/** "Del Boy", "- Del Boy", "— Del Boy —" all become "– Del Boy –"; empty stays empty. */
export function nameLine(value) {
  const core = String(value ?? '').replace(TRIM_DASHES, '');
  return core ? `${NAME_DASH} ${core} ${NAME_DASH}` : '';
}

/* -------------------------------------------------------------- dates */

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/**
 * An issue date as the date boxes show it: the day without a leading zero, the
 * month as three capitals, the year in full. Reads "8 SEP 1981", "08 Sept
 * 1981", "September 8, 1981", "8/9/1981" (day first), "1981-09-08" and a
 * day-less "OCT 2019". A piece it cannot find is ''.
 */
export function dateParts(value) {
  const s = String(value ?? '').trim();
  const out = { day: '', month: '', year: '' };
  if (!s) return out;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return { day: String(+m[3]), month: MONTHS[+m[2] - 1] || '', year: m[1] };
  m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? `${+m[3] < 50 ? 20 : 19}${m[3]}` : m[3];
    return { day: String(+m[1]), month: MONTHS[+m[2] - 1] || '', year: y };
  }
  const word = /([A-Za-z]{3,})/.exec(s);
  if (word) {
    const i = MONTHS.indexOf(word[1].slice(0, 3).toUpperCase());
    if (i >= 0) out.month = MONTHS[i];
  }
  const year = /\b(\d{4})\b/.exec(s);
  if (year) out.year = year[1];
  const day = /\b(\d{1,2})(?:st|nd|rd|th)?\b/i.exec(s.replace(/\b\d{4}\b/, ''));
  if (day && +day[1] >= 1 && +day[1] <= 31) out.day = String(+day[1]);
  return out;
}

/** Today as "8 SEP 1981". */
export function todayIssueDate(d = new Date()) {
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/* -------------------------------------------------------------- ink */

/**
 * A line's ink at `size`, relative to the start of its advance on the
 * baseline: {adv, x0, x1, top, bottom} with top/bottom in canvas y (down), or
 * null for a line with no ink (empty, spaces).
 */
export function lineInk(text, size, m) {
  let pen = 0, x0 = Infinity, x1 = -Infinity, top = Infinity, bottom = -Infinity;
  for (const ch of String(text)) {
    const cp = ch.codePointAt(0);
    const adv = m.adv[cp] !== undefined ? m.adv[cp] : m.default;
    const b = m.ink && m.ink[cp];
    if (b) {
      x0 = Math.min(x0, pen + b[0]); x1 = Math.max(x1, pen + b[2]);
      top = Math.min(top, -b[3]); bottom = Math.max(bottom, -b[1]);
    } else if (!m.ink && ch.trim()) {
      /* No ink table for this face: the advance and a nominal cap/descender. */
      x0 = Math.min(x0, pen); x1 = Math.max(x1, pen + adv); top = Math.min(top, -0.75); bottom = Math.max(bottom, 0.25);
    }
    pen += adv;
  }
  if (!Number.isFinite(x0)) return null;
  return { adv: pen * size, x0: x0 * size, x1: x1 * size, top: top * size, bottom: bottom * size };
}

/** Where to put the text-anchor="middle" x so the ink is centred on cx. */
export function anchorForInk(ink, cx) {
  return cx - ((ink.x0 + ink.x1) / 2 - ink.adv / 2);
}

/* -------------------------------------------------------------- polygons */

/** "M1,2L3,4...Z" (absolute M/L only, as the box data is written) -> [[x, y], ...]. */
export function parsePoly(d) {
  const nums = String(d).match(/-?\d+(?:\.\d+)?/g) || [];
  const out = [];
  for (let i = 0; i + 1 < nums.length; i += 2) out.push([+nums[i], +nums[i + 1]]);
  return out;
}
export const mapPoly = (poly, fn) => poly.map(([x, y]) => fn(x, y));

export function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function segsCross(a, b, c, d) {
  const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b)
    && o(a, b, c) !== 0 && o(a, b, d) !== 0 && o(c, d, a) !== 0 && o(c, d, b) !== 0;
}
/** Is the rect {x0, y0, x1, y1} wholly inside the polygon? */
export function rectInPoly(r, poly) {
  const cs = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
  if (!cs.every(([x, y]) => pointInPoly(x, y, poly))) return false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [px, py] = poly[i];
    if (px > r.x0 && px < r.x1 && py > r.y0 && py < r.y1) return false;
    for (let k = 0; k < 4; k++) if (segsCross(poly[j], poly[i], cs[k], cs[(k + 1) % 4])) return false;
  }
  return true;
}
/** The shortest distance from a rect to the polygon's edges (the rect inside it). */
export function rectClearance(r, poly) {
  const dSeg = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  };
  const cs = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    for (const c of cs) best = Math.min(best, dSeg(c, poly[j], poly[i]));
    /* A polygon vertex poking towards the rect between its corners. */
    const [px, py] = poly[i];
    const dx = Math.max(r.x0 - px, 0, px - r.x1), dy = Math.max(r.y0 - py, 0, py - r.y1);
    best = Math.min(best, Math.hypot(dx, dy));
  }
  return best;
}
/** The polygon's widest run along the horizontal line y: [x0, x1] or null. */
export function spanAt(poly, y) {
  const xs = [];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y)) xs.push(xi + (y - yi) * (xj - xi) / (yj - yi));
  }
  xs.sort((a, b) => a - b);
  let best = null;
  for (let i = 0; i + 1 < xs.length; i += 2) if (!best || xs[i + 1] - xs[i] > best[1] - best[0]) best = [xs[i], xs[i + 1]];
  return best;
}
/** The polygon's run along the vertical line x: [y0, y1] or null. */
export function vSpanAt(poly, x) {
  const swapped = poly.map(([a, b]) => [b, a]);
  return spanAt(swapped, x);
}
const polyBounds = (poly) => ({
  x0: Math.min(...poly.map((p) => p[0])), x1: Math.max(...poly.map((p) => p[0])),
  y0: Math.min(...poly.map((p) => p[1])), y1: Math.max(...poly.map((p) => p[1])),
});

/* -------------------------------------------------------------- caption fit */

/** Clear gap between the caption text (key line included) and the black lines: 2.5 px on the mock-up. */
export const CAPTION_GAP = 18;
/** The caption's black key line: stroke width as a fraction of the font size. */
export const CAPTION_KEY = 0.11;

/** The ways to break a caption: as written, or (up to maxLines 2) at each space. */
function breaksOf(value, maxLines) {
  const s = String(value ?? '').trim();
  if (!s) return [];
  const own = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (own.length > 1) return [own.slice(0, Math.max(maxLines, 1))];
  const out = [[s]];
  if (maxLines >= 2) {
    const words = s.split(/\s+/);
    for (let i = 1; i < words.length; i++) out.push([words.slice(0, i).join(' '), words.slice(i).join(' ')]);
  }
  return out;
}

/**
 * Lay a block of lines into `poly` at `size`, centred horizontally on the
 * polygon at the block's height, and find the vertical place where every
 * line's ink -- plus half the key line and the gap -- is inside. Returns the
 * placed block (the lowest-clearance place being the most central one) or
 * null where it cannot go at this size.
 */
function placeBlock(lines, size, poly, { m, lineHeight, pad }) {
  const inks = lines.map((l) => lineInk(l, size, m));
  if (inks.some((k) => !k)) return null;
  const b = polyBounds(poly), lh = size * lineHeight, n = lines.length;
  let best = null;
  for (let cy = b.y0; cy <= b.y1; cy += 2) {
    const span = spanAt(poly, cy);
    if (!span) continue;
    const cx = (span[0] + span[1]) / 2;
    /* Baselines spaced lh apart, the block's ink centred on cy. */
    const first = -(n - 1) * lh / 2;
    const raw = inks.map((k, i) => ({ top: first + i * lh + k.top, bottom: first + i * lh + k.bottom }));
    const shift = cy - (raw[0].top + raw[n - 1].bottom) / 2;
    const rects = inks.map((k, i) => {
      const w = k.x1 - k.x0, base = first + i * lh + shift;
      return { x0: cx - w / 2 - pad, x1: cx + w / 2 + pad, y0: base + k.top - pad, y1: base + k.bottom + pad, base, ink: k };
    });
    if (!rects.every((r) => rectInPoly(r, poly))) continue;
    const clear = Math.min(...rects.map((r) => rectClearance(r, poly)));
    if (!best || clear > best.clear) best = { cx, cy, rects, clear };
  }
  if (!best) return null;
  return {
    size, cx: best.cx, cy: best.cy,
    lines: best.rects.map((r, i) => ({
      text: lines[i], x: anchorForInk(r.ink, best.cx), y: r.base,
      ink: { x0: r.x0 + pad, x1: r.x1 - pad, y0: r.y0 + pad, y1: r.y1 - pad },
    })),
  };
}

/**
 * The largest size at which `value` fits `poly` with its ink, key line and
 * gap inside, and where it goes. The quote may break onto two lines when that
 * is bigger; the name line stays on one.
 *
 * @param {object} a
 * @param {string} a.value
 * @param {Array}  a.poly       the box's inner shape, canvas units
 * @param {object} a.metrics    metrics.json's entry for the face (adv + ink)
 * @param {number} [a.maxLines] 1 or 2
 * @param {number} [a.maxSize]
 * @returns {{size, lines: [{text, x, y, ink}], cx, cy}|null}
 */
export function fitCaption({ value, poly, metrics, maxLines = 1, gap = CAPTION_GAP, key = CAPTION_KEY,
  lineHeight = 1.0, maxSize = 400, minSize = 12 }) {
  let best = null;
  for (const lines of breaksOf(value, maxLines)) {
    const at = (s) => placeBlock(lines, s, poly, { m: metrics, lineHeight, pad: gap + key * s / 2 });
    if (!at(minSize)) continue;
    let lo = minSize, hi = maxSize;
    if (at(hi)) lo = hi;
    for (let i = 0; i < 22 && hi - lo > 0.25; i++) {
      const mid = (lo + hi) / 2;
      if (at(mid)) lo = mid; else hi = mid;
    }
    const size = Math.floor(lo * 10) / 10;
    if (!best || size > best.size + 0.5) best = at(size);
  }
  return best;
}

/* -------------------------------------------------------------- date boxes */

/** No date line comes closer than this to the black divider or border. */
export const DATE_MARGIN = 25;
/* The date's size, as the mock-up draws it: the three pieces shrink together
   below this when a wide month or year would come within DATE_MARGIN of a
   black line, and never grow past it (a "1981" of narrow ones would). */
export const DATE_SIZE = 121;

/**
 * The day in the first box, the month above the year in the second, all three
 * at one size: the largest at which each, centred on its own row's white
 * space, keeps DATE_MARGIN from every black edge. The second box is two rows,
 * split halfway down; the divider slants, so the year's row sits further left
 * than the month's and each is centred on its own.
 *
 * @param {object} a
 * @param {{day, month, year}} a.parts
 * @param {Array} a.box1   the first box's white area, canvas units
 * @param {Array} a.box2   the second's
 * @returns {{size, day, month, year}} each piece {text, x, y, ink} or null when empty
 */
export function fitDate({ parts, box1, box2, metrics, margin = DATE_MARGIN, maxSize = 160, minSize = 20 }) {
  const b2 = polyBounds(box2);
  /* The row split: halfway down the second box, along its own slant. */
  const mid = (x) => { const v = vSpanAt(box2, x); return v ? (v[0] + v[1]) / 2 : (b2.y0 + b2.y1) / 2; };
  const rows = [
    { key: 'day', text: parts.day, poly: box1, row: null },
    { key: 'month', text: parts.month, poly: box2, row: 'top' },
    { key: 'year', text: parts.year, poly: box2, row: 'bottom' },
  ];
  const place = (r, size) => {
    if (!r.text) return { ok: true, out: null };
    const ink = lineInk(r.text, size, metrics);
    if (!ink) return { ok: true, out: null };
    const w = ink.x1 - ink.x0, h = ink.bottom - ink.top;
    /* The row's own white area: its vertical run at the row's centre, then
       the horizontal run at the centre of that. Twice, so each settles on
       the other. */
    const pb = polyBounds(r.poly);
    let cx = (pb.x0 + pb.x1) / 2, cy = (pb.y0 + pb.y1) / 2;
    for (let k = 0; k < 3; k++) {
      const v = vSpanAt(r.poly, cx); if (!v) return { ok: false };
      let y0 = v[0], y1 = v[1];
      if (r.row === 'top') y1 = mid(cx); else if (r.row === 'bottom') y0 = mid(cx);
      cy = (y0 + y1) / 2;
      const hs = spanAt(r.poly, cy); if (!hs) return { ok: false };
      cx = (hs[0] + hs[1]) / 2;
    }
    const rect = { x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 };
    const padded = { x0: rect.x0 - margin, x1: rect.x1 + margin, y0: rect.y0 - margin, y1: rect.y1 + margin };
    let ok = rectInPoly(padded, r.poly);
    /* Month and year keep to their own halves (the split is no black line, so no margin there). */
    if (ok && r.row === 'top') ok = rect.y1 <= Math.min(mid(rect.x0), mid(rect.x1));
    if (ok && r.row === 'bottom') ok = rect.y0 >= Math.max(mid(rect.x0), mid(rect.x1));
    const base = cy - h / 2 - ink.top;
    return { ok, out: { text: r.text, x: anchorForInk(ink, cx), y: base, ink: rect, cx, cy } };
  };
  const all = (s) => rows.map((r) => place(r, s));
  const fits = (s) => all(s).every((p) => p.ok);
  let lo = minSize, hi = maxSize;
  if (!fits(lo)) lo = 1;
  if (fits(hi)) lo = hi;
  for (let i = 0; i < 24 && hi - lo > 0.2; i++) { const m = (lo + hi) / 2; if (fits(m)) lo = m; else hi = m; }
  const size = Math.floor(lo * 10) / 10;
  const placed = all(size);
  return { size, day: placed[0].out, month: placed[1].out, year: placed[2].out };
}

/* -------------------------------------------------------------- one line in a gap */

/**
 * The largest size, at most maxSize, at which one line -- its ink, its key
 * line (`key` x size, the full stroke width) and its rotation -- spans no more
 * than `span`. Its height turned through `rot` adds to the width too.
 */
export function fitLineToSpan({ text, metrics, span, rot = 0, key = 0, maxSize }) {
  const ink = lineInk(text, 1, metrics);
  if (!ink) return maxSize;
  const a = Math.abs(rot) * Math.PI / 180;
  const per = (ink.x1 - ink.x0 + key) * Math.cos(a) + (ink.bottom - ink.top + key) * Math.sin(a);
  return Math.min(maxSize, span / per);
}
