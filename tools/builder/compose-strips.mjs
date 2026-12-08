/**
 * Comic Strips for compose.mjs (--kind strips): choosing twelve stills,
 * finding their styled copies, cropping each into its panel, and the
 * background. Pure decisions, no browser -- compose.mjs applies them through
 * window.__cscStudio exactly as it does for covers and icons, and
 * compose-tests.mjs reaches them directly.
 *
 * There are no studio-built strips to learn from (the 8 live strips predate
 * the studio), so the defaults come from the template's own geometry
 * (src/data/builder/paths.json): twelve irregular panels, every one of them
 * wide -- bounding-box aspects from 1.56 to 3.43 -- and the studio's drop
 * behaviour, which is cover-fit at zoom 1.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseCsv, cleanCell, COMIC_PALETTE, slugHash, hueDistance, hueChroma, iconImageRect, faceSet, productSlug,
} from './compose-lib.mjs';
import { slugFor, styledNames } from './_cli.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PATHS = JSON.parse(fs.readFileSync(path.join(HERE, '../../src/data/builder/paths.json'), 'utf8'));

/* ----------------------------------------------------------- the panels */

/** "M x,y L x,y ... Z" -> [{x,y}]. The strip's panel paths are straight-sided. */
export function polygonOf(d) {
  const nums = String(d).match(/-?\d+(?:\.\d+)?/g) || [];
  const pts = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: +nums[i], y: +nums[i + 1] });
  return pts;
}

export function centroidOf(poly) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], k = p.x * q.y - q.x * p.y;
    a += k; cx += (p.x + q.x) * k; cy += (p.y + q.y) * k;
  }
  if (!a) return { x: poly.reduce((s, p) => s + p.x, 0) / poly.length, y: poly.reduce((s, p) => s + p.y, 0) / poly.length };
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

/** The twelve panels, in story order, with their bounding boxes and shapes. */
export const STRIP_PANELS = Object.freeze(PATHS.panels.map((p) => {
  const poly = polygonOf(p.d);
  return Object.freeze({
    id: p.id, x: p.x, y: p.y, width: p.width, height: p.height, aspect: p.width / p.height,
    poly, centroid: centroidOf(poly),
  });
}));

export function insidePolygon(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** How much of a rect's outline is inside the shape: points sampled along each edge. */
export function rectInside(r, poly, per = 6) {
  let n = 0, tot = 0;
  for (let i = 0; i <= per; i++) {
    const t = i / per;
    for (const p of [{ x: r.x + t * r.w, y: r.y }, { x: r.x + t * r.w, y: r.y + r.h }, { x: r.x, y: r.y + t * r.h }, { x: r.x + r.w, y: r.y + t * r.h }]) {
      tot++; if (insidePolygon(p, poly)) n++;
    }
  }
  return n / tot;
}

/* ----------------------------------------------------------- the stills */

export const STILL_EXT = /\.(jpe?g|png|webp|tiff?)$/i;
/* The finished strip, the mug and the mockups that live in the same folders.
   With these out, the count matches the sheet's "Usable stills" column. */
export const NOT_A_STILL = /^(comicstrip|mug)|mockup/i;
export const isStill = (name) => STILL_EXT.test(name) && !NOT_A_STILL.test(name);

/** Filename order is story order: natural, so 2.jpg comes before 10.jpg. */
export const naturalCompare = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

export function listStills(folder, readdir = (d) => fs.readdirSync(d, { withFileTypes: true })) {
  return readdir(folder).filter((e) => e.isFile() && isStill(e.name)).map((e) => e.name).sort(naturalCompare);
}

export const MIN_SHORT_SIDE = 700;
export const DUPLICATE_BITS = 10;   // of 64: a perceptual hash this close is the same frame
export const ASPECT_WEIGHT = 1.0;   // what a panel/still shape mismatch costs, against quality 0..1
export const MOVE_COST = 0.08;      // what moving a still one place from its story position costs

export const hamming = (a, b) => {
  let n = 0;
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { n += x & 1; x >>= 1; }
  }
  return n;
};

/**
 * How good a still is, 0..1: sharpness (its rank in the folder, so one
 * folder's soft scans are judged against each other), exposure (mid
 * brightness, little clipping) and a clear face (the largest, by its share of
 * the frame's height and its detection score).
 */
export function qualityOf(m, sharpRank) {
  const expo = Math.max(0, 1 - Math.min(1, Math.abs(m.brightness - 0.45) / 0.35) - Math.min(1, m.clipped * 5) * 0.5);
  const f = (m.faces || [])[0];
  const face = f ? Math.min(1, (f.h / m.height) * 4) * Math.min(1, f.score / 0.9) : 0;
  return Math.round((0.45 * sharpRank + 0.25 * expo + 0.3 * face) * 1000) / 1000;
}

