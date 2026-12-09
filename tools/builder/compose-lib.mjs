/**
 * The parts of compose.mjs that need no browser, kept apart so
 * compose-tests.mjs can reach them directly: reading the sheet, reading the
 * "Artwork in folder" cell, mapping columns to the cover's text fields,
 * deciding which rows run, resume, the studio-save request and its reply, and
 * waiting for the render to land.
 *
 * Nothing here lays anything out. Layout belongs to the builder page and is
 * taken from it -- see compose.mjs.
 */
import { barcodeText, cleanB } from '../../src/scripts/barcode128.js';
import fs from 'node:fs';
import path from 'node:path';
import { productSlug } from '../../netlify/functions/_shared/slug.mjs';
import { CATEGORY_FOR_TEMPLATE } from '../../netlify/functions/_shared/catalogue-category.mjs';
import { geom, faceBox, pageBox } from '../../netlify/functions/_shared/print-geometry.mjs';
import { builderSizes } from '../../netlify/functions/_shared/sizes.mjs';
import { slugFor } from './_cli.mjs';
/* The meta description is shared with tools/fix-meta-descriptions.mjs, so a
   new product and the backfilled ones say the same, true thing. */
import { metaDescriptionFor } from './meta-copy.mjs';

export { productSlug, CATEGORY_FOR_TEMPLATE };

export const DEFAULT_ART_ROOT = 'C:\\Users\\chris\\Documents\\Comic Strip Canvas\\Comic Book Covers';
export const DEFAULT_SITE = 'https://comicstripcanvas.co.uk';
export const ART_PANEL = 'art';
export const DONE_STATUS = 'done (studio)';
export const RENDER_TIMEOUT_MS = 6 * 60 * 1000;
export const RENDER_POLL_MS = 10 * 1000;

/* ------------------------------------------------------------------ the sheet */

/** One leading apostrophe goes: the sheet uses it to keep dates and numbers as text. */
export const cleanCell = (v) => {
  const s = String(v ?? '');
  return s.startsWith("'") ? s.slice(1) : s;
};

/**
 * RFC 4180, as Google Sheets exports it: quoted cells may hold commas, line
 * breaks and doubled quotes. A BOM is dropped. Returns rows of raw cells.
 */
export function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
      continue;
    }
    if (c === '"' && cell === '') { quoted = true; continue; }
    if (c === ',') { row.push(cell); cell = ''; continue; }
    if (c === '\r' && src[i + 1] === '\n') continue;
    if (c === '\n' || c === '\r') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
    cell += c;
  }
  if (quoted) throw new Error('The CSV ends inside a quoted cell');
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

export const REQUIRED_COLUMNS = [
  'Cover', 'Status', 'Approved', 'Caption 1', 'Caption 2', 'Issue date', 'Artwork in folder',
  'Title', 'Masthead', 'Issue no.', 'Page count', 'Launch', 'Price', 'Burst colour', 'Slug', 'Product ID',
];

/** The sheet as objects keyed by header, every cell cleaned. */
export function readSheet(text) {
  const [head, ...body] = parseCsv(text);
  if (!head) throw new Error('The CSV is empty');
  const headers = head.map((h) => cleanCell(h).trim());
  const missing = REQUIRED_COLUMNS.filter((c) => !headers.includes(c));
  if (missing.length) throw new Error(`The CSV has no column${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`);
  return body.map((cells, i) => {
    const row = { _line: i + 2 };
    headers.forEach((h, k) => { row[h] = cleanCell(cells[k] ?? ''); });
    return row;
  });
}

/* ----------------------------------------------------------- the artwork cell */

