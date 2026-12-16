/**
 * The print files a canvas mockup is made from: the real print, at one size, for
 * each finish the shot shows.
 *
 * A canvas mockup's sides are the print's own wrap, so they come from the same
 * code an order's print file comes from, by the same route the order takes:
 *
 *   studio design   renderFromScene through tools/builder/wrap-preview.mjs's
 *                   renderWrap (the scene re-projected onto the face and wrap,
 *                   prepareScene, resvg at 300 dpi). A cover's sides are its
 *                   burst, a strip's its border colour, an icon's its
 *                   solid edgeColour (print-file.mjs solidWrapFor) -- whatever
 *                   the print has.
 *   flat master     fitFlatMaster with the product's wrapMode ('mirror' unless
 *                   it says 'solid') and edgeColour, as order-print-file does.
 *
 * Wrap widths are WRAP from print-geometry (the print code's own); the depth of
 * the side shown is DEPTH_MM (18 mm standard, 38 mm gallery). Nothing here picks
 * a colour: a design that cannot be rendered is reported and skipped.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const imp = (p) => import(pathToFileURL(path.join(REPO, p)).href);

/** Every canvas shot renders at this size; the side's geometry comes from the photograph. */
export const PRINT_SIZE = 'small';

/** Which finish fills which face of which scene. The studio's quads are named for their labels. */
export const SHOT_FACES = Object.freeze({
  room: Object.freeze({ room: 'standard' }),
  studio: Object.freeze({ 'standard-18mm': 'standard', 'premium-gallery-38mm': 'gallery' }),
});

/** Wrap and side depth, in print-file pixels, for a finish. */
export async function bandFor(finish) {
  const { WRAP, DPI, depthPxFor } = await imp('netlify/functions/_shared/print-geometry.mjs');
  if (!(WRAP[finish] > 0)) throw new Error(`"${finish}" is not a wrapped finish`);
  const wrapPx = Math.round(WRAP[finish] * DPI), depthPx = depthPxFor(finish, DPI);
  if (!(depthPx > 0 && depthPx < wrapPx)) throw new Error(`${finish}: side depth ${depthPx}px is not inside its ${wrapPx}px wrap`);
  return { wrapPx, depthPx };
}

/**
 * The icon's caption boxes as drawn in the scene, in canvas units. A box is a
 * <g transform="translate(x,y) scale(k)"> of <path>s (the box and its shadow);
 * its extent is the paths' points through the transform. Returns null when the
 * scene's box groups do not match the recipe's boxes one for one -- an answer
 * that cannot be trusted is not an answer.
 */
