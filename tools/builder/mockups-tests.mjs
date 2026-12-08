/**
 * tools/builder/mockups.mjs against a stubbed Sanity and stubbed renderers.
 *
 *   node tools/builder/mockups-tests.mjs
 *
 * No network, no Python: render.py and room.py are replaced by a stub that
 * writes a small JPEG where each would, and Sanity by an in-memory client that
 * records every write.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs, idsFromCsv, orientationOf, planFor, main, REFERENCE_ROOM, CATEGORY_FOLDER } from './mockups.mjs';

const require = createRequire(new URL('../../package.json', import.meta.url));
const sharp = require('sharp');
let pass = 0, fail = 0;
const ok = (c, l, e = '') => {
  if (c) { pass++; console.log(`  PASS  ${l}${e !== '' ? ' — ' + e : ''}`); }
  else { fail++; console.log(`  FAIL  ${l}${e !== '' ? ' — ' + e : ''}`); }
};
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re ? re.test(e.message) : true; } };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mockups-tests-'));

const img = (key, ref) => ({ _type: 'image', _key: key, asset: { _type: 'reference', _ref: ref }, alt: 'x' });
const P = 'image-aaaa-1333x2000-jpg', L = 'image-bbbb-2000x1333-jpg', OLDL = 'image-cccc-1153x1745-jpg';
const POSTER = 'image-dddd-2000x1333-jpg', ROOM = 'image-eeee-2528x1696-jpg';

console.log('\n1. arguments and sheets');
ok(parseArgs(['--id', 'A,B', '--id', 'C']).ids.join() === 'A,B,C' && !parseArgs(['--id', 'A']).apply, 'ids repeat or comma-separate; preview is the default');
ok(parseArgs(['--csv', 'x.csv', '--apply']).apply, '--apply');
ok(throws(() => parseArgs([]), /--id .* or --csv/), 'nothing to do is refused');
const csvFile = path.join(TMP, 'Sheet.csv');
fs.writeFileSync(csvFile, 'Subject,Slug,Product ID\nDel Boy,del-boy,PJ41\nBen Stokes,ben-stokes,\nNobody,nobody,\nDup,del-boy-2,PJ41\n');
fs.writeFileSync(path.join(TMP, 'Sheet.ids.csv'), 'Slug,Product ID,Title,Created\nben-stokes,studio-ben,Ben Stokes,2026-12-08\n');
const fromCsv = idsFromCsv(csvFile);
ok(fromCsv.ids.join() === 'PJ41,studio-ben', 'a sheet: its Product IDs, and the id compose recorded for a blank one (once each)', fromCsv.ids.join());
ok(fromCsv.missing.join() === 'nobody', 'a row with neither is reported');

console.log('\n2. which artwork, which scenes');
ok(orientationOf(P) === 'portrait' && orientationOf(L) === 'landscape', 'orientation from the listing\'s own size');
const draft = { _id: 'drafts.X', _rev: 'r9', title: 'X', slug: { current: 'x' }, category: 'comic-book-covers', images: [img('listing', P), img('mockup-poster', POSTER), img('mockup-room', ROOM)] };
const pub = { _id: 'X', _rev: 'p1', title: 'X', slug: { current: 'x' }, category: 'comic-book-covers', images: [img('img-1', OLDL), img('mockup-poster', POSTER)] };
const a = planFor('X', draft, pub);
ok(a.ok && a.listing === P && a.source === 'draft listing' && a.slug === 'x', 'the DRAFT\'s listing first');
ok(a.current.poster === POSTER && a.current.room === ROOM && a.anchorable, 'and what the draft carries now');
const b = planFor('X', null, { ...pub, images: [img('listing', L)] });
ok(b.source === 'published listing' && b.listing === L && b.orientation === 'landscape' && !b.hasDraft, 'no draft: the published listing');
const c = planFor('X', null, pub);
ok(c.source === 'published first image' && c.listing === OLDL && !c.anchorable, 'no listing key: its first image, and flagged as not patchable');
ok(!planFor('X', null, null).ok, 'no product: skipped');
ok(!planFor('X', { ...draft, category: 'personalised' }, null).ok && Object.keys(CATEGORY_FOLDER).length === 3, 'personalised products have no mockups');
ok(REFERENCE_ROOM.portrait && REFERENCE_ROOM.landscape, 'a reference room for each orientation');

/* A Sanity stub: documents by id, the two reference room mockups, assets that
   upload, and transactions that are recorded rather than applied. */
