#!/usr/bin/env node
/**
 * Poster, room and studio mockups for a product, in one run.
 *
 *   node --env-file=.env tools/builder/mockups.mjs --id PJ41c2qmLIfbCSbazNKF7D --id studio-...
 *   node --env-file=.env tools/builder/mockups.mjs --csv "<sheet>.csv"          every Product ID in a sheet
 *   node --env-file=.env tools/builder/mockups.mjs --id ... --out <folder>      preview into <folder>/<slug>/
 *   node --env-file=.env tools/builder/mockups.mjs --id ... --apply             uploads and patches DRAFTS
 *
 * The three shots, the same three the IP brand sites carry (posterMockup /
 * roomMockup / studioMockup there; images[] slots here):
 *
 *   mockup-poster  tools/mockup/render.py: the photographed poster scene for the
 *                  artwork's orientation, from the listing image (unchanged).
 *   mockup-room    tools/mockup/canvas.py on room-<orientation>: the brick-wall
 *                  room, the canvas seen at an angle, its visible side showing.
 *                  Standard (18 mm) -- the canvas most orders are.
 *   mockup-studio  canvas.py on studio-<orientation>: two canvases side by side,
 *                  Standard 18 mm in the slot labelled 18mm and Premium Gallery
 *                  38 mm in the slot labelled 38mm.
 *
 * The canvas shots are made from the product's PRINT FILE (mockup-print.mjs):
 * the face is the print's face, and each visible side is the band of the print's
 * wrap next to the fold, as deep as the bar -- so a cover's side is its burst, a
 * strip's its border colour, an icon's its solid edgeColour. A studio
 * design is rendered through renderFromScene (wrap-preview's renderWrap); a
 * product with no scene through fitFlatMaster from its print master, or, when it
 * has no master either, from its listing image (reported as such). Nothing picks
 * a colour. An icon whose caption box would show on a side is refused.
 *
 * Every canvas render is checked (canvas.py: junctions, outside, aa, covered)
 * and a render that fails a check is reported and never uploaded.
 *
 * PREVIEW by default: renders into
 *   Documents\Comic Strip Canvas\<category folder>\_mockups\<stamp>\   (or --out)
 * with a contact sheet and close-ups of a corner and a side, and sends nothing.
 * --apply uploads the three images and patches the DRAFT: an existing
 * mockup-poster / mockup-room / mockup-studio is replaced in place, a missing
 * one is inserted after the one before it (upload.mjs's patchesFor: listing,
 * poster, room, studio). A published-only product gets its draft created from
 * the published document in the same transaction. Patches on an existing draft
 * carry ifRevisionID, and the listing is re-checked before writing. Nothing is
 * ever published.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseCsv, cleanCell, idsFileFor, readIds } from './compose-lib.mjs';
import { keyFor, altFor, transactionFor } from '../mockup/upload.mjs';
import {
  printRouteFor, loadStudioScene, printFiles, captionBoxesOnSides, canvasJob, SHOT_FACES, PRINT_SIZE,
} from './mockup-print.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const require = createRequire(path.join(REPO, 'package.json'));
const PROJECT = 'lwbwahym', DATASET = 'production';

export const DOCS_ROOT = 'C:\\Users\\chris\\Documents\\Comic Strip Canvas';
export const CATEGORY_FOLDER = Object.freeze({
  'comic-book-covers': 'Comic Book Covers',
  'comic-book-icons': 'Comic Icons',
  'comic-book-strips': 'Comic Strips',
});
/** In the order they sit on the product, after the listing. */
export const SCENES = ['poster', 'room', 'studio'];
export const CANVAS_SHOTS = Object.keys(SHOT_FACES);   // room, studio

export function parseArgs(argv) {
  const ids = [];
  let csv = null, apply = false, out = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--id' && argv[i + 1]) ids.push(...argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--csv' && argv[i + 1]) csv = argv[++i];
    else if (a === '--apply') apply = true;
    else if (a === '--out' && argv[i + 1]) out = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  if (!ids.length && !csv) throw new Error('give --id (repeatable or comma separated) or --csv');
  return { ids, csv, apply, out };
}

/**
 * The Product IDs in a sheet: its "Product ID" column, and, for a row whose
 * Product ID is still blank, the id compose recorded creating in
 * <csv>.ids.csv. Rows with neither are reported, not guessed.
 */
