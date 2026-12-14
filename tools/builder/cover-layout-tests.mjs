/**
 * The Classic cover's layout (December 2026): the fixed pieces, the title,
 * the art's placement under it, the furniture's placement off the face, and
 * the barcode -- down to rendering the barcode at the smallest poster and
 * scanning it back.
 *
 *   node tools/builder/cover-layout-tests.mjs
 *
 * Needs nothing built: the layout modules are pure, and the rasterising
 * halves use resvg on the part files in public/ exactly as the print
 * renderer would. The builder's own use of these modules (the scene it
 * exports) is checked through the studio hook in compose-tests.mjs section 9c.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Resvg } from '@resvg/resvg-js';

import {
  COVER_CANVAS, TRIM, SAFE, SAFE_MARGIN, MAST_K, mastX, mastY, PART_SOURCE, PANEL_RECT, STAMP_RECT, STAMP_LEFT,
  barPolygons, barMarkup, BAR_SPAN, LOGO_RECT, LOGO_ASPECT, LOGO_MARGIN, TITLE, TITLE_OUTLINE, titleField,
  classicFields, MASTHEAD_KEY_SCALE, BADGE, BARCODE, CAPTION, FURNITURE_DEFAULT, mastheadObstacles,
  PANEL_EXTENSION, panelExtensionMarkup, MASTHEAD_GAP, MASTHEAD_DROP, MASTHEAD_KEY, mastheadSpan, barMidAt,
  DATE_BOXES, DATE_ROLE, BAR_RAW, BAR_KEY_LINE, clampBadge, NAME_PLACEHOLDER, foldClipMarkup, FOLD_CLIP_ID,
} from '../../src/scripts/cover-layout.js';
import {
  placeArt, placeFurniture, planCover, planPicture, faceZone, faceZonesOnCanvas, realFaces, gridOf, estimateFace, MAX_ART_SCALE, MAX_GROW_SCALE,
  rectHitsPoly, rectPolyDistance, FACE_SPAN, FACE_GAP, FACE_MARGIN, STEP, GAP,
} from '../../src/scripts/cover-furniture.js';
import {
  nameLine, NAME_DASH, dateParts, todayIssueDate, lineInk, anchorForInk, parsePoly, rectClearance, spanAt,
  fitCaption, fitDate, fitLineToSpan, CAPTION_GAP, CAPTION_KEY, DATE_MARGIN, DATE_SIZE, pointInPoly,
} from '../../src/scripts/cover-text.js';
import {
  chooseTitle, COMIC_PALETTE, pictureCaptionColours, hueChroma, hueDistance, ART_MIN_GAP,
  darkenForWhite, contrastRatio, titleFromCaptions, ICON_WHITE_MIN,
} from '../../src/scripts/cover-colours.js';
import {
  encodeB, symbolsB, decodeScanline, barcodeMarkup, barcodeText, barcodeName, ddmmyy, cleanB, QUIET, PATTERNS,
  barcodeTag, isBarcodeTag, TAG_ALPHABET,
} from '../../src/scripts/barcode128.js';
import { COVER_FACE_FIT } from '../../src/scripts/subject-fit.js';
import { geom, faceBox, WRAP, foldClipRect, foldBleedUnits, FOLD_BLEED_MM, reprojectScene, viewBoxFor } from '../../netlify/functions/_shared/print-geometry.mjs';
import { builderSizes } from '../../netlify/functions/_shared/sizes.mjs';
import { readFamilies, PART_FILES, FONT_FILES } from '../../netlify/functions/_shared/render.mjs';

const REPO = path.resolve(new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const require = createRequire(path.join(REPO, 'package.json'));
const sharp = require('sharp');
const COVER_FIELDS = JSON.parse(fs.readFileSync(path.join(REPO, 'src/data/builder/cover_fields.json'), 'utf8'));
const METRICS = JSON.parse(fs.readFileSync(path.join(REPO, 'src/data/builder/metrics.json'), 'utf8'));

let pass = 0, fail = 0;
const say = console.log.bind(console);
const ok = (c, l, e = '') => {
  if (c) { pass++; say(`  PASS  ${l}${e !== '' ? ' — ' + e : ''}`); }
  else { fail++; say(`  FAIL  ${l}${e !== '' ? ' — ' + e : ''}`); }
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const r1 = (v) => Math.round(v * 10) / 10;
const pub = (rel) => path.join(REPO, 'public', rel);
const uri = (file) => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
const FONTS = ['Chewy-Regular.ttf', 'Bangers-Regular.ttf'].map((f) => pub(`builder/fonts/${f}`));
const overlaps = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
const inside = (r, s) => r.x >= s.left - 0.5 && r.y >= s.top - 0.5 && r.x + r.w <= s.right + 0.5 && r.y + r.h <= s.bottom + 0.5;
async function render(svg, width) {
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: 'Chewy' }, background: '#FFFFFF' }).render();
  return sharp(png.asPng()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
}

/* ───────────────────────────────────────────── 1. masthead */
say('\n1. masthead: scaled 1.278, the bar edge to edge, the panels inside the trim');
{
  ok(TRIM.left === 167 && TRIM.right === 4033 && TRIM.top === 0 && TRIM.bottom === 5800,
    'the trim is the printed page of every portrait size: x 167..4033', JSON.stringify(TRIM));
  ok(MAST_K === 1.278 && mastX(508) === 42 && mastY(455) === 84, 'the masthead block maps raw (508, 455) to (42, 84) at 1.278');
  ok(near(mastX(3710), 4134, 1) && near(mastY(1600), 1547, 8), 'and raw (3710, 1600) to about (4134, 1554)', `${r1(mastX(3710))}, ${r1(mastY(1600))}`);
  ok(near(PANEL_RECT.x, SAFE.left, 0.01) && PANEL_RECT.x - TRIM.left >= SAFE_MARGIN - 0.01,
    'the 92 panel\'s left border is 100 inside the trim', r1(PANEL_RECT.x));
  const stampRight = STAMP_LEFT + (PART_SOURCE.stamp.visibleRight - PART_SOURCE.stamp.visibleLeft) * MAST_K;
  ok(near(stampRight, SAFE.right, 0.01) && TRIM.right - stampRight >= SAFE_MARGIN - 0.01,
    'the stamp\'s right edge (shadow included) is 100 inside the trim', r1(stampRight));
  ok(near(PANEL_RECT.w, PART_SOURCE.panel.w * MAST_K, 0.01) && near(STAMP_RECT.h, PART_SOURCE.stamp.h * MAST_K, 0.01),
    'both panels keep the masthead\'s 1.278 scale');
  ok(near(PANEL_RECT.y, mastY(PART_SOURCE.panel.y), 0.01) && near(STAMP_RECT.y, mastY(PART_SOURCE.stamp.y), 0.01),
    'and its height: they only slide sideways');

  /* The bar: past the widest wrap any size can have, on both sides. */
  let widest = 0;
  for (const z of builderSizes('portrait')) {
    const g = geom(COVER_CANVAS, { w: z.w, h: z.h }, 'fill', WRAP.gallery);
    const b = faceBox(COVER_CANVAS, g);
    widest = Math.max(widest, b.left + g.dx, COVER_CANVAS.width + g.dx);
  }
  const g16 = builderSizes('portrait').map((z) => geom(COVER_CANVAS, { w: z.w, h: z.h }, 'fill', WRAP.gallery));
  const reach = Math.max(...g16.map((g) => g.dx));
  ok(BAR_SPAN.from <= -reach && BAR_SPAN.to >= COVER_CANVAS.width + reach,
    'the bar is drawn past the widest gallery wrap on both sides (then clipped at the face, section 17)', `bar ${BAR_SPAN.from}..${BAR_SPAN.to}, wrap reaches ${r1(-reach)}..${r1(COVER_CANVAS.width + reach)}`);
  const bar = barPolygons();
  const xs = bar.blue.map(([x]) => x);
  ok(Math.min(...xs) === BAR_SPAN.from && Math.max(...xs) === BAR_SPAN.to, 'the blue is one band across that whole span');
  const slope = (bar.bottomAt(4033) - bar.bottomAt(167)) / (4033 - 167);
  ok(near(Math.atan(slope) * 180 / Math.PI, Math.atan(BAR_RAW.blueBottom[1]) * 180 / Math.PI, 0.01), 'at the overlay\'s own angle (its blue\'s lower edge)', `${r1(Math.atan(slope) * 180 / Math.PI)} deg`);
  ok(/data-role="masthead-bar"/.test(barMarkup()) && (barMarkup().match(/<path/g) || []).length === 3, 'drawn as vector: blue, its black lower edge, the top line');

  /* Rendered: no burst between the bar and either trim. Draw the bar over
     magenta and look along the band's middle at both trims and beyond. */
  const W = 4200 + 2 * 1700, svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1700 0 ${W} 1600" width="${W / 4}" height="400">`
    + `<rect x="-1700" width="${W}" height="1600" fill="#FF00FF"/>${barMarkup()}</svg>`;
  const { data, info } = await render(svg, W / 4);
  const at = (x, y) => { const i = (Math.round(y / 4) * info.width + Math.round((x + 1700) / 4)) * 3; return [data[i], data[i + 1], data[i + 2]]; };
  const magentaOnBand = [-1600, 0, 167, 2100, 4033, 4200, 5800].filter((x) => {
    const mid = (bar.blue[0][1] + (bar.blue[1][1] - bar.blue[0][1]) * (x - BAR_SPAN.from) / (BAR_SPAN.to - BAR_SPAN.from)
      + bar.bottomAt(x)) / 2;
    const [r, g, b] = at(x, mid - 30);
    return r > 200 && g < 80 && b > 200;
  });
  ok(magentaOnBand.length === 0, 'rendered: the bar is blue from beyond one wrap to beyond the other', magentaOnBand.join(', ') || 'blue everywhere');
}

/* ───────────────────────────────────────────── 2. masthead words and key line */
say('\n2. EXCLUSIVE COLLECTORS EDITION: scaled, on the bar, a 23% white key line');
{
  const F = classicFields(COVER_FIELDS);
  const m = F.find((f) => f.id === 'masthead'), raw = COVER_FIELDS.find((f) => f.id === 'masthead');
  ok(near(m.fontSize, raw.fontSize * MAST_K, 0.01), 'its size scales with the masthead', `${r1(raw.fontSize)} → ${r1(m.fontSize)}`);
  const keyLine = m.fontSize * 0.065 * 2 * m.strokeScale;
  ok(near(keyLine / m.fontSize, 0.23, 0.001), 'the key line is 23% of the font size', `${r1(keyLine)} units at ${r1(m.fontSize)}`);
  ok(near(keyLine, 46.8, 1.5), 'about 41-47 units', r1(keyLine));
  ok(m.cx - m.boxW / 2 >= PANEL_RECT.x + PANEL_RECT.w && m.cx + m.boxW / 2 <= STAMP_LEFT, 'its box is between the 92 panel and the stamp');
  const bar = barPolygons();
  ok(m.cy > bar.blue[0][1] - 400 && m.cy < bar.bottomAt(m.cx), 'centred on the bar', r1(m.cy));
  for (const id of ['page-count']) {
    const f = F.find((x) => x.id === id), r = COVER_FIELDS.find((x) => x.id === id);
    const dx = f.cx - mastX(r.cx);
    ok(near(f.fontSize, r.fontSize * MAST_K, 0.01) && near(f.cy, mastY(r.cy), 0.01) && near(dx, PANEL_RECT.x - mastX(PART_SOURCE.panel.x), 0.01),
      `${id} rides the 92 panel (scaled, slid with it)`, `${r1(f.cx)}, ${r1(f.cy)}`);
  }
  const pub2 = F.find((x) => x.id === 'publisher');
  ok(pub2.cx > STAMP_RECT.x && pub2.cx < STAMP_RECT.x + STAMP_RECT.w && pub2.cy > LOGO_RECT.y + LOGO_RECT.h,
    'PUBLISHING COMPANY stays in the stamp, under the logo', `${r1(pub2.cx)}, ${r1(pub2.cy)}`);
}