function stubSanity(docs) {
  const s = { docs: new Map(docs.map((d) => [d._id, d])), tx: [], uploads: [], fetches: [] };
  s.fetch = async (q, params) => {
    s.fetches.push(q);
    if (/\*\[_id in \$ids\]/.test(q)) return params.ids.map((i) => s.docs.get(i)).filter(Boolean);
    if (/slug\.current == \$s/.test(q)) return params.s === REFERENCE_ROOM.portrait ? 'image-1111-2528x1696-jpg' : 'image-2222-2528x1696-jpg';
    throw new Error(`unexpected query ${q}`);
  };
  s.assets = { upload: async (type, stream, opts) => { s.uploads.push(opts.filename); stream.destroy?.(); return { _id: `image-${(9000 + s.uploads.length).toString(16)}-2000x1333-jpg` }; } };
  s.transaction = () => {
    const ops = [];
    const t = {
      createIfNotExists: (d) => { ops.push({ createIfNotExists: d._id }); return t; },
      patch: (id, fn) => {
        const p = { id, calls: [] };
        const api = { ifRevisionId: (r) => { p.calls.push(['ifRevisionId', r]); return api; }, set: (o) => { p.calls.push(['set', Object.keys(o)[0]]); return api; },
          insert: (at, sel, items) => { p.calls.push(['insert', at, sel, items.map((i) => i._key).join()]); return api; } };
        fn(api); ops.push({ patch: p }); return t;
      },
      commit: async () => { s.tx.push(ops); return {}; },
    };
    return t;
  };
  return s;
}
const jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#d03030' } }).jpeg().toBuffer();
const runs = [];
const stubRun = (cmd, args) => {
  runs.push(args);
  if (args[0].endsWith('render.py')) {
    const out = args[args.indexOf('--out') + 1], slug = args[args.indexOf('--slug') + 1];
    fs.mkdirSync(path.join(out, slug), { recursive: true }); fs.writeFileSync(path.join(out, slug, 'poster.jpg'), jpeg);
    return { status: 0, out: 'poster.jpg 2000x1333' };
  }
  const f = args[args.indexOf('--out') + 1];
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, jpeg);
  return { status: 0, out: 'room: ok' };
};
const fetchImpl = async () => ({ ok: true, arrayBuffer: async () => jpeg });
const quiet = () => {};

const docs = [
  draft, pub,
  { _id: 'drafts.NEW', _rev: 'n1', title: 'New Icon', slug: { current: 'new-icon' }, category: 'comic-book-icons', images: [img('listing', L)] },
  { _id: 'PUBONLY', _rev: 'q1', title: 'Old Cover', slug: { current: 'old-cover' }, category: 'comic-book-covers', images: [img('listing', P), img('mockup-poster', POSTER)] },
  { _id: 'NOKEY', _rev: 'k1', title: 'No Key', slug: { current: 'no-key' }, category: 'comic-book-icons', images: [img('img-1', P)] },
];