export function idsFromCsv(file, read = (p) => fs.readFileSync(p, 'utf8')) {
  const [head, ...rows] = parseCsv(read(file));
  const H = head.map((h) => cleanCell(h).trim());
  const col = (n) => H.indexOf(n);
  if (col('Product ID') < 0) throw new Error(`${path.basename(file)} has no "Product ID" column`);
  let created = new Map();
  try { created = readIds(idsFileFor(file)); } catch { /* none */ }
  const ids = [], missing = [];
  for (const r of rows) {
    const id = cleanCell(r[col('Product ID')] || '').trim();
    const slug = col('Slug') >= 0 ? cleanCell(r[col('Slug')] || '').trim() : '';
    if (id) ids.push(id);
    else if (slug && created.get(slug)) ids.push(created.get(slug).id);
    else if (slug) missing.push(slug);
  }
  return { ids: [...new Set(ids)], missing };
}

const dims = (ref) => { const m = /-(\d+)x(\d+)-\w+$/.exec(ref || ''); return m ? { w: +m[1], h: +m[2] } : null; };
export const orientationOf = (ref) => { const d = dims(ref); return d ? (d.w >= d.h ? 'landscape' : 'portrait') : null; };
export function cdnUrl(ref) {
  const m = /^image-([a-f0-9]+)-(\d+x\d+)-(\w+)$/.exec(ref || '');
  return m ? `https://cdn.sanity.io/images/${PROJECT}/${DATASET}/${m[1]}-${m[2]}.${m[3]}` : null;
}
/** A file asset's URL from its reference (file-<id>-<ext>). */
export function fileUrl(ref) {
  const m = /^file-([a-f0-9]+)-(\w+)$/.exec(ref || '');
  return m ? `https://cdn.sanity.io/files/${PROJECT}/${DATASET}/${m[1]}.${m[2]}` : null;
}
const refOf = (images, key) => (images || []).find((im) => im?._key === key)?.asset?._ref || null;

/**
 * What to do for one product, from its draft and published documents. Pure.
 * @returns {{ok, reason?, base, draftId, slug, title, category, source, listing,
 *            orientation, current: {poster, room, studio}, anchorable, sceneId, printUrl, edgeColour, wrapMode}}
 */
export function planFor(id, draft, published) {
  const base = String(id).replace(/^drafts\./, '');
  const doc = draft || published;
  if (!doc) return { ok: false, base, reason: 'no such product (draft or published)' };
  const category = doc.category;
  if (!CATEGORY_FOLDER[category]) return { ok: false, base, title: doc.title, reason: `${category || 'no category'} has no mockups` };
  const draftListing = refOf(draft?.images, 'listing');
  const pubListing = refOf(published?.images, 'listing');
  const listing = draftListing || pubListing || (published?.images?.[0]?.asset?._ref ?? null);
  const source = draftListing ? 'draft listing' : pubListing ? 'published listing' : listing ? 'published first image' : null;
  if (!listing) return { ok: false, base, title: doc.title, reason: 'no listing image to make mockups from' };
  const images = (draft || published).images || [];
  return {
    ok: true, base, draftId: `drafts.${base}`, hasDraft: !!draft, rev: draft?._rev || null,
    slug: typeof doc.slug === 'object' ? doc.slug?.current : doc.slug, title: doc.title, category, source, listing,
    orientation: orientationOf(listing),
    current: Object.fromEntries(SCENES.map((s) => [s, refOf(images, keyFor(s))])),
    /* Mockups are inserted after images[_key=="listing"]; a product whose
       images have no such key cannot be patched safely (upload.mjs refuses
       the same). */
    anchorable: images.some((im) => im?._key === 'listing'),
    sceneId: doc.classicSceneId || null,
    printUrl: fileUrl(doc.printFile?.asset?._ref) || null,
    edgeColour: doc.edgeColour || null,
    wrapMode: doc.wrapMode || 'mirror',
  };
}

