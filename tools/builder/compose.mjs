/**
 * Batch layout of catalogue covers through the REAL studio builder.
 *
 *   npm run build
 *   node tools/builder/compose.mjs --csv "<cover-refresh.csv>" [--only a,b] [--out <dir>]
 *   node tools/builder/compose.mjs --csv ... --save --dry-run     what would be sent
 *   node tools/builder/compose.mjs --csv ... --save               replaces artwork (live)
 *
 * The proof and the print are the same SVG, and layout is never recalculated
 * anywhere else -- so this lays nothing out. It opens the built studio page
 * (dist/admin/studio) in headless Chromium, fills it through window.__cscStudio
 * (a thin wrapper round the studio's own controls; see the end of
 * src/scripts/product-builder.js), and takes exportSVG() and recipe() from the
 * page itself.
 *
 * PREVIEW (the default) makes no network writes at all. The built site is
 * served from a local server that answers /api/studio-upload the way the real
 * one does, with a fake key, and each design is rendered locally through the
 * server's own renderer (_shared/render.mjs prepareScene + rasterise) with the
 * key resolved to the local file. Output, never inside the repo:
 *
 *   <out>/<slug>.png          the cover, about 1600px tall
 *   <out>/<slug>.recipe.json  the recipe, without its svg
 *   <out>/<slug>.scene.svg    the tokenised scene, exactly as it would be sent
 *   <out>/contact-sheet.jpg   five across, cover name under each
 *   <out>/_runs/<stamp>.json  the run log
 *
 * SAVE (--save) replaces the Classic artwork on each row's existing product,
 * one design at a time. The local server proxies /api/* to --site, so the
 * page's own chunked uploads reach the real studio-upload; then it POSTs
 * /api/studio-save exactly as the Replace button does and waits -- reading
 * the product's draft with the Sanity token -- until the new artworkHistory
 * entry, images[_key="listing"] and printFile have all landed (6 minutes).
 * If they never do, it asks POST /api/studio-render/<id> once and stops.
 * Only Approved = TRUE rows are ever touched, and nothing is published: every
 * write lands on the draft, which studio-save guarantees.
 *
 * CREATE: a row whose Product ID is BLANK makes a new draft product instead,
 * POSTing /api/studio-save exactly as the studio's "Save as product" does
 * (title = the Cover cell, sceneSvg, recipe, upload keys; no productId --
 * the category comes from the template, server side). Before anything is
 * saved the catalogue is checked, drafts included, for the same title in the
 * category and for the slug; either refuses the row as a Replace in disguise.
 * The new id is written at once to <csv-name>.ids.csv beside the sheet (and
 * the run log), and a later run treats that row as a Replace. Once the render
 * has landed, the draft gets the fields studio-save does not set: the sheet's
 * Description / SEO title / SEO description where filled, otherwise the
 * category's templates (setIfMissing), and a "-cover" slug where the catalogue
 * convention calls for one. See duplicateCheck and copyPatch in compose-lib.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

import {
  parseArgs, printSummary, writeRunLog, humanMs, requireEnv, MIME_BY_EXT,
} from './_cli.mjs';
import {
  DEFAULT_ART_ROOT, DEFAULT_SITE, ART_PANEL, readSheet, resolveArt, textFieldsFor, parseBurst,
  parseOverrides, parseFurniture, barcodeFor, planRows, readRunLogs, previouslyReplaced, postSave, postRerender, renderMarks,
  waitForRender, dryRunReport, uploadKeys, parseTitleColour, chooseBurst, subjectHues,
  chooseTitle, keyLineFor, titleFromCaptions, idsFileFor, readIds, appendId, createdIds, routeRow, duplicateCheck, copyPatch,
  studioSaveCreates, CATEGORY_FOR_TEMPLATE,
  KINDS, kindOf, readKindSheet, titleOf, iconTemplateFor, resolveIconArt, iconText, iconColours,
  ICON_DEFAULTS, planIconPlacement, faceSet, smallText, parseBoxColour, artworkColours, strongestHue,
  sniffImage, dropName, resolveSceneImages,
  coverBleedTarget, cutEdges, bleedShortfall, plausibleFaces,
} from './compose-lib.mjs';
import { WRAP, ICON_SAFE_MM } from '../../netlify/functions/_shared/print-geometry.mjs';
import {
  STRIP_PANELS, listStills, pickStills, picksFileFor, writePicks, readPicks, parsePanelsCell, styledFor,
  styleCommand, stripBackground, parseBackground, planPanelCrop, stripSlugCheck,
} from './compose-strips.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '../..');
const require = createRequire(path.join(REPO, 'package.json'));
const { prepareScene, rasterise } = await import(pathToFileURL(path.join(REPO, 'netlify/functions/_shared/render.mjs')).href);
const { artKey, isUploadId } = await import(pathToFileURL(path.join(REPO, 'netlify/functions/_shared/studio-uploads.mjs')).href);
const { MIME } = await import(pathToFileURL(path.join(REPO, 'netlify/functions/_shared/scene.mjs')).href);

export const DIST = path.join(REPO, 'dist');
const STUDIO_PAGE = '/admin/studio/?t=cover';
/* The template STUDIO_PAGE opens, and so the category studio-save files a new
   product in. Checked against the recipe after every build. */
const STUDIO_TEMPLATE = 'cover';
/* The icon studio: both icon templates, switched to the row's orientation. */
const ICON_STUDIO_PAGE = '/admin/studio/?t=icon-portrait';
const STRIP_STUDIO_PAGE = '/admin/studio/?t=strip';
const PREVIEW_SECRET = 'compose-preview-not-a-secret';
const PREVIEW_TALL = 1600;
const FONT_DIR = path.join(REPO, 'tools/builder/renderer/_fonts');

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ttf': 'font/ttf',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.xml': 'application/xml',
  '.txt': 'text/plain',
};

const HELP = `
compose.mjs — lay catalogue covers out through the real studio builder

  --kind <k>         covers (default), icons or strips. Icons read the Icons tab:
                     Subject, Orientation, Quote, Attribution, box colours
                     (auto | palette | #hex), one full picture per row
  --csv <file>       the sheet's export (required for covers; icons default to
                     ${KINDS.icons.csv})
                     (strips default to ${KINDS.strips.csv})
  --pick             strips: propose 12 stills for each row with a blank Panels
                     cell -> <csv>.picks.csv and a pick sheet per strip. No
                     styling, no browser, no network
  --raw              strips: lay out from the raw stills, preview only,
                     watermarked UNSTYLED. Without it every panel must have its
                     styled copy in <Strip folder>\\styled\\
  --full-bleed       refused: covers are Classic only (December 2026)
  --art-root <dir>   where each row's <Cover>\\ folder is
                     (default ${DEFAULT_ART_ROOT})
  --out <dir>        output folder (default <art-root>\\_compose\\<timestamp>)
  --only <a,b>       only these slugs
  --save             replace the Classic artwork on each row's product (LIVE);
                     a row with a blank Product ID CREATES a new draft product
                     (refused if the title or slug already exists), recorded in
                     <csv-name>.ids.csv beside the sheet
  --dry-run          with --save: print exactly what would be sent (CREATE or
                     REPLACE, title, slug, category, duplicate check), send
                     nothing; reads Sanity for the checks
  --force            with --save: redo rows an earlier run already replaced
  --site <url>       where --save sends (default ${DEFAULT_SITE})
  --help

Preview is the default and makes no network writes. --save only touches rows
with Approved = TRUE, one at a time, and never publishes.
Needs a build: npm run build.
`;

/* ------------------------------------------------------------ the server */

/**
 * dist/ over http, plus:
 *   /__compose/file/<token>   a local artwork file the page fetches to drop
 *   /api/studio-upload        stub: answers as the real one does, fake key
 *   /api/*                    proxy mode: forwarded to the site, untouched
 */