/* ───────────────────────────────────────────── 3. the logo in the stamp */
say('\n3. the CSC logo inside the stamp\'s white box');
{
  ok(near(LOGO_RECT.w / LOGO_RECT.h, LOGO_ASPECT, 1e-9), 'the logo box is 66:51', `${r1(LOGO_RECT.w)} x ${r1(LOGO_RECT.h)}`);
  const meta = await sharp(pub('builder/csc-logo-stamp.png')).metadata();
  ok(meta.width >= 600, 'the shipped crop is at least 600 px wide', `${meta.width} x ${meta.height}`);
  ok(Math.abs(meta.width / meta.height - LOGO_ASPECT) < 0.003, 'and 66:51', r1(meta.width / meta.height * 51));
  ok(fs.existsSync(path.join(REPO, 'tools/builder/templates/csc-logo-stamp.png')), 'with a copy in tools/builder/templates');
  ok(PART_FILES['logo-stamp'] === '/builder/csc-logo-stamp.png', 'the renderer resolves {{PART:logo-stamp}} to it and only it');
  /* Rendered: the stamp with its logo. The logo's black tile fills its box;
     the white window shows round it, LOGO_MARGIN wide. */
  const pad = 40, vb = `${STAMP_RECT.x - pad} ${STAMP_RECT.y - pad} ${STAMP_RECT.w + 2 * pad} ${STAMP_RECT.h + 2 * pad}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${STAMP_RECT.w + 2 * pad}" height="${STAMP_RECT.h + 2 * pad}">`
    + `<image href="${uri(pub(PART_FILES.stamp))}" x="${STAMP_RECT.x}" y="${STAMP_RECT.y}" width="${STAMP_RECT.w}" height="${STAMP_RECT.h}" preserveAspectRatio="none"/>`
    + `<image href="${uri(pub(PART_FILES['logo-stamp']))}" x="${LOGO_RECT.x}" y="${LOGO_RECT.y}" width="${LOGO_RECT.w}" height="${LOGO_RECT.h}" preserveAspectRatio="none"/></svg>`;
  const { data, info } = await render(svg, STAMP_RECT.w + 2 * pad);
  const px = (x, y) => { const i = (Math.round(y - STAMP_RECT.y + pad) * info.width + Math.round(x - STAMP_RECT.x + pad)) * 3; return data[i] + data[i + 1] + data[i + 2]; };
  const L = LOGO_RECT;
  const cornersDark = [[L.x + 6, L.y + 6], [L.x + L.w - 6, L.y + 6], [L.x + 6, L.y + L.h - 6], [L.x + L.w - 6, L.y + L.h - 6]].every(([x, y]) => px(x, y) < 120);
  ok(cornersDark, 'rendered: the logo\'s black tile fills its box to the corners');
  const ringWhite = [[L.x - LOGO_MARGIN / 2, L.y + L.h / 2], [L.x + L.w + LOGO_MARGIN / 2, L.y + L.h / 2], [L.x + L.w / 2, L.y - LOGO_MARGIN / 2], [L.x + L.w / 2, L.y + L.h + LOGO_MARGIN / 2]]
    .every(([x, y]) => px(x, y) > 700);
  ok(ringWhite, 'and the stamp\'s white window shows all round it (the 20-unit margin)');
}

/* ───────────────────────────────────────────── 4. the title */
say('\n4. the title: Bangers, under the bar, 2 degrees, cap tops at y 574');
{
  ok(TITLE.font === 'Bangers' && TITLE.fontSize === 728 && TITLE.rot === 2, 'Bangers at 728, rotated 2 degrees');
  ok(FONT_FILES.includes('Bangers-Regular.ttf'), 'the renderer loads the Bangers file');
  const fam = readFamilies(fs.readFileSync(pub('builder/fonts/Bangers-Regular.ttf')));
  ok(fam.includes('Bangers'), 'whose family name is "Bangers" (what the scene asks for)', fam.join(', '));
  ok(fs.existsSync(pub('builder/fonts/Bangers-OFL.txt')) && fs.existsSync(path.join(REPO, 'tools/builder/templates/_fonts/Bangers-Regular.ttf')),
    'its OFL licence is beside it, and the font is in tools/builder/templates/_fonts');
  ok(METRICS.Bangers && METRICS.Bangers.baseline === TITLE.baselineEm, 'metrics.json carries Bangers, baseline as the layout assumes', METRICS.Bangers && METRICS.Bangers.baseline);
  const t = titleField(COVER_FIELDS.find((f) => f.id === 'title'));
  ok(near(t.cx, 2190, 15), 'its box is centred about x 2190, between the 92 panel and the stamp', r1(t.cx));
  const outline = (TITLE_OUTLINE.key + TITLE_OUTLINE.outer) / 2 * t.fontSize;
  ok(t.cx - t.boxW * 0.46 - outline >= PANEL_RECT.x + PANEL_RECT.w && t.cx + t.boxW * 0.46 + outline <= STAMP_LEFT,
    'a line fitted to it (92% of the box, outline included) cannot reach either panel');
  const bar = barPolygons();
  /* Rendered: KA-POW! as the builder lays it out (baseline at cy + baselineEm),
     with the key line and the white outline, rotated. */
  const base = t.cy + TITLE.baselineEm * t.fontSize;
  const text = (stroke, w) => `<text x="${t.cx}" y="${base}" text-anchor="middle" font-family="Bangers" font-size="${t.fontSize}" fill="#FFD400" stroke="${stroke}" stroke-width="${w}" paint-order="stroke" stroke-linejoin="round" transform="rotate(${-t.rot} ${t.cx} ${t.cy})">KA-POW!</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4200 1600" width="1050" height="400"><rect width="4200" height="1600" fill="#FF00FF"/>`
    + text('#FFFFFF', t.fontSize * (TITLE_OUTLINE.key + TITLE_OUTLINE.outer)) + text('#000000', t.fontSize * 0.13) + '</svg>';
  const { data, info } = await render(svg, 1050);
  const isInk = (x, y) => { const i = (y * info.width + x) * 3; return !(data[i] > 200 && data[i + 1] < 80 && data[i + 2] > 200); };
  let top = Infinity, bottom = -1, left = Infinity, right = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) if (isInk(x, y)) { top = Math.min(top, y); bottom = Math.max(bottom, y); left = Math.min(left, x); right = Math.max(right, x); }
  /* The yellow's own top at the centre column is the cap top. */
  const cx = Math.round(t.cx / 4);
  let capTop = -1;
  for (let y = 0; y < info.height; y++) { const i = (y * info.width + cx) * 3; if (data[i] > 200 && data[i + 1] > 170 && data[i + 2] < 90) { capTop = y * 4; break; } }
  ok(capTop > 0 && near(capTop, TITLE.capTop, 40), 'rendered: the glyph tops sit at about y 574', `y ${capTop} at x ${Math.round(t.cx)}`);
  ok(top * 4 > Math.min(bar.bottomAt(left * 4), bar.bottomAt(right * 4)) - 120, 'directly under the bar', `ink top ${top * 4}`);
  ok(left * 4 >= PANEL_RECT.x + PANEL_RECT.w - 4 && right * 4 <= STAMP_LEFT + 4, 'clear of the 92 panel and the stamp', `ink ${left * 4}..${right * 4}`);
  /* Which way it leans: rising to the right, as 15.67 did. */
  const colTop = (x) => { for (let y = 0; y < info.height; y++) if (isInk(x, y)) return y; return -1; };
  ok(colTop(left + 20) > colTop(right - 20), 'rising to the right', `left ${colTop(left + 20) * 4}, right ${colTop(right - 20) * 4}`);
}

/* ───────────────────────────────────────────── 5. the art under the title */
say('\n5. the art: at least full width, the face below the title, the head tucked under it');
const TITLE_POLY = (() => {
  const t = titleField(COVER_FIELDS.find((f) => f.id === 'title'));
  const halfW = 2177 / 2 + 91, top = TITLE.capTop - 91, bot = t.cy + TITLE.baselineEm * 728 + 91;
  const a = -2 * Math.PI / 180;
  const rot = (x, y) => ({ x: t.cx + (x - t.cx) * Math.cos(a) - (y - t.cy) * Math.sin(a), y: t.cy + (x - t.cx) * Math.sin(a) + (y - t.cy) * Math.cos(a) });
  return [rot(t.cx - halfW, top), rot(t.cx + halfW, top), rot(t.cx + halfW, bot), rot(t.cx - halfW, bot)];
})();
const tb = (x0, x1) => {
  const a = TITLE_POLY[3], b = TITLE_POLY[2], yAt = (x) => a.y + (x - a.x) * (b.y - a.y) / (b.x - a.x);
  const lo = Math.max(x0, a.x), hi = Math.min(x1, b.x);
  return hi < lo ? 0 : Math.max(yAt(lo), yAt(hi));
};
const bar = barPolygons();
const hiddenBelow = (x0, x1) => { let lim = Infinity; for (let x = x0; x <= x1; x += 20) { const a = TITLE_POLY[3], b = TITLE_POLY[2]; const t = x >= a.x && x <= b.x ? a.y + (x - a.x) * (b.y - a.y) / (b.x - a.x) : -Infinity; lim = Math.min(lim, Math.max(bar.bottomAt(x), t)); } return lim; };
const artArgs = (o) => ({ titleBottom: tb(0, 4200), titleBottomOver: tb, hiddenBelow, ...o });
const eyesTop = (r, f, natW) => r.y + faceZone(f).y0 * (r.w / natW);
{
  /* A head and shoulders filling a portrait photo, the face wide in it (like Del Boy). */
  const big = { natW: 3000, natH: 4500, bounds: { x0: 150, y0: 40, x1: 2850, y1: 4499, headCx: 1500 },
    faces: [{ x: 600, y: 1100, w: 1880, h: 2400, landmarks: { rightEye: [1100, 2000], leftEye: [1950, 2000], mouthRight: [1200, 3000], mouthLeft: [1850, 3000] } }],
    cut: { bottom: true, left: false, right: false, top: false } };
  const a = placeArt(artArgs(big));
  ok(a.ok && near(a.w, 4200, 0.5) && near(a.x, 0, 0.5), 'a face already wide in its photo stays at full width, centred', `w ${r1(a.w)}, x ${r1(a.x)}`);
  const titleBottomOverFace = tb(a.x + big.faces[0].x * a.w / 3000, a.x + (big.faces[0].x + big.faces[0].w) * a.w / 3000);
  ok(eyesTop(a, big.faces[0], 3000) >= titleBottomOverFace + FACE_GAP - 0.5, 'the face (eyes to chin) is entirely below the title\'s bottom edge',
    `eyes from y ${r1(eyesTop(a, big.faces[0], 3000))}, title bottom ${r1(titleBottomOverFace)}`);
  const headTop = a.y + big.bounds.y0 * a.w / 3000;
  ok(headTop < tb(0, 4200) && headTop > TITLE_POLY[0].y, 'the top of the head tucks under the title (no gap above it)', `head top y ${r1(headTop)}`);
  ok(a.y + a.h >= 5800, 'the cut bottom runs past the trim', r1(a.y + a.h));

  /* A pet small in its photo: scaled past full width until the face spans 62%. */
  const small = { natW: 3000, natH: 4500, bounds: { x0: 400, y0: 900, x1: 2600, y1: 4499, headCx: 1500 },
    faces: [{ x: 800, y: 1500, w: 1400, h: 1700 }], cut: { bottom: true, left: false, right: false, top: false } };
  const s = placeArt(artArgs(small));
  ok(s.ok && s.w > 4200 && near(1400 * s.w / 3000 / 4200, FACE_SPAN.one, 0.01), 'a small subject is scaled past full width (its face spans 62%)', `${r1(s.w / 4200)}x`);
  ok(near(s.x, (4200 - s.w) / 2, 0.5) && s.x <= 0 && s.x + s.w >= 4200, 'and centred, still covering the cover side to side', `x ${r1(s.x)}`);
  ok(eyesTop(s, small.faces[0], 3000) >= tb(0, 4200) + FACE_GAP - 60, 'its face below the title too');

  /* A couple: two faces span 70% (faces tall enough that the earlier fit is the smaller size). */
  const two = { natW: 4000, natH: 4500, bounds: { x0: 200, y0: 500, x1: 3800, y1: 4499, headCx: 2000 },
    faces: [{ x: 900, y: 1100, w: 800, h: 1800 }, { x: 2200, y: 1000, w: 850, h: 1850 }], cut: { bottom: true, left: true, right: true, top: false } };
  const c = placeArt(artArgs(two));
  ok(c.ok && c.faces === 2 && near((3050 - 900) * c.w / 4000 / 4200, FACE_SPAN.many, 0.01), 'two faces are placed together and span 70%', `${r1(c.w / 4200)}x`);
  ok(realFaces([{ x: 0, y: 0, w: 1000, h: 1000 }, { x: 100, y: 100, w: 300, h: 300 }, { x: 2000, y: 0, w: 100, h: 100 }]).length === 1,
    'a face inside another, or a tiny one, is not a second face');

  /* A photo cut across the top: hidden behind the title, never loose in the burst. */
  const topCut = { ...big, cut: { bottom: true, left: false, right: false, top: true, topSpan: [1200, 1800] }, bounds: { ...big.bounds, y0: 0 } };
  const t = placeArt(artArgs(topCut));
  ok(t.ok && t.y <= hiddenBelow(t.x + 1200 * t.w / 3000, t.x + 1800 * t.w / 3000) + 0.5, 'a top cut by the photo is lifted behind the title', `top y ${r1(t.y)}`);
  const lowFace = { ...topCut, faces: [{ x: 600, y: 0, w: 1880, h: 2400, landmarks: { rightEye: [1100, 120], leftEye: [1950, 120] } }] };
  const lf = placeArt(artArgs(lowFace));
  ok(!lf.ok && /eyes/.test(lf.reason), 'and when hiding it would hide the eyes, NEEDS PLACEMENT with the reason', lf.reason);

  /* A subject too short to bleed even at 2.5x the cover's width: refused, saying so. */
  const short = { natW: 3000, natH: 1100, bounds: { x0: 100, y0: 50, x1: 2900, y1: 1099, headCx: 1500 },
    faces: [{ x: 1000, y: 100, w: 1000, h: 700 }], cut: { bottom: true, left: false, right: false, top: false } };
  const sh = placeArt(artArgs(short));
  ok(!sh.ok && /above the trim/.test(sh.reason) && /even grown to 2\.5x/.test(sh.reason), 'a cut bottom that cannot reach the trim even grown to 2.5x: NEEDS PLACEMENT, saying so', sh.reason);
}