const shapeCost = (aspect, panel) => Math.abs(Math.log(aspect / panel.aspect));

/**
 * The cheapest one-to-one assignment of rows to columns of a square cost
 * matrix (the Hungarian method, O(n^3)). Returns col[row].
 */
export function hungarian(cost) {
  const n = cost.length, INF = 1e18;
  const u = new Array(n + 1).fill(0), v = new Array(n + 1).fill(0), p = new Array(n + 1).fill(0), way = new Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(n + 1).fill(INF), used = new Array(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = INF, j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const col = new Array(n);
  for (let j = 1; j <= n; j++) col[p[j] - 1] = j - 1;
  return col;
}

/**
 * Twelve stills for the twelve panels.
 *
 *   1. drop anything under 700 px on its short side
 *   2. drop near-duplicates (perceptual hash within 10 bits), keeping the
 *      better of each pair
 *   3. choose the twelve with the best quality less the cost of their shape
 *      against the panel shape that suits them best (a tall frame suits no
 *      panel of this template, every one of which is wide)
 *   4. keep those twelve in filename order -- story order -- and give them to
 *      the panels by the cheapest assignment of shape mismatch plus 0.08 for
 *      every place a still moves from its story position: order is broken
 *      only where the shapes clearly want it
 *
 * @param measured  strip-stills.py lines, one per candidate, in filename order
 * @returns {{picks: [{panel, file, quality, aspect, panelAspect}], dropped, swaps, candidates}}
 */
export function pickStills(measured, panels = STRIP_PANELS) {
  const dropped = [];
  const ok = [];
  for (const m of measured) {
    if (m.error) { dropped.push({ file: m.file, why: `unreadable: ${m.error}` }); continue; }
    if (Math.min(m.width, m.height) < MIN_SHORT_SIDE) { dropped.push({ file: m.file, why: `${m.width}x${m.height}, under ${MIN_SHORT_SIDE} px on the short side` }); continue; }
    ok.push(m);
  }
  const bySharp = [...ok].sort((a, b) => a.sharpness - b.sharpness);
  const rank = new Map(bySharp.map((m, i) => [m.file, bySharp.length > 1 ? i / (bySharp.length - 1) : 1]));
  const scored = ok.map((m) => ({ ...m, quality: qualityOf(m, rank.get(m.file)), aspect: m.width / m.height }));

  const kept = [];
  for (const m of scored) {
    const twin = kept.find((k) => hamming(k.phash, m.phash) <= DUPLICATE_BITS);
    if (!twin) { kept.push(m); continue; }
    const [keep, lose] = m.quality > twin.quality ? [m, twin] : [twin, m];
    dropped.push({ file: lose.file, why: `near-duplicate of ${path.basename(keep.file)} (${hamming(keep.phash, lose.phash)} bits)` });
    if (keep === m) kept[kept.indexOf(twin)] = m;
  }
  kept.sort((a, b) => naturalCompare(path.basename(a.file), path.basename(b.file)));
  const P = panels.length, n = kept.length;
  if (n < P) {
    return { picks: [], dropped, swaps: [], candidates: scored, error: `only ${n} usable still(s) after filtering; ${P} are needed` };
  }

  const fit = (m) => m.quality - ASPECT_WEIGHT * Math.min(...panels.map((p) => shapeCost(m.aspect, p)));
  const chosen = [...kept].sort((a, b) => fit(b) - fit(a) || naturalCompare(path.basename(a.file), path.basename(b.file)))
    .slice(0, P)
    .sort((a, b) => naturalCompare(path.basename(a.file), path.basename(b.file)));
  const cost = chosen.map((m, i) => panels.map((p, k) => ASPECT_WEIGHT * shapeCost(m.aspect, p) + MOVE_COST * Math.abs(i - k)));
  const assign = hungarian(cost);          // assign[i] = panel index for story position i
  const order = new Array(P);
  assign.forEach((k, i) => { order[k] = chosen[i]; });
  const swaps = [];
  assign.forEach((k, i) => {
    if (k !== i) swaps.push({ file: path.basename(chosen[i].file), story: i + 1, panel: k + 1 });
  });
  return {
    picks: order.map((m, k) => ({
      panel: k + 1, file: path.basename(m.file), quality: m.quality,
      aspect: Math.round(m.aspect * 100) / 100, panelAspect: Math.round(panels[k].aspect * 100) / 100,
    })),
    dropped, swaps, candidates: scored,
  };
}

/* ------------------------------------------------------------ picks file */

export function picksFileFor(csvPath) {
  const p = path.resolve(csvPath);
  return path.join(path.dirname(p), `${path.basename(p, path.extname(p))}.picks.csv`);
}

const cell = (v) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

/** Strip folder -> [12 filenames]. Rows for other folders are kept. */
export function writePicks(file, folder, files) {
  const all = readPicks(file);
  all.set(folder, files);
  const lines = ['Strip folder,Panels'];
  for (const [f, list] of all) lines.push(`${cell(f)},${cell(list.join(';'))}`);
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
}

export function readPicks(file) {
  const out = new Map();
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  const [, ...rows] = parseCsv(text);
  for (const r of rows) if (r[0]) out.set(cleanCell(r[0]).trim(), splitPanels(r[1]));
  return out;
}

export const splitPanels = (v) => String(v ?? '').split(';').map((s) => s.trim()).filter(Boolean);

/** The sheet's Panels cell: twelve filenames, ;-separated, in panel order. */
export function parsePanelsCell(v, need = STRIP_PANELS.length) {
  const list = splitPanels(v);
  if (!list.length) return null;
  if (list.length !== need) throw new Error(`Panels has ${list.length} file(s); the strip needs ${need}, ;-separated, in panel order`);
  return list;
}

/* --------------------------------------------------------------- styled */

/**
 * The styled copy of a still: <folder>\styled\<same stem>.png, or what
 * style.mjs writes when pointed at that folder -- styled\<slug>\styled-2k.jpg
 * (styled-2k.png before it was named for its JPEG contents; or -4k), the slug
 * being the filename lowercased with everything else collapsed to hyphens.
 */
export function styledFor(folder, file, exists = fs.existsSync) {
  const stem = path.basename(file, path.extname(file));
  const slug = slugFor(file);
  for (const p of [
    path.join(folder, 'styled', `${stem}.png`),
    path.join(folder, 'styled', `${stem}.jpg`),
    /* style.mjs writes styled-2k.jpg now; batches styled earlier are
       styled-2k.png (JPEG inside). Both are found, .jpg first. */
    ...styledNames('2k').map((n) => path.join(folder, 'styled', slug, n)),
    ...styledNames('4k').map((n) => path.join(folder, 'styled', slug, n)),
  ]) if (exists(p)) return p;
  return null;
}

/** The style.mjs command for exactly these files (2K, into <folder>\styled). */
export function styleCommand(folder, files) {
  return `node tools/builder/style.mjs --in "${folder}" --out "${path.join(folder, 'styled')}" --only ${files.map((f) => slugFor(f)).join(',')}`;
}

/* ----------------------------------------------------------- background */

export const BACKGROUND_MIN_GAP = 30;

/**
 * "auto": a cover-palette colour at least 30 degrees of hue from the strip's
 * dominant hue (all twelve panels pooled), chosen among those by stable slug
 * hash. With no dominant hue (a grey strip) the whole palette is open.
 */
export function stripBackground(dominantHue, slug) {
  const hueOf = (hex) => hueChroma(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))).h;
  const open = dominantHue == null ? COMIC_PALETTE.slice()
    : COMIC_PALETTE.filter((c) => hueDistance(hueOf(c.hex), dominantHue) >= BACKGROUND_MIN_GAP);
  const from = open.length ? open : COMIC_PALETTE.slice();
  const pick = from[slugHash(slug) % from.length];
  return { hex: pick.hex, name: pick.name, candidates: from.map((c) => c.name), dominantHue: dominantHue == null ? null : Math.round(dominantHue) };
}