console.log('\n3. preview');
{
  const s = stubSanity(docs);
  runs.length = 0;
  const docsRoot = path.join(TMP, 'docs');
  const r = await main(['--id', 'X', '--id', 'NEW', '--id', 'PUBONLY'], { client: s, run: stubRun, log: quiet, fetchImpl, docsRoot });
  ok(s.tx.length === 0 && s.uploads.length === 0, 'preview uploads nothing and patches nothing');
  const sheets = ['Comic Book Covers', 'Comic Icons'].map((f) => fs.readdirSync(path.join(docsRoot, f, '_mockups'))
    .map((d) => path.join(docsRoot, f, '_mockups', d, 'contact-sheet.jpg'))[0]);
  ok(sheets.every((f) => fs.existsSync(f)), 'a contact sheet in each category\'s dated _mockups folder', sheets.map((f) => path.relative(docsRoot, f)).join(' | '));
  const posterRuns = runs.filter((x) => x[0].endsWith('render.py'));
  ok(posterRuns.find((x) => x.includes('x')).includes('--from-draft') && !posterRuns.find((x) => x.includes('old-cover')).includes('--from-draft'),
    'render.py reads the draft where the listing came from the draft, the published document otherwise');
  const roomOf = (slug) => runs.find((x) => x[0].endsWith('room.py') && x.some((y) => String(y).includes(slug)));
  ok(roomOf('x')[roomOf('x').indexOf('--plate') + 1].includes('eeee-2528x1696'), 'room: a product\'s own room mockup is its plate');
  ok(roomOf('new-icon')[roomOf('new-icon').indexOf('--plate') + 1].includes('2222-2528x1696'), 'one with none: the landscape reference room');
  ok(roomOf('new-icon')[roomOf('new-icon').indexOf('--art') + 1].includes('bbbb-2000x1333'), 'and the art is its listing');
  ok(r.exitCode === 0, 'and the run is clean');
}

console.log('\n4. apply');
{
  const s = stubSanity(docs);
  const r = await main(['--id', 'X', '--id', 'NEW', '--id', 'PUBONLY', '--id', 'NOKEY', '--apply'], { client: s, run: stubRun, log: quiet, fetchImpl, docsRoot: path.join(TMP, 'docs2') });
  ok(s.uploads.length === 6 && s.uploads.filter((f) => f === 'poster.jpg').length === 3, 'two uploads per written product (poster.jpg, <slug>-room.jpg)', s.uploads.join(' '));
  const byId = (id) => s.tx.find((ops) => ops.some((o) => o.patch && o.patch.id === `drafts.${id}`));
  const tx = byId('X').map((o) => o.patch.calls);
  ok(tx.every((c) => c[0][0] === 'ifRevisionId' && c[0][1] === 'r9') && tx.every((c) => c[1][0] === 'set'), 'an existing draft\'s mockups are REPLACED in place, guarded by its revision');
  const tn = byId('NEW').map((o) => o.patch.calls);
  ok(tn[0].some((c) => c[0] === 'insert' && c[2] === 'images[_key=="listing"]' && c[3] === 'mockup-poster')
    && tn[1].some((c) => c[0] === 'insert' && c[2] === 'images[_key=="mockup-poster"]' && c[3] === 'mockup-room'),
  'missing mockups are INSERTED: poster after the listing, room after the poster');
  const tp = byId('PUBONLY');
  ok(tp[0].createIfNotExists === 'drafts.PUBONLY' && tp.slice(1).every((o) => o.patch.id === 'drafts.PUBONLY'), 'a published-only product gets its draft created, in the same transaction');
  ok(s.tx.flat().every((o) => o.createIfNotExists || String(o.patch.id).startsWith('drafts.')), 'every write is to a draft');
  ok(!s.fetches.some((q) => /publish/i.test(q)) && r.results.find((x) => x.base === 'NOKEY').result === 'refused', 'nothing published; a product with no listing key is refused, not patched somewhere plausible');
  ok(r.results.find((x) => x.base === 'NEW').written.room.includes('cdn.sanity.io'), 'the new image URLs are reported');
}
{
  const s = stubSanity(docs);
  const realFetch = s.fetch;
  let n = 0;
  s.fetch = async (q, params) => {
    const out = await realFetch(q, params);
    if (/\*\[_id in \$ids\]/.test(q) && ++n === 2) return out.map((d) => (d._id === 'drafts.NEW' ? { ...d, images: [img('listing', 'image-ffff-2000x1333-jpg')] } : d));
    return out;
  };
  const r = await main(['--id', 'NEW', '--apply'], { client: s, run: stubRun, log: quiet, fetchImpl, docsRoot: path.join(TMP, 'docs3') });
  ok(r.results[0].result === 'refused' && s.uploads.length === 0 && s.tx.length === 0, 'a listing that changed after the render: nothing uploaded or written');
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