/* ───────────────────────────────────────────── 5b. grown to bleed; never smaller than the old fit */
say('\n5b. the art grows past 1.6x to bleed, is never smaller than the earlier fit, and sizes by the main face');
{
  const cut = { bottom: true, left: false, right: false, top: false };
  const shortArt = (face) => ({ natW: 3000, natH: 2000, bounds: { x0: 100, y0: 100, x1: 2900, y1: 1999, headCx: 1500 }, faces: [face], cut });
  /* Grow to bleed: the face-span size (1.6x) ends at y ~5086; grown, it bleeds. */
  const g = placeArt(artArgs(shortArt({ x: 1100, y: 300, w: 900, h: 1300 })));
  ok(g.ok && g.scale > MAX_ART_SCALE && g.scale <= MAX_GROW_SCALE && g.grownFrom === MAX_ART_SCALE && g.y + g.h >= 5800,
    'too short to bleed at 1.6x: grown past it until the bottom bleeds', `${g.scale}x from ${g.grownFrom}x, bottom ${r1(g.y + g.h)}`);
  ok(near(g.x, (4200 - g.w) / 2, 0.5), 'still centred, spilling off both sides', `x ${r1(g.x)}`);
  const k = g.w / 3000;
  ok(g.x + 1100 * k >= TRIM.left && g.x + 2000 * k <= TRIM.right, 'and the face is still on the printed page', `${r1(g.x + 1100 * k)}..${r1(g.x + 2000 * k)}`);
  ok(g.y + faceZone({ x: 1100, y: 300, w: 900, h: 1300 }).y0 * k >= tb(0, 4200) + FACE_GAP - 0.5, 'its eyes still below the title');
  /* An off-centre face that growing would push past the trim: refused, saying why. */
  const off = placeArt(artArgs(shortArt({ x: 1400, y: 300, w: 900, h: 1300 })));
  ok(!off.ok && /face off the printed page at the side/.test(off.reason), 'refused when growing it would put the face off the page', off.reason);
  /* Never smaller than the earlier Classic fit: the main face as tall as COVER_FACE_FIT.faceH made it. */
  const tall = { natW: 3000, natH: 4500, bounds: { x0: 100, y0: 300, x1: 2900, y1: 4499, headCx: 1500 }, faces: [{ x: 750, y: 700, w: 1500, h: 1100 }], cut };
  const o = placeArt(artArgs(tall));
  const oldScale = 3000 * COVER_FACE_FIT.faceH / 1100 / 4200, spanScale = FACE_SPAN.one / (1500 / 3000);
  ok(o.ok && oldScale > spanScale && near(o.scale, oldScale, 0.01) && near(1100 * o.w / 3000, COVER_FACE_FIT.faceH, 30),
    'the default size is at least the earlier fit\'s (the face at the old head-at-target height), even where the face-span target is smaller',
    `${o.scale}x (old fit ${r1(oldScale)}x, face span ${r1(spanScale)}x), face ${r1(1100 * o.w / 3000)} tall`);
  const sp = placeArt(artArgs({ ...tall, faces: [{ x: 1200, y: 700, w: 600, h: 1900 }] }));
  ok(sp.ok && sp.scale >= 3000 * COVER_FACE_FIT.faceH / 1900 / 4200 - 0.01 && near(sp.scale, MAX_ART_SCALE, 0.01),
    'where the face-span target is bigger, it wins (up to 1.6x): never smaller than either', `${sp.scale}x`);
  /* Main face only: a face under 60% of the largest is a background person. */
  const bg = placeArt(artArgs({ ...tall, faces: [...tall.faces, { x: 2400, y: 900, w: 600, h: 600 }] }));
  ok(bg.ok && bg.faces === 1 && bg.scale === o.scale, 'a background face (under 60% of the main one) changes neither the size nor the count', `${bg.faces} face, ${bg.scale}x`);
  ok(realFaces([{ x: 0, y: 0, w: 1000, h: 1000 }, { x: 2000, y: 0, w: 650, h: 650 }]).length === 2
    && realFaces([{ x: 0, y: 0, w: 1000, h: 1000 }, { x: 2000, y: 0, w: 550, h: 550 }]).length === 1, 'the line is 60% of the main face\'s size');
  ok(faceZonesOnCanvas([...tall.faces, { x: 2400, y: 900, w: 600, h: 600 }], bg, 3000).length === 1, 'and a background face is not protected from the furniture');

  /* Lift before giving up on the caption: a face whose chin reaches the caption at
     full width is moved up (eyes still below the title, the cut-out still bleeding). */
  const cols = Math.ceil(4200 / STEP), rows = Math.ceil(5800 / STEP);
  const gridFor = (r) => {
    const d = new Uint8Array(cols * rows);
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const X = (x + 0.5) * STEP, Y = (y + 0.5) * STEP;
      if (X >= r.x && X <= r.x + r.w && Y >= r.y && Y <= r.y + r.h) d[y * cols + x] = 255;
    }
    return gridOf(d, STEP);
  };
  const mask = { natW: 3000, natH: 5000, bounds: { x0: 0, y0: 0, x1: 2999, y1: 4999, headCx: 1500 },
    faces: [{ x: 550, y: 1100, w: 1900, h: 2400 }], cut: { bottom: true, left: true, right: true, top: true, topSpan: [0, 3000] } };
  const first = placeArt(artArgs(mask));
  const f0 = placeFurniture({ grid: gridFor(first), zones: faceZonesOnCanvas(mask.faces, first, 3000), titlePoly: TITLE_POLY });
  const lifted = planCover({ art: artArgs(mask), gridFor, titlePoly: TITLE_POLY });
  const lk = lifted.art.w / 3000;
  ok(first.scale === 1 && f0.needsPlacement.includes('caption'), 'where it first lands, no caption spot clears the face', f0.reasons.caption || `y ${r1(first.y)}, chin ${r1(first.y + 3500 * first.w / 3000)}`);
  ok(lifted.art.ok && !lifted.furniture.needsPlacement.length && lifted.adjusted && lifted.adjusted.lift > 0 && lifted.art.scale === 1,
    'the art is lifted until the caption clears the face, at full width', JSON.stringify(lifted.adjusted));
  ok(lifted.art.y + faceZone(mask.faces[0]).y0 * lk >= tb(0, 4200) + FACE_GAP - 0.5 && lifted.art.y + lifted.art.h >= 5800,
    'eyes still below the title, the cut-out still past the trim', `bottom ${r1(lifted.art.y + lifted.art.h)}`);
}

