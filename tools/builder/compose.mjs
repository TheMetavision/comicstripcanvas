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
  parseOverrides, planRows, readRunLogs, previouslyReplaced, postSave, postRerender, renderMarks,
  waitForRender, dryRunReport, uploadKeys, parseTitleColour, chooseBurst, subjectHues,
  chooseTitle, keyLineFor, idsFileFor, readIds, appendId, createdIds, routeRow, duplicateCheck, copyPatch,
  studioSaveCreates, CATEGORY_FOR_TEMPLATE,
  KINDS, kindOf, readKindSheet, titleOf, iconTemplateFor, resolveIconArt, iconText, iconColours,
  ICON_DEFAULTS, planIconPlacement, faceSet, smallText, parseBoxColour, artworkColours,
} from './compose-lib.mjs';
import { padForFace, COVER_FACE_FIT } from '../../src/scripts/subject-fit.js';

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

  --kind <k>         covers (default) or icons. Icons read the Icons tab:
                     Subject, Orientation, Quote, Attribution, box colours
                     (auto | palette | #hex), one full picture per row
  --csv <file>       the sheet's export (required for covers; icons default to
                     ${KINDS.icons.csv})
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
  return { face: out.faces[0] || null, faces: out.faces };
}

/* ------------------------------------------------------------- colours */

