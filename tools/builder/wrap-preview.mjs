/**
 * What a cover looks like round the sides of the canvas, through the real print
 * renderer.
 *
 *   node tools/builder/wrap-preview.mjs --scene <out>/<slug>.scene.svg [options]
 *
 * Takes a compose scene (<slug>.scene.svg and the <slug>.recipe.json beside it)
 * and a size and finish, and makes the print file for them with
 * renderFromScene -- the function order-print-file-background.mjs makes an
 * order's print file with: the scene re-projected onto that face and wrap,
 * prepareScene, resvg at 300 dpi, the pixel size made exact, pHYs stamped. Then
 * a small JPG of it with the fold lines (the front face's edges) drawn on and
 * each side labelled, so what lands on the sides can be seen at a glance.
 *
 * Local only: the template parts and fonts are served from dist/ by compose's
 * own stub server on localhost. No upload, no Sanity, no paid call. Needs a
 * build (npm run build) for those files.
 *
 * The artwork: --art <file> for the art panel, or else the file compose used,
 * read from the newest run log in <out>/_runs that has this slug (the cut-out
 * on a Classic cover, the picture on a full bleed).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseArgs } from './_cli.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(path.join(REPO, 'package.json'));

export const FINISHES = ['poster', 'standard', 'gallery'];
export const SIZES = ['small', 'medium', 'large'];
export const PREVIEW_WIDTH = 1000;

const SPEC = {
  scene: 'string', recipe: 'string', art: 'string', size: 'string', finish: 'string', out: 'string', help: 'boolean',
};

export const HELP = `
  node tools/builder/wrap-preview.mjs --scene <out>/<slug>.scene.svg [options]

    --scene <file>     a compose scene (<slug>.scene.svg)
    --recipe <file>    its recipe; default <slug>.recipe.json beside the scene
    --art <file>       the art panel's image; default the file compose used,
                       from the newest run log in <out>/_runs
    --size <key>       ${SIZES.join(' | ')}             default small
    --finish <key>     ${FINISHES.join(' | ')}   default gallery
    --out <folder>     default <scene folder>/_wrap

  Writes <slug>-<size>-<finish>.print.png (the print file, exactly as an order
  at that size and finish would get it) and <slug>-<size>-<finish>.preview.jpg
  (${PREVIEW_WIDTH}px wide, fold lines drawn on). Local only: no upload, no
  Sanity, no cost. Needs npm run build (the parts and fonts come from dist/).
`;

/** The art file compose used for this slug, from the newest run log that has it. */
export function artFromRunLogs(dir, slug, { fsFn = fs } = {}) {
  const runs = path.join(dir, '_runs');
  if (!fsFn.existsSync(runs)) return null;
  const logs = fsFn.readdirSync(runs).filter((n) => n.endsWith('.json')).sort().reverse();
  for (const n of logs) {
    let j; try { j = JSON.parse(fsFn.readFileSync(path.join(runs, n), 'utf8')); } catch (e) { continue; }
    const row = (j.rows || []).find((r) => r && r.slug === slug);
    const file = row && (row.cutout || row.picture);
    if (file) return file;
  }
  return null;
}

/**
 * Where the folds are on the print file, in its pixels: the front face's edges.
 * A poster has no wrap, so its folds are the sheet's edges.
 */
export function foldLines({ width, height, wrapInches, dpi = 300 }) {
  const w = Math.round(wrapInches * dpi);
  return { left: w, right: width - w, top: w, bottom: height - w, wrapPx: w };
}

/** The preview: the print file small, the folds dashed on, each side labelled. */
export async function previewJpg(png, { width, height, wrapInches }, { sharpFn = require('sharp'), previewWidth = PREVIEW_WIDTH } = {}) {
  const k = previewWidth / width, ph = Math.round(height * k);
  const f = foldLines({ width, height, wrapInches });
  const L = f.left * k, R = f.right * k, T = f.top * k, B = f.bottom * k;
  const label = (x, y, text, rot = 0) => `<text x="${x}" y="${y}" transform="rotate(${rot} ${x} ${y})" text-anchor="middle"
    font-family="Arial, sans-serif" font-size="18" font-weight="700" fill="#fff" stroke="#000" stroke-width="4" paint-order="stroke">${text}</text>`;
  const dash = 'stroke="#ff00ff" stroke-width="3" stroke-dasharray="12 8" fill="none"';
  const over = f.wrapPx ? `
    <rect x="0" y="0" width="${previewWidth}" height="${T}" fill="rgba(0,0,0,0.18)"/>
    <rect x="0" y="${B}" width="${previewWidth}" height="${ph - B}" fill="rgba(0,0,0,0.18)"/>
    <rect x="0" y="${T}" width="${L}" height="${B - T}" fill="rgba(0,0,0,0.18)"/>
    <rect x="${R}" y="${T}" width="${previewWidth - R}" height="${B - T}" fill="rgba(0,0,0,0.18)"/>
    <line x1="${L}" y1="0" x2="${L}" y2="${ph}" ${dash}/><line x1="${R}" y1="0" x2="${R}" y2="${ph}" ${dash}/>
    <line x1="0" y1="${T}" x2="${previewWidth}" y2="${T}" ${dash}/><line x1="0" y1="${B}" x2="${previewWidth}" y2="${B}" ${dash}/>
    ${label(previewWidth / 2, T / 2 + 6, 'TOP')}${label(previewWidth / 2, B + (ph - B) / 2 + 6, 'BOTTOM')}
    ${label(L / 2, ph / 2, 'LEFT SIDE', -90)}${label(R + (previewWidth - R) / 2, ph / 2, 'RIGHT SIDE', 90)}` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${previewWidth}" height="${ph}">${over}</svg>`;
  const small = await sharpFn(png).resize(previewWidth, ph, { fit: 'fill' }).png().toBuffer();
  return sharpFn(small).composite([{ input: Buffer.from(svg), left: 0, top: 0 }]).jpeg({ quality: 88 }).toBuffer();
}