export function iconBoxRects(svg, recipe) {
  const ids = (recipe?.boxes || []).map((b) => b.id);
  if (!ids.length) return [];
  const groups = [...String(svg).matchAll(/<g transform="translate\(([-\d.e]+),([-\d.e]+)\) scale\(([-\d.e]+)\)"[^>]*>((?:<path[^>]*\/>)+)<\/g>/g)];
  if (groups.length !== ids.length) return null;
  return groups.map((g, i) => {
    const [tx, ty, k] = [g[1], g[2], g[3]].map(Number);
    const pts = [...g[4].matchAll(/([-\d.]+),([-\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    const xs = pts.map((p) => tx + p[0] * k), ys = pts.map((p) => ty + p[1] * k);
    return { id: ids[i], left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  });
}

/**
 * Caption boxes that would show on a side: any part of a box outside the front
 * face, at this size and finish. For an icon the face is the whole canvas, but
 * it is computed (geom / faceBox), not assumed.
 * @returns {{ok:boolean, checked:number, outside:Array, reason?:string}}
 */
export async function captionBoxesOnSides({ svg, recipe, size = PRINT_SIZE, finishes = ['standard', 'gallery'] }) {
  if (!/^icon-/.test(recipe?.template || '')) return { ok: true, checked: 0, outside: [], reason: 'not an icon' };
  const rects = iconBoxRects(svg, recipe);
  if (rects === null) return { ok: false, checked: 0, outside: [], reason: 'the scene\'s box groups do not match the recipe\'s boxes' };
  const { geom, faceBox, FIT, WRAP } = await imp('netlify/functions/_shared/print-geometry.mjs');
  const { faceFor } = await imp('netlify/functions/_shared/print-file.mjs');
  const c = recipe.canvas, orient = c.width > c.height ? 'landscape' : 'portrait';
  const outside = [];
  for (const finish of finishes) {
    const f = faceBox(c, geom(c, faceFor(size, orient), FIT[recipe.template], WRAP[finish]));
    for (const r of rects) {
      const over = { left: f.left - r.left, top: f.top - r.top, right: r.right - f.right, bottom: r.bottom - f.bottom };
      const past = Object.entries(over).filter(([, v]) => v > 0.5);
      if (past.length) outside.push({ finish, id: r.id, past: Object.fromEntries(past.map(([k, v]) => [k, Math.round(v)])) });
    }
  }
  return { ok: !outside.length, checked: rects.length, outside };
}

/**
 * Where a product's print comes from, the way order-print-file decides it: its
 * studio scene if it has one, else its print master. A product with neither has
 * no print, and only its listing image to go on.
 */
export function printRouteFor(doc, { hasScene }) {
  if (doc?.classicSceneId && hasScene) return { route: 'scene', sceneId: doc.classicSceneId };
  if (doc?.printUrl) return { route: 'master', masterUrl: doc.printUrl, masterSource: 'printFile' };
  return { route: 'master', masterUrl: null, masterSource: 'listing' };
}

/** A studio scene and its panel artwork, from the studio Blobs store, panels written to `dir`. */
export async function loadStudioScene(store, sceneId, dir) {
  const { sceneKey, artKey } = await imp('netlify/functions/_shared/artwork-styles.mjs');
  const raw = await store.get(sceneKey(sceneId, 'classic'), { type: 'text' });
  if (!raw) return null;
  const scene = JSON.parse(raw);
  const recipe = scene.recipe || scene;
  const images = {};
  fs.mkdirSync(dir, { recursive: true });
  for (const p of recipe.panels || []) {
    const keys = [scene.images?.[p.id], artKey(sceneId, 'classic', p.id), artKey(sceneId, 'classic', p.id, 'jpg')].filter(Boolean);
    let buf = null, used = null;
    for (const k of keys) {
      const got = await store.get(k, { type: 'arrayBuffer' });
      if (got) { buf = Buffer.from(got); used = k; break; }
    }
    if (!buf) throw new Error(`no artwork in the store for panel ${p.id}`);
    const file = path.join(dir, `${p.id}${path.extname(used) || '.png'}`);
    fs.writeFileSync(file, buf);
    images[p.id] = file;
  }
  return { svg: scene.svg || scene.sceneSvg, recipe, images };
}

/**
 * The print file for each wrapped finish, written to `dir`.
 *   source: {route:'scene', svg, recipe, images, edgeColour} | {route:'master', master: Buffer, orientation, edgeColour, wrapMode}
 *   (a scene's edgeColour is the solid wrap of an icon: print-file.mjs solidWrapFor)
 * @returns {{standard: {file,width,height,wrapPx,depthPx}, gallery: {...}}}
 */
export async function printFiles(source, { dir, origin, size = PRINT_SIZE, finishes = ['standard', 'gallery'] }) {
  fs.mkdirSync(dir, { recursive: true });
  const out = {};
  for (const finish of finishes) {
    const { wrapPx, depthPx } = await bandFor(finish);
    let png, width, height;
    if (source.route === 'scene') {
      const { renderWrap } = await imp('tools/builder/wrap-preview.mjs');
      ({ png, width, height } = await renderWrap({ sceneSvg: source.svg, recipe: source.recipe, images: source.images, size, finish, origin, edgeColour: source.edgeColour || null }));
    } else {
      const { fitFlatMaster, faceFor } = await imp('netlify/functions/_shared/print-file.mjs');
      const { WRAP } = await imp('netlify/functions/_shared/print-geometry.mjs');
      ({ png, width, height } = await fitFlatMaster({
        master: source.master, face: faceFor(size, source.orientation), wrapInches: WRAP[finish],
        edgeColour: source.edgeColour || null, wrapMode: source.wrapMode === 'solid' ? 'solid' : 'mirror',
      }));
    }
    const file = path.join(dir, `${finish}.print.png`);
    fs.writeFileSync(file, png);
    out[finish] = { file, width, height, wrapPx, depthPx };
  }
  return out;
}

/** The canvas.py job for one shot. */
export function canvasJob(shot, orientation, prints, outFile, cropsDir = null) {
  const faces = {};
  for (const [quad, finish] of Object.entries(SHOT_FACES[shot])) {
    const p = prints[finish];
    if (!p) throw new Error(`${shot}: no ${finish} print`);
    faces[quad] = { print: p.file, wrapPx: p.wrapPx, depthPx: p.depthPx };
  }
  return { scene: `${shot}-${orientation}`, out: outFile, faces, ...(cropsDir ? { crops: cropsDir } : {}) };
}