const IMAGE_NAME = /^(.+?\.(?:png|jpe?g|webp|tiff?|gif))(?=$|\s|\()/i;

/**
 * "styled-art (7).jpg + cutout-art (14).png", "scarface.png + scarface-cutout.png",
 * "cutout-art (10).png (cutout only)".
 *
 * A "(…)" AFTER a file's extension is a note and is dropped; one before it,
 * as in "cutout-art (10).png", is part of the name. The file with "cutout"
 * in its name is the Classic cover's artwork. Nothing is guessed: a part
 * that is not a file name is reported, and so is no cutout or two.
 */
export function parseArtworkCell(cell) {
  const raw = String(cell ?? '').trim();
  const files = [], unreadable = [];
  for (const part of raw.split('+').map((p) => p.trim()).filter(Boolean)) {
    const m = IMAGE_NAME.exec(part);
    if (m) files.push(m[1].trim()); else unreadable.push(part);
  }
  const cutouts = files.filter((f) => /cutout/i.test(f));
  let problem = null;
  if (!files.length) problem = `no artwork file named ("${raw || 'empty'}")`;
  else if (!cutouts.length) problem = `no cutout file named — the Classic cover needs one ("${raw}")`;
  else if (cutouts.length > 1) problem = `more than one cutout named (${cutouts.join(', ')})`;
  return { raw, files, unreadable, cutout: cutouts.length === 1 ? cutouts[0] : null, problem };
}

/** The art folder and the cutout's path, or a loud error. Never another file. */
export function resolveArt(row, artRoot, exists = fs.existsSync) {
  const cover = String(row.Cover || '').trim();
  if (!cover) throw new Error('the row has no Cover name, so there is no art folder');
  const dir = path.join(artRoot, cover);
  const art = parseArtworkCell(row['Artwork in folder']);
  if (art.problem) throw new Error(art.problem);
  const absent = art.files.filter((f) => !exists(path.join(dir, f)));
  if (absent.length) {
    throw new Error(`named file${absent.length > 1 ? 's' : ''} not found in ${dir}: ${absent.join(', ')}`);
  }
  return { dir, files: art.files, cutout: art.cutout, cutoutPath: path.join(dir, art.cutout) };
}

/* ------------------------------------------------------------- field mapping */

/** Sheet column -> the cover template's text id. publisher is never touched. */
export const FIELD_MAP = Object.freeze([
  ['Caption 1', 'caption-1'],
  ['Caption 2', 'caption-2'],
  ['Issue date', 'issue-date'],
  ['Issue no.', 'issue-number'],
  ['Title', 'title'],
  ['Masthead', 'masthead'],
  ['Page count', 'page-count'],
  ['Launch', 'launch'],
  ['Price', 'price'],
]);

/** Every mapped field, an empty cell meaning empty text (not the template default). */
export function textFieldsFor(row) {
  return Object.fromEntries(FIELD_MAP.map(([col, id]) => [id, String(row[col] ?? '')]));
}

/**
 * "auto" -> a pair from COMIC_PALETTE chosen against the cut-out's hues;
 * "sample" -> the builder's own "Take colours from photo"; "#rrggbb" -> both
 * burst regions; "#rrggbb/#rrggbb" -> left and right AS SEEN on the cover
 * (the studio's setBg puts the first on the Left picker, region B, and the
 * second on the Right, region A); empty -> leave the template's colours.
 */
export function parseBurst(cell) {
  const v = String(cell ?? '').trim();
  if (!v) return { mode: 'default' };
  if (/^auto$/i.test(v)) return { mode: 'auto' };
  if (/^sample$/i.test(v)) return { mode: 'sample' };
  const parts = v.split('/').map((p) => p.trim());
  const norm = (h) => (/^#?[0-9a-f]{6}$/i.test(h) ? `#${h.replace(/^#/, '').toLowerCase()}` : null);
  const hex = parts.map(norm);
  if (parts.length <= 2 && hex.every(Boolean)) return { mode: 'hex', value: hex.length === 1 ? [hex[0], hex[0]] : hex };
  throw new Error(`Burst colour "${v}" is not auto, sample, #rrggbb or #rrggbb/#rrggbb`);
}

/** "auto" -> the palette colour that stands out most from the burst; "#rrggbb"; empty -> leave it. */
export function parseTitleColour(cell) {
  const v = String(cell ?? '').trim();
  if (!v) return { mode: 'default' };
  if (/^auto$/i.test(v)) return { mode: 'auto' };
  if (/^#?[0-9a-f]{6}$/i.test(v)) return { mode: 'hex', value: `#${v.replace(/^#/, '').toLowerCase()}` };
  throw new Error(`Title colour "${v}" is not auto or #rrggbb`);
}

/* ---------------------------------------------------------- comic palette */

/**
 * The colours "auto" may choose from, for the burst and for the title. The
 * first three are CSC's own; the other three fill the wheel around them at
 * full comic-print brightness: a pure red, an orange between red and yellow,
 * and a purple between cyan and pink.
 *
 * Green (#00b140) was in the first cut and is out: warm skin pushed nearly
 * every cover to green and cyan. It is still there to be asked for by hex.
 */
export const COMIC_PALETTE = Object.freeze([
  { name: 'pink', hex: '#ec008c' },
  { name: 'yellow', hex: '#fff200' },
  { name: 'cyan', hex: '#00aeef' },
  { name: 'red', hex: '#ff0000' },
  { name: 'orange', hex: '#ff8000' },
  { name: 'purple', hex: '#8a2be2' },
]);

const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Hue in degrees, and chroma 0..1 -- how coloured, as opposed to grey, black or white. */
export function hueChroma(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn;
  if (!c) return { h: 0, c: 0 };
  let h;
  if (mx === r) h = ((g - b) / c) % 6;
  else if (mx === g) h = (b - r) / c + 2;
  else h = (r - g) / c + 4;
  return { h: (h * 60 + 360) % 360, c: c / 255 };
}

export const hueDistance = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

export const HUE_BINS = 36;

/**
 * The subject's hues: a 36-bin histogram of its opaque pixels, each weighted
 * by its chroma. Chroma rather than HSV saturation, because HSV calls a
 * near-black pixel with a little noise in it fully saturated -- and a cut-out
 * is full of dark hair and shadow that has no colour worth avoiding.
 */
export function subjectHues(rgba, w, h, { alphaMin = 128 } = {}) {
  const bins = new Float64Array(HUE_BINS);
  for (let i = 0; i < w * h * 4; i += 4) {
    if (rgba[i + 3] < alphaMin) continue;
    const { h: hue, c } = hueChroma(rgba[i], rgba[i + 1], rgba[i + 2]);
    if (c > 0) bins[Math.floor(hue / (360 / HUE_BINS)) % HUE_BINS] += c;
  }
  return bins;
}

/**
 * How far a hue stands from the subject: the weighted mean distance to its
 * hues, each distance capped at 90 degrees so a colour is not rewarded for
 * being opposite one hue while sitting on top of another. 90 for a subject
 * with no colour at all.
 */
export function standOff(hue, bins) {
  let s = 0, wsum = 0;
  bins.forEach((wt, i) => {
    if (!wt) return;
    s += wt * Math.min(90, hueDistance(hue, (i + 0.5) * (360 / HUE_BINS)));
    wsum += wt;
  });
  return wsum ? s / wsum : 90;
}

/** The two burst halves must read as two colours. */
export const PAIR_MIN_GAP = 40;

/** FNV-1a, 32 bit: a stable number for a slug, the same on every machine and run. */
export function slugHash(s) {
  let h = 0x811c9dc5;
  for (const ch of String(s)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/* A palette colour qualifies when it is QUALIFY_DEG or more from the
   subject's single strongest hue -- the centre of the 10-degree bin holding
   the most chroma. (Measured against every hue over a 10% share at 60
   degrees, warm skin left only cyan and purple, and 13 of 18 covers came out
   cyan/purple.) */
export const QUALIFY_DEG = 30;

/** The centre of the subject's strongest hue bin, or null for a subject with no colour. Ties: the lower bin. */
export function strongestHue(bins) {
  let best = -1, w = 0;
  bins.forEach((v, i) => { if (v > w) { w = v; best = i; } });
  return best < 0 ? null : (best + 0.5) * (360 / HUE_BINS);
}

/**
 * Every allowed pair, best first: judged by the weaker of the two (so neither
 * half sits on the subject), then by their total, then by palette order.
 */
export function rankPairs(bins, palette = COMIC_PALETTE) {
  const scored = palette.map((p, i) => {
    const hue = hueChroma(...rgbOf(p.hex)).h;
    return { ...p, i, hue, score: standOff(hue, bins) };
  });
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const pairs = [];
  for (let a = 0; a < scored.length; a++) {
    for (let b = a + 1; b < scored.length; b++) {
      const A = scored[a], B = scored[b];
      if (hueDistance(A.hue, B.hue) < PAIR_MIN_GAP) continue;
      pairs.push({ A, B, weak: r3(Math.min(A.score, B.score)), sum: r3(A.score + B.score), order: a * 100 + b });
    }
  }
  pairs.sort((p, q) => q.weak - p.weak || q.sum - p.sum || p.order - q.order);
  return { pairs, scored };
}

/**
 * The burst pair. Every pair QUALIFIES whose two colours are each at least
 * QUALIFY_DEG from the subject's strongest hue (and, as for every pair, at
 * least PAIR_MIN_GAP apart); the slug's hash picks one of them -- in rank
 * order, so the list is the same every run -- never the row's place in the
 * sheet. So a given cover always gets the same colours. When nothing
 * qualifies, the best-scoring pair is used. The better half goes on the left,
 * as seen on the cover: `left` and `right` go to setBg in that order.
 */
export function chooseBurst(bins, { slug = '', palette = COMIC_PALETTE } = {}) {
  const { pairs, scored } = rankPairs(bins, palette);
  const strongest = strongestHue(bins);
  const dominant = strongest === null ? [] : [strongest];
  const clear = (c) => dominant.every((h) => hueDistance(c.hue, h) >= QUALIFY_DEG);
  const qualifying = pairs.filter((p) => clear(p.A) && clear(p.B));
  const pool = qualifying.length ? qualifying : [pairs[0]];
  const pick = pool[slugHash(slug) % pool.length];
  const [left, right] = pick.A.score >= pick.B.score ? [pick.A, pick.B] : [pick.B, pick.A];
  return {
    left: left.hex, right: right.hex, names: [left.name, right.name],
    qualifying: qualifying.map((p) => `${p.A.name}/${p.B.name}`), fellBack: !qualifying.length,
    dominant: dominant.map((h) => Math.round(h)),
    scores: Object.fromEntries(scored.map((s) => [s.name, Math.round(s.score * 10) / 10])),
  };
}

/** WCAG relative luminance and contrast ratio. */
export function luminance(hex) {
  const [r, g, b] = rgbOf(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/* The title must stand at least this far off BOTH burst halves (WCAG
   contrast ratio). White and black join the palette as candidates; white
   is what is used when nothing reaches the floor. */
export const TITLE_MIN_CONTRAST = 3;
export const TITLE_WHITE = Object.freeze({ name: 'white', hex: '#ffffff' });
export const TITLE_BLACK = Object.freeze({ name: 'black', hex: '#000000' });
/** The key line each title colour is drawn with: white on black, black on everything else. */
export const keyLineFor = (hex) => (String(hex).toLowerCase() === '#000000' ? '#ffffff' : '#000000');

/**
 * The title colour against a burst pair. Candidates are the palette (less
 * the pair's own two) plus white and black. Only those with at least
 * TITLE_MIN_CONTRAST against each half count; of those, the one whose
 * weaker contrast is strongest wins, ties going to the earlier candidate
 * (palette order, then white, then black). If none reaches the floor,
 * white.
 */
export function chooseTitle(pair, palette = COMIC_PALETTE) {
  const candidates = [...palette.filter((p) => p.hex !== pair[0] && p.hex !== pair[1]), TITLE_WHITE, TITLE_BLACK];
  let best = null;
  for (const p of candidates) {
    const c = Math.min(contrastRatio(p.hex, pair[0]), contrastRatio(p.hex, pair[1]));
    if (c < TITLE_MIN_CONTRAST) continue;
    if (!best || Math.round(c * 1000) > Math.round(best.c * 1000)) best = { ...p, c };
  }
  const floor = !best;
  if (floor) best = { ...TITLE_WHITE, c: Math.min(contrastRatio(TITLE_WHITE.hex, pair[0]), contrastRatio(TITLE_WHITE.hex, pair[1])) };
  return { hex: best.hex, name: best.name, keyLine: keyLineFor(best.hex), contrast: Math.round(best.c * 100) / 100, floor };
}

/** Optional per-row Zoom / OffsetX / OffsetY. Present and not a number is an error. */
export function parseOverrides(row) {
  const out = {};
  for (const [col, key] of [['Zoom', 'zoom'], ['OffsetX', 'offsetX'], ['OffsetY', 'offsetY']]) {
    const v = String(row[col] ?? '').trim();
    if (!v) continue;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`${col} "${v}" is not a number`);
    out[key] = n;
  }
  return out;
}

/**
 * The Classic cover's furniture overrides: LaunchX / LaunchY / LaunchScale,
 * CaptionX / CaptionY, BarcodeX / BarcodeY, in canvas units (the piece's top
 * left corner). Each piece's X and Y come together or not at all, and
 * LaunchScale (0.75..1) needs LaunchX and LaunchY with it. Empty cells are no
 * override.
 *
 * @returns {{badge?: {x, y, scale?}, caption?: {x, y}, barcode?: {x, y}}}
 */
export function parseFurniture(row) {
  const num = (col) => {
    const v = String(row[col] ?? '').trim();
    if (!v) return null;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`${col} "${v}" is not a number`);
    return n;
  };
  const out = {};
  for (const [piece, px] of [['badge', 'Launch'], ['caption', 'Caption'], ['barcode', 'Barcode']]) {
    const x = num(`${px}X`), y = num(`${px}Y`);
    const scale = piece === 'badge' ? num('LaunchScale') : null;
    if (x === null && y === null && scale === null) continue;
    if (x === null || y === null) throw new Error(`${px}X and ${px}Y go together (got ${px}X "${row[`${px}X`] ?? ''}", ${px}Y "${row[`${px}Y`] ?? ''}")`);
    if (scale !== null && !(scale >= 0.75 && scale <= 1)) throw new Error(`LaunchScale ${scale} is outside 0.75..1`);
    out[piece] = scale !== null ? { x, y, scale } : { x, y };
  }
  return out;
}

/**
 * What the cover's barcode says: the sheet's Barcode cell, else
 * CSC-<first 10 letters of the slug>-<issue date as DDMMYY> (barcode128.js).
 */
export function barcodeFor(row, slug) {
  const own = cleanB(String(row.Barcode ?? '').trim());
  return own || barcodeText(slug, row['Issue date']);
}

/* ------------------------------------------------------------- bleed */

/**
 * Wherever the source photo cuts the subject off -- the bottom, usually, and
 * sometimes a side -- the cut-out must run past the trim, or the cover shows
 * a straight edge inside the front of the canvas. The automatic placement has
 * always kept the bottom past the page; this is the same rule for every row,
 * override rows included, and for the sides as well as the bottom.
 *
 * COVER_BLEED_WRAP_IN is how far past the trim that is, in inches of wrap.
 * 0 = the trim itself, which is what the automatic placement aims at. The
 * gallery wrap (WRAP.gallery, 2.5 in) would hide the edge down the sides of a
 * gallery canvas too, but at the Small size that is 1208 canvas units past the
 * bottom of the page, and 14 of the 20 auto-placed covers on record stop short
 * of it -- so the target stays at the trim until that is decided, and every
 * row reports its gallery shortfall alongside (bleed.gallery).
 */
export const COVER_BLEED_WRAP_IN = 0;
const COVER_CANVAS = Object.freeze({ width: 4200, height: 5800 });

/**
 * The lines a cut edge must reach, in cover canvas units: the face (trim)
 * plus `wrapIn` of wrap, taken at whichever cover size needs the most -- so
 * no size shows the edge.
 */
export function coverBleedTarget(wrapIn = COVER_BLEED_WRAP_IN, canvas = COVER_CANVAS) {
  let left = Infinity, right = -Infinity, bottom = -Infinity;
  for (const z of builderSizes('portrait')) {
    const g = geom(canvas, { w: z.w, h: z.h }, 'fill', wrapIn);
    const b = wrapIn ? pageBox(canvas, g) : faceBox(canvas, g);
    left = Math.min(left, b.left); right = Math.max(right, b.right); bottom = Math.max(bottom, b.bottom);
  }
  return { left, right, bottom, wrapIn };
}

/** The share of an edge's pixels that must be opaque for the subject to count as cut there. */
export const CUT_EDGE_MIN = 0.01;

/**
 * Which edges of a cut-out the subject is cut off at: the opaque pixels
 * (alpha >= 128) in the outermost two rows or columns, as a share of that
 * edge's length. The top is not checked -- the masthead covers it.
 *
 * @param {Uint8Array} data  RGBA, row-major   @param {number} w @param {number} h
 * @returns {{bottom: boolean, left: boolean, right: boolean, share: {bottom, left, right}}}
 */
export function cutEdges(data, w, h, { min = CUT_EDGE_MIN, band = 2 } = {}) {
  const op = (x, y) => data[(y * w + x) * 4 + 3] >= 128;
  const count = (fn, n) => { let c = 0; for (let i = 0; i < n; i++) if (fn(i)) c++; return c / n; };
  const across = (y0) => count((x) => [...Array(band).keys()].some((d) => op(x, y0 - d)), w);
  const down = (x0, dir) => count((y) => [...Array(band).keys()].some((d) => op(x0 + dir * d, y)), h);
  const share = { bottom: across(h - 1), left: down(0, 1), right: down(w - 1, -1) };
  return { bottom: share.bottom >= min, left: share.left >= min, right: share.right >= min, share };
}

/**
 * How far each cut edge of the placed cut-out stops short of the target, in
 * canvas units (0 = it reaches). The cut is the source image's own edge, so
 * on a padded copy it sits `pad` in from the drawn image's edge.
 *
 * @param {{x,y,w,h}} image   the drawn image on the canvas (imageRect)
 * @param {number} natW       the drawn image's pixel width
 * @param {{bottom,left,right}} cut   cutEdges() of the ORIGINAL cut-out
 * @param {{left,right}} [pad]        transparent pixels added on each side
 * @param {number} [origW]            the original's pixel width (padded copies)
 */
export function bleedShortfall({ image, natW, cut, pad = null, origW = null, target = coverBleedTarget() }) {
  const k = image.w / natW;
  const padL = pad ? pad.left || 0 : 0;
  const lines = {
    bottom: image.y + image.h,
    left: image.x + padL * k,
    right: image.x + (padL + (origW ?? natW)) * k,
  };
  const short = {
    bottom: cut.bottom ? Math.max(0, target.bottom - lines.bottom) : 0,
    left: cut.left ? Math.max(0, lines.left - target.left) : 0,
    right: cut.right ? Math.max(0, target.right - lines.right) : 0,
  };
  const worst = Object.entries(short).filter(([, v]) => v > 0.5).sort((a, b) => b[1] - a[1]);
  return {
    ok: !worst.length, short, lines, target,
    reason: worst.length
      ? 'the cut-out ' + worst.map(([e, v]) => `${e === 'bottom' ? 'bottom' : e + ' edge'} ends ${Math.round(v)} units inside the ${target.wrapIn ? `trim + ${target.wrapIn} in wrap` : 'trim'} (at ${Math.round(lines[e])}, needs ${Math.round(target[e])})`).join('; ')
      : null,
  };
}

export const isApproved = (row) => /^true$/i.test(String(row.Approved ?? '').trim());
export const isDone = (row) => String(row.Status ?? '').trim().toLowerCase() === DONE_STATUS;
export const slugOf = (row) => String(row.Slug ?? '').trim();

/**
 * Which rows run, and why the others do not.
 *
 *   Status "Done (studio)"       always skipped
 *   --save and not Approved      skipped -- save only ever touches approved rows
 *   --save and in a run log      skipped as already replaced, unless --force
 *   --only                       everything else is left out silently; names
 *                                that match no row are returned in `missing`
 */
export function planRows(rows, { only = null, save = false, force = false, replaced = new Set() } = {}) {
  const want = only ? String(only).split(',').map((s) => s.trim()).filter(Boolean) : null;
  const have = new Set(rows.map(slugOf));
  const plan = [];
  for (const row of rows) {
    const slug = slugOf(row);
    if (want && !want.includes(slug)) continue;
    let skip = null;
    if (!slug) skip = 'the row has no Slug';
    else if (isDone(row)) skip = 'Status is Done (studio)';
    else if (save && !isApproved(row)) skip = 'not approved — --save only touches Approved = TRUE';
    else if (save && !force && replaced.has(slug)) skip = 'already replaced in an earlier run (use --force)';
    plan.push({ slug, row, run: !skip, skip });
  }
  return { plan, missing: want ? want.filter((w) => !have.has(w)) : [] };
}

/* ------------------------------------------------------------------- resume */

/** Every run log under each root's subfolders: <root>/<run>/_runs/*.json. */
export function readRunLogs(roots) {
  const logs = [], seen = new Set();
  for (const root of roots) {
    let runs = [];
    try { runs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { continue; }
    for (const d of runs) {
      const dir = path.join(root, d.name, '_runs');
      let files = [];
      try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { continue; }
      for (const f of files) {
        const file = path.resolve(dir, f);
        if (seen.has(file)) continue;
        seen.add(file);
        try { logs.push({ file, log: JSON.parse(fs.readFileSync(file, 'utf8')) }); } catch { /* half-written */ }
      }
    }
  }
  return logs;
}

/** Slugs a save run replaced -- saved AND rendered, not merely posted. */
export function previouslyReplaced(logs) {
  const out = new Set();
  for (const { log } of logs) {
    if (!log || log.tool !== 'compose' || log.mode !== 'save') continue;
    for (const r of log.rows || []) if (r && r.result === 'ok' && r.replaced) out.add(r.slug);
  }
  return out;
}

/* --------------------------------------------------------------- studio-save */

/** product-builder.js readReply(), mirrored. */
export async function readReply(res) {
  const text = await res.text().catch(() => '');
  try { return { data: JSON.parse(text), text }; } catch { return { data: {}, text }; }
}

/** product-builder.js reasonFrom(), mirrored. */
export function reasonFrom(res, data, text, fallback) {
  if (data && data.error) return data.error;
  if (res.status === 413) {
    return 'The request was too large for the server to accept (HTTP 413) — '
      + 'this should not happen now the artwork is uploaded separately.';
  }
  const body = (text || '').trim().replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 140);
  return `${fallback} (HTTP ${res.status}${body ? ': ' + body : ''})`;
}

/** The upload keys, panel by panel, from the recipe the page produced. */
export function uploadKeys(recipe) {
  const keys = {};
  for (const p of recipe.panels || []) {
    if (!p || p.placeholder || !p.rawKey) throw new Error(`panel ${p && p.id} has no uploaded artwork`);
    keys[p.id] = p.rawKey;
  }
  return keys;
}

/**
 * The fields studio-save is sent, in the builder's order.
 *
 * With a productId: what replaceArtwork() sends (Replace artwork).
 * Without one: what the saveProduct handler sends (Save as product) --
 * title, sceneSvg, recipe, then one upload:<panel> key per panel. No
 * productId, no style (a new product's first artwork is always Classic, and
 * studio-save refuses anything else), no category (studio-save takes it from
 * the template).
 */
export function saveFields({ productId = null, title = null, svg, recipe }) {
  const rest = { ...recipe };
  delete rest.svg;
  const fields = productId
    ? [['productId', productId], ['style', 'classic'], ['sceneSvg', svg || ''], ['recipe', JSON.stringify(rest)]]
    : [['title', String(title || '').trim()], ['sceneSvg', svg || ''], ['recipe', JSON.stringify(rest)]];
  if (!productId && !fields[0][1]) throw new Error('a new product needs a title (the sheet\'s Cover cell)');
  for (const [id, key] of Object.entries(uploadKeys(recipe))) fields.push([`upload:${id}`, key]);
  return fields;
}

export function saveForm(args) {
  const fd = new FormData();
  for (const [k, v] of saveFields(args)) fd.append(k, v);
  return fd;
}

export const validProductId = (id) => /^[A-Za-z0-9._-]{1,120}$/.test(String(id || ''));

/**
 * POST /api/studio-save the way the Replace button (productId) or the Save as
 * product button (title, no productId) does, with its checks.
 */
export async function postSave({ site, secret, productId = null, title = null, svg, recipe, fetchImpl = fetch }) {
  const res = await fetchImpl(`${site}/api/studio-save`, {
    method: 'POST',
    headers: { 'X-CSC-Internal-Secret': secret },
    body: saveForm({ productId, title, svg, recipe }),
  });
  const { data, text } = await readReply(res);
  if (res.status === 401) throw new Error('The studio secret was not accepted (CSC_INTERNAL_SECRET in .env).');
  if (!res.ok || !data.ok) {
    const err = new Error(reasonFrom(res, data, text, productId ? 'Could not replace the artwork' : 'Could not save the product'));
    /* A create whose renderer did not start still made the draft: the id must
       be recorded, or the next run would create it again. */
    if (!productId && data && data.id && data.mode === 'create') err.created = data;
    throw err;
  }
  return data;
}

/* ------------------------------------------------------- create or replace */

/**
 * The ids file beside the sheet: "Cover Refresh.csv" -> "Cover Refresh.ids.csv".
 * Slug -> Product ID for every product compose created, so a row whose Product
 * ID is still blank in the sheet is never created twice.
 */
export function idsFileFor(csvPath) {
  const p = path.resolve(csvPath);
  return path.join(path.dirname(p), `${path.basename(p, path.extname(p))}.ids.csv`);
}

export const IDS_HEADER = ['Slug', 'Product ID', 'Title', 'Created'];

/** Slug -> {id, title, created}. A missing file is an empty map. */
export function readIds(file) {
  const out = new Map();
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  const [head, ...rows] = parseCsv(text);
  if (!head) return out;
  const col = (name) => head.map((h) => cleanCell(h).trim()).indexOf(name);
  const [s, i, t, c] = IDS_HEADER.map(col);
  if (s < 0 || i < 0) throw new Error(`${file} has no Slug / Product ID header`);
  for (const r of rows) {
    const slug = String(r[s] || '').trim(), id = String(r[i] || '').trim();
    if (slug && id) out.set(slug, { id, title: t >= 0 ? r[t] || '' : '', created: c >= 0 ? r[c] || '' : '' });
  }
  return out;
}

const csvCell = (v) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

/** Append one created product. Writes the header when the file is new. */
export function appendId(file, { slug, id, title = '', created = new Date().toISOString() }) {
  const fresh = !fs.existsSync(file) || fs.statSync(file).size === 0;
  const line = [slug, id, title, created].map(csvCell).join(',');
  fs.appendFileSync(file, `${fresh ? IDS_HEADER.join(',') + '\n' : ''}${line}\n`, 'utf8');
}

/** Slug -> id of every product a compose run log says it created. */
export function createdIds(logs) {
  const out = new Map();
  for (const { log } of logs) {
    if (!log || log.tool !== 'compose' || log.mode !== 'save') continue;
    for (const r of log.rows || []) if (r && r.created && r.created.id) out.set(r.slug, { id: r.created.id, title: r.cover || '' });
  }
  return out;
}

/**
 * CREATE or REPLACE for one row.
 *
 *   Product ID filled               REPLACE that product (as before)
 *   blank, and in ids.csv/run logs  REPLACE the product compose created, with a
 *                                   warning that the sheet is still blank
 *   blank, and nowhere else         CREATE
 *   filled but different from what
 *   compose recorded creating       refused: which one is meant is not ours to guess
 */
export function routeRow(row, { ids = new Map(), logged = new Map(), idsFile = 'the ids file' } = {}) {
  const slug = slugOf(row);
  const sheetId = String(row['Product ID'] ?? '').trim();
  const known = ids.get(slug) || logged.get(slug) || null;
  const where = ids.has(slug) ? path.basename(idsFile) : 'an earlier run log';
  if (sheetId) {
    if (!validProductId(sheetId)) return { mode: 'refuse', error: `Product ID "${sheetId}" is not well formed` };
    if (known && known.id !== sheetId.replace(/^drafts\./, '')) {
      return { mode: 'refuse', error: `the sheet's Product ID ${sheetId} is not the ${known.id} that ${where} records compose creating for ${slug}` };
    }
    return { mode: 'replace', productId: sheetId };
  }
  if (known) {
    return {
      mode: 'replace', productId: known.id, fromIds: true,
      warning: `Product ID is still blank in the sheet; ${where} records creating ${known.id} for ${slug}, so this is a Replace. Copy ${known.id} into the sheet.`,
    };
  }
  return { mode: 'create' };
}

const norm = (s) => String(s ?? '').trim().toLowerCase();
const baseId = (id) => String(id || '').replace(/^drafts\./, '');

/**
 * The slug a NEW product gets, and whether it may be created at all.
 *
 * studio-save gives a new product productSlug(title) and nothing more. The
 * catalogue's convention for a cover that shares its name with a product in
 * another category is "<name>-cover" (bob-marley-cover beside
 * bob-marley-icon, bruce-lee-cover beside bruce-lee): 21 of the 24 such covers
 * carry it, the three without it (ed-sheeran, muhammad-ali, walter-white) are
 * older. So: the suffix whenever another category has the same title or the
 * bare slug is taken. compose patches that slug onto the draft studio-save
 * makes.
 *
 * Refused, never created, when the same category already has the title, or the
 * slug the product would end up with (or the bare one, inside the category) is
 * taken. Drafts count; case does not.
 *
 * @param products  every product, drafts included: {_id, title, slug, category}
 */
export function duplicateCheck({ title, category, products }) {
  const t = norm(title);
  const bare = productSlug(title);
  const suffix = (CATEGORY_CONVENTIONS[category] || {}).suffix || null;
  const view = (p) => ({ id: baseId(p._id), title: p.title, slug: p.slug, category: p.category, draft: String(p._id).startsWith('drafts.') });
  const replaceWith = (p, why) => ({
    ok: false, bare, slug: null, conflict: view(p),
    reason: `${why}: "${p.title}" (${p.slug || 'no slug'}, ${p.category || 'no category'}${String(p._id).startsWith('drafts.') ? ', draft' : ''}). `
      + `This row should be a Replace with Product ID ${baseId(p._id)}.`,
  });
  const inCat = products.filter((p) => p.category === category);
  const sameTitle = inCat.find((p) => norm(p.title) === t);
  if (sameTitle) return replaceWith(sameTitle, `${category} already has this title`);
  const sameBare = inCat.find((p) => norm(p.slug) === bare || (suffix && norm(p.slug) === bare + suffix));
  if (sameBare) return replaceWith(sameBare, `${category} already has the slug ${sameBare.slug}`);
  const elsewhere = products.filter((p) => p.category !== category);
  const twin = elsewhere.find((p) => norm(p.title) === t || norm(p.slug) === bare);
  const slug = twin && suffix ? bare + suffix : bare;
  const taken = products.find((p) => norm(p.slug) === slug);
  if (taken) return replaceWith(taken, `the slug ${slug} is already taken`);
  return {
    ok: true, bare, slug, suffixed: slug !== bare,
    twin: twin ? view(twin) : null,
    reason: twin
      ? `no duplicate; "${twin.title}" exists as ${twin.slug} in ${twin.category}, so the slug is ${slug} (studio-save would give ${bare}; compose patches it)`
      : `no duplicate; slug ${slug}`,
  };
}

/* What every cover carries that studio-save does not set on a new product.
   Read off the catalogue: 55 of 56 published covers have exactly these, and
   the one without them is a studio-made product (walter-white) -- which is the
   gap this fills. Description and SEO are the covers' own templates, title
   substituted; prices are not on products at all (checkout prices by format
   and size), so there is no price to set. */
export const COVER_TEMPLATES = Object.freeze({
  description: (t) => `${t} reimagined as a bold, vintage-style comic book cover. Dynamic composition with classic `
    + 'comic-book colour palette and dramatic halftone shading. Available as poster print, standard canvas, or gallery canvas.',
  metaTitle: (t) => `${t} | Comic Cover Art UK`,
  metaDescription: (t) => metaDescriptionFor({ category: 'comic-book-covers', title: t }).text,
  accentColor: '#EC008C',
  featured: false,
  tags: [],
});

/* The same for icons, read off the 187 icons that carry it (the other 57 are
   studio-made and empty -- the gap again): 176 share this description, 182
   this meta title, 176 this meta description; accent #FFF200 on all 187. */
export const ICON_TEMPLATES = Object.freeze({
  description: (t) => `${t} transformed into a striking pop-art comic icon. Bold graphic portrait with vivid primary `
    + 'colours and clean comic-book lines. Available as poster print, standard canvas, or gallery canvas.',
  metaTitle: (t) => `${t} | Comic Icon Art UK`,
  metaDescription: (t) => metaDescriptionFor({ category: 'comic-book-icons', title: t }).text,
  accentColor: '#FFF200',
  featured: false,
  tags: [],
});

/* And strips, read off the 8 live ones: one description, meta title and
   meta description between them, accent #00AEEF on all 8, and "-strip" where
   the name is shared (billie-eilish-strip, scarface-strip). */
export const STRIP_TEMPLATES = Object.freeze({
  description: (t) => `${t} captured in a dynamic multi-panel comic strip. Action, humour, and iconic moments brought `
    + 'to life in classic comic-book storytelling style. Available as poster print, standard canvas, or gallery canvas.',
  metaTitle: (t) => `${t} | Comic Strip Art UK`,
  metaDescription: (t) => metaDescriptionFor({ category: 'comic-book-strips', title: t }).text,
  accentColor: '#00AEEF',
  featured: false,
  tags: [],
});

/** Copy templates and slug suffix per category. A category not here gets neither. */
export const CATEGORY_CONVENTIONS = Object.freeze({
  'comic-book-covers': { templates: COVER_TEMPLATES, suffix: '-cover' },
  'comic-book-icons': { templates: ICON_TEMPLATES, suffix: '-icon' },
  'comic-book-strips': { templates: STRIP_TEMPLATES, suffix: '-strip' },
});

export const COPY_COLUMNS = Object.freeze({ description: 'Description', metaTitle: 'SEO title', metaDescription: 'SEO description' });

/**
 * The patch for a NEW cover's draft, applied once its render has landed.
 *
 * The sheet's Description / SEO title / SEO description, where filled, are
 * SET -- they are what somebody wrote for this product. Everything else
 * follows the category's structure and is setIfMissing, so an edit made in the
 * Studio while the render ran is never overwritten. sortOrder is the next
 * after the category's highest, drafts included.
 *
 * @returns {{set, setIfMissing, sources, ops}}  sources: field -> 'sheet' | 'template' | 'category';
 *          ops: the patch operations, in the order they are applied
 */
export function copyPatch({ row, title, category, products }) {
  const set = {}, setIfMissing = {}, sources = {};
  const sheet = (k) => String(row[COPY_COLUMNS[k]] ?? '').trim();
  const conv = CATEGORY_CONVENTIONS[category] || null;
  const tpl = conv && conv.templates;
  const put = (field, value, source) => { (source === 'sheet' ? set : setIfMissing)[field] = value; sources[field] = source; };
  if (sheet('description')) put('description', sheet('description'), 'sheet');
  else if (tpl) put('description', tpl.description(title), 'template');
  for (const k of ['metaTitle', 'metaDescription']) {
    if (sheet(k)) put(`seo.${k}`, sheet(k), 'sheet');
    else if (tpl) put(`seo.${k}`, tpl[k](title), 'template');
  }
  if (tpl) {
    put('accentColor', tpl.accentColor, 'category');
    put('featured', tpl.featured, 'category');
    put('tags', tpl.tags, 'category');
    const orders = products.filter((p) => p.category === category && Number.isFinite(p.sortOrder)).map((p) => p.sortOrder);
    put('sortOrder', (orders.length ? Math.max(...orders) : 0) + 1, 'category');
  }
  /* In order, as separate operations of one patch: seo.* needs the seo object
     to exist first, and one operation's keys have no defined order. */
  const ops = [];
  if ([...Object.keys(set), ...Object.keys(setIfMissing)].some((k) => k.startsWith('seo.'))) ops.push({ setIfMissing: { seo: {} } });
  if (Object.keys(setIfMissing).length) ops.push({ setIfMissing });
  if (Object.keys(set).length) ops.push({ set });
  return { set, setIfMissing, sources, ops };
}

/** Exactly what studio-save writes on a NEW product (studio-save.mjs, the create branch). */
export function studioSaveCreates({ title, category }) {
  return {
    title, slug: productSlug(title), category, isPersonalised: false, images: '[] (the render fills listing + web)',
    artworkHistory: '[1 entry]', renderStartedAt: '<now>', printFile: '(the render)',
  };
}

/** POST /api/studio-render/<id> -- the by-hand repair, asked for once. */
export async function postRerender({ site, secret, productId, fetchImpl = fetch }) {
  const res = await fetchImpl(`${site}/api/studio-render/${encodeURIComponent(productId)}`, {
    method: 'POST', headers: { 'X-CSC-Internal-Secret': secret },
  });
  const { data, text } = await readReply(res);
  return { ok: res.ok && data.ok !== false, status: res.status, detail: data.error || text.slice(0, 140) };
}

/* ------------------------------------------------------- watching the render */

/** What the renderer writes, read off a product document. */
export function renderMarks(doc) {
  const d = doc || {};
  const listing = (d.images || []).find((i) => i && i._key === 'listing');
  return {
    historyKeys: (d.artworkHistory || []).map((h) => h && h._key).filter(Boolean),
    listingRef: (listing && listing.asset && listing.asset._ref) || null,
    printRef: (d.printFile && d.printFile.asset && d.printFile.asset._ref) || null,
    renderStartedAt: d.renderStartedAt || null,
  };
}

/** Has every one of the three moved on since `before`? */
export function renderLanded(before, doc, sceneId) {
  const now = renderMarks(doc);
  const known = new Set(before.historyKeys);
  const history = ((doc && doc.artworkHistory) || [])
    .some((h) => h && !known.has(h._key) && h.sceneId === sceneId);
  const listing = !!now.listingRef && now.listingRef !== before.listingRef;
  const printFile = !!now.printRef && now.printRef !== before.printRef;
  return { history, listing, printFile, done: history && listing && printFile, now };
}

/**
 * Poll the draft until the render has landed or time is up.
 * @returns {{done, waitedMs, checks, last}}
 */
export async function waitForRender({ getDraft, before, sceneId, timeoutMs = RENDER_TIMEOUT_MS,
  intervalMs = RENDER_POLL_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, onPoll = null }) {
  const start = now();
  let checks = 0, last = null;
  for (;;) {
    checks++;
    const doc = await getDraft().catch((e) => ({ __error: e.message }));
    last = doc && doc.__error ? { error: doc.__error } : renderLanded(before, doc, sceneId);
    if (onPoll) onPoll(last, now() - start);
    if (last.done) return { done: true, waitedMs: now() - start, checks, last };
    if (now() - start + intervalMs > timeoutMs) return { done: false, waitedMs: now() - start, checks, last };
    await sleep(intervalMs);
  }
}

/* --------------------------------------------------------------- dry run */

/** What --save --dry-run prints for a row: exactly what would be sent. */
export function dryRunReport({ row, svg, recipe, uploads, route = null, title = row.Cover }) {
  const create = route && route.mode === 'create';
  const productId = create ? null : ((route && route.productId) || row['Product ID']);
  const fields = saveFields({ productId, title, svg, recipe });
  return {
    mode: create ? 'create' : 'replace',
    productId,
    cover: title,
    title: (recipe.text || []).find((t) => t.id === 'title')?.value ?? '',
    style: 'classic',
    uploads: Object.entries(uploadKeys(recipe)).map(([panel, key]) => ({
      panel, key, file: uploads[panel]?.name || null, bytes: uploads[panel]?.bytes ?? null,
    })),
    text: Object.fromEntries((recipe.text || []).map((t) => [t.id, t.value])),
    background: recipe.background,
    output: recipe.output ? `${recipe.output.format} ${recipe.output.sizeKey} ${recipe.output.faceInches.join('x')} in` : null,
    sceneSvgBytes: Buffer.byteLength(svg || ''),
    recipeBytes: Buffer.byteLength(fields.find(([k]) => k === 'recipe')[1]),
    fields: fields.map(([k]) => k),
  };
}

/* ================================================================== icons */

/*
 * The second kind compose lays out: Comic Icons, from the Icons tab of the
 * refresh sheet. Same pipeline as covers -- the real studio builder, driven
 * through window.__cscStudio -- with its own sheet, artwork rule, placement
 * and colours. Covers are the default kind and none of this touches them.
 */
export const KINDS = Object.freeze({
  covers: {
    label: 'covers', csv: null, artRoot: DEFAULT_ART_ROOT, columns: REQUIRED_COLUMNS, titleColumn: 'Cover',
  },
  icons: {
    label: 'icons',
    csv: 'C:\\Users\\chris\\Documents\\Comic Strip Canvas\\Comic Icons\\icons-refresh.csv',
    artRoot: 'C:\\Users\\chris\\Documents\\Comic Strip Canvas\\Comic Icons',
    columns: ['Subject', 'Status', 'Approved', 'Orientation', 'Quote', 'Attribution', 'Source / notes',
      'Artwork in folder', 'Quote box colour', 'Attribution box colour', 'Zoom', 'OffsetX', 'OffsetY', 'Slug', 'Product ID'],
    titleColumn: 'Subject',
  },
  strips: {
    label: 'strips',
    csv: 'C:\\Users\\chris\\Documents\\Comic Strip Canvas\\Comic Strips\\strips-refresh.csv',
    artRoot: 'C:\\Users\\chris\\Documents\\Comic Strip Canvas\\Comic Strips',
    columns: ['Strip folder', 'Product title', 'Status', 'Approved', 'Usable stills', 'Panels (12, in order)',
      'Background colour', 'Notes', 'Slug', 'Product ID'],
    titleColumn: 'Product title',
  },
});

export function kindOf(name) {
  const k = String(name || 'covers').trim().toLowerCase();
  if (!KINDS[k]) throw new Error(`--kind takes ${Object.keys(KINDS).join(', ')}, not "${name}"`);
  return k;
}

/** A sheet of either kind: covers keep exactly the check they always had. */
export function readKindSheet(text, kind = 'covers') {
  if (kind === 'covers') return readSheet(text);
  const [head, ...body] = parseCsv(text);
  if (!head) throw new Error('The CSV is empty');
  const headers = head.map((h) => cleanCell(h).trim());
  const missing = KINDS[kind].columns.filter((c) => !headers.includes(c));
  if (missing.length) throw new Error(`The ${kind} CSV has no column${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`);
  return body.map((cells, i) => {
    const row = { _line: i + 2 };
    headers.forEach((h, k) => { row[h] = cleanCell(cells[k] ?? ''); });
    return row;
  });
}

/** The product title a row would create: Cover for covers, Subject for icons. */
export const titleOf = (row, kind = 'covers') => String(row[KINDS[kind].titleColumn] ?? '').trim();

export const ICON_TEMPLATE_FOR = Object.freeze({ portrait: 'icon-portrait', landscape: 'icon-landscape' });

export function iconTemplateFor(orientation) {
  const t = ICON_TEMPLATE_FOR[String(orientation || '').trim().toLowerCase()];
  if (!t) throw new Error(`Orientation "${orientation}" is not portrait or landscape`);
  return t;
}

/**
 * "ben-stokes.png (2391×3600)" -> ben-stokes.png. The single named file, the
 * full picture: no cut-out, and more than one file is a question for the
 * sheet, not something to guess.
 */
export function parseIconArtCell(cell) {
  const raw = String(cell ?? '').trim();
  const files = [], unreadable = [];
  for (const part of raw.split('+').map((p) => p.trim()).filter(Boolean)) {
    const m = IMAGE_NAME.exec(part);
    if (m) files.push(m[1].trim()); else unreadable.push(part);
  }
  let problem = null;
  if (!files.length) problem = `no artwork file named ("${raw || 'empty'}")`;
  else if (files.length > 1) problem = `more than one file named (${files.join(', ')}) — an icon takes one full picture`;
  else if (unreadable.length) problem = `"${unreadable.join('", "')}" is not a file name`;
  return { file: files[0] || null, problem };
}

export function resolveIconArt(row, artRoot, exists = fs.existsSync) {
  const subject = titleOf(row, 'icons');
  if (!subject) throw new Error('the row has no Subject (the artwork folder)');
  const { file, problem } = parseIconArtCell(row['Artwork in folder']);
  if (problem) throw new Error(problem);
  const p = path.join(artRoot, subject, file);
  if (!exists(p)) throw new Error(`${file} is not in ${path.join(artRoot, subject)}`);
  return { path: p, file };
}

/**
 * The two speech boxes' words. A blank quote is refused loudly -- the box
 * would print empty -- and so is a blank attribution, which is the other
 * speech box and would print empty the same way.
 */
export function iconText(row) {
  const quote = String(row.Quote ?? '').trim(), attribution = String(row.Attribution ?? '').trim();
  if (!quote) throw new Error('refused: Quote is blank — an icon is never printed with an empty speech box');
  if (!attribution) throw new Error('refused: Attribution is blank — an icon is never printed with an empty speech box');
  return { quote, attribution };
}

/* ---------------------------------------------------------- icon colours */

/*
 * The 244 retained icon scenes have 242 unique box-fill pairs: the boxes were
 * coloured from each artwork, and that is what "auto" now does. The only pair
 * used twice is the template's own, kept as "template". Text was white on a
 * black key line in all 244, so that is what every box gets.
 */
export const ICON_TEMPLATE_BOXES = Object.freeze({ quote: '#3941a4', attribution: '#71bcdb' });
export const ICON_TEXT = Object.freeze({ hex: '#ffffff', keyLine: '#000000' });

export function parseBoxColour(cell) {
  const v = String(cell ?? '').trim();
  if (!v || /^auto$/i.test(v)) return { mode: 'auto' };
  if (/^template$/i.test(v)) return { mode: 'template' };
  if (/^palette$/i.test(v)) return { mode: 'palette' };
  if (/^#?[0-9a-f]{6}$/i.test(v)) return { mode: 'hex', value: `#${v.replace(/^#/, '').toLowerCase()}` };
  throw new Error(`box colour "${v}" is not auto, template, palette or a #rrggbb hex`);
}

/* What counts as a colour worth putting on a box. */
export const ART_NEAR_BLACK = 40;     // brightest channel below this: near-black
export const ART_NEAR_WHITE = 225;    // darkest channel above this: near-white
export const ART_MIN_CHROMA = 0.2;    // chroma below this: grey
export const ART_MIN_GAP = 40;        // degrees between the two colours

const hexOf = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

/**
 * Two vivid colours that are in the artwork.
 *
 * Every pixel that is not near-black, near-white or grey votes for its hue
 * (36 bins of 10 degrees) with its chroma. The strongest hue -- a bin with its
 * two neighbours -- gives the first colour; the strongest whose colour is at
 * least 40 degrees from the first gives the second. Each colour is the
 * chroma-squared weighted mean of the pixels in its bin, which keeps it to
 * the vivid end of what is actually there rather than averaging it towards
 * grey. Same pixels, same answer.
 *
 * @returns {{first, second, hues, weights} | null}  null when the artwork has
 *          fewer than two hue families to give
 */
export function artworkColours(rgba, w, h, { alphaMin = 128 } = {}) {
  const wt = new Float64Array(HUE_BINS), acc = Array.from({ length: HUE_BINS }, () => [0, 0, 0, 0]);
  for (let i = 0; i < w * h * 4; i += 4) {
    if (rgba[i + 3] < alphaMin) continue;
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx < ART_NEAR_BLACK || mn > ART_NEAR_WHITE) continue;
    const { h: hue, c } = hueChroma(r, g, b);
    if (c < ART_MIN_CHROMA) continue;
    const k = Math.floor(hue / (360 / HUE_BINS)) % HUE_BINS, c2 = c * c;
    wt[k] += c;
    acc[k][0] += r * c2; acc[k][1] += g * c2; acc[k][2] += b * c2; acc[k][3] += c2;
  }
  const score = (k) => wt[(k + HUE_BINS - 1) % HUE_BINS] + wt[k] + wt[(k + 1) % HUE_BINS];
  const colourOf = (k) => (acc[k][3] ? hexOf(acc[k][0] / acc[k][3], acc[k][1] / acc[k][3], acc[k][2] / acc[k][3]) : null);
  const hueOfHex = (hex) => hueChroma(...rgbOf(hex)).h;
  /* Ranked by neighbourhood strength; only bins that hold pixels themselves. */
  const ranked = [...Array(HUE_BINS).keys()].filter((k) => wt[k] > 0)
    .sort((a, b) => score(b) - score(a) || a - b);
  if (!ranked.length) return null;
  const first = colourOf(ranked[0]);
  const h1 = hueOfHex(first);
  const k2 = ranked.slice(1).find((k) => hueDistance(hueOfHex(colourOf(k)), h1) >= ART_MIN_GAP);
  if (k2 === undefined) return null;
  const second = colourOf(k2);
  return {
    first, second, hues: [Math.round(h1), Math.round(hueOfHex(second))],
    weights: [Math.round(score(ranked[0]) * 10) / 10, Math.round(score(k2) * 10) / 10],
  };
}

/* White text on an artwork fill must reach at least this contrast. */
export const ICON_WHITE_MIN = 3;

/**
 * The fill darkened, hue kept, until white text on it reaches `min`:1.
 * All three channels are scaled by the same factor, which leaves the hue
 * exactly where it was (and the HSV saturation too); a 1% step at a time, so
 * it stops at the lightest fill that passes. A fill that already passes is
 * returned unchanged.
 */
export function darkenForWhite(hex, min = ICON_WHITE_MIN) {
  const before = contrastRatio('#ffffff', hex);
  if (before >= min) return { hex, changed: false, before: Math.round(before * 100) / 100, after: Math.round(before * 100) / 100 };
  const [r, g, b] = rgbOf(hex);
  let k = 1, out = hex;
  while (k > 0 && contrastRatio('#ffffff', out) < min) {
    k = Math.round((k - 0.01) * 100) / 100;
    out = hexOf(r * k, g * k, b * k);
  }
  return { hex: out, changed: true, factor: k, before: Math.round(before * 100) / 100, after: Math.round(contrastRatio('#ffffff', out) * 100) / 100 };
}

/**
 * Both boxes' fills for a row, and white text on a black key line in each.
 *   auto      the artwork's two colours (quote: the stronger), each darkened
 *             (hue kept) until white text reaches 3:1; or the
 *             template pair, flagged, when the artwork has only one hue family
 *   template  #3941A4 / #71BCDB
 *   palette   the cover palette by slug hash, never the same in both boxes
 *   #rrggbb   as given
 * @param art  artworkColours() for this row's file (needed only for auto)
 */
export function iconColours(row, slug, art = null) {
  const want = { quote: parseBoxColour(row['Quote box colour']), attribution: parseBoxColour(row['Attribution box colour']) };
  const n = COMIC_PALETTE.length;
  const out = {};
  for (const id of ['quote', 'attribution']) {
    const w = want[id];
    let fill, name = null, note = null, darkened = null;
    if (w.mode === 'hex') fill = w.value;
    else if (w.mode === 'template') fill = ICON_TEMPLATE_BOXES[id];
    else if (w.mode === 'auto') {
      if (art) {
        const picked = id === 'quote' ? art.first : art.second;
        const d = darkenForWhite(picked);
        fill = d.hex;
        if (d.changed) { darkened = { from: picked, to: d.hex, factor: d.factor, before: d.before, after: d.after }; }
      } else { fill = ICON_TEMPLATE_BOXES[id]; note = 'the artwork has fewer than two vivid colours 40° apart: template colour used'; }
    } else {
      /* Stable by slug; the attribution never repeats the quote's colour. */
      let i = slugHash(`${slug}:${id}`) % n;
      if (id === 'attribution' && out.quote && out.quote.mode === 'palette' && COMIC_PALETTE[i].hex === out.quote.fill) i = (i + 1) % n;
      ({ hex: fill, name } = COMIC_PALETTE[i]);
    }
    out[id] = { mode: w.mode, fill, name, note, darkened, text: { ...ICON_TEXT } };
  }
  return out;
}

/* -------------------------------------------------------- icon placement */

/*
 * Defaults measured from the 244 retained icon scenes, at their saved canvas
 * (4800x7200 portrait, 7200x4800 landscape -- the largest size, which the
 * studio opens on):
 *
 *   zoom 1 and no image offset in 243 of 244 (the art is made at canvas size,
 *   so at zoom 1 there is nothing to pan); the boxes moved to the BOTTOM in
 *   118/137 portraits and 78/107 landscapes, the template's top position kept
 *   in the rest; moved together (one vector) in 133/134 moved portraits.
 *   Median of the moved-down placements, as a fraction of the canvas:
 *     portrait   dx -0.333 W, dy +0.803 H
 *     landscape  dx +0.544 W, dy +0.722 H
 */
export const ICON_DEFAULTS = Object.freeze({
  zoom: 1,
  boxes: Object.freeze({
    'icon-portrait': Object.freeze({ x: -0.333, y: 0.803 }),
    'icon-landscape': Object.freeze({ x: 0.544, y: 0.722 }),
  }),
});
/* The studio's own box margin (BOX_SAFE_FRACTION in product-builder.js). */
export const ICON_SAFE = 0.02;
/* Clearance kept round a face: this share of the face's larger side. */
export const ICON_FACE_MARGIN = 0.12;
/* A box move stops looking for more room once it has this much. */
export const ICON_CLEARANCE_CAP = 0.12;
/* A fitted quote below this share of the template's base size is too long. */
export const ICON_SMALL_TEXT = 0.7;

const rectGap = (a, b) => {
  const dx = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
  const dy = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
  return Math.hypot(dx, dy);
};
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The image's rect on the canvas at a zoom and offset -- layout()'s own arithmetic. */
export function iconImageRect({ natW, natH, panel, zoom = 1, ox = 0, oy = 0 }) {
  const base = Math.max(panel.width / natW, panel.height / natH);
  const w = natW * base * zoom, h = natH * base * zoom;
  const mx = Math.max(0, (w - panel.width) / 2), my = Math.max(0, (h - panel.height) / 2);
  const cx = Math.max(-mx, Math.min(mx, ox)), cy = Math.max(-my, Math.min(my, oy));
  return { x: panel.x + (panel.width - w) / 2 + cx, y: panel.y + (panel.height - h) / 2 + cy, w, h, mx, my, ox: cx, oy: cy };
}

/** The faces worth keeping clear, in canvas units, each grown by its margin. */
export function facesOnCanvas(faces, img, natW, natH, margin = ICON_FACE_MARGIN) {
  const k = img.w / natW;
  return (faces || []).map((f) => {
    const w = f.w * k, h = f.h * (img.h / natH), m = margin * Math.max(w, h);
    return { x: img.x + f.x * k - m, y: img.y + f.y * (img.h / natH) - m, w: w + 2 * m, h: h + 2 * m };
  });
}

/** Faces to plan around: every face at least 40% the height of the largest. */
export function faceSet(detected) {
  const all = (detected && detected.faces) || [];
  if (!all.length) return [];
  const top = Math.max(...all.map((f) => f.h));
  return all.filter((f) => f.h >= 0.4 * top);
}

/**
 * Where the art sits and where the boxes go.
 *
 *   override  the sheet's Zoom / OffsetX / OffsetY: used as given; boxes at
 *             the default layout
 *   no-face   nothing detected: the default, flagged for review
 *   clear     the default already keeps every face clear of both boxes
 *   panned    (a) a pan within the range the image allows clears them
 *   boxes-moved (b) the two boxes, moved TOGETHER, clear them -- the
 *             clearest place inside the safe margin, kept no further from
 *             the default than it needs to be
 *   needs-placement (c) neither does
 *
 * boxes are the two box rects as laid out at the default, in canvas units.
 * Pure arithmetic: the page applies the answer through the hook.
 */
export function planIconPlacement({ natW, natH, panel, canvas, boxes, faces, overrides = {}, steps = 24 }) {
  const zoom = overrides.zoom ?? ICON_DEFAULTS.zoom;
  if (overrides.zoom != null || overrides.offsetX != null || overrides.offsetY != null) {
    const img = iconImageRect({ natW, natH, panel, zoom, ox: overrides.offsetX ?? 0, oy: overrides.offsetY ?? 0 });
    return { status: 'override', zoom, offsetX: img.ox, offsetY: img.oy, shift: { x: 0, y: 0 }, reason: 'Zoom / OffsetX / OffsetY from the sheet' };
  }
  const base = { status: null, zoom, offsetX: 0, offsetY: 0, shift: { x: 0, y: 0 } };
  if (!faces || !faces.length) return { ...base, status: 'no-face', reason: 'no face found — default kept, check by eye' };

  const clearOf = (img, shift) => {
    const fr = facesOnCanvas(faces, img, natW, natH);
    const moved = boxes.map((b) => ({ x: b.x + shift.x, y: b.y + shift.y, w: b.w, h: b.h }));
    const hit = fr.some((f) => moved.some((b) => overlaps(f, b)));
    const gap = Math.min(...fr.flatMap((f) => moved.map((b) => rectGap(f, b))));
    return { hit, gap };
  };
  const img0 = iconImageRect({ natW, natH, panel, zoom });
  const at0 = clearOf(img0, base.shift);
  if (!at0.hit) return { ...base, status: 'clear', clearance: Math.round(at0.gap), reason: 'the default keeps the face clear' };

  /* (a) pan, within what layout() allows at this zoom, least movement first. */
  if (img0.mx > 0 || img0.my > 0) {
    let best = null;
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps; j++) {
        const ox = img0.mx ? -img0.mx + (2 * img0.mx * i) / steps : 0;
        const oy = img0.my ? -img0.my + (2 * img0.my * j) / steps : 0;
        const img = iconImageRect({ natW, natH, panel, zoom, ox, oy });
        const c = clearOf(img, base.shift);
        if (c.hit) continue;
        const cost = Math.hypot(ox, oy);
        if (!best || cost < best.cost) best = { ox, oy, cost, gap: c.gap };
      }
    }
    if (best) {
      return { ...base, status: 'panned', offsetX: best.ox, offsetY: best.oy, clearance: Math.round(best.gap),
        reason: `panned ${Math.round(best.ox)}, ${Math.round(best.oy)} (range ±${Math.round(img0.mx)}, ±${Math.round(img0.my)})` };
    }
  }

  /* (b) both boxes together, anywhere their union stays inside the margin. */
  const W = canvas.width, H = canvas.height, sx = ICON_SAFE * W, sy = ICON_SAFE * H;
  const u = {
    x0: Math.min(...boxes.map((b) => b.x)), y0: Math.min(...boxes.map((b) => b.y)),
    x1: Math.max(...boxes.map((b) => b.x + b.w)), y1: Math.max(...boxes.map((b) => b.y + b.h)),
  };
  const lo = { x: sx - u.x0, y: sy - u.y0 }, hi = { x: W - sx - u.x1, y: H - sy - u.y1 };
  const cap = ICON_CLEARANCE_CAP * Math.min(W, H);
  let best = null;
  if (lo.x <= hi.x && lo.y <= hi.y) {
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps; j++) {
        const shift = { x: lo.x + ((hi.x - lo.x) * i) / steps, y: lo.y + ((hi.y - lo.y) * j) / steps };
        const c = clearOf(img0, shift);
        if (c.hit) continue;
        const score = Math.min(c.gap, cap), dist = Math.hypot(shift.x, shift.y);
        if (!best || score > best.score + 1e-6 || (Math.abs(score - best.score) <= 1e-6 && dist < best.dist)) {
          best = { shift, score, dist, gap: c.gap };
        }
      }
    }
  }
  if (best) {
    return { ...base, status: 'boxes-moved', shift: { x: Math.round(best.shift.x), y: Math.round(best.shift.y) }, clearance: Math.round(best.gap),
      reason: `panning cannot clear the face (range ±${Math.round(img0.mx)}, ±${Math.round(img0.my)}); boxes moved together by `
        + `${Math.round(best.shift.x)}, ${Math.round(best.shift.y)}` };
  }
  return { ...base, status: 'needs-placement',
    reason: `no pan (range ±${Math.round(img0.mx)}, ±${Math.round(img0.my)}) and no box position inside the ${ICON_SAFE * 100}% margin clears the face` };
}

/** Quotes fitted below 70% of the template's base size, for the run log. */
export function smallText(texts, threshold = ICON_SMALL_TEXT) {
  return (texts || []).filter((t) => t.base && t.resolved / t.base < threshold)
    .map((t) => ({ id: t.id, resolved: t.resolved, base: Math.round(t.base * 10) / 10, share: Math.round((t.resolved / t.base) * 100) / 100, lines: t.lines }));
}

/* ============================================================ image files */

/*
 * What a file really is, read from its first bytes. style.mjs writes JPEG
 * bytes into styled-2k.png -- the model answers in JPEG -- and everything
 * downstream of a drop (the upload key studio-upload stores, the data: URI
 * the preview and studio-render build from that key's extension) believes the
 * name. A JPEG labelled image/png does not decode in resvg, and the panel
 * renders blank, without an error. So the type comes from the bytes.
 */
export function sniffImage(buf) {
  const b = Buffer.from(buf.subarray ? buf.subarray(0, 12) : buf.slice(0, 12));
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: '.png', mime: 'image/png' };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: '.jpg', mime: 'image/jpeg' };
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return { ext: '.webp', mime: 'image/webp' };
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return { ext: '.gif', mime: 'image/gif' };
  return null;
}

