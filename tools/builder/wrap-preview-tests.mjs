/**
 * wrap-preview.mjs: the folds, the artwork lookup, and a real render through
 * renderFromScene (needs npm run build for the fonts it loads).
 *
 *   node tools/builder/wrap-preview-tests.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { foldLines, artFromRunLogs, renderWrap, previewJpg, main } from './wrap-preview.mjs';
import { REPO, DIST, startServer } from './compose.mjs';
import { geom, viewBoxFor, FIT, foldBleedUnits } from '../../netlify/functions/_shared/print-geometry.mjs';
import { barMarkup, barPolygons, panelExtensionMarkup, foldClipMarkup, PANEL_EXTENSION, COVER_CANVAS } from '../../src/scripts/cover-layout.js';
import { readDpi, fitFlatMaster, flatMasterWrapMode } from '../../netlify/functions/_shared/print-file.mjs';

const sharp = createRequire(path.join(REPO, 'package.json'))('sharp');
let pass = 0, fail = 0;
const say = console.log.bind(console);
const ok = (c, l, e = '') => { if (c) { pass++; say(`  PASS  ${l}${e ? ` — ${e}` : ''}`); } else { fail++; say(`  FAIL  ${l}${e ? ` — ${e}` : ''}`); } };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wrap-preview-'));

say('\n1. the folds and the artwork');
{
  const f = foldLines({ width: 3900, height: 5100, wrapInches: 2.5 });
  ok(f.left === 750 && f.right === 3150 && f.top === 750 && f.bottom === 4350, 'Small gallery wrap: the folds 2.5 in (750 px) in from every edge', JSON.stringify(f));
  const p = foldLines({ width: 2400, height: 3600, wrapInches: 0 });
  ok(p.left === 0 && p.right === 2400 && p.wrapPx === 0, 'a poster: no wrap, the folds are the sheet edges');

  const dir = path.join(TMP, 'out'); fs.mkdirSync(path.join(dir, '_runs'), { recursive: true });
  fs.writeFileSync(path.join(dir, '_runs', '2026-12-01T00-00-00Z.json'), JSON.stringify({ rows: [{ slug: 'che', cutout: 'C:/old/che.png' }, { slug: 'fb', picture: 'C:/p/fb.jpg' }] }));
  fs.writeFileSync(path.join(dir, '_runs', '2026-12-02T00-00-00Z.json'), JSON.stringify({ rows: [{ slug: 'che', cutout: 'C:/new/che.png' }] }));
  ok(artFromRunLogs(dir, 'che') === 'C:/new/che.png', 'the artwork comes from the newest run log that has the slug');
  ok(artFromRunLogs(dir, 'fb') === 'C:/p/fb.jpg' && artFromRunLogs(dir, 'nope') === null, 'a full bleed\'s picture; an unknown slug finds nothing');
  const errs = [];
  const code = await main(['--scene', path.join(dir, 'missing.scene.svg')], { log: () => {}, error: (m) => errs.push(m) });
  ok(code === 2 && /No such scene/.test(errs[0]), 'a missing scene is refused, saying so', errs[0]);
}

say('\n2. rendered through renderFromScene: what is past the canvas edge lands on the sides');
if (!fs.existsSync(path.join(DIST, 'fonts'))) {
  fail++; say('  FAIL  no build — run npm run build (the renderer loads the fonts from dist/)');
} else {
  /* A scene saved at the 16 x 24 poster (no wrap), the way compose saves them:
     blue on the canvas, red beyond its left edge, green beyond its bottom. */
  const canvas = { width: 4200, height: 5800 };
  const saved = geom(canvas, { w: 16, h: 24 }, FIT.cover, 0);
  const vb = viewBoxFor(canvas, saved);
  const scene = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="4200" height="5800">
    <rect x="-3000" y="-3000" width="10200" height="11800" fill="#888888"/>
    <rect x="0" y="0" width="4200" height="5800" fill="#0000ff"/>
    <rect x="-3000" y="0" width="3000" height="5800" fill="#ff0000"/>
    <rect x="0" y="5800" width="4200" height="3000" fill="#00ff00"/>
    <image href="{{IMAGE:art}}" x="1800" y="2600" width="600" height="600"/></svg>`;
  const recipe = { template: 'cover', canvas, panels: [{ id: 'art', image: 'a.png' }],
    output: { format: 'poster', sizeKey: 'large', faceInches: [16, 24], wrapInches: 0, fileInches: [16, 24] } };
  const art = path.join(TMP, 'a.png');
  await sharp({ create: { width: 60, height: 60, channels: 3, background: '#ffff00' } }).png().toFile(art);
  const server = await startServer({ mode: 'stub' });
  try {
    const r = await renderWrap({ sceneSvg: scene, recipe, images: { art }, size: 'small', finish: 'gallery', origin: server.origin });
    ok(r.width === 3900 && r.height === 5100 && readDpi(r.png) === 300, 'Small gallery wrap: 13 x 17 in at 300 dpi, pHYs stamped', `${r.width}x${r.height}, ${readDpi(r.png)} dpi`);
    const { data, info } = await sharp(r.png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const at = (x, y) => { const i = (y * info.width + x) * 3; return [data[i], data[i + 1], data[i + 2]]; };
    const is = (px, rgb) => px.every((v, i) => Math.abs(v - rgb[i]) < 40);
    const f = foldLines(r);
    ok(is(at(Math.round(f.left / 2), 2550), [255, 0, 0]), 'what is past the canvas\'s left edge is on the left side', String(at(Math.round(f.left / 2), 2550)));
    ok(is(at(1950, Math.round((f.bottom + r.height) / 2)), [0, 255, 0]), 'what is past its bottom edge is on the bottom', String(at(1950, Math.round((f.bottom + r.height) / 2))));
    ok(is(at(f.left + 40, 1000), [0, 0, 255]) && is(at(1950, 2550), [255, 255, 0]), 'the face shows the canvas, the artwork in it');
    const jpg = await previewJpg(r.png, r);
    const pm = await sharp(jpg).metadata();
    const pv = await sharp(jpg).raw().toBuffer({ resolveWithObject: true });
    const k = 1000 / r.width, lx = Math.round(f.left * k);
    let magenta = 0;
    for (let y = 0; y < pv.info.height; y += 5) { const i = (y * pv.info.width + lx) * 3; if (pv.data[i] > 180 && pv.data[i + 1] < 90 && pv.data[i + 2] > 180) magenta++; }
    ok(pm.width === 1000 && pm.format === 'jpeg' && magenta > 20, 'the preview is a 1000 px JPG with the left fold drawn where the face begins', `${pm.width}x${pm.height}, ${magenta} fold samples`);
  } finally { await server.close(); }
}

say('\n2b. an icon: the face is the whole picture and the wrap is one flat colour');
if (!fs.existsSync(path.join(DIST, 'fonts'))) {
  fail++; say('  FAIL  no build — run npm run build (the renderer loads the fonts from dist/)');
} else {
  /* An icon panel stretched to cover the page, the way the builder saves one:
     blue picture on the face, red where the picture used to carry round. */
  const canvas = { width: 4000, height: 6000 };
  const saved = geom(canvas, { w: 16, h: 24 }, FIT['icon-portrait'], 0);
  const scene = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBoxFor(canvas, saved)}" width="4000" height="6000">
    <rect x="-3000" y="-3000" width="10000" height="12000" fill="#ff0000"/>
    <rect x="0" y="0" width="4000" height="6000" fill="#0000ff"/>
    <image href="{{IMAGE:art}}" x="1700" y="2700" width="600" height="600"/></svg>`;
  const recipe = { template: 'icon-portrait', canvas, panels: [{ id: 'art', image: 'a.png' }],
    output: { format: 'poster', sizeKey: 'large', faceInches: [16, 24], wrapInches: 0, fileInches: [16, 24] } };
  const art = path.join(TMP, 'i.png');
  await sharp({ create: { width: 60, height: 60, channels: 3, background: '#ffff00' } }).png().toFile(art);
  const server = await startServer({ mode: 'stub' });
  try {
    let refused = null;
    try { await renderWrap({ sceneSvg: scene, recipe, images: { art }, size: 'small', finish: 'gallery', origin: server.origin }); }
    catch (e) { refused = e.message; }
    ok(/no edge colour/.test(refused || ''), 'an icon with no edge colour is refused rather than guessed', refused || 'rendered');

    const r = await renderWrap({ sceneSvg: scene, recipe, images: { art }, size: 'small', finish: 'gallery', origin: server.origin, edgeColour: '#00aa55' });
    ok(r.width === 3900 && r.height === 5100 && readDpi(r.png) === 300, 'Small gallery icon: still 13 x 17 in at 300 dpi', `${r.width}x${r.height}, ${readDpi(r.png)} dpi`);
    const { data, info } = await sharp(r.png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const at = (x, y) => { const i = (y * info.width + x) * 3; return [data[i], data[i + 1], data[i + 2]]; };
    const is = (px, rgb) => px.every((v, i) => Math.abs(v - rgb[i]) < 6);
    const f = foldLines(r);
    ok(is(at(Math.round(f.left / 2), 2550), [0, 170, 85]) && is(at(1950, 20), [0, 170, 85]) && is(at(r.width - 5, r.height - 5), [0, 170, 85]),
      'every side and corner of the wrap is the edge colour, none of the picture', `${at(Math.round(f.left / 2), 2550)} / ${at(1950, 20)}`);
    ok(is(at(f.left + 3, 2550), [0, 0, 255]) && is(at(f.right - 4, 2550), [0, 0, 255]) && is(at(1950, f.top + 3), [0, 0, 255]),
      'the face runs to the fold: the canvas fills it exactly, not scaled up by the wrap', `${at(f.left + 3, 2550)}`);
    ok(is(at(1950, 2550), [255, 255, 0]), 'the artwork sits where the poster has it (centre of the face)', String(at(1950, 2550)));
    const poster = await renderWrap({ sceneSvg: scene, recipe, images: { art }, size: 'small', finish: 'poster', origin: server.origin });
    ok(poster.width === 2400 && poster.height === 3600, 'a poster icon needs no colour and has no wrap', `${poster.width}x${poster.height}`);
  } finally { await server.close(); }
}

