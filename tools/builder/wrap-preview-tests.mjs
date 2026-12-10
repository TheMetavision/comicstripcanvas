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
import { geom, viewBoxFor, FIT } from '../../netlify/functions/_shared/print-geometry.mjs';
import { readDpi } from '../../netlify/functions/_shared/print-file.mjs';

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

fs.rmSync(TMP, { recursive: true, force: true });
say(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