const sameExt = (a, b) => String(a).toLowerCase().replace('.jpeg', '.jpg') === String(b).toLowerCase().replace('.jpeg', '.jpg');

/**
 * The name a dropped File is given: its source's own name (or `base`), with
 * the extension its bytes really have. A file whose name is already right is
 * left exactly as it is.
 */
export function dropName(file, buf, base = null) {
  const real = sniffImage(buf);
  if (!real) throw new Error(`${path.basename(file)} is not a PNG, JPEG, WebP or GIF image`);
  const stemOf = (n) => path.basename(n, path.extname(n));
  const name = base || path.basename(file);
  return { name: sameExt(path.extname(name), real.ext) ? name : `${stemOf(name)}${real.ext}`, mime: real.mime, renamed: !sameExt(path.extname(name), real.ext) };
}

/**
 * Every image the scene needs, resolved by upload key to a local file,
 * checked before anything is rendered or sent:
 *
 *   - every {{IMAGE:panel}} token has a panel, an upload key, and a file
 *     for that key (an unresolved token is a blank panel)
 *   - the key's extension is what the file really is (studio-render and the
 *     preview type the image by it; a mismatch renders blank)
 *   - two panels whose SOURCES differ do not resolve to the same file
 *
 * @param keyPath     upload key -> absolute path of the bytes dropped for it
 * @param panelSource panel id -> the source file the sheet named for it
 * @param read        (path) -> Buffer
 * @returns Map panel id -> {key, path, mime}
 */