say('\n2c. the flat-master fallback: an icon still gets its solid edge colour');
{
  ok(flatMasterWrapMode({ category: 'comic-book-icons', edgeColour: '#e6007e' }) === 'solid', 'an icon with an edge colour: solid');
  ok(flatMasterWrapMode({ category: 'comic-book-icons', edgeColour: null }) === 'mirror', 'an icon with no edge colour: mirror (nothing to fill with)');
  ok(flatMasterWrapMode({ category: 'comic-book-covers', edgeColour: '#e6007e' }) === 'mirror', 'a cover keeps the mirrored edge');
  const master = await sharp({ create: { width: 800, height: 1200, channels: 3, background: '#0000ff' } }).png().toBuffer();
  const out = await fitFlatMaster({ master, face: { w: 8, h: 12 }, wrapInches: 2.5, edgeColour: '#e6007e', wrapMode: flatMasterWrapMode({ category: 'comic-book-icons', edgeColour: '#e6007e' }) });
  const { data, info } = await sharp(out.png).raw().toBuffer({ resolveWithObject: true });
  const px = (x, y) => { const i = (y * info.width + x) * info.channels; return [data[i], data[i + 1], data[i + 2]]; };
  const side = px(10, Math.round(info.height / 2)), front = px(Math.round(info.width / 2), Math.round(info.height / 2));
  ok(side[0] > 200 && side[1] < 40 && side[2] > 90 && side[2] < 160, 'the side is the edge colour, not mirrored picture', side.join(','));
  ok(front[2] > 200 && front[0] < 40, 'the front is the picture', front.join(','));
  ok(out.width === Math.round(8 * 300) + 2 * Math.round(2.5 * 300), 'width is face plus two gallery wraps', String(out.width));
}