function defaultRun(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 << 20 });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}`.trim(), stdout: r.stdout || '' };
}

/** render.py's poster, into <dir>/<slug>/poster.jpg. */
export function renderPoster(plan, dir, { run = defaultRun }) {
  fs.mkdirSync(path.join(dir, plan.slug), { recursive: true });
  const r = run('python', [path.join(REPO, 'tools/mockup/render.py'), '--slug', plan.slug, '--scenes', 'poster',
    '--out', dir, '--force', ...(plan.source === 'draft listing' ? ['--from-draft'] : [])]);
  const pf = path.join(dir, plan.slug, 'poster.jpg');
  return r.status === 0 && fs.existsSync(pf) && /poster\.jpg/.test(r.out)
    ? { file: pf } : { problem: `poster did not render: ${r.out.split('\n').slice(-2).join(' ')}` };
}

/** canvas.py for one shot; its report is the last JSON line it prints. */
export function renderCanvas(job, jobFile, { run = defaultRun }) {
  fs.writeFileSync(jobFile, JSON.stringify(job, null, 1));
  const r = run('python', [path.join(REPO, 'tools/mockup/canvas.py'), '--spec', jobFile]);
  let report = null;
  const line = String(r.stdout || r.out).trim().split('\n').reverse().find((l) => l.startsWith('{'));
  try { report = line ? JSON.parse(line) : null; } catch { /* no report */ }
  if (!report) return { problem: `${job.scene} did not render: ${r.out.split('\n').slice(-2).join(' ')}` };
  const failed = report.checks.filter((c) => !c.ok);
  return {
    file: failed.length ? null : job.out, report,
    problem: failed.length ? `${job.scene} FAILED ${failed.map((c) => `${c.name} (${JSON.stringify(c.bad || c)})`).join('; ')}` : null,
  };
}

/**
 * Where the print comes from, and the print files themselves.
 * deps: { store (studio Blobs), origin (compose stub server), fetchImpl, makePrints, loadScene }
 */
export async function printsFor(plan, dir, deps) {
  const work = path.join(dir, plan.slug, '_print');
  let scene = null;
  if (plan.sceneId) scene = await deps.loadScene(await deps.store(), plan.sceneId, path.join(work, 'art'));
  const route = printRouteFor({ classicSceneId: plan.sceneId, printUrl: plan.printUrl }, { hasScene: !!scene });
  if (plan.sceneId && !scene) return { problem: `its studio scene ${plan.sceneId} is not in the store` };
  if (route.route === 'scene') {
    const boxes = await captionBoxesOnSides({ svg: scene.svg, recipe: scene.recipe });
    if (!boxes.ok) return { problem: `a caption box would show on a side: ${boxes.reason || JSON.stringify(boxes.outside)}`, boxes };
    const prints = await deps.makePrints({ route: 'scene', ...scene, edgeColour: plan.edgeColour }, { dir: work, origin: await deps.origin() });
    return { route: 'scene', prints, boxes };
  }
  const url = route.masterUrl || `${cdnUrl(plan.listing)}`;
  const res = await deps.fetchImpl(url);
  if (!res.ok) return { problem: `the ${route.masterSource === 'listing' ? 'listing image' : 'print master'} would not download (${res.status})` };
  const master = Buffer.from(await res.arrayBuffer());
  const prints = await deps.makePrints({ route: 'master', master, orientation: plan.orientation, edgeColour: plan.edgeColour, wrapMode: plan.wrapMode },
    { dir: work });
  return { route: `master (${route.masterSource})`, prints, boxes: { ok: true, checked: 0, reason: 'no scene' } };
}

/** One row per product: listing | poster | room | studio, then its two close-ups, captioned. */
export async function contactSheet(rows, outFile) {
  const sharp = require('sharp');
  const pad = 16, cap = 48, cellH = 300;
  const cols = [['listingFile', 220], ['poster', 450], ['room', 450], ['studio', 450], ['corner', 200], ['side', 200]];
  const W = pad + cols.reduce((a, [, w]) => a + w + pad, 0);
  const layers = [];
  let y = pad;
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  for (const r of rows) {
    let x = pad;
    for (const [k, w] of cols) {
      const f = k === 'listingFile' ? r.listingFile : (r.files[k] || r.crops?.[k]);
      if (f && fs.existsSync(f)) layers.push({ input: await sharp(f).resize(w, cellH, { fit: 'contain', background: '#222' }).jpeg().toBuffer(), left: x, top: y });
      x += w + pad;
    }
    const checks = r.checks ? Object.entries(r.checks).map(([s, c]) => `${s} ${c.ok ? 'pass' : 'FAIL'}`).join(', ') : '';
    const label = `${r.title} (${r.slug}) — ${r.orientation}, print ${r.route || '—'}${checks ? ` — ${checks}` : ''}${r.problems.length ? ` — ${r.problems.join('; ')}` : ''}`;
    layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${cap}"><text x="${pad}" y="30" font-family="Arial" font-size="20" font-weight="700" fill="${r.problems.length ? '#c00' : '#111'}">${esc(label).slice(0, 230)}</text></svg>`), left: 0, top: y + cellH + 4 });
    y += cellH + cap + pad;
  }
  await sharp({ create: { width: W, height: Math.max(y, 100), channels: 3, background: '#f4f1ea' } }).composite(layers).jpeg({ quality: 85 }).toFile(outFile);
  return outFile;
}