/* ───────────────────────────────────────────── 6. the furniture */
say('\n6. the badge, caption and barcode: off the face, inside the margin, apart; overrides win');
{
  const cell = STEP, cols = Math.ceil(4200 / cell), rows = Math.ceil(5800 / cell);
  /* A body: shoulders across the lower cover, a head in the middle. */
  const subject = (cx, headW, headTop, shoulderY) => {
    const d = new Uint8Array(cols * rows);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const X = (x + 0.5) * cell, Y = (y + 0.5) * cell;
        const head = ((X - cx) / (headW / 2)) ** 2 + ((Y - (headTop + headW * 0.65)) / (headW * 0.65)) ** 2 <= 1;
        const body = Y >= shoulderY && Math.abs(X - cx) <= 1500 + (Y - shoulderY) * 0.6;
        if (head || body) d[y * cols + x] = 255;
      }
    }
    return gridOf(d, cell);
  };
  const image = { x: 0, y: 900, w: 4200, h: 6000 };
  const face = { x: 1300, y: 1600, w: 1600, h: 2000, landmarks: { rightEye: [1700, 2300], leftEye: [2500, 2300], mouthRight: [1800, 3100], mouthLeft: [2400, 3100] } };
  const faceImg = { ...face, y: face.y - image.y, landmarks: Object.fromEntries(Object.entries(face.landmarks).map(([k, [x, y]]) => [k, [x, y - image.y]])) };
  const zones = faceZonesOnCanvas([faceImg], image, 4200);
  const grid = subject(2100, 1700, 1100, 3900);
  const F = placeFurniture({ grid, zones, titlePoly: TITLE_POLY });
  const rect = (id) => {
    const p = F[id], k = p.scale || 1;
    const d = id === 'badge' ? BADGE : id === 'barcode' ? BARCODE : CAPTION;
    return { id, x: p.x, y: p.y, w: d.w * k, h: d.h * k };
  };
  const all = ['badge', 'caption', 'barcode'].map(rect);
  ok(F.needsPlacement.length === 0, 'all three placed', JSON.stringify(all.map((r) => [r.id, Math.round(r.x), Math.round(r.y)])));
  const hard = zones[0].box, facePoly = zones[0].face;
  ok(near(hard.x, face.x - FACE_MARGIN, 0.5) && near(hard.y, face.y + (2300 - face.y) - 0.04 * face.h - FACE_MARGIN, 0.5),
    'the face box is eyes to chin plus 3% of the cover\'s width', `${r1(hard.x)},${r1(hard.y)} ${r1(hard.w)}x${r1(hard.h)}`);
  const fys = facePoly.map((p) => p[1]);
  ok(near(Math.min(...fys), hard.y + FACE_MARGIN, 1) && near(Math.max(...fys), face.y + face.h, 1),
    'the protected face is the ellipse in the face box, from the eye line round the chin');
  ok(all.every((r) => rectPolyDistance(r, facePoly) >= FACE_MARGIN - 0.5), 'none within the margin of the face',
    all.map((r) => `${r.id} ${Math.round(rectPolyDistance(r, facePoly))}`).join(', '));
  ok(all.every((r) => inside(r, SAFE)), 'all at least 100 inside the trim');
  ok(!overlaps(all[0], all[1], GAP - 0.01) && !overlaps(all[0], all[2], GAP - 0.01) && !overlaps(all[1], all[2], GAP - 0.01), 'none overlapping another');
  const tr = (() => { const xs = TITLE_POLY.map((p) => p.x), ys = TITLE_POLY.map((p) => p.y); return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; })();
  ok(all.every((r) => !overlaps(r, tr) && mastheadObstacles().every((o) => !overlaps(r, o))), 'none over the title or the masthead');
  ok(all[1].y + all[1].h >= SAFE.bottom - STEP && all[1].x < 4200 / 2 - all[1].w / 2, 'the caption runs along the bottom, leaning left', `${Math.round(all[1].x)}, ${Math.round(all[1].y)}`);
  ok(all[2].x + all[2].w >= SAFE.right - STEP, 'the barcode is on the right', `${Math.round(all[2].x)}, ${Math.round(all[2].y)}`);
  ok(all[0].x + all[0].w <= 4200 * 0.45 + 1 && F.badge.scale >= BADGE.minScale && F.badge.scale <= BADGE.maxScale
    && all[0].y >= tr.y + tr.h && all[0].y + all[0].h <= all[1].y, 'the badge is on the left, between the title and the caption, at 0.75-1.0',
  `${Math.round(all[0].x)}, ${Math.round(all[0].y)} @${F.badge.scale}`);

  /* The cost is cut-out covered, heads heavily: the same spot costs more over the head than over burst. */
  const onHead = placeFurniture({ grid, zones, titlePoly: TITLE_POLY, overrides: { badge: { x: 1000, y: 1250, scale: 0.75 } } });
  const onBurst = placeFurniture({ grid, zones, titlePoly: TITLE_POLY, overrides: { badge: { x: 267, y: 1250, scale: 0.75 } } });
  ok(onHead.badge.cover > 5 * onBurst.badge.cover, 'covering the head costs far more than covering burst', `${onHead.badge.cover} vs ${onBurst.badge.cover}`);

  /* Overrides win, exactly, even where they are poor. */
  const O = placeFurniture({ grid, zones, titlePoly: TITLE_POLY, overrides: { badge: { x: 300, y: 4000, scale: 0.8 }, caption: { x: 400, y: 5150 }, barcode: { x: 3400, y: 4700 } } });
  ok(O.badge.x === 300 && O.badge.y === 4000 && O.badge.scale === 0.8 && O.caption.x === 400 && O.caption.y === 5150 && O.barcode.x === 3400 && O.barcode.y === 4700,
    'overrides are used exactly as given');
  const bad = placeFurniture({ grid, zones, titlePoly: TITLE_POLY, overrides: { barcode: { x: 2000, y: 2500 } } });
  ok(bad.barcode.x === 2000 && bad.warnings.some((w) => /barcode override is over the face/.test(w)), 'an override over the face still wins, with a warning', bad.warnings.join('; '));
  /* A piece somebody dragged stays put, and the others keep clear of it. */
  const K = placeFurniture({ grid, zones, titlePoly: TITLE_POLY, keep: { caption: { x: 1200, y: 5200 } } });
  const kc = { x: 1200, y: 5200, w: CAPTION.w, h: CAPTION.h };
  ok(K.caption.kept && K.caption.x === 1200, 'a dragged piece is left where it is');
  ok(!overlaps(rect.call(null, 'badge') && { x: K.badge.x, y: K.badge.y, w: BADGE.w * K.badge.scale, h: BADGE.h * K.badge.scale }, kc, GAP - 0.01)
    && !overlaps({ x: K.barcode.x, y: K.barcode.y, w: BARCODE.w, h: BARCODE.h }, kc, GAP - 0.01), 'and the others keep clear of it');

  /* The badge sized by hand: 0.6-1.25 by hand, 0.75-1.0 automatically, never past the safe margin. */
  ok(BADGE.handMin === 0.6 && BADGE.handMax === 1.25 && BADGE.minScale === 0.75 && BADGE.maxScale === 1,
    'the badge: 0.6-1.25 by hand, automatic placement still 0.75-1.0');
  const autoScales = [];
  for (const [cx, hw] of [[2100, 1700], [1500, 1400], [2700, 2200], [2100, 900]]) {
    const P = placeFurniture({ grid: subject(cx, hw, 1100, 3900), zones, titlePoly: TITLE_POLY });
    if (!P.needsPlacement.includes('badge')) autoScales.push(P.badge.scale);
  }
  ok(autoScales.length && autoScales.every((s) => s >= 0.75 - 1e-9 && s <= 1 + 1e-9), 'automatic placement chooses only between 0.75 and 1.0', autoScales.join(', '));
  const big = placeFurniture({ grid, zones, titlePoly: TITLE_POLY, overrides: { badge: { x: 267, y: 2600, scale: 1.25 } } });
  const small = placeFurniture({ grid, zones, titlePoly: TITLE_POLY, overrides: { badge: { x: 267, y: 2600, scale: 0.6 } } });
  ok(big.badge.scale === 1.25 && big.badge.x === 267 && small.badge.scale === 0.6, 'a hand-set 1.25 and 0.6 are used as given', `${big.badge.scale}, ${small.badge.scale}`);
  const off = placeFurniture({ grid, zones, titlePoly: TITLE_POLY, overrides: { badge: { x: 3800, y: 5600, scale: 1.25 } } });
  const offR = { x: off.badge.x, y: off.badge.y, w: BADGE.w * off.badge.scale, h: BADGE.h * off.badge.scale };
  ok(inside(offR, SAFE) && off.badge.scale === 1.25 && off.warnings.some((w) => /badge override moved inside the safe margin/.test(w)),
    'a hand-set place or size that would cross the safe margin is clamped back inside, and said so', `${off.badge.x}, ${off.badge.y} @${off.badge.scale}`);
  const tooBig = placeFurniture({ grid, zones, titlePoly: TITLE_POLY, overrides: { badge: { x: 267, y: 2600, scale: 2 } } });
  ok(tooBig.badge.scale === 1.25, 'a scale past the hand range is held at 1.25', String(tooBig.badge.scale));
  const keptOff = placeFurniture({ grid, zones, titlePoly: TITLE_POLY, keep: { badge: { x: -200, y: 5700, scale: 1.2 } } });
  ok(inside({ x: keptOff.badge.x, y: keptOff.badge.y, w: BADGE.w * 1.2, h: BADGE.h * 1.2 }, SAFE), 'a dragged badge outside the margin is brought back in too', `${keptOff.badge.x}, ${keptOff.badge.y}`);
  const c1 = clampBadge({ x: 300, y: 3000, scale: 1.1 });
  ok(c1.x === 300 && c1.y === 3000 && c1.scale === 1.1, 'clampBadge leaves a badge that is already inside exactly where it is');
  for (const [x, y, s] of [[-500, -500, 1.25], [9999, 9999, 1.25], [9999, -10, 0.6], [SAFE.right, SAFE.bottom, 0.3]]) {
    const c = clampBadge({ x, y, scale: s });
    ok(inside({ x: c.x, y: c.y, w: BADGE.w * c.scale, h: BADGE.h * c.scale }, SAFE) && c.scale >= 0.6 && c.scale <= 1.25,
      `clampBadge(${x}, ${y} @${s}) → inside the safe margin at ${c.scale}`, `${c.x}, ${c.y}`);
  }

  /* A face that fills the cover leaves nowhere: NEEDS PLACEMENT, naming the piece. */
  const huge = [{ hard: [{ x: 0, y: 1200, w: 4200, h: 4600 }], soft: { x: 0, y: 1200, w: 4200, h: 4600 } }];
  const N = placeFurniture({ grid, zones: huge, titlePoly: TITLE_POLY });
  ok(N.needsPlacement.includes('caption') && N.needsPlacement.includes('barcode') && N.reasons.caption,
    'with nowhere off the face: NEEDS PLACEMENT for each piece, with the reason', `${N.needsPlacement.join(', ')}: ${N.reasons.caption}`);
  ok(N.caption.fallback && N.caption.x === FURNITURE_DEFAULT.caption.x, 'and the piece is drawn at its default meanwhile');

  /* Art and furniture together: the art is lifted only when the furniture needs it. */
  const plan = planCover({
    art: artArgs({ natW: 3000, natH: 4500, bounds: { x0: 150, y0: 40, x1: 2850, y1: 4499, headCx: 1500 },
      /* 2300 tall, not 2400: with the name box 60 taller, a face whose chin
         sits at the photo's very bottom leaves no room for the caption even
         lifted the full LIFT_MAX (that case is NEEDS PLACEMENT, rightly). */
      faces: [{ x: 600, y: 1100, w: 1880, h: 2300 }], cut: { bottom: true, left: false, right: false, top: false } }),
    gridFor: () => grid, titlePoly: TITLE_POLY,
  });
  if (!(plan.art.ok && plan.furniture.needsPlacement.length === 0)) say('    ' + JSON.stringify({ art: plan.art.ok, reason: plan.art.reason, need: plan.furniture.needsPlacement, why: plan.furniture.reasons }));
  ok(plan.art.ok && plan.furniture.needsPlacement.length === 0, 'planCover: art and furniture both placed', plan.adjusted ? JSON.stringify(plan.adjusted) : 'no adjustment needed');
  /* The customer builder has no detector: the face is estimated from the cut-out's shape. */
  const est = estimateFace({ data: subject(2100, 1700, 1100, 3900).data, cols, rows });
  ok(est && near((est.x + est.w / 2) * cell, 2100, 150) && est.y * cell > 1100 && est.y * cell < 2400, 'the face estimate from alpha alone finds the head', `${Math.round(est.x * cell)}, ${Math.round(est.y * cell)}`);
}

