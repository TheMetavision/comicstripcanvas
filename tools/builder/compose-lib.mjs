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
import fs from 'node:fs';
import path from 'node:path';
import { productSlug } from '../../netlify/functions/_shared/slug.mjs';
import { CATEGORY_FOR_TEMPLATE } from '../../netlify/functions/_shared/catalogue-category.mjs';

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
 * burst regions; "#rrggbb/#rrggbb" -> left and right; empty -> leave the
 * template's colours.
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
 * qualifies, the best-scoring pair is used. The better half goes on the left.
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
  const suffix = category === 'comic-book-covers' ? '-cover' : null;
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
  metaDescription: (t) => `${t} reimagined as a dramatic comic book cover star. Canvas print, framed print or poster in `
    + '3 sizes from £9.99. Made to order in the UK. Free P&P.',
  accentColor: '#EC008C',
  featured: false,
  tags: [],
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
  const covers = category === 'comic-book-covers';
  const put = (field, value, source) => { (source === 'sheet' ? set : setIfMissing)[field] = value; sources[field] = source; };
  if (sheet('description')) put('description', sheet('description'), 'sheet');
  else if (covers) put('description', COVER_TEMPLATES.description(title), 'template');
  for (const k of ['metaTitle', 'metaDescription']) {
    if (sheet(k)) put(`seo.${k}`, sheet(k), 'sheet');
    else if (covers) put(`seo.${k}`, COVER_TEMPLATES[k](title), 'template');
  }
  if (covers) {
    put('accentColor', COVER_TEMPLATES.accentColor, 'category');
    put('featured', COVER_TEMPLATES.featured, 'category');
    put('tags', COVER_TEMPLATES.tags, 'category');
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
export function dryRunReport({ row, svg, recipe, uploads, route = null }) {
  const create = route && route.mode === 'create';
  const productId = create ? null : ((route && route.productId) || row['Product ID']);
  const fields = saveFields({ productId, title: row.Cover, svg, recipe });
  return {
    mode: create ? 'create' : 'replace',
    productId,
    cover: row.Cover,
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