say('\n3. the masthead stops at the front face: Small gallery wrap shows burst on the sides and top');
if (!fs.existsSync(path.join(DIST, 'fonts'))) {
  fail++; say('  FAIL  no build — run npm run build');
} else {
  /* A Classic cover's top as the builder now draws it, saved at the 16 x 24
     poster: the burst (green here, stretched into the wrap like the real one),
     the bar and the 92 panel's extension through the fold clip. */
  const canvas = COVER_CANVAS, saved = geom(canvas, { w: 16, h: 24 }, FIT.cover, 0);
  const scene = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBoxFor(canvas, saved)}" width="3867" height="5800">
    <rect x="0" y="0" width="4200" height="5800" fill="#00c000" data-role="bg-colour"/>
    <image href="{{IMAGE:art}}" x="1800" y="2600" width="600" height="600"/>
    ${foldClipMarkup(canvas, saved)}${barMarkup()}${panelExtensionMarkup()}</svg>`;
  const recipe = { template: 'cover', canvas, panels: [{ id: 'art', image: 'a.png' }],
    output: { format: 'poster', sizeKey: 'large', faceInches: [16, 24], wrapInches: 0, fileInches: [16, 24] } };
  const art = path.join(TMP, 'a3.png');
  await sharp({ create: { width: 60, height: 60, channels: 3, background: '#ffff00' } }).png().toFile(art);
  const server = await startServer({ mode: 'stub' });
  try {
    const r = await renderWrap({ sceneSvg: scene, recipe, images: { art }, size: 'small', finish: 'gallery', origin: server.origin });
    const { data, info } = await sharp(r.png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const to = geom(canvas, { w: 8, h: 12 }, FIT.cover, 2.5);
    /* Canvas units to print pixels on this sheet. */
    const k = r.width / (canvas.width + 2 * to.dx), X = (u) => Math.round((u + to.dx) * k), Y = (u) => Math.round((u + to.dy) * k);
    const at = (u, v) => { const i = (Y(v) * info.width + X(u)) * 3; return [data[i], data[i + 1], data[i + 2]]; };
    const burst = ([r0, g0, b0]) => g0 > 150 && r0 < 60 && b0 < 60;
    const bar = barPolygons(), mid = (u) => (bar.blueTopAt(u) + bar.blueBottomAt(u)) / 2;
    const f = foldLines(r), bleed = foldBleedUnits(to);
    const faceL = -to.padX, faceR = canvas.width + to.padX;
    const notBurst = [];
    for (let u = -to.dx + 10; u < faceL - bleed - 10; u += 10) if (!burst(at(u, mid(u)))) notBurst.push(`left ${Math.round(u)}`);
    for (let u = faceR + bleed + 10; u < canvas.width + to.dx - 10; u += 10) if (!burst(at(u, mid(u)))) notBurst.push(`right ${Math.round(u)}`);
    ok(notBurst.length === 0, 'the left and right sides show burst where the bar used to run round them', notBurst.slice(0, 4).join(', ') || `bar row burst outside ${Math.round(faceL - bleed)}..${Math.round(faceR + bleed)}`);
    const E = PANEL_EXTENSION, cols = [(E.x0 + E.redX0) / 2, (E.redX0 + E.redX1) / 2, (E.redX1 + E.x1) / 2];
    const up = [];
    for (const u of cols) for (let v = -to.dy + 10; v < -to.padY - bleed - 10; v += 10) if (!burst(at(u, v))) { up.push(`${Math.round(u)}@${Math.round(v)}`); break; }
    ok(up.length === 0, 'the top shows burst where the 92 panel used to run up over it', up.join(', ') || 'burst');
    const blue = at(faceL + 2, mid(faceL + 2)), red = at(cols[1], -to.padY + 2);
    ok(blue[2] > 150 && blue[0] < 80 && red[0] > 200 && red[1] < 80, 'blue and red still reach the fold, so none of the burst shows on the front', `${blue.join(',')} / ${red.join(',')}`);
    ok(f.left === 750 && Math.abs(X(faceL) - f.left) <= 1, 'the face edge on the print is the fold line the preview draws', `${X(faceL)} vs ${f.left}`);
  } finally { await server.close(); }
}

fs.rmSync(TMP, { recursive: true, force: true });
say(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