/**
 * The print file for a scene at a size and finish, through renderFromScene.
 * origin serves the template parts and fonts (compose's stub server over dist/).
 */
export async function renderWrap({ sceneSvg, recipe, images, size = 'small', finish = 'gallery', origin, edgeColour = null }) {
  const { renderFromScene, faceFor } = await import(pathToFileURL(path.join(REPO, 'netlify/functions/_shared/print-file.mjs')).href);
  const { prepareScene, rasterise } = await import(pathToFileURL(path.join(REPO, 'netlify/functions/_shared/render.mjs')).href);
  const { dataUri } = await import(pathToFileURL(path.join(REPO, 'netlify/functions/_shared/scene.mjs')).href);
  const { wrapInchesFor } = await import(pathToFileURL(path.join(REPO, 'netlify/functions/_shared/print-geometry.mjs')).href);
  if (!SIZES.includes(size)) throw new Error(`--size must be one of ${SIZES.join(', ')}, not "${size}"`);
  if (!FINISHES.includes(finish)) throw new Error(`--finish must be one of ${FINISHES.join(', ')}, not "${finish}"`);
  const c = recipe.canvas || {};
  const face = faceFor(size, c.width > c.height ? 'landscape' : 'portrait');
  const out = await renderFromScene({
    sceneSvg, recipe, template: recipe.template, face, finish, edgeColour,
    prepare: prepareScene, rasterise, origin,
    imageFor: async (panelId) => {
      const file = images[panelId];
      if (!file) throw new Error(`no image given for panel ${panelId}`);
      return dataUri(fs.readFileSync(file), path.basename(file));
    },
  });
  return { ...out, face, wrapInches: wrapInchesFor(finish) };
}

export async function main(argv, { log = console.log, error = console.error } = {}) {
  const { opts, errors } = parseArgs(argv, SPEC);
  if (opts.help) { log(HELP); return 0; }
  if (errors.length || !opts.scene) { error(errors.join('\n') || 'Give --scene'); error(HELP); return 2; }
  const scenePath = path.resolve(opts.scene);
  if (!fs.existsSync(scenePath)) { error(`No such scene: ${scenePath}`); return 2; }
  const dir = path.dirname(scenePath), slug = path.basename(scenePath).replace(/\.scene\.svg$/i, '');
  const recipePath = path.resolve(opts.recipe || path.join(dir, `${slug}.recipe.json`));
  if (!fs.existsSync(recipePath)) { error(`No recipe at ${recipePath} (give --recipe)`); return 2; }
  const art = opts.art ? path.resolve(opts.art) : artFromRunLogs(dir, slug);
  if (!art || !fs.existsSync(art)) { error(`No artwork for ${slug}: give --art <file>${art ? ` (the run log names ${art}, which is not there)` : ''}`); return 2; }
  const size = opts.size || 'small', finish = opts.finish || 'gallery';
  const outDir = path.resolve(opts.out || path.join(dir, '_wrap'));

  const { startServer } = await import(pathToFileURL(path.join(REPO, 'tools/builder/compose.mjs')).href);
  const server = await startServer({ mode: 'stub' });
  try {
    log(`wrap preview — ${slug}, ${size} ${finish}`);
    log(`  scene   ${scenePath}`);
    log(`  artwork ${art}`);
    const t0 = Date.now();
    const r = await renderWrap({
      sceneSvg: fs.readFileSync(scenePath, 'utf8'), recipe: JSON.parse(fs.readFileSync(recipePath, 'utf8')),
      images: { art }, size, finish, origin: server.origin,
    });
    fs.mkdirSync(outDir, { recursive: true });
    const base = path.join(outDir, `${slug}-${size}-${finish}`);
    fs.writeFileSync(`${base}.print.png`, r.png);
    fs.writeFileSync(`${base}.preview.jpg`, await previewJpg(r.png, r));
    log(`  face    ${r.face.w} x ${r.face.h} in, wrap ${r.wrapInches} in a side, file ${r.fileInches.join(' x ')} in = ${r.width} x ${r.height} px at 300 dpi (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    log(`  print   ${base}.print.png`);
    log(`  preview ${base}.preview.jpg`);
    return 0;
  } finally {
    await server.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.stack || e.message); process.exit(1); });
}