export function startServer({ dist = DIST, mode = 'stub', site = DEFAULT_SITE, secret = PREVIEW_SECRET,
  log = () => {}, handle = null } = {}) {
  const files = new Map();      // token -> absolute path
  const uploads = new Map();    // uploadId -> { parts: [], name }
  const stored = new Map();     // key -> Buffer (what the page uploaded)
  const calls = [];             // every /api request, for the record

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const body = (req) => new Promise((ok, fail) => {
    const parts = [];
    req.on('data', (c) => parts.push(c)); req.on('end', () => ok(Buffer.concat(parts))); req.on('error', fail);
  });

  /* The real studio-upload's contract, kept to the parts the page reads:
     an id issued on chunk 0, assembly on the last chunk, the key, the byte
     count and the sha256 the page checks against what it sent. */
  async function stubUpload(req, res) {
    if (req.headers['x-csc-internal-secret'] !== secret) return json(res, 401, { error: 'Not authorised' });
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
    const index = Number(req.headers['x-upload-index']), total = Number(req.headers['x-upload-total']);
    const bytes = Number(req.headers['x-upload-bytes']);
    if (!Number.isInteger(index) || !Number.isInteger(total) || index < 0 || index >= total) {
      return json(res, 400, { error: 'bad X-Upload-Index / X-Upload-Total' });
    }
    let id = String(req.headers['x-upload-id'] || '').trim();
    if (index === 0 && !id) id = 'up-' + crypto.randomBytes(16).toString('hex');
    if (!isUploadId(id)) return json(res, 400, { error: 'X-Upload-Id is missing or not one of ours' });
    const chunk = await body(req);
    if (!uploads.has(id)) uploads.set(id, { parts: [] });
    uploads.get(id).parts[index] = chunk;
    if (index < total - 1) return json(res, 200, { ok: true, uploadId: id, received: index + 1, total, done: false });
    const whole = Buffer.concat(uploads.get(id).parts);
    uploads.delete(id);
    if (whole.length !== bytes) return json(res, 409, { error: `assembled ${whole.length} of ${bytes} bytes` });
    const m = /(\.[A-Za-z0-9]+)$/.exec(String(req.headers['x-upload-name'] || ''));
    const ext = m && MIME[m[1].toLowerCase()] ? m[1].toLowerCase() : '.png';
    const key = artKey(id, ext);
    stored.set(key, whole);
    const sha256 = crypto.createHash('sha256').update(whole).digest('hex');
    return json(res, 200, { ok: true, uploadId: id, received: total, total, done: true, key, bytes: whole.length, sha256 });
  }

  async function proxy(req, res) {
    const payload = ['GET', 'HEAD'].includes(req.method) ? undefined : await body(req);
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!['host', 'connection', 'content-length', 'origin', 'referer', 'accept-encoding'].includes(k)) headers[k] = v;
    }
    const up = await fetch(site + req.url, { method: req.method, headers, body: payload });
    const buf = Buffer.from(await up.arrayBuffer());
    res.writeHead(up.status, { 'content-type': up.headers.get('content-type') || 'application/octet-stream' });
    res.end(buf);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = req.url.split('?')[0];
      /* Extra routes a test mounts (studio-open-tests serves the real
         studio-open function and edge logic this way). */
      if (handle && await handle(req, res)) return undefined;
      if (url.startsWith('/__compose/file/')) {
        const file = files.get(decodeURIComponent(url.slice('/__compose/file/'.length)));
        if (!file) return json(res, 404, { error: 'no such file' });
        res.writeHead(200, { 'content-type': MIME_BY_EXT[path.extname(file).toLowerCase()] || 'application/octet-stream' });
        return res.end(fs.readFileSync(file));
      }
      if (url.startsWith('/api/')) {
        calls.push({ method: req.method, url: req.url });
        log(`${mode === 'proxy' ? 'proxy' : 'stub'} ${req.method} ${req.url}`);
        if (mode === 'proxy') return await proxy(req, res);
        if (url === '/api/studio-upload') return await stubUpload(req, res);
        return json(res, 404, { error: 'not stubbed in compose preview' });
      }
      let rel = decodeURIComponent(url).replace(/^\/+/, '');
      let file = path.join(dist, rel);
      if (!file.startsWith(dist)) return json(res, 403, { error: 'outside dist' });
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
      if (!fs.existsSync(file)) { res.writeHead(404).end('not found'); return undefined; }
      res.writeHead(200, { 'content-type': STATIC_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
      return res.end(fs.readFileSync(file));
    } catch (e) {
      return json(res, 502, { error: `compose server: ${e.message}` });
    }
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const origin = `http://127.0.0.1:${server.address().port}`;
      resolve({
        origin, stored, calls,
        offer(file) { const t = crypto.randomBytes(8).toString('hex'); files.set(t, file); return `/__compose/file/${t}`; },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

/** Is dist/ built, and built with the hook in it? */
export function checkBuild(dist = DIST) {
  const page = path.join(dist, 'admin', 'studio', 'index.html');
  if (!fs.existsSync(page)) throw new Error('No dist/admin/studio — run "npm run build" first.');
  const html = fs.readFileSync(page, 'utf8');
  const bundle = html.match(/src="\/(_astro\/ProductBuilder\.astro[^"]+\.js)"/)?.[1];
  if (!bundle || !fs.readFileSync(path.join(dist, bundle), 'utf8').includes('__cscStudio')) {
    throw new Error('dist/ was built before the studio hook existed — run "npm run build" again.');
  }
}

/* --------------------------------------------------------------- the page */

export async function launch() {
  const { chromium } = require('playwright');
  return chromium.launch({ headless: true });
}

/** A fresh studio page with the secret seeded, so studioSecret() never prompts. */
export async function openStudio(browser, origin, { secret = PREVIEW_SECRET, path: at = STUDIO_PAGE } = {}) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  await context.addInitScript((s) => {
    try { sessionStorage.setItem('csc-studio-secret', s); } catch (e) { /* private */ }
    try { localStorage.setItem('csc-guide-seen', '1'); } catch (e) { /* private */ }
  }, secret);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('dialog', (d) => { problems.push(`dialog: ${d.message()}`); d.dismiss().catch(() => {}); });
  await page.goto(origin + at, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__cscStudio, null, { timeout: 30000 });
  return { page, context, problems };
}

/* ------------------------------------------------------------- faces */

const FACE_PY = path.join(REPO, 'tools/builder/face.py');

/**
 * The largest face on a cut-out, in its own pixels, or null. Python + OpenCV
 * YuNet (tools/builder/face.py). A detector that cannot run is an error, not
 * "no face": the two lead to different placements.
 */
export function detectFace(file, { spawn = require('node:child_process').spawnSync } = {}) {
  const r = spawn('python', [FACE_PY, file], { encoding: 'utf8', maxBuffer: 1e7 });
  if (r.error || r.status !== 0) {
    throw new Error(`face detection could not run (${r.error ? r.error.message : `exit ${r.status}: ${(r.stderr || '').trim().slice(-200)}`}) — needs python with opencv`);
  }
  const line = String(r.stdout).trim().split('\n').pop();
  const out = JSON.parse(line);
  if (out.error) throw new Error(`face detection: ${out.error}`);
  return { face: out.faces[0] || null, faces: out.faces, width: out.width, height: out.height };
}

/** Set aside faces too small or too unsure to be the subject's (see plausibleFaces), and say so. */
function screenFaces(detected, rec, log, slug) {
  const { detected: d, dropped } = plausibleFaces(detected);
  if (dropped.length) {
    const what = dropped.map((f) => `${Math.round(f.h)} px high, score ${(+f.score).toFixed(2)}`).join('; ');
    const note = `ignored ${dropped.length === 1 ? 'a doubtful face' : dropped.length + ' doubtful faces'} (${what}): `
      + `too small or too unsure to be the subject's${d && d.faces.length ? '' : ' - no face left, check placement'}`;
    rec.notes = [...(rec.notes || []), note];
    rec.facesIgnored = dropped.length;
    log(`  WARNING ${slug}: ${note}`);
  }
  return d;
}

/* ------------------------------------------------------------- colours */

/** An icon's two artwork colours (compose-lib artworkColours), read from a 256px copy. */
export async function readArtworkColours(file) {
  const sharp = require('sharp');
  const { data, info } = await sharp(file).resize(256, 256, { fit: 'inside' })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return artworkColours(data, info.width, info.height);
}

/** cutEdges() of a cut-out file, read whole (a palette PNG's tRNS included), with its size. */
export async function readCutEdges(file) {
  const sharp = require('sharp');
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { ...cutEdges(data, info.width, info.height), width: info.width, height: info.height };
}
const roundAll = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v) : v]));

/** The burst for a row, decided here where it is the sheet's choice and not the builder's. */
export async function resolveBurst(burst, cutoutPath, slug = '') {
  if (burst.mode !== 'auto') return { ...burst };
  const sharp = require('sharp');
  const { data, info } = await sharp(cutoutPath).resize(256, 256, { fit: 'inside' })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const pick = chooseBurst(subjectHues(data, info.width, info.height), { slug });
  return { mode: 'hex', auto: true, value: [pick.left, pick.right], names: pick.names, scores: pick.scores,
    qualifying: pick.qualifying, fellBack: pick.fellBack, dominant: pick.dominant };
}

/* ------------------------------------------------------------- padding */

/** "Well inside" the studio's 60 MB upload ceiling: a padded file past this fails its row. */
export const PADDED_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Write a copy of the cut-out with transparent pixels added on the top and
 * sides -- never the bottom -- and nothing else changed: same channels, same
 * bit depth, same colour profile. The original is only read. Throws if the
 * copy came out in any other form, rather than upload something different.
 */