/* ───────────────────────────────────────────── 7. the barcode */
say('\n7. the barcode: Code 128 set B, unique per cover, scans at the smallest poster');
{
  ok(barcodeText('del-boy', '8 SEP 1981') === 'CSC-DELBOY-080981', 'del-boy, 8 SEP 1981 → CSC-DELBOY-080981');
  ok(barcodeText('anthony-joshua', '15 OCT 1989') === 'CSC-ANTHONYJOS-151089', 'the first 10 letters of the slug, no hyphens', barcodeText('anthony-joshua', '15 OCT 1989'));
  ok(ddmmyy('SEP 1981') === '010981' && ddmmyy('1981-09-08') === '080981' && ddmmyy('08/09/1981') === '080981' && ddmmyy('') === '',
    'issue dates in the forms the sheets use; a missing day is the 1st');
  ok(barcodeText('baby', '') === 'CSC-BABY', 'no date: the date part is left out');
  /* A customer's cover: the name line, not the title. */
  ok(barcodeText(barcodeName('– Olivia & Sam –'), '24 JUL 2026') === 'CSC-OLIVIASAM-240726', 'a customer\'s name line: – Olivia & Sam – on 24 Jul 2026 → CSC-OLIVIASAM-240726');
  ok(barcodeName('— Mary-Jane O\'Neil —') === 'MARYJANEON' && barcodeName('Zoë 2') === 'ZOE2', 'dashes, spaces, & and punctuation dropped, accents folded, the first 10 letters and digits', barcodeName('— Mary-Jane O\'Neil —'));
  ok(barcodeName('– –') === '' && barcodeName('') === '', 'a name line with no letters is empty, so the title is used instead');
  /* No real name: the title, the date and the design's own short code. */
  ok(NAME_PLACEHOLDER === 'Your Name' && barcodeName(NAME_PLACEHOLDER) === 'YOURNAME', 'the customer\'s name line starts as "Your Name", wording that asks to be replaced');
  ok(barcodeText('KA-POW!', '10 DEC 2026', '7QX4') === 'CSC-KAPOW-101226-7QX4', 'no real name: CSC-KAPOW-101226-7QX4');
  ok(barcodeText('KA-POW!', '10 DEC 2026', 'bad!') === 'CSC-KAPOW-101226' && barcodeText('KA-POW!', '10 DEC 2026', 'O0I1') === 'CSC-KAPOW-101226', 'only a well-formed code is added');
  const tags = Array.from({ length: 400 }, () => barcodeTag());
  ok(tags.every((t) => t.length === 4 && isBarcodeTag(t)) && !/[IL01O]/.test(TAG_ALPHABET) && tags.every((t) => !/[IL01O]/.test(t)),
    'the code: 4 letters and digits, never I, L, O, 0 or 1', tags.slice(0, 6).join(' '));
  ok(new Set(tags).size > 390, 'and different from one design to the next', `${new Set(tags).size} different in 400`);
  ok(barcodeTag(() => 0) === 'AAAA' && barcodeTag(() => 0.9999) === '9999', 'a given random source gives the code from it');
  ok(cleanB('Café №5') === 'Caf 5', 'anything set B cannot carry is dropped');
  /* The check digit worked by hand: START B 104 + P 48x1 + J 42x2 + J 42x3 + 1 17x4 + 2 18x5 + 3 19x6
     + C 35x7 = 879, and 879 mod 103 = 55. */
  ok(symbolsB('PJJ123C').slice(-2)[0] === 55, 'the check digit agrees with one worked by hand (PJJ123C → 55)');
  const runs = encodeB('CSC-DELBOY-080981');
  ok(runs.reduce((a, b) => a + b, 0) === (17 + 3) * 11 + 2, 'start + 17 characters + check + stop = 222 modules', runs.reduce((a, b) => a + b, 0));
  ok(PATTERNS.length === 107 && PATTERNS.slice(0, 106).every((p) => [...p].reduce((a, b) => a + Number(b), 0) === 11), 'every symbol is 11 modules');
  /* Round trip on ideal widths. */
  const toLine = (rs, px) => { const v = []; for (let i = 0; i < QUIET * px; i++) v.push(255); rs.forEach((n, i) => { for (let k = 0; k < n * px; k++) v.push(i % 2 ? 255 : 0); }); for (let i = 0; i < QUIET * px; i++) v.push(255); return v; };
  ok(decodeScanline(toLine(runs, 3)) === 'CSC-DELBOY-080981', 'encode → decode round trip');
  const tampered = toLine(runs, 3); for (let i = 120; i < 124; i++) tampered[i] = 255 - tampered[i];
  let refused = false; try { decodeScanline(tampered); } catch { refused = true; }
  ok(refused, 'a damaged scan is refused (bad pattern or check digit), never misread');

  /* Rendered: the barcode box at the SMALLEST poster -- 8 x 12 in at 300 dpi,
     the cover's printed width 3866 units over 2400 px -- then scanned along
     the bars. */
  const layout = { label: { x: 64, y: 85.5, w: 48, h: 585 }, caption: { x: 150, size: 36, family: 'Chewy' }, bars: { x: 186, y: 24, w: 231, h: BARCODE.h - 48 } };
  for (const text of ['CSC-DELBOY-080981', 'CSC-ANTHONYJOS-151089', barcodeText('wedding-couple', '14 FEB 2026'), barcodeText(barcodeName('– Olivia & Sam –'), '24 JUL 2026'),
    barcodeText('KA-POW!', '10 DEC 2026', '7QX4'), barcodeText('anthony-joshua', '15 OCT 1989', 'ZZ9W')]) {
    const { markup, module } = barcodeMarkup({ text, w: BARCODE.w, h: BARCODE.h, bars: layout.bars, caption: layout.caption, labelHref: null, label: null });
    const pxPerUnit = 2400 / (TRIM.right - TRIM.left);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BARCODE.w} ${BARCODE.h}" width="${BARCODE.w}" height="${BARCODE.h}">${markup}</svg>`;
    const { data, info } = await render(svg, Math.round(BARCODE.w * pxPerUnit));
    /* A scan down the middle of the bars, read bottom to top. */
    const x = Math.round((layout.bars.x + layout.bars.w / 2) * pxPerUnit);
    const line = []; for (let y = info.height - 1; y >= 0; y--) line.push(data[(y * info.width + x) * 3]);
    let got = null, err = null; try { got = decodeScanline(line); } catch (e) { err = e.message; }
    ok(got === text, `rendered at 8 x 12 in / 300 dpi and scanned: "${text}"`, got === text ? `module ${r1(module)} units = ${r1(module * pxPerUnit * 100) / 100} px` : err || got);
  }
  const { markup } = barcodeMarkup({ text: 'CSC-DELBOY-080981', w: BARCODE.w, h: BARCODE.h, bars: layout.bars, caption: layout.caption, labelHref: '{{PART:barcode-label}}', label: layout.label });
  ok(/data-role="barcode-bars"/.test(markup) && /<text[^>]*data-role="barcode-text"[^>]*>CSC-DELBOY-080981</.test(markup) && /\{\{PART:barcode-label\}\}/.test(markup),
    'the box carries vector bars, the text printed beside them and the DIRECT EDITION label');
  ok(!/EAN|UPC/i.test(markup), 'no EAN or UPC anywhere');
}

/* ───────────────────────────────────────────── 8. the 92 panel runs up into the wrap */
say('\n8. the 92 panel: its red and black borders run up past the top trim, no gap, not moved');
{
  const E = PANEL_EXTENSION;
  ok(near(E.x0, PANEL_RECT.x, 0.01) && E.x1 <= PANEL_RECT.x + PANEL_RECT.w + 0.01, 'the extension is the panel\'s own width, where the panel is', `${r1(E.x0)}..${r1(E.x1)}`);
  ok(E.x0 >= SAFE.left - 0.01, 'inside the safe margin');
  let deepest = 0;
  for (const z of builderSizes('portrait')) deepest = Math.max(deepest, geom(COVER_CANVAS, { w: z.w, h: z.h }, 'fill', WRAP.gallery).dy);
  ok(E.top <= -deepest && E.top < TRIM.top, 'it starts past the deepest top wrap any size has', `top ${E.top}, wrap ${r1(-deepest)}`);
  ok(E.bottom > PANEL_RECT.y, 'and runs under the panel part (overlapping it), so no seam', `bottom ${E.bottom}, part top ${r1(PANEL_RECT.y)}`);
  ok(/data-role="panel-extension"/.test(panelExtensionMarkup()), 'drawn as vector');
  /* Rendered over magenta with the bar and the panel part as the builder draws them. */
  const top = -400, H = PANEL_RECT.y + 400 - top;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${top} 1400 ${H}" width="700" height="${H / 2}">`
    + `<rect x="0" y="${top}" width="1400" height="${H}" fill="#FF00FF"/>${barMarkup()}${panelExtensionMarkup()}`
    + `<image href="${uri(pub(PART_FILES.panel))}" x="${PANEL_RECT.x}" y="${PANEL_RECT.y}" width="${PANEL_RECT.w}" height="${PANEL_RECT.h}" preserveAspectRatio="none"/></svg>`;
  const { data, info } = await render(svg, 700);
  const px = (x, y) => { const i = (Math.round((y - top) / 2) * info.width + Math.round(x / 2)) * 3; return [data[i], data[i + 1], data[i + 2]]; };
  const magenta = ([r, g, b]) => r > 200 && g < 80 && b > 200;
  const cols = { black: (E.x0 + E.redX0) / 2, red: (E.redX0 + E.redX1) / 2, right: (E.redX1 + E.x1) / 2 };
  const gaps = [];
  for (const [k, x] of Object.entries(cols)) for (let y = top + 4; y < PANEL_RECT.y + 200; y += 4) if (magenta(px(x, y))) { gaps.push(`${k}@${y}`); break; }
  ok(gaps.length === 0, 'rendered: the black, red and black columns are unbroken from above the trim into the panel', gaps.join(', ') || 'unbroken');
  const red = px(cols.red, -200);
  ok(red[0] > 200 && red[1] < 80 && red[2] < 80, 'and the middle is the panel\'s red', red.join(','));
}

/* ───────────────────────────────────────────── 9. masthead words */
say('\n9. EXCLUSIVE COLLECTORS EDITION: centred in the blue bar, between the panel and the stamp');
{
  const F = classicFields(COVER_FIELDS), m = F.find((f) => f.id === 'masthead');
  const sp = mastheadSpan();
  ok(near(m.cy, barMidAt(sp.cx) + MASTHEAD_DROP, 0.01) && MASTHEAD_DROP === 27, 'its centre is 27 lower than the bar\'s centre line', r1(m.cy));
  ok(m.inkCentre && m.fit && near(m.fit.key, MASTHEAD_KEY, 1e-9), 'centred on its ink, fitted with its key line');
  const size = fitLineToSpan({ text: m.value, metrics: METRICS.Chewy, span: sp.w, rot: m.rot || 0, key: MASTHEAD_KEY, maxSize: m.fontSize });
  const ink = lineInk(m.value, size, METRICS.Chewy), x = anchorForInk(ink, sp.cx);
  const left = x - ink.adv / 2 + ink.x0 - MASTHEAD_KEY * size / 2, right = x - ink.adv / 2 + ink.x1 + MASTHEAD_KEY * size / 2;
  ok(left >= PANEL_RECT.x + PANEL_RECT.w + 10 && right <= STAMP_LEFT - 10, 'ink and key line clear of the panel and the stamp, a small gap each side',
    `${r1(left - PANEL_RECT.x - PANEL_RECT.w)} and ${r1(STAMP_LEFT - right)} clear at ${r1(size)}`);
  const longer = fitLineToSpan({ text: m.value + ' EXTRA', metrics: METRICS.Chewy, span: sp.w, key: MASTHEAD_KEY, maxSize: m.fontSize });
  ok(longer < size, 'longer words shrink rather than overlap', `${r1(longer)} < ${r1(size)}`);
}

/* ───────────────────────────────────────────── 10. date boxes */
say('\n10. date boxes: the day, then the month over the year, one size, from the issue date');
{
  ok(JSON.stringify(dateParts('8 SEP 1981')) === '{"day":"8","month":"SEP","year":"1981"}', '8 SEP 1981 → 8 / SEP / 1981');
  ok(dateParts('1981-09-08').day === '8' && dateParts('08/09/1981').month === 'SEP' && dateParts('14 February 2026').month === 'FEB',
    'ISO, day-first and spelled-out months; no leading zero');
  ok(dateParts('OCT 2019').day === '' && dateParts('OCT 2019').year === '2019', 'a day-less date leaves the day box empty');
  ok(/^\d{1,2} [A-Z]{3} \d{4}$/.test(todayIssueDate()), 'a new cover\'s issue date is today', todayIssueDate());
  const F = classicFields(COVER_FIELDS);
  ok(F.find((f) => f.id === 'issue-number').dateRole === 'day' && F.find((f) => f.id === 'issue-date').dateRole === 'monthYear',
    'issue-number is the day box, issue-date the month/year box');
  for (const v of ['8 SEP 1981', '15 OCT 1989', '28 NOV 2026', '1 MAY 2000']) {
    const D = fitDate({ parts: dateParts(v), box1: DATE_BOXES.day, box2: DATE_BOXES.monthYear, metrics: METRICS.Chewy, maxSize: DATE_SIZE });
    const pieces = [D.day, D.month, D.year];
    ok(pieces.every(Boolean) && D.size <= DATE_SIZE && D.size >= DATE_SIZE * 0.85 && !pieces.some((p) => p.text === '31'),
      `${v}: three pieces at one size (about 121), no hard-coded 31`, `${pieces.map((p) => p.text).join(' / ')} @${D.size}`);
    const clear = [[D.day, DATE_BOXES.day], [D.month, DATE_BOXES.monthYear], [D.year, DATE_BOXES.monthYear]]
      .map(([p, b]) => rectClearance(p.ink, b));
    ok(clear.every((c) => c >= DATE_MARGIN - 0.5), `${v}: each at least 25 from the divider and the border`, clear.map(r1).join(', '));
    const rowCentre = (p) => { const h = spanAt(p === D.day ? DATE_BOXES.day : DATE_BOXES.monthYear, p.cy); return (h[0] + h[1]) / 2; };
    ok(pieces.every((p) => near((p.ink.x0 + p.ink.x1) / 2, rowCentre(p), 1)), `${v}: each centred on its own row`);
    ok(D.month.ink.y1 <= D.year.ink.y0 && D.year.cx < D.month.cx - 8, `${v}: the month above the year, the year further left (the slant)`, r1(D.month.cx - D.year.cx));
  }
}