export function parseBackground(v) {
  const s = String(v ?? '').trim();
  if (!s || /^auto$/i.test(s)) return { mode: 'auto' };
  if (/^#?[0-9a-f]{6}$/i.test(s)) return { mode: 'hex', value: `#${s.replace(/^#/, '').toLowerCase()}` };
  throw new Error(`Background colour "${s}" is not auto or a #rrggbb hex`);
}

/* ---------------------------------------------------------------- crops */

/** a > b, comparing element by element (the first difference decides). */
export function lexGreater(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

export const CROP_MARGIN = 0.12;   // of a face's larger side, kept inside the panel's shape
export const CROP_STEPS = 30;

/**
 * Where one still sits in its panel. Cover-fit at zoom 1 -- what a drop does
 * -- then the offset, within what layout() allows, that keeps every
 * significant face (40%+ of the largest) inside the panel's shape with a
 * margin; failing that all of them without the margin; failing that the
 * largest; and among equals the one that puts the faces nearest the shape's
 * centre. No face: the saliency centre nearest the shape's centre.
 *
 * Reports every significant face still cut by the panel edge, or outside it.
 */
export function planPanelCrop({ natW, natH, panel, faces, saliency }) {
  const zoom = 1;
  const img0 = iconImageRect({ natW, natH, panel, zoom });
  const sig = faceSet({ faces: faces || [] });
  const offsets = [];
  for (let i = 0; i <= CROP_STEPS; i++) {
    for (let j = 0; j <= CROP_STEPS; j++) {
      offsets.push({ ox: img0.mx ? -img0.mx + (2 * img0.mx * i) / CROP_STEPS : 0, oy: img0.my ? -img0.my + (2 * img0.my * j) / CROP_STEPS : 0 });
      if (!img0.my) break;
    }
    if (!img0.mx) break;
  }
  const toCanvas = (img, f, m = 0) => {
    const k = img.w / natW, w = f.w * k, h = f.h * k, g = m * Math.max(w, h);
    return { x: img.x + f.x * k - g, y: img.y + f.y * k - g, w: w + 2 * g, h: h + 2 * g };
  };
  const c = panel.centroid;
  let best = null, key = null;
  if (sig.length) {
    for (const o of offsets) {
      const img = iconImageRect({ natW, natH, panel, zoom, ox: o.ox, oy: o.oy });
      const inM = sig.map((f) => rectInside(toCanvas(img, f, CROP_MARGIN), panel.poly));
      const inN = sig.map((f) => rectInside(toCanvas(img, f), panel.poly));
      const area = sig.reduce((s, f) => s + f.w * f.h, 0);
      const gx = sig.reduce((s, f) => s + (toCanvas(img, f).x + toCanvas(img, f).w / 2) * f.w * f.h, 0) / area;
      const gy = sig.reduce((s, f) => s + (toCanvas(img, f).y + toCanvas(img, f).h / 2) * f.w * f.h, 0) / area;
      const k = [
        inM.every((v) => v === 1) ? 1 : 0, inN.every((v) => v === 1) ? 1 : 0,
        inM[0] === 1 ? 1 : 0, inN[0] === 1 ? 1 : 0,
        -inN.filter((v) => v > 0 && v < 1).length, -Math.hypot(gx - c.x, gy - c.y),
      ];
      if (!key || lexGreater(k, key)) {
        key = k; best = { ...o, img };
      }
    }
  } else {
    for (const o of offsets) {
      const img = iconImageRect({ natW, natH, panel, zoom, ox: o.ox, oy: o.oy });
      const s = saliency || { x: natW / 2, y: natH / 2 };
      const k = img.w / natW;
      const d = Math.hypot(img.x + s.x * k - c.x, img.y + s.y * k - c.y);
      if (!best || d < best.d) best = { ...o, img, d };
    }
  }
  const cut = [], outside = [];
  sig.forEach((f, i) => {
    const share = rectInside(toCanvas(best.img, f), panel.poly);
    if (share === 0) outside.push(i); else if (share < 1) cut.push(i);
  });
  return {
    zoom, offsetX: Math.round(best.ox * 10) / 10, offsetY: Math.round(best.oy * 10) / 10,
    status: sig.length ? 'faces' : 'saliency', faces: sig.length,
    marginKept: key ? key[0] === 1 : null, cut: cut.length, outside: outside.length,
    flag: cut.length || outside.length ? `${cut.length ? `${cut.length} face(s) cut by the panel edge` : ''}${cut.length && outside.length ? ', ' : ''}${outside.length ? `${outside.length} outside the panel` : ''}` : null,
    range: { x: Math.round(img0.mx), y: Math.round(img0.my) },
  };
}

/* ------------------------------------------------------------ slug check */

/**
 * A NEW strip's slug against the sheet's Slug column. The slug compose would
 * produce (duplicateCheck: productSlug(title), "-strip" where the name is
 * shared) must be the one the sheet expects, or the row is refused.
 */
export function stripSlugCheck(sheetSlug, dup) {
  const want = String(sheetSlug || '').trim();
  if (!want) return { ok: true, note: 'the sheet has no Slug to check against' };
  if (want === dup.slug) return { ok: true };
  return { ok: false, reason: `the sheet's Slug is ${want} but the product would be ${dup.slug} (from "${productSlug(dup.bare)}"${dup.suffixed ? ' with -strip' : ''})` };
}
