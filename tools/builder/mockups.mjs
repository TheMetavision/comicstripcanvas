#!/usr/bin/env node
/**
 * Poster and room mockups for products whose listing image is new.
 *
 *   node --env-file=.env tools/builder/mockups.mjs --id PJ41c2qmLIfbCSbazNKF7D --id studio-...
 *   node --env-file=.env tools/builder/mockups.mjs --csv "<sheet>.csv"          every Product ID in a sheet
 *   node --env-file=.env tools/builder/mockups.mjs --id ... --apply             uploads and patches DRAFTS
 *
 * The SAME method as every mockup already in the catalogue, not a new look:
 *
 *   mockup-poster  tools/mockup/render.py, the photographed poster scenes in
 *                  Documents\Comic Strip Canvas\Mockup Scenes (poster-portrait
 *                  / poster-landscape, by the artwork's shape), 2000 px long side
 *   mockup-room    tools/mockup/room.py: the one generated living-room
 *                  photograph every room mockup shares (2528 x 1696), the art
 *                  laid into its fixed canvas rectangle for that orientation.
 *                  The room is not in Mockup Scenes (those room-*.png are the
 *                  retired render.py scenes, a different room), so the plate is
 *                  the product's own room mockup when it has one, else a
 *                  reference product's of the same orientation (REFERENCE_ROOM).
 *
 * Artwork: the product's DRAFT images[_key=="listing"], else the published
 * document's listing (or its first image, for a product that predates the key).
 *
 * PREVIEW by default: renders into
 *   Documents\Comic Strip Canvas\<category folder>\_mockups\<stamp>\
 * with a contact sheet, and sends nothing. --apply uploads both images and
 * patches the DRAFT: an existing mockup-poster / mockup-room is replaced in
 * place, a missing one is inserted after the listing image (upload.mjs's
 * patchesFor, the catalogue's own order). A published-only product gets its
 * draft created from the published document in the same transaction. Patches
 * on an existing draft carry ifRevisionID, and the listing is re-checked
 * before writing. Nothing is ever published.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseCsv, cleanCell, idsFileFor, readIds } from './compose-lib.mjs';
import { keyFor, altFor, transactionFor } from '../mockup/upload.mjs';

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
/* Products whose live room mockup is the standard room for that orientation
   (checked: identical outside the canvas to every other, to JPEG noise). */
export const REFERENCE_ROOM = Object.freeze({ portrait: 'zz-top', landscape: 'wham' });
export const SCENES = ['poster', 'room'];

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
const refOf = (images, key) => (images || []).find((im) => im?._key === key)?.asset?._ref || null;

/**
 * What to do for one product, from its draft and published documents. Pure.
 * @returns {{ok, reason?, base, draftId, slug, title, category, source, listing,
 *            orientation, current: {poster, room}, anchorable}}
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
    current: { poster: refOf(images, keyFor('poster')), room: refOf(images, keyFor('room')) },
    /* Mockups are inserted after images[_key=="listing"]; a product whose
       images have no such key cannot be patched safely (upload.mjs refuses
       the same). */
    anchorable: images.some((im) => im?._key === 'listing'),
  };
}

function defaultRun(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

/** Render both mockups for one plan into <dir>/<slug>/. */
export function renderPlan(plan, dir, { run = defaultRun, roomPlate }) {
  fs.mkdirSync(path.join(dir, plan.slug), { recursive: true });
  const files = {}, problems = [];
  const poster = run('python', [path.join(REPO, 'tools/mockup/render.py'), '--slug', plan.slug, '--scenes', 'poster',
    '--out', dir, '--force', ...(plan.source === 'draft listing' ? ['--from-draft'] : [])]);
  const pf = path.join(dir, plan.slug, 'poster.jpg');
  if (poster.status === 0 && fs.existsSync(pf) && /poster\.jpg/.test(poster.out)) files.poster = pf;
  else problems.push(`poster did not render: ${poster.out.split('\n').slice(-2).join(' ')}`);
  const rf = path.join(dir, plan.slug, `${plan.slug}-room.jpg`);
  const room = run('python', [path.join(REPO, 'tools/mockup/room.py'), '--plate', roomPlate, '--art', cdnUrl(plan.listing), '--out', rf]);
  if (room.status === 0 && fs.existsSync(rf)) files.room = rf;
  else problems.push(`room did not render: ${room.out.replace(/^\s*REFUSED:\s*/, '')}`);
  return { files, problems };
}

/** One row per product: listing | poster | room, captioned. */
export async function contactSheet(rows, outFile) {
  const sharp = require('sharp');
  const W = 1500, cellH = 300, pad = 16, cap = 44;
  const layers = [];
  let y = pad;
  for (const r of rows) {
    const cells = [r.listingFile, r.files.poster, r.files.room];
    let x = pad;
    for (const f of cells) {
      const w = f === r.listingFile ? 220 : 590;
      if (f && fs.existsSync(f)) layers.push({ input: await sharp(f).resize(w, cellH, { fit: 'contain', background: '#222' }).jpeg().toBuffer(), left: x, top: y });
      x += w + pad;
    }
    const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const label = `${r.title} — ${r.orientation}, from the ${r.source}${r.problems.length ? ` — ${r.problems.join('; ')}` : ''}`;
    layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${cap}"><text x="${pad}" y="28" font-family="Arial" font-size="20" font-weight="700" fill="${r.problems.length ? '#c00' : '#111'}">${esc(label).slice(0, 150)}</text></svg>`), left: 0, top: y + cellH + 4 });
    y += cellH + cap + pad;
  }
  await sharp({ create: { width: W, height: Math.max(y, 100), channels: 3, background: '#f4f1ea' } }).composite(layers).jpeg({ quality: 85 }).toFile(outFile);
  return outFile;
}

const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);