/* ───────────────────────────────────────────── 11. the caption */
say('\n11. the caption: "– Name –", white with a black key line, fitted to the box\'s inner shape');
{
  ok(nameLine('Del Boy') === `${NAME_DASH} Del Boy ${NAME_DASH}` && NAME_DASH === '\u2013', '"Del Boy" → "– Del Boy –" (en dashes)');
  const doubled = ['- Teddy -', '\u2014Teddy\u2014', '\u2013 Teddy \u2013', '\uFFFD Teddy \uFFFD', ' -- Teddy'].map(nameLine);
  ok(doubled.every((v) => v === '\u2013 Teddy \u2013'), 'existing dashes, em dashes and mis-read dashes are stripped first: never doubled', doubled.join(' | '));
  ok(nameLine('') === '' && nameLine(' - ') === '', 'no name, no dashes');
  /* The icons' attribution box shows its words the same way (display only). */
  const fam = ['— The Hendersons', 'The Hendersons', '– The Hendersons –'].map(nameLine);
  ok(fam.every((v) => v === '– The Hendersons –'), 'icon attribution: "— The Hendersons", "The Hendersons", "– The Hendersons –" all show "– The Hendersons –"', fam.join(' | '));
  ok(nameLine(nameLine('— Someone')) === nameLine('— Someone'), 'and applying it twice changes nothing (a reopened scene stays as it is)');
  {
    const src = fs.readFileSync(path.join(REPO, 'src/scripts/product-builder.js'), 'utf8');
    const attr = (src.match(/id: 'attribution', label: 'attribution'[\s\S]*?\}/) || [''])[0];
    ok(/\bdashes: true\b/.test(attr) && !/nameLine/.test(attr.replace(/\/\*[\s\S]*?\*\//g, '')),
      'the icon template\'s attribution (portrait and landscape share it) carries the display flag, not nameLine');
    ok(/const shownValue = \(f\) => \(f\.nameLine \|\| f\.dashes \? nameLine\(f\.value\)/.test(src),
      'the builder shows a flagged field through nameLine');
    ok(/f\.nameLine && MODE !== 'studio' \? \{ \.\.\.f, value: NAME_PLACEHOLDER \}/.test(src) && /find\(\(f\) => f\.nameLine\)/.test(src) && !/f\.dashes[^\n]*(NAME_PLACEHOLDER|barcode)/i.test(src),
      'the placeholder and the barcode still follow nameLine only: the icon attribution gets neither');
  }
  const F = classicFields(COVER_FIELDS);
  for (const id of ['caption-1', 'caption-2']) {
    const f = F.find((x) => x.id === id);
    ok(f.colours[0] === '#FFFFFF' && f.stroke === '#000000' && near(0.065 * 2 * f.strokeScale, CAPTION_KEY, 1e-9) && CAPTION_KEY >= 0.10 && CAPTION_KEY <= 0.12,
      `${id}: white, a black key line 11% of the size`);
  }
  ok(F.find((x) => x.id === 'caption-2').nameLine && F.find((x) => x.id === 'caption-2').maxLines === 1 && F.find((x) => x.id === 'caption-1').maxLines === 2,
    'the quote may take two lines, the name one');
  const B = JSON.parse(fs.readFileSync(path.join(REPO, 'src/data/builder/cover_boxes.json'), 'utf8'))[0];
  ok(B.height === CAPTION.h && CAPTION.h === 524, 'the name box is 60 taller (464 → 524)');
  const X = FURNITURE_DEFAULT.caption.x, Y = FURNITURE_DEFAULT.caption.y;
  const shape = (i) => parsePoly(B.fills[i].d).map(([x, y]) => [X + x, Y + y]);
  const L = 1.16;
  const cases = [
    ['This time next year we\'ll be millionaires!', '\u2014 Del Boy', 95, 122],
    ['Mr & Mrs Taylor', 'Olivia & Sam', 136, 147],
    ['New best friend!', 'Teddy', 178, 122],
    ['Hello, world!', 'Noah', 168, 164],
  ];
  const fitted = [];
  for (const [quote, name, qWant, nWant] of cases) {
    const q = fitCaption({ value: quote, poly: shape(0), metrics: METRICS.Chewy, maxLines: 2, lineHeight: L });
    const n = fitCaption({ value: nameLine(name), poly: shape(1), metrics: METRICS.Chewy, maxLines: 1, lineHeight: L });
    fitted.push([q, n]);
    ok(q && n && near(q.size, qWant, qWant * 0.12) && near(n.size, nWant, nWant * 0.12),
      `"${quote.slice(0, 22)}…" / "${name}": about the mock-up's sizes`, `${q && q.size} (${qWant}), ${n && n.size} (${nWant})`);
    ok(n.lines.length === 1, `"${name}" stays on one line`);
    const clear = [...q.lines.map((l) => [l, shape(0), q.size]), ...n.lines.map((l) => [l, shape(1), n.size])]
      .map(([l, poly, size]) => rectClearance(l.ink, poly) - CAPTION_KEY * size / 2);
    ok(clear.every((c) => c >= CAPTION_GAP - 0.5), 'ink plus key line at least 18 clear of the black outline', clear.map(r1).join(', '));
    for (const [fit, poly] of [[q, shape(0)], [n, shape(1)]]) {
      const h = spanAt(poly, fit.cy);
      const ok2 = h && Math.abs(fit.cx - (h[0] + h[1]) / 2) < 1 && fit.lines.every((l) => Math.abs((l.ink.x0 + l.ink.x1) / 2 - fit.cx) < 1);
      ok(ok2, '  horizontally centred: every line on the shape\'s centre at the block\'s height', `${r1(fit.cx)} vs ${h && r1((h[0] + h[1]) / 2)}`);
    }
  }
  const long = 'Happy anniversary to the best mum and dad in the world';
  const one = fitCaption({ value: long, poly: shape(0), metrics: METRICS.Chewy, maxLines: 1, lineHeight: L });
  const two = fitCaption({ value: long, poly: shape(0), metrics: METRICS.Chewy, maxLines: 2, lineHeight: L });
  ok(two.lines.length === 2 && two.size > one.size, 'a long quote takes two lines when that is bigger', `${one.size} on one, ${two.size} on two`);
  ok(fitted[0][0].lines.length === 1, 'Del Boy\'s quote is as big on one line, so it stays on one', fitted[0][0].size);
  ok(fitted[2][0].lines.length === 1, 'a short quote stays on one');

  /* Rendered: the Del Boy quote and name as the builder writes them, white
     with the black key line; every ink pixel inside the shape, 18 clear. */
  const [q, n] = fitted[0];
  const txt = (fit) => fit.lines.map((l) => `<text x="${l.x}" y="${l.y}" text-anchor="middle" font-family="Chewy" font-size="${fit.size}" fill="#FFFFFF" stroke="#000000" stroke-width="${fit.size * CAPTION_KEY}" paint-order="stroke" stroke-linejoin="round">${l.text.replace(/&/g, '&amp;')}</text>`).join('');
  const vb = { x: X, y: Y, w: CAPTION.w, h: CAPTION.h };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.x} ${vb.y} ${vb.w} ${vb.h}" width="${vb.w}" height="${vb.h}"><rect x="${vb.x}" y="${vb.y}" width="${vb.w}" height="${vb.h}" fill="#FF00FF"/>${txt(q)}${txt(n)}</svg>`;
  const { data, info } = await render(svg, vb.w);
  const dEdge = (x, y, poly) => { let d = Infinity; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[j], b = poly[i]; const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy; const t = L2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2)) : 0; d = Math.min(d, Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy)); } return d; };
  let worst = Infinity, outside = 0;
  for (let y = 0; y < info.height; y += 2) for (let x = 0; x < info.width; x += 2) {
    const i = (y * info.width + x) * 3;
    if (data[i] > 200 && data[i + 1] < 80 && data[i + 2] > 200) continue;
    const X0 = vb.x + x + 0.5, Y0 = vb.y + y + 0.5;
    const poly = pointInPoly(X0, Y0, shape(0)) ? shape(0) : pointInPoly(X0, Y0, shape(1)) ? shape(1) : null;
    if (!poly) { outside++; continue; }
    worst = Math.min(worst, dEdge(X0, Y0, poly));
  }
  ok(outside === 0 && worst >= CAPTION_GAP - 3, 'rendered: every ink pixel (key line included) inside its shape, at least 18 clear', `${outside} outside, nearest ${r1(worst)}`);
  const centre = (y) => { let a = -1, b = -1; for (let x = 0; x < info.width; x++) { const i = (y * info.width + x) * 3; if (!(data[i] > 200 && data[i + 1] < 80 && data[i + 2] > 200)) { if (a < 0) a = x; b = x; } } return a < 0 ? null : (a + b) / 2; };
  const nl = n.lines[0], nyMid = Math.round((nl.ink.y0 + nl.ink.y1) / 2 - vb.y), nh = spanAt(shape(1), nl.ink.y0 / 2 + nl.ink.y1 / 2);
  ok(near(centre(nyMid) + vb.x, (nh[0] + nh[1]) / 2, 12), 'rendered: the name is centred in its box', `${r1(centre(nyMid) + vb.x)} vs ${r1((nh[0] + nh[1]) / 2)}`);
}