/** An icon's two artwork colours (compose-lib artworkColours), read from a 256px copy. */
export async function readArtworkColours(file) {
  const sharp = require('sharp');
  const { data, info } = await sharp(file).resize(256, 256, { fit: 'inside' })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return artworkColours(data, info.width, info.height);
}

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
export async function buildDesign(page, { fileUrl, name, fields, burst, overrides, face, title }) {
  const first = await page.evaluate(async (a) => {
    const H = window.__cscStudio;
    H.template('cover');
    const blob = await (await fetch(a.fileUrl)).blob();
    const file = new File([blob], a.name, { type: a.type });
    const placed = await H.placeFile(a.panel, file);
    if (placed.variant !== 'cutout') {
      throw new Error(`${a.name} was not taken as a cut-out (the studio needs over 1% transparent pixels)`);
    }
    /* Words first: the face fit reads the title's outline off the scene,
       and the outline is only right once its own font has loaded. */
    H.setText(a.fields);
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const fit = H.fitSubject(a.panel, a.withFace ? { ...a.overrides, face: a.face } : a.overrides);
    let colours = null;
    if (a.burst.mode === 'sample') colours = H.sampleColours();
    else if (a.burst.mode === 'hex') colours = H.setBg(a.burst.value);
    const art = H.exportDesign().recipe.background;
    return { placed, fit, colours, art, titlePoly: H.fieldOutline('title') };
  }, {
    panel: ART_PANEL, fileUrl, name, type: MIME_BY_EXT[path.extname(name).toLowerCase()] || 'image/png',
    fields, burst, overrides: overrides || {}, face: face || null, withFace: face !== undefined,
  });

  let titleChoice = null;
  if (title && title.mode !== 'default') {
    const pair = (first.art && first.art.artColours || []).slice(1, 3).map((h) => String(h).toLowerCase());
    titleChoice = title.mode === 'hex' ? { hex: title.value, keyLine: keyLineFor(title.value) } : chooseTitle(pair);
  }
  const last = await page.evaluate((t) => {
    const H = window.__cscStudio;
    const set = t ? H.textColours('title', { colours: [t.hex], keyLine: t.keyLine }) : null;
    const { svg, recipe } = H.exportDesign();
    return { set, svg, recipe };
  }, titleChoice ? { hex: titleChoice.hex, keyLine: titleChoice.keyLine } : null);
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
 * The whole run. Exported so the tests can drive it with a stubbed fetch.
 * @returns {Promise<{exitCode, rows, runFile, outDir}>}
 */
export async function main(argv, {
  log = console.log, fetchImpl = (...a) => fetch(...a), sanity = null, findFace = (file) => detectFace(file),
} = {}) {
  const { opts, errors } = parseArgs(argv, {
    csv: 'string', 'art-root': 'string', out: 'string', only: 'string', save: 'boolean',
    'dry-run': 'boolean', force: 'boolean', site: 'string', help: 'boolean', kind: 'string',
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
  log(`\ncompose — ${ICON ? 'icons, ' : ''}${mode}${LIVE ? ` → ${site}` : ''}`);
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
        let art, fields, burst, title, overrides, detected, iconArt, iconWords, iconCols, iconTemplate, iconArtColours;
        if (ICON) {
          /* Refusals first: a blank quote or attribution never gets further. */
          iconTemplate = iconTemplateFor(row.Orientation);
          iconWords = iconText(row);
          iconArt = resolveIconArt(row, artRoot);
          const wantsArt = [row['Quote box colour'], row['Attribution box colour']].some((v) => parseBoxColour(v).mode === 'auto');
          iconArtColours = wantsArt ? await readArtworkColours(iconArt.path) : null;
          iconCols = iconColours(row, slug, iconArtColours);
          overrides = parseOverrides(row);
          detected = Object.keys(overrides).length ? null : findFace(iconArt.path);
          rec.files = [iconArt.file];
          rec.art = iconArt.path;
          rec.template = iconTemplate;
        } else {
          art = resolveArt(row, artRoot);
          fields = textFieldsFor(row);
          burst = await resolveBurst(parseBurst(row['Burst colour']), art.cutoutPath, slug);
          title = parseTitleColour(row['Title colour']);
          overrides = parseOverrides(row);
          detected = Object.keys(overrides).length ? null : findFace(art.cutoutPath);
          rec.files = art.files;
          rec.cutout = art.cutoutPath;
        }
        const category = ICON ? CATEGORY_FOR_TEMPLATE[iconTemplate] : coverCategory;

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
          }
        }

        let before = null;
        if (LIVE) before = renderMarks(route.mode === 'replace' ? target : null);

        const t1 = Date.now();
        let built, dropPath, needsPlacement;
        if (ICON) {
          session = await openStudio(browser, server.origin, { secret, path: ICON_STUDIO_PAGE });
          dropPath = iconArt.path;
          const faces = detected ? faceSet(detected) : [];
          built = await buildIcon(session.page, {
            fileUrl: server.offer(iconArt.path), name: path.basename(iconArt.path), template: iconTemplate,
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
          rec.review = p.status === 'no-face';
          if (session.problems.length) rec.pageProblems = session.problems.slice(0, 8);
        } else {
        session = await openStudio(browser, server.origin, { secret });
        dropPath = art.cutoutPath;
        built = await buildDesign(session.page, {
          fileUrl: server.offer(art.cutoutPath), name: path.basename(art.cutoutPath), fields, burst, overrides,
          title, ...(detected ? { face: detected.face } : {}),
        });

        /* The face fit could not reach the target: pad the top and sides with
           transparency and fit again, before settling for the old rule.
           Never with overrides (detected is null then), never the bottom,
           never the original file. If padding cannot help, the first
           decision stands -- fallback or NEEDS PLACEMENT. */
        rec.padding = null;
        if (detected && detected.face && ['needs-placement', 'fallback'].includes(built.fit.status)) {
          const plan = padForFace({
            natW: built.placed.natW, natH: built.placed.natH, panel: built.fit.panel, face: detected.face,
            bounds: built.fit.bounds, titlePoly: built.titlePoly, boxPoly: built.fit.boxOutline,
            pageBottom: built.recipe.canvas.height,
          });
          rec.padPlan = { ok: plan.ok, pad: plan.pad, reason: plan.reason || null };
          if (!plan.ok) {
            if (built.fit.status === 'needs-placement') built.fit.reason = `${built.fit.reason}; padding cannot help: ${plan.reason}`;
          } else {
            const padded = await writePadded(art.cutoutPath, path.join(outDir, 'padded', `${slug}-padded.png`), plan.pad);
            await session.context.close();
            session = await openStudio(browser, server.origin, { secret });
            const again = await buildDesign(session.page, {
              fileUrl: server.offer(padded.file), name: path.basename(padded.file), fields, burst, overrides, title,
              face: { ...detected.face, x: detected.face.x + plan.pad.left, y: detected.face.y + plan.pad.top },
            });
            const img = again.fit.image, kk = img.w / again.placed.natW;
            const bottom = again.fit.bounds ? img.y + (again.fit.bounds.y1 + 1) * kk : -Infinity;
            const faceTop = again.fit.face ? again.fit.face.top : -Infinity;
            const why = again.fit.status !== 'face' ? `the face fit still failed (${again.fit.reason})`
              : bottom < built.recipe.canvas.height ? `the bottom no longer bleeds (ends at y ${Math.round(bottom)})`
                : faceTop < COVER_FACE_FIT.faceTopMin - 0.5 ? `the face sits at y ${Math.round(faceTop)}, above ${COVER_FACE_FIT.faceTopMin}`
                  : null;
            rec.padding = { ...plan.pad, file: padded.file, bytes: padded.bytes, size: [padded.width, padded.height],
              depth: padded.depth, channels: padded.channels, icc: padded.icc, used: !why };
            if (why) {
              if (built.fit.status === 'needs-placement') {
                built.fit.reason = `padded (top ${plan.pad.top}, left ${plan.pad.left}, right ${plan.pad.right}) but ${why}`;
              }
            } else {
              built = again;
              dropPath = padded.file;
            }
          }
        }
        timings.build = Date.now() - t1;
        rec.placement = built.fit.status;
        rec.placementReason = built.fit.reason;
        rec.titleNudge = built.fit.titleNudge || 0;
        rec.maxTitleNudge = built.fit.maxNudge;
        rec.mouthOverlap = built.fit.mouthClear === null ? null : !built.fit.mouthClear;
        rec.faceBox = detected ? detected.face : null;
        rec.facesFound = detected ? detected.faces.length : null;
        rec.faceOnCover = built.fit.face;
        rec.burst = burst.mode === 'hex'
          ? { mode: burst.auto ? 'auto' : 'hex', pair: burst.value, names: burst.names || null, scores: burst.scores || null,
            qualifying: burst.qualifying || null, fellBack: burst.fellBack ?? null, dominant: burst.dominant || null }
          : { mode: burst.mode };
        rec.titleColour = built.title;
        needsPlacement = rec.placement === 'needs-placement';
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
        if (session.problems.length) rec.pageProblems = session.problems.slice(0, 8);
        }

        /* What would be (or was) uploaded, resolved to the local file. In
           preview the stub caught the bytes the page actually sent: if the
           page re-encoded them, those are the bytes that are rendered. */
        const local = fs.readFileSync(dropPath);
        const imageBytes = {}, uploads = {};
        for (const [panel, key] of Object.entries(uploadKeys(built.recipe))) {
          const sent = server.stored.get(key);
          const buffer = sent && !sent.equals(local) ? sent : local;
          const ext = path.extname(key).toLowerCase();
          imageBytes[panel] = { buffer, mime: MIME[ext] || MIME_BY_EXT[path.extname(dropPath).toLowerCase()] };
          uploads[panel] = { name: path.basename(dropPath), bytes: buffer.length, reencoded: buffer !== local };
        }
        rec.uploads = uploads;

        const recipeOut = { ...built.recipe };
        delete recipeOut.svg;
        fs.writeFileSync(path.join(outDir, `${slug}.recipe.json`), JSON.stringify(recipeOut, null, 1));
        fs.writeFileSync(path.join(outDir, `${slug}.scene.svg`), built.svg);
        const t2 = Date.now();
        const png = await renderPreview({ svg: built.svg, recipe: built.recipe, origin: server.origin, imageBytes });
        timings.render = Date.now() - t2;
        fs.writeFileSync(path.join(outDir, `${slug}.png`), png);
        sheet.push({ label: titleOf(row, KIND) || slug, png,
          flag: needsPlacement ? 'CHECK PLACEMENT' : (rec.review ? 'NO FACE: REVIEW' : null) });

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
        if (ICON) {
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
            + (rec.titleNudge ? `, title down ${rec.titleNudge}` : '')
            + (rec.mouthOverlap ? ', title over mouth/chin' : '')
            + (rec.burst.pair ? `, burst ${rec.burst.names ? rec.burst.names.join('/') : rec.burst.pair.join('/')}` : `, burst ${rec.burst.mode}`)
            + (rec.titleColour ? `, title ${rec.titleColour.name || rec.titleColour.hex}` : '')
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
    log(`  NEEDS PLACEMENT (${flagged.length}): set Zoom / OffsetX / OffsetY in the sheet, or place them in the studio`);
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