export async function main(argv = process.argv.slice(2), { client = null, run = defaultRun, log = console.log, fetchImpl = fetch, docsRoot = DOCS_ROOT } = {}) {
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

  /* Reference room plates, read once per orientation. */
  const refPlates = {};
  for (const o of Object.keys(REFERENCE_ROOM)) {
    const ref = await sanity.fetch('*[_type == "product" && slug.current == $s && !(_id in path("drafts.**"))][0].images[_key == "mockup-room"][0].asset._ref', { s: REFERENCE_ROOM[o] });
    refPlates[o] = cdnUrl(ref);
  }

  const stamp = stampNow();
  log(`\n  ${plans.length} product(s)${apply ? '' : '  — PREVIEW: renders and a contact sheet, nothing sent'}`);
  const results = [];
  const byFolder = new Map();
  for (const p of plans) {
    if (!p.ok) { log(`  ${p.title || p.base}: SKIPPED — ${p.reason}`); results.push({ ...p, result: 'skipped' }); continue; }
    const dir = out ? path.resolve(out) : path.join(docsRoot, CATEGORY_FOLDER[p.category], '_mockups', stamp);
    const plate = cdnUrl(p.current.room) || refPlates[p.orientation];
    const { files, problems } = renderPlan(p, dir, { run, roomPlate: plate });
    /* The listing itself, for the sheet. */
    const listingFile = path.join(dir, p.slug, 'listing.jpg');
    try {
      const res = await fetchImpl(`${cdnUrl(p.listing)}?w=600`);
      if (res.ok) fs.writeFileSync(listingFile, Buffer.from(await res.arrayBuffer()));
    } catch { /* the sheet just has no listing thumbnail */ }
    const row = { ...p, dir, files, problems, listingFile, plateFrom: p.current.room ? 'its own room mockup' : `${REFERENCE_ROOM[p.orientation]}'s room mockup` };
    log(`  ${p.title} (${p.category.replace('comic-book-', '')}, ${p.orientation}) from the ${p.source}; room plate: ${row.plateFrom}`);
    log(`    poster ${files.poster ? 'rendered' : 'FAILED'} · room ${files.room ? 'rendered' : 'FAILED'}`
      + `   now on the draft: poster ${p.current.poster ? 'yes' : 'none'}, room ${p.current.room ? 'yes' : 'none'}`);
    for (const pr of problems) log(`    ! ${pr}`);
    if (!byFolder.has(dir)) byFolder.set(dir, []);
    byFolder.get(dir).push(row);
    results.push(row);
  }
  for (const [dir, rows] of byFolder) {
    const sheet = await contactSheet(rows, path.join(dir, 'contact-sheet.jpg'));
    log(`\n  contact sheet: ${sheet}`);
    fs.writeFileSync(path.join(dir, 'mockups-run.json'), JSON.stringify(rows.map(({ problems, files, ...r }) => ({ ...r, files, problems })), null, 1));
  }
  if (!apply) { log('\n  preview: nothing uploaded, nothing patched. --apply to write the drafts.\n'); return { exitCode: results.some((r) => r.problems?.length) ? 1 : 0, results }; }

  /* ---- apply ---- */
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

export { altFor };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((r) => process.exit(r.exitCode), (e) => { console.error(`  failed: ${e.message}`); process.exit(1); });
}