export async function writePadded(src, dst, pad) {
  const sharp = require('sharp');
  if (pad.bottom) throw new Error('padding the bottom is not allowed: the subject must still bleed off the page');
  const before = await sharp(src).metadata();
  if (!before.hasAlpha) throw new Error(`${path.basename(src)} has no alpha channel to pad with`);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  await sharp(src)
    .extend({ top: pad.top, left: pad.left, right: pad.right, bottom: 0, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .keepIccProfile()
    .png({ compressionLevel: 9 })
    .toFile(dst);
  const after = await sharp(dst).metadata();
  const same = (k) => before[k] === after[k];
  const iccSame = (!before.icc && !after.icc) || (before.icc && after.icc && Buffer.compare(before.icc, after.icc) === 0);
  const problems = ['channels', 'depth', 'hasAlpha', 'space'].filter((k) => !same(k)).concat(iccSame ? [] : ['icc']);
  if (after.width !== before.width + pad.left + pad.right || after.height !== before.height + pad.top) problems.push('size');
  if (problems.length) {
    try { fs.rmSync(dst); } catch { /* gone */ }
    throw new Error(`the padded copy changed ${problems.join(', ')} — not used`);
  }
  const bytes = fs.statSync(dst).size;
  if (bytes > PADDED_MAX_BYTES) {
    throw new Error(`the padded copy is ${Math.round(bytes / 1048576)} MB, past the ${PADDED_MAX_BYTES / 1048576} MB allowed under the 60 MB upload ceiling`);
  }
  return { file: dst, bytes, width: after.width, height: after.height, depth: after.depth, channels: after.channels, icc: !!after.icc };
}

/**
 * Build one design through the hook and hand back what the page exports.
 * Every step is a member of window.__cscStudio; nothing is computed here
 * except the title colour, which is the sheet's choice and needs the burst
 * the page actually ended up with.
 */
export async function buildDesign(page, { fileUrl, name, fields, burst, overrides, face, faces, furniture, barcode, title, fullBleed = false, slug = '' }) {
  const first = await page.evaluate(async (a) => {
    const H = window.__cscStudio;
    H.template(a.fullBleed ? 'cover-fullbleed' : 'cover');
    const blob = await (await fetch(a.fileUrl)).blob();
    const file = new File([blob], a.name, { type: a.type });
    const placed = await H.placeFile(a.panel, file);
    if (!a.fullBleed && placed.variant !== 'cutout') {
      throw new Error(`${a.name} was not taken as a cut-out (the studio needs over 1% transparent pixels)`);
    }
    /* Words first: the face fit reads the title's outline off the scene,
       and the outline is only right once its own font has loaded. */
    H.setText(a.fields);
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    /* The Classic layout: every face the detector found, and the sheet's
       furniture overrides; the barcode's text before the export. */
    if (a.barcode) H.setBarcode(a.barcode);
    const fit = H.fitSubject(a.panel, a.faces
      ? { ...a.overrides, faces: a.faces, furniture: a.furniture, ...(a.fullBleed ? { slug: a.slug } : {}) }
      : (a.withFace ? { ...a.overrides, face: a.face } : a.overrides));
    let colours = null;
    /* The full-bleed cover's colours are its picture's (fitSubject took them). */
    if (a.fullBleed) colours = { colours: fit.colours || null, picture: true, source: fit.colourSource || null, names: fit.colourNames || null, darkened: fit.colourDarkened || null };
    else if (a.burst.mode === 'sample') colours = H.sampleColours();
    else if (a.burst.mode === 'hex') colours = H.setBg(a.burst.value);
    const art = H.exportDesign().recipe.background;
    /* After the colours: "Take colours from photo" places the furniture
       again (against the same faces), so this is where it finally is. */
    const layout = a.faces ? H.coverLayout() : null;
    return { placed, fit, colours, art, layout, captions: H.coverLayout().captionColours, titlePoly: H.fieldOutline('title') };
  }, {
    panel: ART_PANEL, fileUrl, name, type: MIME_BY_EXT[path.extname(name).toLowerCase()] || 'image/png',
    fields, burst, overrides: overrides || {}, face: face || null, withFace: face !== undefined,
    faces: faces || null, furniture: furniture || {}, barcode: barcode || null, fullBleed, slug,
  });

  /* KA-POW! wears one of the two caption boxes' colours (on the Classic
     cover they mirror the burst; on the full bleed they are the picture's,
     after any darkening): the bottom box's, or the sheet's hex when it is one
     of the two. A hex that is neither is reported and replaced, not fatal. */
  const titleChoice = titleFromCaptions(title || { mode: 'default' }, [first.captions.top, first.captions.bottom]);
  const last = await page.evaluate((t) => {
    const H = window.__cscStudio;
    const set = t ? H.textColours('title', { colours: [t.hex], keyLine: t.keyLine }) : null;
    const { svg, recipe } = H.exportDesign();
    return { set, svg, recipe };
  }, { hex: titleChoice.hex, keyLine: titleChoice.keyLine });
  return { ...first, title: titleChoice, svg: last.svg, recipe: last.recipe };
}

/**
 * Build one ICON through the hook. The page does the laying out -- the
 * template, the drop, the words and their fit, the box colours, the box move
 * and the art's zoom and offset all go through window.__cscStudio; only the
 * decision where things go (planIconPlacement) is made here, from what the
 * page reports.
 *
 *   1. template, drop, words, colours
 *   2. the boxes to the measured default (a linked move, as Alan's were)
 *   3. read the boxes and the image back; plan; apply the pan or the move
 */
export async function buildIcon(page, { fileUrl, name, template, text, colours, overrides, faces }) {
  const first = await page.evaluate(async (a) => {
    const H = window.__cscStudio;
    H.template(a.template);
    const blob = await (await fetch(a.fileUrl)).blob();
    const file = new File([blob], a.name, { type: a.type });
    const placed = await H.placeFile(a.panel, file);
    H.setText(a.text);
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    H.boxColours({ quote: a.colours.quote.fill, attribution: a.colours.attribution.fill });
    for (const id of ['quote', 'attribution']) {
      H.textColours(id, { colours: [a.colours[id].text.hex], keyLine: a.colours[id].text.keyLine });
    }
    const art = H.placeArt(a.panel, { zoom: 1, offsetX: 0, offsetY: 0 });
    const lay0 = H.iconLayout();
    const lay = H.moveBoxes(a.boxDefault.x * lay0.canvas.width, a.boxDefault.y * lay0.canvas.height);
    return { placed, art, layout: lay };
  }, {
    panel: ART_PANEL, fileUrl, name, template, text, colours,
    type: MIME_BY_EXT[path.extname(name).toLowerCase()] || 'image/png',
    boxDefault: ICON_DEFAULTS.boxes[template],
  });
  if (first.placed.variant === 'cutout' || first.art.variant === 'cutout') {
    throw new Error(`${name} was taken as a cut-out (it has transparency) — an icon takes the full picture`);
  }
  const boxes = first.layout.boxes.map((b) => b.rect);
  const plan = planIconPlacement({
    natW: first.art.natW, natH: first.art.natH, panel: first.art.panel, canvas: first.layout.canvas,
    boxes, faces, overrides: overrides || {},
  });
  const last = await page.evaluate((p) => {
    const H = window.__cscStudio;
    const art = H.placeArt(p.panel, { zoom: p.zoom, offsetX: p.offsetX, offsetY: p.offsetY });
    const lay = p.shift.x || p.shift.y ? H.moveBoxes(p.shift.x, p.shift.y) : H.iconLayout();
    const { svg, recipe } = H.exportDesign();
    return { art, layout: lay, svg, recipe };
  }, { panel: ART_PANEL, zoom: plan.zoom, offsetX: plan.offsetX, offsetY: plan.offsetY, shift: plan.shift });
  return { placed: first.placed, plan, art: last.art, layout: last.layout, defaultLayout: first.layout, svg: last.svg, recipe: last.recipe };
}

/* ---------------------------------------------------------------- strips */

const STILLS_PY = path.join(REPO, 'tools/builder/strip-stills.py');

/** strip-stills.py over a list of files: size, hash, sharpness, exposure, saliency, faces. */
export function measureStills(files, { spawn = require('node:child_process').spawnSync } = {}) {
  if (!files.length) return [];
  const r = spawn('python', [STILLS_PY, ...files], { encoding: 'utf8', maxBuffer: 1e8 });
  if (r.error || r.status !== 0) {
    throw new Error(`still analysis could not run (${r.error ? r.error.message : `exit ${r.status}: ${(r.stderr || '').trim().slice(-200)}`}) — needs python with opencv`);
  }
  return String(r.stdout).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** The strongest hue across every panel's picture, pooled (null for a grey strip). */
export async function pooledHue(files) {
  const sharp = require('sharp');
  const bins = new Float64Array(36);
  for (const f of files) {
    const { data, info } = await sharp(f).resize(160, 160, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    subjectHues(data, info.width, info.height).forEach((v, i) => { bins[i] += v; });
  }
  return strongestHue(bins);
}

/**
 * Strip panels that came out blank in a rendered preview: a patch at each
 * panel's centroid that is flat white -- the paper showing through where an
 * image failed to decode.
 */
export async function blankStripPanels(png, svg, { half = 12, minSpread = 3 } = {}) {
  const sharp = require('sharp');
  const vb = (svg.match(/viewBox="([^"]+)"/) || [])[1].split(/\s+/).map(Number);
  const { width: W, height: H } = await sharp(png).metadata();
  const out = [];
  for (const p of STRIP_PANELS) {
    const cx = Math.round(((p.centroid.x - vb[0]) / vb[2]) * W), cy = Math.round(((p.centroid.y - vb[1]) / vb[3]) * H);
    const left = Math.max(0, cx - half), top = Math.max(0, cy - half);
    /* Extracted to a buffer first: sharp's stats() describes its INPUT, not
       the pipeline, so stats() after extract() would measure the whole picture. */
    const patch = await sharp(png).extract({ left, top, width: Math.min(2 * half, W - left), height: Math.min(2 * half, H - top) }).png().toBuffer();
    const st = await sharp(patch).stats();
    /* Blank is flat AND the white page: an image that does not decode leaves
       the paper showing. A flat patch of colour is a picture (a wall, a sky). */
    const spread = Math.max(...st.channels.slice(0, 3).map((c) => c.stdev));
    const paper = st.channels.slice(0, 3).every((c) => c.mean >= 245);
    if (spread < minSpread && paper) out.push(p.id);
  }
  return out;
}

/** "UNSTYLED" across a layout preview made from raw stills (--raw). */
export async function watermark(png, text = 'UNSTYLED') {
  const sharp = require('sharp');
  const { width: w, height: h } = await sharp(png).metadata();
  const size = Math.round(Math.min(w, h) / 5);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <g transform="rotate(-18 ${w / 2} ${h / 2})" font-family="Arial, Helvetica, sans-serif" font-weight="900"
       font-size="${size}" text-anchor="middle" dominant-baseline="middle">
      <text x="${w / 2}" y="${h / 2}" fill="none" stroke="#000000" stroke-opacity="0.55" stroke-width="${size / 9}">${text}</text>
      <text x="${w / 2}" y="${h / 2}" fill="#ff0000" fill-opacity="0.72">${text}</text></g></svg>`;
  return sharp(png).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
}

/** Every candidate numbered, the chosen twelve ringed with their panel numbers. */
export async function pickSheet(folder, candidates, picks, dropped, outFile) {
  const sharp = require('sharp');
  const cols = 6, cw = 300, chh = 210, pad = 14, cap = 34;
  const names = candidates.map((m) => path.basename(m.file || m));
  const all = [...names, ...dropped.map((d) => path.basename(d.file)).filter((n) => !names.includes(n))];
  const rows = Math.ceil(all.length / cols);
  const W = cols * (cw + pad) + pad, H = rows * (chh + cap + pad) + pad;
  const panelOf = new Map(picks.map((p) => [p.file, p.panel]));
  const why = new Map(dropped.map((d) => [path.basename(d.file), d.why]));
  const layers = [];
  for (let i = 0; i < all.length; i++) {
    const x = pad + (i % cols) * (cw + pad), y = pad + Math.floor(i / cols) * (chh + cap + pad);
    const buf = await sharp(path.join(folder, all[i])).resize(cw, chh, { fit: 'contain', background: '#222222' }).jpeg().toBuffer().catch(() => null);
    if (buf) layers.push({ input: buf, left: x, top: y });
    const n = panelOf.get(all[i]), d = why.get(all[i]);
    const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${chh + cap}">
      ${n ? `<rect x="3" y="3" width="${cw - 6}" height="${chh - 6}" fill="none" stroke="#ff2a2a" stroke-width="7" rx="10"/>
        <circle cx="${cw - 30}" cy="30" r="24" fill="#ff2a2a"/><text x="${cw - 30}" y="39" font-size="26" font-family="Arial" font-weight="900" fill="#fff" text-anchor="middle">${n}</text>` : ''}
      ${d ? `<rect width="${cw}" height="${chh}" fill="#000" fill-opacity="0.55"/>` : ''}
      <rect x="0" y="0" width="38" height="28" fill="#000" fill-opacity="0.75"/><text x="19" y="21" font-size="18" font-family="Arial" font-weight="700" fill="#fff" text-anchor="middle">${i + 1}</text>
      <text x="4" y="${chh + 15}" font-size="13" font-family="Arial" fill="#111">${esc(all[i].slice(0, 40))}</text>
      <text x="4" y="${chh + 30}" font-size="12" font-family="Arial" fill="${d ? '#b00' : n ? '#c00' : '#555'}">${esc(d ? d.slice(0, 48) : n ? `panel ${n}` : '')}</text></svg>`;
    layers.push({ input: Buffer.from(svg), left: x, top: y });
  }
  await sharp({ create: { width: W, height: H, channels: 3, background: '#f4f1ea' } }).composite(layers).jpeg({ quality: 85 }).toFile(outFile);
  return outFile;
}

/**
 * Build one STRIP through the hook: the strip template, each panel's picture
 * dropped on its own panel (place(), the normal drop path), then each panel's
 * zoom and offset from planPanelCrop, and the background. Only the crop and
 * colour decisions are made here, from what the page reports back.
 */
export async function buildStrip(page, { files, offer, measured, background, slug = 'strip', sources = null }) {
  /* Each File is named after its SOURCE still -- "<strip>-p05-12.jpg" -- with
     the extension its bytes really have, never "styled-2k.png": twelve files
     of that one name are indistinguishable in the recipe, and style.mjs's
     styled-2k.png holds JPEG bytes that a .png key would render blank. */
  const named = files.map((f, i) => {
    const src = sources ? sources[i] : path.basename(f);
    const stem = path.basename(src, path.extname(src)).replace(/[^\w.-]+/g, '-');
    return dropName(f, fs.readFileSync(f), `${slug}-p${String(i + 1).padStart(2, '0')}-${stem}${path.extname(f)}`);
  });
  const placed = await page.evaluate(async (a) => {
    const H = window.__cscStudio;
    H.template('strip');
    const out = [];
    for (const p of a.panels) {
      const blob = await (await fetch(p.url)).blob();
      out.push(await H.placeFile(p.panel, new File([blob], p.name, { type: p.type })));
    }
    return out;
  }, { panels: files.map((f, i) => ({ panel: STRIP_PANELS[i].id, url: offer(f), name: named[i].name, type: named[i].mime })) });
  const cut = placed.filter((p) => p.variant === 'cutout');
  if (cut.length) throw new Error(`${cut.map((p) => p.panelId).join(', ')} taken as a cut-out (transparency) — a strip panel takes the full picture`);
  const plans = placed.map((p, i) => {
    const m = measured[i], k = p.natW / m.width;
    const scale = (f) => ({ ...f, x: f.x * k, y: f.y * k, w: f.w * k, h: f.h * k });
    return planPanelCrop({
      natW: p.natW, natH: p.natH, panel: STRIP_PANELS[i],
      faces: (m.faces || []).map(scale), saliency: m.saliency ? { x: m.saliency.x * k, y: m.saliency.y * k } : null,
    });
  });
  const last = await page.evaluate((a) => {
    const H = window.__cscStudio;
    const arts = a.plans.map((p, i) => H.placeArt(a.ids[i], { zoom: p.zoom, offsetX: p.offsetX, offsetY: p.offsetY }));
    const bg = H.setBg(a.bg);
    const { svg, recipe } = H.exportDesign();
    return { arts, bg, svg, recipe };
  }, { plans, ids: STRIP_PANELS.map((p) => p.id), bg: background });
  const mismatch = last.arts.map((a, i) => ({ i, a })).filter(({ a, i }) => Math.abs(a.panel.x - STRIP_PANELS[i].x) > 1 || Math.abs(a.panel.width - STRIP_PANELS[i].width) > 1);
  if (mismatch.length) throw new Error(`the page's panels are not paths.json's (${mismatch.map((m) => STRIP_PANELS[m.i].id).join(', ')})`);
  return { placed, plans, arts: last.arts, svg: last.svg, recipe: last.recipe };
}

/* ------------------------------------------------------------- rendering */

/** The server's renderer, with each panel's key resolved to local bytes. */
export async function renderPreview({ svg, recipe, origin, imageBytes, tall = PREVIEW_TALL }) {
  const prep = await prepareScene({
    sceneSvg: svg, recipe, origin,
    imageFor: async (panelId) => {
      const b = imageBytes[panelId];
      if (!b) return null;
      return `data:${b.mime};base64,${b.buffer.toString('base64')}`;
    },
  });
  try {
    const vb = (svg.match(/viewBox="([^"]+)"/) || [])[1].split(/\s+/).map(Number);
    const width = Math.round(tall * vb[2] / vb[3]);
    return rasterise(prep.svg, prep.fontFiles, width).asPng();
  } finally { prep.cleanup(); }
}

const xml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

/** Five across, the cover's name under each, through resvg with the brand font. */
export async function contactSheet(items, outFile) {
  const sharp = require('sharp');
  const { Resvg } = require('@resvg/resvg-js');
  if (!items.length) return null;
  const COLS = 5, TW = 360, LABEL = 64, GAP = 24;
  const thumbs = await Promise.all(items.map(async (it) => {
    const buf = await sharp(it.png).resize({ width: TW }).png().toBuffer();
    const { height } = await sharp(buf).metadata();
    return { ...it, buf, height };
  }));
  const TH = Math.max(...thumbs.map((t) => t.height));
  const rows = Math.ceil(thumbs.length / COLS);
  const W = GAP + COLS * (TW + GAP), H = GAP + rows * (TH + LABEL + GAP);
  const cells = thumbs.map((t, i) => {
    const x = GAP + (i % COLS) * (TW + GAP), y = GAP + Math.floor(i / COLS) * (TH + LABEL + GAP);
    /* A row a person has to place gets a red tag across the top of its tile. */
    const tag = t.flag
      ? `<rect x="${x}" y="${y + 8}" width="${TW}" height="46" fill="#e00000"/>`
        + `<text x="${x + TW / 2}" y="${y + 41}" font-family="Chewy" font-size="28" text-anchor="middle" fill="#ffffff">${xml(t.flag)}</text>`
      : '';
    return `<image x="${x}" y="${y}" width="${TW}" height="${t.height}" href="data:image/png;base64,${t.buf.toString('base64')}"/>`
      + tag
      + `<text x="${x + TW / 2}" y="${y + TH + 42}" font-family="Chewy" font-size="30" text-anchor="middle" fill="#111">${xml(t.label)}</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
    + `<rect width="${W}" height="${H}" fill="#f4f1ea"/>${cells}</svg>`;
  const fontFiles = fs.readdirSync(FONT_DIR).map((f) => path.join(FONT_DIR, f));
  const png = new Resvg(svg, { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: 'Chewy' } }).render().asPng();
  await sharp(png).jpeg({ quality: 85 }).toFile(outFile);
  return outFile;
}

/* ------------------------------------------------------------------ main */

function stamp() { return new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19); }

/**
 * Sanity, as compose uses it.
 *
 *   getDocument(id)       an exact id, raw, so a draft is a draft
 *   products()            every product, drafts included, for the duplicate check
 *   patchDraft(id, ops)   LIVE only, and only ever a drafts.* id: the slug and
 *                         copy a NEW product gets after studio-save made it.
 *                         Nothing here can publish.
 */
function sanityClient({ write = false } = {}) {
  const { createClient } = require('@sanity/client');
  const readToken = process.env.SANITY_READ_TOKEN || process.env.SANITY_WRITE_TOKEN;
  if (!readToken) throw new Error('SANITY_READ_TOKEN (or SANITY_WRITE_TOKEN) is not set — needed to check for duplicates and watch the render.');
  const cfg = { projectId: 'lwbwahym', dataset: 'production', apiVersion: '2026-04-11', useCdn: false, perspective: 'raw' };
  const reader = createClient({ ...cfg, token: readToken });
  let writer = null;
  if (write) {
    if (!process.env.SANITY_WRITE_TOKEN) throw new Error('SANITY_WRITE_TOKEN is not set — needed to give a new product its slug and copy.');
    writer = createClient({ ...cfg, token: process.env.SANITY_WRITE_TOKEN });
  }
  return {
    getDocument: (id) => reader.getDocument(id),
    products: () => reader.fetch('*[_type == "product"]{_id, title, "slug": slug.current, category, sortOrder}'),
    patchDraft: async (id, ops) => {
      if (!writer) throw new Error('this run cannot write to Sanity');
      if (!/^drafts\.[A-Za-z0-9._-]+$/.test(String(id))) throw new Error(`refusing to patch ${id}: compose only ever patches drafts`);
      /* One mutation per operation, in one transaction: within a single patch
         Sanity applies set before setIfMissing whatever order they were
         written in, and seo.* needs seo to exist first. */
      const tx = writer.transaction();
      for (const op of ops) {
        if (op.setIfMissing) tx.patch(id, (p) => p.setIfMissing(op.setIfMissing));
        if (op.set) tx.patch(id, (p) => p.set(op.set));
      }
      return tx.commit();
    },
  };
}

/**
 * --pick: propose twelve stills for every strip row whose Panels cell is
 * blank. No browser, no network, no styling: it measures the folder's stills,
 * chooses (compose-strips pickStills), writes <csv>.picks.csv beside the
 * sheet and a numbered pick sheet per strip, and prints the style.mjs command
 * for exactly those twelve. The sheet is never written: approved picks are
 * copied into it by hand.
 */
export async function runPick({ plan, artRoot, outDir, csv, log = console.log, measure = measureStills }) {
  fs.mkdirSync(outDir, { recursive: true });
  const picksFile = picksFileFor(csv);
  const rows = [];
  log(`\ncompose — strips, pick (proposals only; nothing is styled, sent or written to the sheet)`);
  log(`  out    ${outDir}\n  picks  ${picksFile}\n`);
  for (const item of plan) {
    const { slug, row } = item;
    const folderName = String(row['Strip folder'] || '').trim();
    const rec = { slug, folder: folderName };
    try {
      if (!item.run) throw Object.assign(new Error(item.skip), { skip: true });
      if (String(row['Panels (12, in order)'] || '').trim()) throw Object.assign(new Error('Panels already filled in the sheet'), { skip: true });
      const folder = path.join(artRoot, folderName);
      const names = listStills(folder);
      const measured = measure(names.map((n) => path.join(folder, n)));
      const res = pickStills(measured);
      rec.candidates = names.length;
      rec.dropped = res.dropped.map((d) => ({ file: path.basename(d.file), why: d.why }));
      if (res.error) throw new Error(res.error);
      rec.picks = res.picks;
      rec.swaps = res.swaps;
      writePicks(picksFile, folderName, res.picks.map((p) => p.file));
      rec.sheet = await pickSheet(folder, res.candidates.map((m) => m.file), res.picks, res.dropped, path.join(outDir, `${slug}-picks.jpg`));
      rec.style = styleCommand(folder, res.picks.map((p) => p.file));
      rows.push({ ...rec, result: 'ok' });
      log(`  ${slug}: ${names.length} stills, ${res.dropped.length} dropped, 12 picked${res.swaps.length ? `, ${res.swaps.length} out of story order for shape` : ', story order kept'}`);
      for (const p of res.picks) log(`    panel ${String(p.panel).padStart(2)}  ${p.file.padEnd(36)} q ${p.quality.toFixed(2)}  still ${p.aspect}  panel ${p.panelAspect}`);
      for (const d of rec.dropped) log(`    dropped  ${d.file}: ${d.why}`);
      for (const w of res.swaps) log(`    out of order  ${w.file}: story ${w.story} → panel ${w.panel} (shape)`);
      log(`    pick sheet: ${rec.sheet}`);
      log(`    style: ${rec.style}\n`);
    } catch (e) {
      rows.push({ ...rec, result: e.skip ? 'skipped' : 'failed', detail: e.message });
      log(`  ${slug}: ${e.skip ? 'skipped' : 'FAILED'} — ${e.message}`);
    }
  }
  const runFile = writeRunLog(outDir, { tool: 'compose', kind: 'strips', mode: 'pick', csv: path.resolve(csv), artRoot, picksFile, rows });
  log(`  run log: ${runFile}`);
  return { exitCode: rows.some((r) => r.result === 'failed') ? 1 : 0, rows, outDir, picksFile, runFile };
}

/**
 * The whole run. Exported so the tests can drive it with a stubbed fetch.
 * @returns {Promise<{exitCode, rows, runFile, outDir}>}
 */
export async function main(argv, {
  log = console.log, fetchImpl = (...a) => fetch(...a), sanity = null, findFace = (file) => detectFace(file),
} = {}) {
  const { opts, errors } = parseArgs(argv, {
    csv: 'string', 'art-root': 'string', out: 'string', only: 'string', save: 'boolean',
    'dry-run': 'boolean', force: 'boolean', site: 'string', help: 'boolean', kind: 'string',
    pick: 'boolean', raw: 'boolean', 'full-bleed': 'boolean',
  });
  if (opts.help) { log(HELP); return { exitCode: 0, rows: [] }; }
  let KIND;
  try { KIND = kindOf(opts.kind); } catch (e) { errors.push(e.message); }
  /* Covers need --csv, as they always have; icons default to the Icons tab. */
  if (KIND && !opts.csv && KINDS[KIND].csv) opts.csv = KINDS[KIND].csv;
  if (errors.length || !opts.csv) {
    log(errors.concat(opts.csv ? [] : ['--csv is required']).map((e) => `  ${e}`).join('\n'));
    log(HELP);
    return { exitCode: 2, rows: [] };
  }
  const ICON = KIND === 'icons';
  const STRIP = KIND === 'strips';
  const PICK = !!opts.pick, RAW = !!opts.raw, FULL = !!opts['full-bleed'];
  /* Covers are Classic only from December 2026: nothing is laid out full bleed
     any more, not even as a preview. (The builder keeps the template so a scene
     drawn on it before can still be opened and printed.) */
  if (FULL) { log('  --full-bleed is gone: covers are Classic only now.'); return { exitCode: 2, rows: [] }; }
  if ((PICK || RAW) && !STRIP) { log('  --pick and --raw are for --kind strips.'); return { exitCode: 2, rows: [] }; }
  if ((PICK || RAW) && opts.save) {
    log(`  --${PICK ? 'pick' : 'raw'} is preview only: it never goes with --save.`);
    return { exitCode: 2, rows: [] };
  }

  const SAVE = !!opts.save, DRY = !!opts['dry-run'], LIVE = SAVE && !DRY;
  const mode = SAVE ? (DRY ? 'save-dry-run' : 'save') : 'preview';
  if (DRY && !SAVE) log('  --dry-run on its own changes nothing: preview never sends anything.');
  const artRoot = path.resolve(opts['art-root'] || KINDS[KIND].artRoot);
  const site = String(opts.site || DEFAULT_SITE).replace(/\/+$/, '');
  const outDir = path.resolve(opts.out || path.join(artRoot, '_compose', stamp()));
  if (outDir.toLowerCase().startsWith(REPO.toLowerCase() + path.sep)) {
    throw new Error(`--out ${outDir} is inside the repo; output never goes there.`);
  }

  checkBuild();
  const rows = readKindSheet(fs.readFileSync(path.resolve(opts.csv), 'utf8'), KIND);
  const runRoots = [...new Set([path.join(artRoot, '_compose'), path.dirname(outDir)])];
  const logs = SAVE ? readRunLogs(runRoots) : [];
  const replaced = SAVE ? previouslyReplaced(logs) : new Set();
  const { plan, missing } = planRows(rows, { only: opts.only, save: SAVE, force: !!opts.force, replaced });
  if (missing.length) log(`  --only named ${missing.length} slug(s) no row has: ${missing.join(', ')}`);
  if (PICK) return runPick({ plan, artRoot, outDir, csv: opts.csv, log });
  const picksAll = STRIP ? readPicks(picksFileFor(opts.csv)) : new Map();

  /* Create or replace, decided before anything is built. ids.csv first, the
     run logs as a second record of the same thing. */
  const idsFile = idsFileFor(opts.csv);
  const ids = SAVE ? readIds(idsFile) : new Map();
  const logged = SAVE ? createdIds(logs) : new Map();

  let secret = PREVIEW_SECRET, reader = sanity;
  if (SAVE) {
    try {
      const dotenv = require('dotenv');
      dotenv.config({ path: path.join(REPO, '.env'), quiet: true });
    } catch (e) { /* env may already be set */ }
    if (LIVE) secret = requireEnv('CSC_INTERNAL_SECRET', 'Put it in .env at the repo root.');
  }
  /* Sanity is read for the duplicate check and the target's details in a dry
     run too (reads only), and only when some row is going to run. */
  const needsSanity = SAVE && plan.some((p) => p.run);
  if (needsSanity && !reader) reader = sanityClient({ write: LIVE });
  let catalogue = null;
  const products = async (fresh = false) => {
    if (!catalogue || fresh) catalogue = await reader.products();
    return catalogue;
  };
  const coverCategory = CATEGORY_FOR_TEMPLATE[STUDIO_TEMPLATE];

  fs.mkdirSync(outDir, { recursive: true });
  log(`\ncompose — ${ICON ? 'icons, ' : STRIP ? `strips${RAW ? ' (raw, unstyled)' : ''}, ` : ''}${mode}${LIVE ? ` → ${site}` : ''}`);
  log(`  csv      ${path.resolve(opts.csv)}`);
  log(`  art root ${artRoot}`);
  log(`  out      ${outDir}`);
  log(`  rows     ${plan.filter((p) => p.run).length} to run, ${plan.filter((p) => !p.run).length} skipped\n`);

  const server = await startServer({ mode: LIVE ? 'proxy' : 'stub', site, secret });
  const browser = await launch();
  const results = [];
  const sheet = [];
  const runStart = Date.now();
  let stopped = null;

  try {
    for (const item of plan) {
      const { slug, row } = item;
      const rec = { slug, cover: titleOf(row, KIND), productId: row['Product ID'] || null, line: row._line };
      if (!item.run) { results.push({ ...rec, result: 'skipped', detail: item.skip, ms: 0 }); continue; }
      if (stopped) { results.push({ ...rec, result: 'skipped', detail: `stopped: ${stopped}`, ms: 0 }); continue; }

      const t0 = Date.now();
      const timings = {};
      let session = null;
      try {
        let art, fields, burst, title, overrides, furniture, barcode, detected, iconArt, iconWords, iconCols, iconTemplate, iconArtColours;
        let stripFolder, stripNames, stripFiles, bgWant;
        if (STRIP) {
          const folderName = String(row['Strip folder'] || '').trim();
          if (!folderName) throw new Error('refused: the row has no Strip folder');
          stripFolder = path.join(artRoot, folderName);
          rec.warnings = [];
          stripNames = parsePanelsCell(row['Panels (12, in order)']);
          if (!stripNames) {
            const proposed = picksAll.get(folderName);
            if (!proposed || SAVE) {
              throw new Error(`refused: Panels is blank — run --pick, approve the twelve, and copy them into the sheet${proposed ? ' (proposed picks are never saved)' : ''}`);
            }
            stripNames = proposed;
            rec.warnings.push('Panels blank in the sheet: laid out from the proposed picks (not approved)');
          }
          const absent = stripNames.filter((n) => !fs.existsSync(path.join(stripFolder, n)));
          if (absent.length) throw new Error(`refused: not in ${stripFolder}: ${absent.join(', ')}`);
          const styled = stripNames.map((n) => styledFor(stripFolder, n));
          const unstyled = stripNames.filter((n, i) => !styled[i]);
          if (unstyled.length && !RAW) {
            throw new Error(`refused: ${unstyled.length} of ${stripNames.length} panels are not styled (${unstyled.join(', ')}). `
              + `Style them with: ${styleCommand(stripFolder, unstyled)}  — or pass --raw for an unstyled layout preview`);
          }
          stripFiles = RAW ? stripNames.map((n) => path.join(stripFolder, n)) : styled;
          bgWant = parseBackground(row['Background colour']);
          overrides = {};
          detected = null;
          rec.files = stripNames;
          rec.raw = RAW;
        } else if (ICON) {
          /* Refusals first: a blank quote or attribution never gets further. */
          iconTemplate = iconTemplateFor(row.Orientation);
          iconWords = iconText(row);
          iconArt = resolveIconArt(row, artRoot);
          const wantsArt = [row['Quote box colour'], row['Attribution box colour']].some((v) => parseBoxColour(v).mode === 'auto');
          iconArtColours = wantsArt ? await readArtworkColours(iconArt.path) : null;
          iconCols = iconColours(row, slug, iconArtColours);
          overrides = parseOverrides(row);
          detected = Object.keys(overrides).length ? null : screenFaces(findFace(iconArt.path), rec, log, slug);
          rec.files = [iconArt.file];
          rec.art = iconArt.path;
          rec.template = iconTemplate;
        } else {
          art = resolveArt(row, artRoot);
          fields = textFieldsFor(row);
          if (FULL) {
            /* The full-bleed cover lays out the whole styled picture: the
               artwork file that is not the cut-out. There is no burst. */
            const pic = art.files.find((f) => f !== art.cutout);
            if (!pic) throw new Error(`--full-bleed needs the styled picture named beside the cutout ("${row['Artwork in folder']}")`);
            art = { ...art, picturePath: path.join(art.dir, pic) };
          }
          burst = FULL ? { mode: 'default' } : await resolveBurst(parseBurst(row['Burst colour']), art.cutoutPath, slug);
          title = parseTitleColour(row['Title colour']);
          overrides = parseOverrides(row);
          furniture = parseFurniture(row);
          barcode = barcodeFor(row, slug);
          /* Always: an art override still needs the faces, to keep the
             furniture off them. */
          detected = screenFaces(findFace(FULL ? art.picturePath : art.cutoutPath), rec, log, slug);
          rec.files = art.files;
          rec.cutout = FULL ? null : art.cutoutPath;
          if (FULL) { rec.picture = art.picturePath; rec.template = 'cover-fullbleed'; }
        }
        const category = STRIP ? CATEGORY_FOR_TEMPLATE.strip : ICON ? CATEGORY_FOR_TEMPLATE[iconTemplate] : coverCategory;

        /* CREATE or REPLACE, and for a create, may it be created at all.
           Settled before the build: a duplicate is refused before anything
           is laid out, uploaded or sent. */
        let route = null, dup = null, target = null;
        if (SAVE) {
          route = routeRow(row, { ids, logged, idsFile });
          rec.mode = route.mode;
          if (route.mode === 'refuse') throw new Error(`refused: ${route.error}`);
          if (route.warning) { rec.warning = route.warning; log(`  WARNING ${slug}: ${route.warning}`); }
          if (route.mode === 'replace') {
            rec.productId = route.productId;
            const base = route.productId.replace(/^drafts\./, '');
            target = await reader.getDocument(`drafts.${base}`) || await reader.getDocument(base);
            if (!target) throw new Error(`no product with id ${base} (drafts included)`);
            rec.target = { id: base, title: target.title, slug: target.slug && target.slug.current, category: target.category };
          } else {
            rec.title = titleOf(row, KIND);
            if (!rec.title) throw new Error(`refused: a new product needs a title, and the ${KINDS[KIND].titleColumn} cell is empty`);
            dup = duplicateCheck({ title: rec.title, category, products: await products() });
            rec.duplicateCheck = { ok: dup.ok, slug: dup.slug, bare: dup.bare, suffixed: !!dup.suffixed, reason: dup.reason, conflict: dup.conflict || null };
            if (!dup.ok) throw new Error(`refused, not created: ${dup.reason}`);
            if (STRIP) {
              const sc = stripSlugCheck(row.Slug, dup);
              rec.duplicateCheck.sheetSlug = row.Slug || null;
              if (!sc.ok) throw new Error(`refused, not created: ${sc.reason}`);
            }
          }
        }

        let before = null;
        if (LIVE) before = renderMarks(route.mode === 'replace' ? target : null);

        const t1 = Date.now();
        let built, dropPath, needsPlacement, dropPaths = null;
        if (STRIP) {
          session = await openStudio(browser, server.origin, { secret, path: STRIP_STUDIO_PAGE });
          const measured = measureStills(stripFiles);
          const unreadable = measured.filter((m) => m.error);
          if (unreadable.length) throw new Error(`could not read ${unreadable.map((m) => path.basename(m.file)).join(', ')}`);
          const bg = bgWant.mode === 'hex' ? { mode: 'hex', hex: bgWant.value }
            : { mode: 'auto', ...stripBackground(await pooledHue(stripFiles), slug) };
          built = await buildStrip(session.page, { files: stripFiles, offer: (f) => server.offer(f), measured, background: bg.hex, slug, sources: stripNames });
          timings.build = Date.now() - t1;
          dropPaths = Object.fromEntries(STRIP_PANELS.map((p, i) => [p.id, stripFiles[i]]));
          dropPath = stripFiles[0];
          rec.panels = built.plans.map((p, i) => ({
            panel: i + 1, file: stripNames[i], used: path.relative(stripFolder, stripFiles[i]),
            crop: p.status, faces: p.faces, marginKept: p.marginKept, offsetX: p.offsetX, offsetY: p.offsetY,
            range: p.range, flag: p.flag,
          }));
          rec.background = bg;
          const flagged = rec.panels.filter((p) => p.flag);
          for (const p of flagged) rec.warnings.push(`panel ${p.panel} (${p.file}): ${p.flag}`);
          rec.placement = flagged.length ? 'face-cut' : 'ok';
          rec.placementReason = flagged.length ? `${flagged.length} panel(s) with a face cut by the edge` : null;
          rec.sheetFlag = RAW ? 'UNSTYLED' : (flagged.length ? `FACE CUT: ${flagged.map((p) => p.panel).join(',')}` : null);
          needsPlacement = false;
          if (session.problems.length) rec.pageProblems = session.problems.slice(0, 8);
        } else if (ICON) {
          session = await openStudio(browser, server.origin, { secret, path: ICON_STUDIO_PAGE });
          dropPath = iconArt.path;
          const faces = detected ? faceSet(detected) : [];
          built = await buildIcon(session.page, {
            fileUrl: server.offer(iconArt.path), name: dropName(iconArt.path, fs.readFileSync(iconArt.path)).name, template: iconTemplate,
            text: iconWords, colours: iconCols, overrides, faces,
          });
          timings.build = Date.now() - t1;
          const p = built.plan;
          rec.placement = p.status;
          rec.placementReason = p.reason;
          rec.facesFound = detected ? detected.faces.length : null;
          rec.facesPlanned = faces.length;
          rec.fit = { zoom: built.art.zoom, offsetX: built.art.offsetX, offsetY: built.art.offsetY,
            overridden: Object.keys(overrides), clearance: p.clearance ?? null };
          rec.boxes = {
            linked: built.layout.linked, moved: p.shift, defaultShift: ICON_DEFAULTS.boxes[iconTemplate],
            offsets: Object.fromEntries(built.layout.boxes.map((b) => [b.id, b.offset])),
          };
          rec.artworkColours = iconArtColours;
          rec.boxColours = Object.fromEntries(['quote', 'attribution'].map((id) => [id, {
            mode: iconCols[id].mode, fill: iconCols[id].fill, name: iconCols[id].name,
            text: iconCols[id].text.hex, keyLine: iconCols[id].text.keyLine, note: iconCols[id].note, darkened: iconCols[id].darkened,
          }]));
          rec.text = built.layout.text;
          rec.warnings = [];
          for (const t of smallText(built.layout.text.filter((x) => x.id === 'quote'))) {
            rec.warnings.push(`quote fitted at ${t.resolved} — ${Math.round(t.share * 100)}% of the template's ${t.base} (too long for the box)`);
          }
          for (const id of ['quote', 'attribution']) {
            if (iconCols[id].note) rec.warnings.push(`${id} box: ${iconCols[id].note}`);
            const dk = iconCols[id].darkened;
            if (dk) rec.notes = [...(rec.notes || []), `${id} box darkened ${dk.from} → ${dk.to} (white ${dk.before}:1 → ${dk.after}:1)`];
          }
          needsPlacement = p.status === 'needs-placement';
          /* The caption boxes stay on the front face, ICON_SAFE_MM inside it at
             the smallest size (print-geometry iconSafeRect): the picture wraps
             round the frame, the boxes never do. A layout that puts one past it
             is not saved; it is reported as needing placement. */
          const outside = built.layout.outside || [];
          rec.boxes.safe = { mm: ICON_SAFE_MM, ok: !outside.length, outside };
          if (outside.length) {
            const why = outside.map((o) => `${o.id} box ${Object.entries(o.over).filter(([, v]) => v > 0.5)
              .map(([edge, v]) => `${Math.round(v)} past the ${edge}`).join(', ')}`).join('; ')
              + ` — inside the ${ICON_SAFE_MM} mm safe margin, toward the wrap`;
            rec.placementReason = p.status === 'needs-placement' && p.reason ? `${p.reason}; ${why}` : why;
            rec.placement = 'needs-placement';
            needsPlacement = true;
          }
          rec.review = p.status === 'no-face';
          if (session.problems.length) rec.pageProblems = session.problems.slice(0, 8);
        } else {
        session = await openStudio(browser, server.origin, { secret });
        dropPath = FULL ? art.picturePath : art.cutoutPath;
        built = await buildDesign(session.page, {
          fileUrl: server.offer(dropPath), name: dropName(dropPath, fs.readFileSync(dropPath)).name, fields, burst, overrides,
          title, faces: detected ? detected.faces : [], furniture, barcode, fullBleed: FULL, slug,
        });

        /* The Classic layout sizes the cut-out against the title itself
           (cover-furniture.js placeArt), so the old padded-copy retry is gone:
           there is no face target left for padding to reach. */
        rec.padding = null;
        timings.build = Date.now() - t1;
        rec.placement = built.fit.status;
        rec.placementReason = built.fit.reason;
        rec.titleNudge = built.fit.titleNudge || 0;
        rec.maxTitleNudge = built.fit.maxNudge ?? null;
        rec.mouthOverlap = built.fit.mouthClear == null ? null : !built.fit.mouthClear;
        rec.faceBox = detected ? detected.face : null;
        rec.facesFound = detected ? detected.faces.length : null;
        rec.facesPlanned = built.fit.faces ?? null;
        rec.faceOnCover = built.fit.face || null;
        rec.artScale = built.fit.artScale ?? null;
        rec.artAdjusted = built.fit.adjusted || null;
        if (built.fit.artGrownFrom && built.fit.artScale) {
          rec.notes = [...(rec.notes || []), `art grown to ${(+built.fit.artScale).toFixed(2).replace(/0$/, '')}x width to bleed the bottom`];
        }
        /* Where the badge, caption and barcode went, and the barcode's text. */
        rec.furniture = built.layout ? built.layout.furniture : null;
        rec.barcode = built.layout ? built.layout.barcode : null;
        rec.furnitureOverrides = Object.keys(furniture || {});
        rec.furnitureWarnings = built.fit.warnings || [];
        rec.needsPlacementPieces = built.fit.needsPlacement || [];
        /* The full bleed has no burst: its caption boxes took the picture's two vivid colours, or a palette pair. */
        rec.burst = FULL ? { mode: (built.colours && built.colours.source) || 'picture', pair: (built.colours && built.colours.colours) || null, names: (built.colours && built.colours.names) || null }
          : burst.mode === 'hex'
          ? { mode: burst.auto ? 'auto' : 'hex', pair: burst.value, names: burst.names || null, scores: burst.scores || null,
            qualifying: burst.qualifying || null, fellBack: burst.fellBack ?? null, dominant: burst.dominant || null }
          : { mode: burst.mode };
        rec.titleColour = built.title;
        if (built.title && built.title.note) rec.notes = [...(rec.notes || []), built.title.note];
        for (const [i, dk] of ((built.colours && built.colours.darkened) || []).entries()) {
          if (dk) rec.notes = [...(rec.notes || []), `${i ? 'bottom' : 'top'} caption box darkened ${dk.from} → ${dk.to} (white ${dk.before}:1 → ${dk.after}:1)`];
        }
        needsPlacement = rec.placement === 'needs-placement';
        if (rec.needsPlacementPieces.length) {
          const why = rec.needsPlacementPieces.map((id) => `${id}: ${(built.fit.placementReasons || {})[id] || 'no spot'}`).join('; ');
          rec.placementReason = rec.placementReason ? `${rec.placementReason}; ${why}` : why;
          needsPlacement = true;
        }
        /* Where the subject actually landed, read off the image as layout()
           left it -- which is the override's placement when there is one,
           not the automatic fit's. */
        const { image, bounds } = built.fit;
        const k = image.w / built.placed.natW;
        rec.fit = {
          zoom: built.fit.zoom, offsetX: built.fit.offsetX, offsetY: built.fit.offsetY,
          achieved: bounds ? {
            top: image.y + bounds.y0 * k, bottom: image.y + (bounds.y1 + 1) * k, headCx: image.x + bounds.headCx * k,
          } : null,
          clamped: built.fit.fit && !Object.keys(overrides).length ? built.fit.fit.clamped : null,
          overridden: Object.keys(overrides),
        };
        rec.colours = built.colours;

        /* The cut edge must run past the trim -- for every row, override rows
           included (their placement is the sheet's, and nothing else checks
           it), and for a side the source photo cuts the subject at as well as
           the bottom. See bleedShortfall. The full-bleed picture is held to
           cover its panel, wrap included, by the builder itself. */
        if (!FULL) {
          const cut = await readCutEdges(art.cutoutPath);
          const used = rec.padding && rec.padding.used ? rec.padding : null;
          const args = { image: built.fit.image, natW: built.placed.natW, cut,
            pad: used, origW: used ? cut.width : null };
          const b = bleedShortfall({ ...args, target: coverBleedTarget() });
          const g = bleedShortfall({ ...args, target: coverBleedTarget(WRAP.gallery) });
          rec.bleed = { cut: { bottom: cut.bottom, left: cut.left, right: cut.right }, ok: b.ok,
            short: roundAll(b.short), lines: roundAll(b.lines), target: roundAll(b.target),
            gallery: { ok: g.ok, short: roundAll(g.short), target: roundAll(g.target) } };
          if (!b.ok) {
            needsPlacement = true;
            rec.placementReason = rec.placement === 'needs-placement' && rec.placementReason
              ? `${rec.placementReason}; ${b.reason}` : b.reason;
            rec.placement = 'needs-placement';
          }
        }
        if (session.problems.length) rec.pageProblems = session.problems.slice(0, 8);
        }

        /* What would be (or was) uploaded, resolved to the local file. In
           preview the stub caught the bytes the page actually sent: if the
           page re-encoded them, those are the bytes that are rendered. */
        /* Each panel's image, by its upload KEY, never by a file name: the key
           -> the absolute path dropped for that panel. Checked here, before
           the preview and before any --save POST (resolveSceneImages): an
           unresolved token, a key whose extension is not what the file is, or
           two panels with different sources landing on one file, refuses the
           row rather than render a blank panel. */
        const keyPath = new Map(), panelSource = new Map();
        for (const p of built.recipe.panels || []) {
          if (!p || !p.rawKey) continue;
          keyPath.set(p.rawKey, (dropPaths && dropPaths[p.id]) || dropPath);
          panelSource.set(p.id, STRIP ? stripNames[STRIP_PANELS.findIndex((x) => x.id === p.id)] : dropPath);
        }
        const resolved = resolveSceneImages({ svg: built.svg, recipe: built.recipe, keyPath, panelSource });
        const imageBytes = {}, uploads = {};
        for (const [panel, r] of resolved) {
          const local = fs.readFileSync(r.path);
          const sent = server.stored.get(r.key);
          const buffer = sent && !sent.equals(local) ? sent : local;
          const real = sniffImage(buffer);
          imageBytes[panel] = { buffer, mime: real ? real.mime : r.mime };
          uploads[panel] = { name: path.basename(r.path), key: r.key, bytes: buffer.length, reencoded: buffer !== local };
        }
        rec.uploads = uploads;

        const recipeOut = { ...built.recipe };
        delete recipeOut.svg;
        fs.writeFileSync(path.join(outDir, `${slug}.recipe.json`), JSON.stringify(recipeOut, null, 1));
        fs.writeFileSync(path.join(outDir, `${slug}.scene.svg`), built.svg);
        const t2 = Date.now();
        let png = await renderPreview({ svg: built.svg, recipe: built.recipe, origin: server.origin, imageBytes });
        if (STRIP) {
          const blank = await blankStripPanels(png, built.svg);
          if (blank.length) throw new Error(`refused — panel(s) ${blank.join(', ')} rendered blank in the preview`);
        }
        if (STRIP && RAW) png = await watermark(png);
        timings.render = Date.now() - t2;
        fs.writeFileSync(path.join(outDir, `${slug}.png`), png);
        sheet.push({ label: titleOf(row, KIND) || slug, png,
          flag: needsPlacement ? 'CHECK PLACEMENT' : (rec.review ? 'NO FACE: REVIEW' : (rec.sheetFlag || null)) });

        if (SAVE && CATEGORY_FOR_TEMPLATE[built.recipe.template] !== category) {
          throw new Error(`the page built template "${built.recipe.template}", which studio-save files in `
            + `${CATEGORY_FOR_TEMPLATE[built.recipe.template] || 'no category'}, not ${category}`);
        }
        const copy = SAVE && route.mode === 'create'
          ? copyPatch({ row, title: rec.title, category, products: await products() }) : null;

        if (SAVE && DRY) {
          const report = dryRunReport({ row, svg: built.svg, recipe: built.recipe, uploads, route, title: titleOf(row, KIND) });
          rec.wouldSend = report;
          if (route.mode === 'create') {
            const creates = studioSaveCreates({ title: rec.title, category });
            report.create = { title: rec.title, slug: dup.slug, category, duplicate: dup.reason, studioSaveSets: creates,
              slugPatch: dup.suffixed ? dup.slug : null, copy: { sources: copy.sources, ops: copy.ops } };
            log(`  CREATE   ${slug} — title "${rec.title}"  slug ${dup.slug}  category ${category}`);
            log(`    duplicate check: ${dup.reason}`);
            log(`    would POST ${site}/api/studio-save  fields ${report.fields.join(', ')}  (no productId)`);
            log(`    studio-save sets: ${Object.entries(creates).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join('  ')}`);
            if (dup.suffixed) log(`    then patch drafts.<new id>: slug ${dup.bare} -> ${dup.slug}  (catalogue convention; studio-save does not add it)`);
            log(`    after the render, patch drafts.<new id> (nothing published):`);
            for (const op of copy.ops) {
              const [kind, fields] = Object.entries(op)[0];
              for (const [k, v] of Object.entries(fields)) {
                log(`      ${kind.padEnd(12)} ${k.padEnd(20)} ${JSON.stringify(v)}${copy.sources[k] ? `  [${copy.sources[k]}]` : ''}`);
              }
            }
            log(`    then record ${slug} -> <new id> in ${idsFile}`);
          } else {
            log(`  REPLACE  ${slug} — "${rec.target.title}"  slug ${rec.target.slug}  category ${rec.target.category}  id ${rec.target.id}`
              + (route.fromIds ? '  (id from the ids file; sheet blank)' : ''));
            log(`    duplicate check: n/a (replacing an existing product)`);
            log(`  ${slug} — would POST ${site}/api/studio-save`);
          }
          log(`    productId ${report.productId || '(none: create)'}  (${report.cover})  style classic  output ${report.output}`);
          for (const u of report.uploads) log(`    upload:${u.panel}  ${u.file}  ${u.bytes} bytes`);
          for (const [id, v] of Object.entries(report.text)) log(`    text ${id.padEnd(13)} ${JSON.stringify(v)}`);
          log(`    background ${JSON.stringify(report.background)}`);
          log(`    sceneSvg ${report.sceneSvgBytes} bytes, recipe ${report.recipeBytes} bytes`);
        }

        /* Never saved: a cover a person has to place is not one to replace
           live artwork with. Zoom / OffsetX / OffsetY in the sheet clear it. */
        if (LIVE && needsPlacement) {
          throw Object.assign(new Error(`NEEDS PLACEMENT — not saved: ${rec.placementReason}`), { needsPlacement: true });
        }
        if (LIVE) {
          const t3 = Date.now();
          const creating = route.mode === 'create';
          /* A created product is recorded the moment studio-save says it
             exists -- before the render is waited for, before the slug or copy
             patch -- so nothing after this point can lead to a second create. */
          const record = (data) => {
            rec.created = { id: data.id, docId: data.docId, title: data.title, category: data.category || null, slug: dup.slug };
            appendId(idsFile, { slug, id: data.id, title: data.title || rec.title });
            ids.set(slug, { id: data.id, title: data.title || rec.title });
            catalogue = null; // the next duplicate check must see it
            log(`  ${slug} — created ${data.docId}; recorded in ${path.basename(idsFile)}`);
          };
          let saved;
          try {
            saved = await postSave({
              site, secret, svg: built.svg, recipe: built.recipe, fetchImpl,
              ...(creating ? { title: rec.title } : { productId: route.productId }),
            });
          } catch (e) {
            if (creating && e.created) record(e.created);
            throw e;
          }
          if (creating) {
            if (saved.mode !== 'create' || !saved.id) throw new Error(`studio-save did not report a create (${JSON.stringify(saved).slice(0, 160)})`);
            record(saved);
            if (saved.category && saved.category !== category) {
              rec.warning = `${rec.warning ? rec.warning + ' ' : ''}studio-save filed it in ${saved.category}, not ${category}.`;
            }
            if (dup.suffixed) {
              await reader.patchDraft(saved.docId, [{ set: { slug: { _type: 'slug', current: dup.slug } } }]);
              rec.created.slugPatched = `${dup.bare} -> ${dup.slug}`;
            }
          }
          rec.saved = { wrote: saved.wrote, docId: saved.docId, studioUrl: saved.studioUrl };
          log(`  ${slug} — saved (${saved.wrote}); waiting for the render…`);
          const waited = await waitForRender({
            getDraft: () => reader.getDocument(`drafts.${saved.id}`), before, sceneId: saved.id,
            onPoll: (s, ms) => log(`    ${humanMs(ms)}: history ${!!s.history} listing ${!!s.listing} printFile ${!!s.printFile}`),
          });
          timings.render = Date.now() - t3;
          rec.render = { done: waited.done, waitedMs: waited.waitedMs, last: waited.last };
          if (!waited.done) {
            const repair = await postRerender({ site, secret, productId: saved.id, fetchImpl });
            rec.repair = repair;
            stopped = `the render for ${slug} never landed`;
            throw new Error(`the render did not land within ${humanMs(waited.waitedMs)}; asked `
              + `/api/studio-render/${saved.id} once (HTTP ${repair.status}${repair.ok ? '' : ` ${repair.detail}`}) and stopped`);
          }
          /* The copy goes on after the render has landed: the renderer's own
             patch is then done, and the draft is complete apart from words. */
          if (creating && copy.ops.length) {
            await reader.patchDraft(saved.docId, copy.ops);
            rec.copy = { sources: copy.sources, set: copy.set, setIfMissing: copy.setIfMissing };
          }
          rec.replaced = true;
        }

        rec.timings = timings;
        if (STRIP) {
          results.push({
            ...rec, result: 'ok', ms: Date.now() - t0,
            detail: (rec.mode ? `${rec.mode.toUpperCase()}${rec.created ? ` ${rec.created.id}` : ''}: ` : '')
              + (RAW ? 'UNSTYLED (raw stills), ' : '')
              + `12 panels, faces in ${rec.panels.filter((p) => p.crop === 'faces').length}, saliency in ${rec.panels.filter((p) => p.crop === 'saliency').length}`
              + `, background ${rec.background.hex} (${rec.background.mode}${rec.background.name ? ` ${rec.background.name}` : ''})`
              + (rec.warnings.length ? `, WARN ${rec.warnings.join('; ')}` : '')
              + `, build ${humanMs(timings.build)}, render ${humanMs(timings.render)}`,
          });
        } else if (ICON) {
          const c = rec.boxColours;
          results.push({
            ...rec, result: needsPlacement ? 'needs placement' : 'ok', ms: Date.now() - t0,
            detail: (rec.mode ? `${rec.mode.toUpperCase()}${rec.created ? ` ${rec.created.id}` : ''}: ` : '')
              + (needsPlacement ? `NEEDS PLACEMENT: ${rec.placementReason}. ` : '')
              + `${rec.template.replace('icon-', '')}, ${rec.placement}`
              + (rec.placement === 'boxes-moved' ? ` (${rec.boxes.moved.x}, ${rec.boxes.moved.y})` : '')
              + (rec.placement === 'panned' ? ` (${Math.round(rec.fit.offsetX)}, ${Math.round(rec.fit.offsetY)})` : '')
              + (rec.review ? ' — REVIEW' : '')
              + `, zoom ${rec.fit.zoom}, faces ${rec.facesPlanned ?? '-'}`
              + `, boxes ${c.quote.fill}/${c.attribution.fill} (${c.quote.mode === c.attribution.mode ? c.quote.mode : `${c.quote.mode}/${c.attribution.mode}`})`
              + (rec.notes && rec.notes.length ? `, ${rec.notes.join('; ')}` : '')
              + (rec.warnings.length ? `, WARN ${rec.warnings.join('; ')}` : '')
              + `, build ${humanMs(timings.build)}, render ${humanMs(timings.render)}`,
          });
        } else {
        const fit = rec.fit && rec.fit.achieved;
        results.push({
          ...rec, result: needsPlacement ? 'needs placement' : 'ok', ms: Date.now() - t0,
          detail: (rec.mode ? `${rec.mode.toUpperCase()}${rec.created ? ` ${rec.created.id}` : ''}: ` : '')
            + (needsPlacement ? `NEEDS PLACEMENT: ${rec.placementReason}. ` : '')
            + `${rec.placement}${rec.placement === 'fallback' ? ` (${rec.placementReason})` : ''}`
            + (rec.padding && rec.padding.used ? ` on a padded copy (top ${rec.padding.top}, left ${rec.padding.left}, right ${rec.padding.right})` : '')
            + `, zoom ${rec.fit.zoom}`
            + (rec.artScale ? `, art ${rec.artScale}x width (${rec.facesPlanned} face${rec.facesPlanned === 1 ? '' : 's'})` : '')
            + (rec.furniture ? `, badge ${rec.furniture.badge.x},${rec.furniture.badge.y} @${rec.furniture.badge.scale}`
              + `, caption ${rec.furniture.caption.x},${rec.furniture.caption.y}, barcode ${rec.furniture.barcode.x},${rec.furniture.barcode.y} "${rec.barcode}"` : '')
            + (rec.furnitureWarnings.length ? `, WARN ${rec.furnitureWarnings.join('; ')}` : '')
            + (rec.bleed && rec.bleed.ok && !rec.bleed.gallery.ok
              ? `, bleeds the trim but not a Small gallery wrap (short ${Object.entries(rec.bleed.gallery.short).filter(([, v]) => v > 0).map(([e, v]) => `${e} ${v}`).join(', ')})` : '')
            + (rec.titleNudge ? `, title down ${rec.titleNudge}` : '')
            + (rec.mouthOverlap ? ', title over mouth/chin' : '')
            + (rec.picture && rec.burst.pair ? `, caption boxes ${rec.burst.pair.join('/')} (${rec.burst.mode === 'palette' ? `no vivid colours: palette ${(rec.burst.names || []).join('/')}` : 'from the picture'})`
              : rec.burst.pair ? `, burst ${rec.burst.names ? rec.burst.names.join('/') : rec.burst.pair.join('/')}` : `, burst ${rec.burst.mode}`)
            + (rec.titleColour ? `, title ${rec.titleColour.hex} (${rec.titleColour.box} caption box)` : '')
            + (rec.notes && rec.notes.length ? `, ${rec.notes.join('; ')}` : '')
            + `, build ${humanMs(timings.build)}, render ${humanMs(timings.render)}`
            + (fit ? `, top ${Math.round(fit.top)} bottom ${Math.round(fit.bottom)}` : '')
            + (rec.fit && rec.fit.overridden.length ? ` (override ${rec.fit.overridden.join('/')})` : '')
            + (rec.fit && rec.fit.clamped && (rec.fit.clamped.x || rec.fit.clamped.y || rec.fit.clamped.zoom)
              ? ` (clamped ${['zoom', 'x', 'y'].filter((d) => rec.fit.clamped[d]).join('/')})` : ''),
        });
        }
      } catch (e) {
        /* A refusal (duplicate, sheet and ids file disagreeing, no title) is not a
           crash: nothing was sent. Counted apart, and still fails the run. */
        const refused = /^refused[:,]/.test(e.message || '');
        results.push({ ...rec, timings, result: e.needsPlacement ? 'needs placement' : refused ? 'refused' : 'failed', ms: Date.now() - t0, detail: e.message });
      } finally {
        if (session) await session.context.close().catch(() => {});
      }
      const last = results[results.length - 1];
      log(`  ${last.result.padEnd(7)} ${slug.padEnd(24)} ${humanMs(last.ms).padStart(7)}  ${last.detail}`);
    }
  } finally {
    await browser.close().catch(() => {});
    await server.close();
  }

  const sheetFile = await contactSheet(sheet, path.join(outDir, 'contact-sheet.jpg'));
  const summary = {
    succeeded: results.filter((r) => r.result === 'ok').length,
    needsPlacement: results.filter((r) => r.result === 'needs placement').length,
    skipped: results.filter((r) => r.result === 'skipped').length,
    refused: results.filter((r) => r.result === 'refused').length,
    failed: results.filter((r) => r.result === 'failed').length,
    calls: LIVE ? results.filter((r) => r.saved).length : 0,
    created: results.filter((r) => r.created).length,
    refusedDuplicates: results.filter((r) => r.duplicateCheck && !r.duplicateCheck.ok).length,
    wallMs: Date.now() - runStart,
  };
  const runFile = writeRunLog(outDir, {
    tool: 'compose', kind: KIND, mode, startedAt: new Date(runStart).toISOString(), csv: path.resolve(opts.csv),
    artRoot, site: LIVE ? site : null, only: opts.only || null, force: !!opts.force,
    contactSheet: sheetFile, summary, rows: results, apiCalls: server.calls,
  });
  printSummary({ label: `compose ${mode}`, rows: results, summary, runFile, outDir, log });
  const flagged = results.filter((r) => r.result === 'needs placement');
  if (flagged.length) {
    log(`  NEEDS PLACEMENT (${flagged.length}): set Zoom / OffsetX / OffsetY (the art) or LaunchX/LaunchY/LaunchScale, CaptionX/CaptionY, BarcodeX/BarcodeY (the piece named) in the sheet, or place them in the studio`);
    for (const r of flagged) log(`    ${r.slug.padEnd(24)} ${r.placementReason || r.detail}`);
    log('');
  }
  const made = results.filter((r) => r.created);
  if (made.length) {
    log(`  CREATED (${made.length}) — copy these Product IDs into the sheet (also in ${idsFile}):`);
    for (const r of made) log(`    ${r.slug.padEnd(24)} ${r.created.id}`);
    log('');
  }
  const blank = results.filter((r) => r.warning);
  if (blank.length) {
    log(`  WARNINGS (${blank.length}):`);
    for (const r of blank) log(`    ${r.slug.padEnd(24)} ${r.warning}`);
    log('');
  }
  if (sheetFile) log(`  contact sheet: ${sheetFile}\n`);
  return { exitCode: summary.failed || summary.refused ? 1 : 0, rows: results, runFile, outDir, apiCalls: server.calls };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((r) => process.exit(r.exitCode), (e) => {
    console.error(`\ncompose: ${e.message}\n`);
    process.exit(1);
  });
}