const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);

/** The studio Blobs store and the stub server, opened once, only if a product needs them. */
function lazyDeps({ store, origin, fetchImpl, makePrints, loadScene }) {
  let storeP = null, server = null;
  return {
    fetchImpl, makePrints, loadScene,
    store: () => storeP || (storeP = store ? Promise.resolve(store) : (async () => {
      const { getStore } = await import('@netlify/blobs');
      const { resolveCredentials } = await import('./render-sweep.mjs');
      const { siteID, token } = resolveCredentials();
      if (!siteID || !token) throw new Error('no Netlify site id / token for the studio store (see render-sweep.mjs resolveCredentials)');
      return getStore({ name: 'studio', siteID, token });
    })()),
    origin: async () => {
      if (origin) return origin;
      if (!server) {
        const { startServer } = await import('./compose.mjs');
        server = await startServer({ mode: 'stub' });
      }
      return server.origin;
    },
    close: async () => { if (server) await server.close(); },
  };
}

export async function main(argv = process.argv.slice(2), {
  client = null, run = defaultRun, log = console.log, fetchImpl = fetch, docsRoot = DOCS_ROOT,
  store = null, origin = null, makePrints = printFiles, loadScene = loadStudioScene,
} = {}) {
  const { ids: given, csv, apply, out } = parseArgs(argv);
  let ids = given;
  if (csv) {
    const r = idsFromCsv(csv);
    ids = [...new Set([...ids, ...r.ids])];
    if (r.missing.length) log(`  ${r.missing.length} sheet row(s) have no Product ID yet (and none recorded in the ids file): ${r.missing.join(', ')}`);
  }
  const token = apply ? process.env.SANITY_WRITE_TOKEN : (process.env.SANITY_READ_TOKEN || process.env.SANITY_WRITE_TOKEN);
  const sanity = client || require('@sanity/client').createClient({ projectId: PROJECT, dataset: DATASET, apiVersion: '2026-04-11', useCdn: false, perspective: 'raw', token });
  const bases = [...new Set(ids.map((i) => i.replace(/^drafts\./, '')))];
  const docs = await sanity.fetch('*[_id in $ids]', { ids: [...bases, ...bases.map((b) => `drafts.${b}`)] });
  const plans = bases.map((b) => planFor(b, docs.find((d) => d._id === `drafts.${b}`) || null, docs.find((d) => d._id === b) || null));
  const deps = lazyDeps({ store, origin, fetchImpl, makePrints, loadScene });

  const stamp = stampNow();
  log(`\n  ${plans.length} product(s)${apply ? '' : '  — PREVIEW: renders and a contact sheet, nothing sent'}`);
  const results = [];
  const byFolder = new Map();
  try {
    for (const p of plans) {
      if (!p.ok) { log(`  ${p.title || p.base}: SKIPPED — ${p.reason}`); results.push({ ...p, result: 'skipped', problems: [p.reason] }); continue; }
      const dir = out ? path.resolve(out) : path.join(docsRoot, CATEGORY_FOLDER[p.category], '_mockups', stamp);
      const pdir = path.join(dir, p.slug);
      fs.mkdirSync(pdir, { recursive: true });
      const files = {}, problems = [], checks = {};
      let crops = {}, route = null, boxes = null;

      const poster = renderPoster(p, dir, { run });
      if (poster.file) files.poster = poster.file; else problems.push(poster.problem);

      let pr;
      try { pr = await printsFor(p, dir, deps); } catch (e) { pr = { problem: `the print would not render: ${e.message}` }; }
      route = pr.route || null; boxes = pr.boxes || null;
      if (pr.problem) problems.push(`room and studio SKIPPED — ${pr.problem}`);
      else {
        for (const shot of CANVAS_SHOTS) {
          const job = canvasJob(shot, p.orientation, pr.prints, path.join(pdir, `${p.slug}-${shot}.jpg`), shot === 'studio' ? pdir : null);
          const r = renderCanvas(job, path.join(pdir, '_print', `${shot}.job.json`), { run });
          checks[shot] = { ok: !r.problem, checks: r.report?.checks || null, sides: r.report?.sides || null };
          if (r.file) files[shot] = r.file;
          if (r.problem) problems.push(r.problem);
          if (shot === 'studio' && r.report?.crops) crops = r.report.crops;
        }
      }
      const listingFile = path.join(pdir, 'listing.jpg');
      try {
        const res = await fetchImpl(`${cdnUrl(p.listing)}?w=600`);
        if (res.ok) fs.writeFileSync(listingFile, Buffer.from(await res.arrayBuffer()));
      } catch { /* the sheet just has no listing thumbnail */ }
      const row = { ...p, dir, files, problems, checks, crops, route, boxes, listingFile };
      log(`  ${p.title} (${p.category.replace('comic-book-', '')}, ${p.orientation}) from the ${p.source}; print: ${route || 'none'}`);
      log(`    ${SCENES.map((s) => `${s} ${files[s] ? 'ok' : 'FAILED'}`).join(' · ')}`
        + `   now on the draft: ${SCENES.map((s) => `${s} ${p.current[s] ? 'yes' : 'none'}`).join(', ')}`);
      for (const pr2 of problems) log(`    ! ${pr2}`);
      if (!byFolder.has(dir)) byFolder.set(dir, []);
      byFolder.get(dir).push(row);
      results.push(row);
    }
  } finally {
    await deps.close();
  }
  for (const [dir, rows] of byFolder) {
    const sheet = await contactSheet(rows, path.join(dir, 'contact-sheet.jpg'));
    log(`\n  contact sheet: ${sheet}`);
    fs.writeFileSync(path.join(dir, 'mockups-run.json'), JSON.stringify(rows, null, 1));
  }
  if (!apply) { log('\n  preview: nothing uploaded, nothing patched. --apply to write the drafts.\n'); return { exitCode: results.some((r) => r.problems?.length) ? 1 : 0, results }; }

  /* ---- apply: only products whose three shots all rendered and passed ---- */
  for (const r of results.filter((x) => x.ok && !x.problems.length)) {
    if (!r.anchorable) { log(`  ${r.title}: NOT WRITTEN — its images have no "listing" entry to put mockups after`); r.result = 'refused'; continue; }
    const fresh = await sanity.fetch('*[_id in $ids]', { ids: [r.base, r.draftId] });
    const draft = fresh.find((d) => d._id === r.draftId) || null, published = fresh.find((d) => d._id === r.base) || null;
    const again = planFor(r.base, draft, published);
    if (!again.ok || again.listing !== r.listing) { log(`  ${r.title}: NOT WRITTEN — its listing changed since it was rendered`); r.result = 'refused'; continue; }
    const assets = {};
    for (const s of SCENES) {
      const file = r.files[s];
      const doc = await sanity.assets.upload('image', fs.createReadStream(file), { filename: path.basename(file), contentType: 'image/jpeg' });
      assets[s] = doc._id;
    }
    const { mutations, ps } = transactionFor(r.draftId, r.title, published, draft, assets);
    /* An existing draft is patched only as it was read. */
    if (draft) for (const m of mutations) if (m.patch) m.patch.ifRevisionID = draft._rev;
    const tx = sanity.transaction();
    for (const m of mutations) {
      if (m.createIfNotExists) tx.createIfNotExists(m.createIfNotExists);
      else tx.patch(m.patch.id, (pp) => {
        let q = pp;
        if (m.patch.ifRevisionID) q = q.ifRevisionId(m.patch.ifRevisionID);
        if (m.patch.set) q = q.set(m.patch.set);
        if (m.patch.insert) q = q.insert('after', m.patch.insert.after, m.patch.insert.items);
        return q;
      });
    }
    await tx.commit();
    r.result = 'written';
    r.written = Object.fromEntries(SCENES.map((s) => [s, cdnUrl(assets[s])]));
    log(`  ${r.title}: ${draft ? 'draft' : 'draft created'}, ${ps.map((x) => `${x.op} ${keyFor(x.name)}`).join(', ')}`);
    for (const s of SCENES) log(`    ${keyFor(s)} -> ${r.written[s]}`);
  }
  log('\n  done. Drafts only: nothing is live until somebody publishes.\n');
  return { exitCode: results.some((r) => r.result === 'refused' || r.problems?.length) ? 1 : 0, results };
}

export { altFor, PRINT_SIZE };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((r) => process.exit(r.exitCode), (e) => { console.error(`  failed: ${e.message}`); process.exit(1); });
}