/* ───────────────────────────────────────────── 12. furniture margins and placement preference */
say('\n12. furniture: 100 inside the trim on every side; burst, then clothes, then hair; never the face');
{
  const cell = STEP, cols = Math.ceil(4200 / cell), rows = Math.ceil(5800 / cell);
  /* A man in a big cap: the cap wide over the burst on the left, shoulders low. */
  const d = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const X = (x + 0.5) * cell, Y = (y + 0.5) * cell;
    const cap = Y >= 1150 && Y <= 2200 && X >= 200 && X <= 3600;
    const head = ((X - 2100) / 950) ** 2 + ((Y - 2900) / 1250) ** 2 <= 1;
    const body = Y >= 4300 && Math.abs(X - 2100) <= 1400 + (Y - 4300) * 0.8;
    if (cap || head || body) d[y * cols + x] = 255;
  }
  const grid = gridOf(d, cell);
  const face = { x: 1200, y: 1900, w: 1800, h: 2300, landmarks: { rightEye: [1650, 2550], leftEye: [2550, 2550], mouthRight: [1750, 3600], mouthLeft: [2450, 3600] } };
  const zones = faceZonesOnCanvas([face], { x: 0, y: 0, w: 4200, h: 6000 }, 4200);
  const F = placeFurniture({ grid, zones, titlePoly: TITLE_POLY });
  const rectOf = (id) => { const p = F[id], k = p.scale || 1, D = id === 'badge' ? BADGE : id === 'barcode' ? BARCODE : CAPTION; return { id, x: p.x, y: p.y, w: D.w * k, h: D.h * k }; };
  const all = ['badge', 'caption', 'barcode'].map(rectOf);
  const S = { left: TRIM.left + 100, right: TRIM.right - 100, top: 100, bottom: TRIM.bottom - 100 };
  ok(all.every((r) => r.x >= S.left - 0.5 && r.x + r.w <= S.right + 0.5 && r.y + r.h <= S.bottom + 0.5 && r.y >= S.top),
    'all three at least 100 inside the real trim (x 267..3933) and the bottom', all.map((r) => `${r.id} ${Math.round(r.x)}..${Math.round(r.x + r.w)}, ${Math.round(r.y + r.h)}`).join('; '));
  ok(all.every((r) => !rectHitsPoly(r, zones[0].face, FACE_MARGIN)), 'none on the face');
  const eyeY = zones[0].head.y1, b = all[0];
  ok(b.y >= eyeY, 'the badge is not on the cap when a legal spot lower down exists', `badge ${Math.round(b.x)}, ${Math.round(b.y)}; eyes at ${Math.round(eyeY)}`);
  const onCap = placeFurniture({ grid, zones, titlePoly: TITLE_POLY, overrides: { badge: { x: 300, y: 1300, scale: 0.8 } } });
  ok(onCap.badge.cover > F.badge.cover, 'covering the cap costs more than where it went', `${onCap.badge.cover} vs ${F.badge.cover}`);
  /* The empty template's defaults keep the same margins. */
  const def = [['badge', BADGE], ['caption', CAPTION], ['barcode', BARCODE]].map(([id, D]) => {
    const p = FURNITURE_DEFAULT[id], k = p.scale || 1; return { x: p.x, y: p.y, w: D.w * k, h: D.h * k };
  });
  ok(def.every((r) => r.x >= S.left - 0.5 && r.x + r.w <= S.right + 0.5 && r.y + r.h <= S.bottom + 0.5), 'the defaults too');
}

/* ───────────────────────────────────────────── 13. the full-bleed cover */
say('\n13. the full-bleed cover: the same furniture over the whole picture, the face below the title');
{
  const src = fs.readFileSync(path.join(REPO, 'src/scripts/product-builder.js'), 'utf8');
  const fb = src.slice(src.indexOf("'cover-fullbleed': {"), src.indexOf("'cover-fullbleed': {") + 900);
  ok(/layout: FULLBLEED_LAYOUT/.test(fb) && /titleFont: TITLE\.font/.test(fb) && /overlay: null/.test(fb) && /boxes: classicBoxes\(\)/.test(fb)
    && /text: layoutFields\(\)/.test(fb) && /movables: classicMovables\(\)/.test(fb) && !/logo:/.test(fb),
  'the template: the split masthead, Bangers, the stamp\'s CSC logo, date boxes, caption and barcode; no overlay picture');
  ok(/if \(T\.layout\) drawClassic\(\)/.test(src) && /panelExtensionMarkup\(\)/.test(src), 'it draws the same bar, panel extension, stamp and barcode');
  ok(/samePlaces = !T\.layout \|\| r\.layout === T\.layout/.test(src), 'a design saved on the old full-bleed layout keeps its old positions\' words, not its places');
  /* The baby: a 2k portrait picture, the face in its upper middle. */
  const natW = 1536, natH = 2048;
  const baby = { x: 470, y: 560, w: 600, h: 720, landmarks: { rightEye: [640, 820], leftEye: [900, 820], mouthRight: [690, 1100], mouthLeft: [850, 1100] } };
  const panel = { x: -150, y: -150, width: 4500, height: 6100 };
  const decided = planPicture({ art: { natW, natH, faces: [baby], panel, titleBottomOver: tb }, titlePoly: TITLE_POLY });
  const A = decided.art, k = A.w / natW;
  ok(A.ok && A.x <= panel.x + 0.5 && A.y <= panel.y + 0.5 && A.x + A.w >= panel.x + panel.width - 0.5 && A.y + A.h >= panel.y + panel.height - 0.5,
    'the picture covers the canvas and bleeds into the wrap', `x ${r1(A.x)}, y ${r1(A.y)}, w ${r1(A.w)}`);
  const eyes = A.y + faceZone(baby).y0 * k;
  ok(eyes >= tb(A.x + baby.x * k, A.x + (baby.x + baby.w) * k) + FACE_GAP - 0.5, 'the face is below the title', `eyes at ${r1(eyes)}`);
  const Fu = decided.furniture;
  const zones = faceZonesOnCanvas([baby], A, natW);
  const rs = [['badge', BADGE], ['caption', CAPTION], ['barcode', BARCODE]].map(([id, D]) => ({ id, x: Fu[id].x, y: Fu[id].y, w: D.w * (Fu[id].scale || 1), h: D.h * (Fu[id].scale || 1) }));
  ok(Fu.needsPlacement.length === 0 && rs.every((r) => inside(r, SAFE)), 'badge, caption and barcode placed, inside the margins', rs.map((r) => `${r.id} ${Math.round(r.x)},${Math.round(r.y)}`).join('; '));
  ok(rs.every((r) => !rectHitsPoly(r, zones[0].face, FACE_MARGIN)), 'none on the face');
  ok(rs.every((r) => r.y >= zones[0].head.y1 || r.x > zones[0].head.x + zones[0].head.w || r.x + r.w < zones[0].head.x), 'and none on the hair when the body and background have room');
  ok(/pictureColours/.test(src) && /artColours\[1\] = pair\[0\]; artColours\[2\] = pair\[1\]/.test(src), 'the builder gives the caption boxes the picture\'s two colours');
  ok(!/chooseTitle/.test(src) && /syncTitle\(\)/.test(src), 'and the title follows a caption box (no contrast-picked title on the covers)');
}

/* ───────────────────────────────────────────── 14. the bar's key lines */
say('\n14. the blue bar\'s two black key lines: one even thickness the whole length, into the wrap');
{
  const bar = barPolygons();
  const sq = (b) => Math.hypot(1, b);
  const xs = [BAR_SPAN.from, -800, 0, 167, 1000, 2100, 2800, 3500, 4033, 4200, 5000, BAR_SPAN.to];
  /* Analytic: square to the edge, everywhere. */
  const topT = xs.map((x) => (bar.blueTopAt(x) - bar.topAt(x)) / sq(BAR_RAW.blueTop[1]));
  const botT = xs.map((x) => (bar.bottomAt(x) - bar.blueBottomAt(x)) / sq(BAR_RAW.blueBottom[1]));
  ok(topT.every((t) => near(t, BAR_KEY_LINE, 0.01)) && BAR_KEY_LINE === 36, 'the top line is 36 thick from one end of the bar to the other', `${r1(Math.min(...topT))}..${r1(Math.max(...topT))}`);
  ok(botT.every((t) => near(t, BAR_KEY_LINE, 0.01)), 'and so is the bottom line', `${r1(Math.min(...botT))}..${r1(Math.max(...botT))}`);
  ok(xs.every((x) => near(bar.top[3][1] + (bar.top[2][1] - bar.top[3][1]) * (x - BAR_SPAN.from) / (BAR_SPAN.to - BAR_SPAN.from), bar.blueTopAt(x), 0.01)),
    'the top line sits on the blue\'s top edge all the way across');
  const blue = bar.blue;
  ok(near(blue[0][1], bar.blueTopAt(BAR_SPAN.from), 1e-9) && near(blue[3][1], bar.blueBottomAt(BAR_SPAN.from), 1e-9), 'the blue keeps its shape');
  /* Rendered: count black down each column at the line's middle, across the
     wrap, the trim and the far side; each run ~36 tall (x sqrt(1+b^2)). */
  const W = BAR_SPAN.to - BAR_SPAN.from, H = 1300, s = 0.5;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${BAR_SPAN.from} 0 ${W} ${H}" width="${W * s}" height="${H * s}"><rect x="${BAR_SPAN.from}" width="${W}" height="${H}" fill="#FF00FF"/>${barMarkup()}</svg>`;
  const { data, info } = await render(svg, W * s);
  const dark = (x, y) => { const i = (y * info.width + x) * 3; return data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60; };
  const runs = (x) => { const px = Math.round((x - BAR_SPAN.from) * s); const out = []; let n = 0; for (let y = 0; y < info.height; y++) { if (dark(px, y)) n++; else if (n) { out.push(n / s); n = 0; } } if (n) out.push(n / s); return out; };
  const cols = [-1500, -400, 200, 1200, 2400, 3300, 4000, 4600, 5700];
  const meas = cols.map(runs);
  ok(meas.every((r) => r.length === 2 && r.every((v) => Math.abs(v - BAR_KEY_LINE) <= 4)),
    'rendered: two black lines in every column, each about 36 tall, from one wrap to the other', meas.map((r) => r.map(Math.round).join('/')).join(' '));
}

/* ───────────────────────────────────────────── 15. full-bleed caption colours */
say('\n15. full-bleed caption colours: the picture\'s two vivid colours, or a palette pair');
{
  /* A baby on a grey sofa: mostly greys, a blue blanket, warm skin. */
  const w = 200, h = 200, px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    let c = [128 + ((x * 7 + y * 3) % 40), 122 + ((x * 5) % 30), 130 + ((y * 11) % 30)];   // grey-mauve, the majority
    if (y > 120) c = [60, 60, 64];                                                     // dark grey
    if (y > 130 && x > 40 && x < 160) c = [40, 110, 210];                              // the blanket
    if (((x - 100) / 35) ** 2 + ((y - 70) / 45) ** 2 <= 1) c = [235, 180, 130];        // skin
    px.set([...c, 255], i);
  }
  const got = pictureCaptionColours(px, w, h, 'example-baby');
  const hue = (hex) => hueChroma(...[1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16))).h;
  const blue = got.colours.find((c) => hue(c) > 190 && hue(c) < 250), warm = got.colours.find((c) => hue(c) >= 15 && hue(c) <= 60);
  ok(got.source === 'picture' && blue && warm, 'greys ignored: the blanket blue and the warm skin tone', got.colours.join(' / '));
  ok(hueDistance(hue(got.colours[0]), hue(got.colours[1])) >= ART_MIN_GAP, 'at least 40 degrees apart');
  const grey = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < grey.length; i += 4) { const v = 40 + (i / 4) % 180; grey.set([v, v, v + 6, 255], i); }
  const g1 = pictureCaptionColours(grey, w, h, 'grey-cat'), g2 = pictureCaptionColours(grey, w, h, 'grey-cat');
  ok(g1.source === 'palette' && g1.colours.every((c) => COMIC_PALETTE.some((p) => p.hex === c)) && g1.colours[0] !== g1.colours[1],
    'a picture with no vivid colours: a CSC palette pair, two different', `${g1.names.join('/')} ${g1.colours.join(' / ')}`);
  ok(JSON.stringify(g1) === JSON.stringify(g2), 'stable for its slug');
  /* The real baby, when its picture is on this machine. */
  const real = 'C:/Users/chris/Documents/Comic Strip Canvas/Website Images/Personalised Examples 2026/photos/covers/styled/baby/styled-2k.jpg';
  if (fs.existsSync(real)) {
    const { data, info } = await sharp(real).resize(256, 256, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const b = pictureCaptionColours(data, info.width, info.height, 'example-baby');
    const hs = b.colours.map(hue);
    ok(b.source === 'picture' && hs.some((x) => x > 180 && x < 250) && hs.some((x) => x >= 10 && x <= 65),
      'the real baby picture: a blue and a warm skin/yellow', `${b.colours.join(' / ')} (hues ${hs.map(Math.round).join(', ')})`);
  } else say('  (the real baby picture is not on this machine: skipped)');
}