export function resolveSceneImages({ svg, recipe, keyPath, panelSource = new Map(), read = (p) => fs.readFileSync(p) }) {
  const problems = [];
  const tokens = [...new Set([...String(svg).matchAll(/\{\{IMAGE:([^}]+)\}\}/g)].map((m) => m[1]))];
  const out = new Map();
  for (const panel of tokens) {
    const rp = (recipe.panels || []).find((p) => p.id === panel);
    const key = rp && rp.rawKey;
    if (!key) { problems.push(`{{IMAGE:${panel}}} has no upload key in the recipe`); continue; }
    const file = keyPath.get(key);
    if (!file) { problems.push(`{{IMAGE:${panel}}} (${key}) resolves to no local file`); continue; }
    let real;
    try { real = sniffImage(read(file)); } catch (e) { problems.push(`${panel}: cannot read ${file} (${e.message})`); continue; }
    if (!real) { problems.push(`${panel}: ${file} is not an image`); continue; }
    if (!sameExt(path.extname(key), real.ext)) {
      problems.push(`${panel}: key ${key} says ${path.extname(key)} but ${path.basename(file)} is ${real.ext} — it would render blank`);
    }
    out.set(panel, { key, path: path.resolve(file), mime: real.mime });
  }
  const byPath = new Map();
  for (const [panel, r] of out) {
    const other = byPath.get(r.path.toLowerCase());
    if (other && panelSource.get(other) && panelSource.get(panel) && panelSource.get(other) !== panelSource.get(panel)) {
      problems.push(`${other} and ${panel} both resolve to ${r.path}, though their sources differ (${panelSource.get(other)} / ${panelSource.get(panel)})`);
    }
    if (!other) byPath.set(r.path.toLowerCase(), panel);
  }
  if (problems.length) throw new Error(`refused — images do not resolve: ${problems.join('; ')}`);
  return out;
}