/* ───────────────────────────────────────────── 16. caption darkening and the title colour */
say('\n16. full-bleed caption boxes darkened for white text; KA-POW! always a caption colour');
{
  /* A pale skin and a pale sky: both darkened, hue kept, just to 3:1. */
  const w = 100, h = 100, px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set(y < 50 ? [234, 179, 143, 255] : [140, 190, 230, 255], (y * w + x) * 4);
  const got = pictureCaptionColours(px, w, h, 'pale');
  const hueOf = (hex) => hueChroma(...[1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16))).h;
  ok(got.source === 'picture' && got.colours.every((c) => contrastRatio('#ffffff', c) >= ICON_WHITE_MIN - 0.005),
    'picture colours: white text reaches 3:1 on both', got.colours.map((c) => `${c} ${Math.round(contrastRatio('#ffffff', c) * 100) / 100}:1`).join(', '));
  ok(got.darkened.every(Boolean) && got.darkened.every((d) => Math.abs(hueOf(d.from) - hueOf(d.to)) < 3),
    'darkened with the hue kept, and recorded', got.darkened.map((d) => `${d.from} -> ${d.to} (white ${d.before}:1 -> ${d.after}:1)`).join('; '));
  const k = got.darkened[0].factor, step = darkenForWhite(got.darkened[0].from);
  const lighter = '#' + [1, 3, 5].map((i) => Math.round(parseInt(got.darkened[0].from.slice(i, i + 2), 16) * (k + 0.01)).toString(16).padStart(2, '0')).join('');
  ok(step.hex === got.colours[0] && contrastRatio('#ffffff', lighter) < ICON_WHITE_MIN, 'no darker than needed (one step lighter fails 3:1)', `${got.colours[0]} at ${k}`);
  ok(darkenForWhite('#eab38f').hex === '#b78c70', 'the icons\' example: #eab38f -> #b78c70');
  /* Already dark enough, a palette pair, the Classic burst: never changed. */
  const darkPx = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < darkPx.length; i += 4) darkPx.set(i < darkPx.length / 2 ? [30, 70, 160, 255] : [150, 40, 30, 255], i);
  const dk = pictureCaptionColours(darkPx, w, h, 'dark');
  ok(dk.darkened.every((d) => d === null) && dk.colours[0] === dk.picked[0], 'a picture colour white already reads on is left as it is', dk.colours.join(' / '));
  const grey = new Uint8ClampedArray(w * h * 4).fill(128);
  const pal = pictureCaptionColours(grey, w, h, 'grey');
  ok(pal.source === 'palette' && !pal.darkened && pal.colours.every((c) => COMIC_PALETTE.some((p) => p.hex === c)), 'a palette pair is never darkened', pal.colours.join(' / '));
  const src = fs.readFileSync(path.join(REPO, 'src/scripts/product-builder.js'), 'utf8');
  /* The builder darkens only through pictureCaptionColours, which only the full bleed's pictureColours calls. */
  const callers = [...src.matchAll(/pictureCaptionColours\(/g)].length, pcCalls = [...src.matchAll(/pictureColours\(s[p]?\)/g)].length;
  ok(!/darkenForWhite/.test(src) && callers === 1 && /top\.forEach\(\(hx, i\) => \{ if \(artColours\[i \+ 1\]\) artColours\[i \+ 1\] = hx; \}\)/.test(src),
    'the Classic burst (and its caption boxes) takes the sampled colours as they are: never darkened', `${callers} caller(s), ${pcCalls} full-bleed call(s)`);

  /* The title: the bottom box's colour unless the sheet's hex is one of the two. */
  const caps = ['#FF2E97', '#19C3FF'];
  const auto = titleFromCaptions({ mode: 'auto' }, caps), blank = titleFromCaptions({ mode: 'default' }, caps);
  ok(auto.hex === '#19c3ff' && auto.box === 'bottom' && blank.hex === '#19c3ff' && !auto.note, 'auto or blank: the bottom caption box\'s colour', auto.hex);
  const keepTop = titleFromCaptions({ mode: 'hex', value: '#ff2e97' }, caps), keepBottom = titleFromCaptions({ mode: 'hex', value: '#19C3FF' }, caps);
  ok(keepTop.hex === '#ff2e97' && keepTop.box === 'top' && !keepTop.note && keepBottom.box === 'bottom' && !keepBottom.note,
    'a hex that is one of the two is kept, top or bottom (case ignored)');
  const off = titleFromCaptions({ mode: 'hex', value: '#a5b7c3' }, caps);
  ok(off.hex === '#19c3ff' && off.box === 'bottom' && off.note === "title colour #a5b7c3 isn't one of the caption colours; used #19c3ff",
    'a hex that is neither is reported and replaced by the auto colour', off.note);
  ok([auto, keepTop, off].every((t) => t.keyLine === '#000000'), 'the key line stays black (the white outline and key line carry the contrast)');
}

say('\n17. the bar and the 92 panel stop at the front face plus 3 mm: the wrap shows only the burst');
{
  ok(/clip-path="url\(#fold-clip\)"/.test(barMarkup()) && /clip-path="url\(#fold-clip\)"/.test(panelExtensionMarkup()) && FOLD_CLIP_ID === 'fold-clip',
    'the bar and the panel extension are both drawn through the fold clip');
  for (const z of builderSizes('portrait')) {
    const g = geom(COVER_CANVAS, { w: z.w, h: z.h }, 'fill', WRAP.gallery), f = faceBox(COVER_CANVAS, g), c = foldClipRect(COVER_CANVAS, g);
    const b = foldBleedUnits(g), mm = b / g.ppi * 25.4;
    ok(near(mm, FOLD_BLEED_MM, 1e-9) && near(c.x, f.left - b, 1e-6) && near(c.x + c.width, f.right + b, 1e-6) && near(c.y, f.top - b, 1e-6),
      `${z.key} (${z.w} in face): the clip is the face plus ${FOLD_BLEED_MM} mm = ${r1(b)} units each side`, `x ${r1(c.x)}..${r1(c.x + c.width)}, top ${r1(c.y)}`);
  }
  ok(/<rect data-role="fold-clip"/.test(foldClipMarkup(COVER_CANVAS, geom(COVER_CANVAS, { w: 8, h: 12 }, 'fill', WRAP.gallery))), 'the clip is marked data-role="fold-clip" for the renderer');

  /* Rendered at Small gallery wrap, as the page: magenta for the burst, the bar,
     the panel extension and the clip. The bar's row and the panel's columns are
     magenta in the wrap beyond the bleed, blue / red / black inside it. */
  const g = geom(COVER_CANVAS, { w: 8, h: 12 }, 'fill', WRAP.gallery), c = foldClipRect(COVER_CANVAS, g), b = foldBleedUnits(g);
  const vb = viewBoxFor(COVER_CANVAS, g).split(' ').map(Number), s = 0.25;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.join(' ')}" width="${vb[2] * s}" height="${vb[3] * s}">`
    + `<rect x="${vb[0]}" y="${vb[1]}" width="${vb[2]}" height="${vb[3]}" fill="#FF00FF"/>${foldClipMarkup(COVER_CANVAS, g)}${barMarkup()}${panelExtensionMarkup()}</svg>`;
  const { data, info } = await render(svg, Math.round(vb[2] * s));
  const px = (x, y) => { const i = (Math.round((y - vb[1]) * s) * info.width + Math.round((x - vb[0]) * s)) * 3; return [data[i], data[i + 1], data[i + 2]]; };
  const magenta = ([r, gg, bb]) => r > 200 && gg < 80 && bb > 200;
  const bar = barPolygons();
  const rowY = (x) => (bar.blueTopAt(x) + bar.blueBottomAt(x)) / 2;
  const leak = [];
  for (let x = vb[0] + 8; x < c.x - 8; x += 8) if (!magenta(px(x, rowY(x)))) leak.push(`left ${Math.round(x)}`);
  for (let x = c.x + c.width + 8; x < vb[0] + vb[2] - 8; x += 8) if (!magenta(px(x, rowY(x)))) leak.push(`right ${Math.round(x)}`);
  ok(leak.length === 0, 'none of the bar in the side wraps beyond the bleed: burst only', leak.slice(0, 4).join(', ') || `burst from ${Math.round(vb[0])} to ${r1(c.x)} and ${r1(c.x + c.width)} to ${Math.round(vb[0] + vb[2])}`);
  const blueIn = [c.x + 6, TRIM.left, 2100, TRIM.right, c.x + c.width - 6].map((x) => px(x, rowY(x)));
  ok(blueIn.every(([r, gg, bb]) => bb > 150 && r < 80), 'blue right to the end of the bleed on both sides, so no burst shows on the front', blueIn.map((p) => p.join(',')).join(' | '));
  const at = (x, y) => !magenta(px(x, y));
  const endX = (from, step) => { let x = from; while (at(x + step, rowY(x + step))) x += step; return x; };
  const lEnd = endX(2100, -1), rEnd = endX(2100, 1);
  ok(near(lEnd, c.x, 2 / s) && near(rEnd, c.x + c.width, 2 / s), 'the bar ends at the trim plus the bleed, a clean edge, on both sides', `${lEnd} / ${r1(c.x)}, ${rEnd} / ${r1(c.x + c.width)}`);
  const ky = [[c.x + 6, (x) => bar.topAt(x) + BAR_KEY_LINE / 2], [c.x + 6, (x) => bar.bottomAt(x) - BAR_KEY_LINE / 2], [c.x + c.width - 6, (x) => bar.topAt(x) + BAR_KEY_LINE / 2], [c.x + c.width - 6, (x) => bar.bottomAt(x) - BAR_KEY_LINE / 2]].map(([x, y]) => px(x, y(x)));
  ok(ky.every(([r, gg, bb]) => r < 60 && gg < 60 && bb < 60), 'the black key lines, top and bottom, run to both ends', ky.map((p) => p.join(',')).join(' | '));
  const E = PANEL_EXTENSION, redX = (E.redX0 + E.redX1) / 2;
  const above = []; for (let y = vb[1] + 8; y < c.y - 8; y += 8) if (!magenta(px(redX, y)) || !magenta(px((E.x0 + E.redX0) / 2, y))) above.push(Math.round(y));
  ok(above.length === 0, 'none of the 92 panel\'s red or black above the top trim plus the bleed', above.slice(0, 4).join(', ') || `burst from ${Math.round(vb[1])} to ${r1(c.y)}`);
  const red = px(redX, c.y + 6);
  ok(red[0] > 200 && red[1] < 80 && red[2] < 80 && near((() => { let y = 0; while (!magenta(px(redX, y - 1))) y -= 1; return y; })(), c.y, 2 / s),
    'red right up to the top trim plus the bleed, and no further', `${red.join(',')} at ${r1(c.y)}`);

  /* The renderer moves the clip to the printed size; a scene without one is untouched. */
  const saved = geom(COVER_CANVAS, { w: 16, h: 24 }, 'fill', 0), to = geom(COVER_CANVAS, { w: 8, h: 12 }, 'fill', WRAP.gallery);
  const scene = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBoxFor(COVER_CANVAS, saved)}" width="3867" height="5800"><defs/>${foldClipMarkup(COVER_CANVAS, saved)}${barMarkup()}</svg>`;
  const re = reprojectScene(scene, COVER_CANVAS, saved, to);
  const m = /<rect data-role="fold-clip" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/.exec(re.svg).slice(1).map(Number), want = foldClipRect(COVER_CANVAS, to);
  ok(re.changed.includes('fold-clip') && near(m[0], want.x, 0.01) && near(m[1], want.y, 0.01) && near(m[2], want.width, 0.01) && near(m[3], want.height, 0.01),
    'a scene saved at 16 x 24 poster and printed at Small gallery wrap gets the small face\'s clip (3 mm there)', `${m.join(', ')}`);
  const old = scene.replace(/<clipPath[\s\S]*?<\/clipPath>/, '').replace(/ clip-path="[^"]*"/g, '');
  ok(!reprojectScene(old, COVER_CANVAS, saved, to).changed.includes('fold-clip'), 'a scene saved before this has no clip and keeps what it had');
}

say(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
