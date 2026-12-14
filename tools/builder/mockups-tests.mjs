/**
 * tools/builder/mockups.mjs and mockup-print.mjs against a stubbed Sanity and
 * stubbed renderers.
 *
 *   node tools/builder/mockups-tests.mjs
 *
 * No network, no Python, no Blobs: render.py and canvas.py are replaced by a
 * stub that writes a small JPEG where each would (canvas.py's also prints its
 * check report), the print files by a stub that records which route made them,
 * and Sanity by an in-memory client that records every write.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs, idsFromCsv, orientationOf, planFor, main, CATEGORY_FOLDER, SCENES, fileUrl } from './mockups.mjs';
import { iconBoxRects, captionBoxesOnSides, printRouteFor, canvasJob, bandFor, SHOT_FACES } from './mockup-print.mjs';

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
ok(parseArgs(['--id', 'A', '--out', 'D:/x']).out === 'D:/x', '--out');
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
ok(SCENES.join() === 'poster,room,studio', 'three shots, in the order they sit after the listing');
ok(planFor('X', { ...draft, classicSceneId: 'studio-1', printFile: { asset: { _ref: 'file-abc-png' } }, edgeColour: '#123456' }, null).sceneId === 'studio-1'
  && planFor('X', { ...draft, printFile: { asset: { _ref: 'file-abc-png' } } }, null).printUrl === fileUrl('file-abc-png')
  && planFor('X', draft, null).wrapMode === 'mirror' && planFor('X', { ...draft, wrapMode: 'solid' }, null).wrapMode === 'solid',
'the print route\'s inputs: scene id, print master, wrapMode (mirror unless it says solid)');

console.log('\n2b. the print (mockup-print.mjs)');
{
  const st = await bandFor('standard'), ga = await bandFor('gallery');
  ok(st.wrapPx === 450 && Math.abs(st.depthPx - 18 / 25.4 * 300) < 1e-9, 'standard: 1.5in wrap from WRAP, 18 mm side', `${st.wrapPx} / ${st.depthPx.toFixed(1)}`);
  ok(ga.wrapPx === 750 && Math.abs(ga.depthPx - 38 / 25.4 * 300) < 1e-9, 'gallery: 2.5in wrap, 38 mm side', `${ga.wrapPx} / ${ga.depthPx.toFixed(1)}`);
  let threw = false; try { await bandFor('poster'); } catch { threw = true; }
  ok(threw, 'a poster has no side to show');
  ok(printRouteFor({ classicSceneId: 's' }, { hasScene: true }).route === 'scene'
    && printRouteFor({ classicSceneId: 's', printUrl: 'u' }, { hasScene: false }).masterSource === 'printFile'
    && printRouteFor({}, { hasScene: false }).masterSource === 'listing', 'route: scene, else print master, else the listing (flagged)');
  ok(SHOT_FACES.studio['standard-18mm'] === 'standard' && SHOT_FACES.studio['premium-gallery-38mm'] === 'gallery' && SHOT_FACES.room.room === 'standard',
    'studio: Standard in the 18mm slot, Premium Gallery in the 38mm slot; the room is Standard');
  const job = canvasJob('studio', 'portrait', { standard: { file: 's.png', wrapPx: 450, depthPx: 212.6 }, gallery: { file: 'g.png', wrapPx: 750, depthPx: 448.8 } }, 'o.jpg', 'c');
  ok(job.scene === 'studio-portrait' && job.faces['standard-18mm'].print === 's.png' && job.faces['premium-gallery-38mm'].depthPx === 448.8 && job.crops === 'c', 'the canvas.py job');

  const box = (x, y, k) => `<g transform="translate(${x},${y}) scale(${k})"><path d="M0,0 L100,0 L100,40 L0,40 Z"/><path d="M4,4 L104,4 L104,44 L4,44 Z"/></g>`;
  const recipe = { template: 'icon-portrait', canvas: { width: 2000, height: 3000 }, boxes: [{ id: 'quote' }, { id: 'name' }] };
  const r = iconBoxRects(`<svg>${box(100, 2500, 2)}${box(300, 2700, 1)}</svg>`, recipe);
  ok(r.length === 2 && r[0].left === 100 && r[0].right === 308 && r[1].bottom === 2744, 'caption boxes measured through their transform', JSON.stringify(r[0]));
  ok(iconBoxRects(`<svg>${box(100, 2500, 2)}</svg>`, recipe) === null, 'box groups that do not match the recipe: no answer, not a guess');
  const inside = await captionBoxesOnSides({ svg: `<svg>${box(100, 2500, 2)}${box(300, 2700, 1)}</svg>`, recipe });
  ok(inside.ok && inside.checked === 2, 'boxes on the face pass, for both finishes');
  const off = await captionBoxesOnSides({ svg: `<svg>${box(1900, 2500, 2)}${box(300, 2700, 1)}</svg>`, recipe });
  ok(!off.ok && off.outside.some((o) => o.id === 'quote' && o.past.right > 0) && off.outside.length === 2, 'a box running off the face is caught for both finishes', JSON.stringify(off.outside[0]));
  ok((await captionBoxesOnSides({ svg: '<svg/>', recipe: { template: 'cover' } })).reason === 'not an icon', 'only icons have caption boxes to check');
}

/* A Sanity stub: documents by id, assets that upload, and transactions that are
   recorded rather than applied. */
function stubSanity(docs) {
  const s = { docs: new Map(docs.map((d) => [d._id, d])), tx: [], uploads: [], fetches: [] };
  s.fetch = async (q, params) => {
    s.fetches.push(q);
    if (/\*\[_id in \$ids\]/.test(q)) return params.ids.map((i) => s.docs.get(i)).filter(Boolean);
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
let failScene = null;
const stubRun = (cmd, args) => {
  runs.push(args);
  if (args[0].endsWith('render.py')) {
    const out = args[args.indexOf('--out') + 1], slug = args[args.indexOf('--slug') + 1];
    fs.mkdirSync(path.join(out, slug), { recursive: true }); fs.writeFileSync(path.join(out, slug, 'poster.jpg'), jpeg);
    return { status: 0, out: 'poster.jpg 2000x1333' };
  }
  const job = JSON.parse(fs.readFileSync(args[args.indexOf('--spec') + 1], 'utf8'));
  const failed = failScene && job.out.includes(failScene);
  if (!failed) fs.writeFileSync(job.out, jpeg);
  const checks = ['junctions', 'outside', 'aa', 'covered'].map((n) => ({ name: n, ok: !(failed && n === 'aa'), ...(failed && n === 'aa' ? { bad: ['x side outer residual 0.68'] } : {}) }));
  const report = { scene: job.scene, out: job.out, ok: !failed, checks, crops: job.crops ? { corner: job.out, side: job.out } : {}, faces: job.faces };
  const line = JSON.stringify(report);
  return { status: failed ? 1 : 0, out: line, stdout: line };
};
const fetchImpl = async () => ({ ok: true, arrayBuffer: async () => jpeg });
const quiet = () => {};
const made = [];
const makePrints = async (source, { dir }) => {
  made.push(source.route === 'scene' ? 'scene' : `master:${source.wrapMode}:${source.master.length}`);
  fs.mkdirSync(dir, { recursive: true });
  return { standard: { file: path.join(dir, 's.png'), wrapPx: 450, depthPx: 212.6 }, gallery: { file: path.join(dir, 'g.png'), wrapPx: 750, depthPx: 448.8 } };
};
const ICON_SVG = '<svg><g transform="translate(100,100) scale(1)"><path d="M0,0 L10,0 L10,10 Z"/></g></svg>';
const loadScene = async (store, id) => (id === 'missing' ? null
  : id === 'bad-icon' ? { svg: '<svg><g transform="translate(1990,100) scale(1)"><path d="M0,0 L100,0 L100,10 Z"/></g></svg>', recipe: { template: 'icon-portrait', canvas: { width: 2000, height: 3000 }, boxes: [{ id: 'q' }] }, images: {} }
  : { svg: ICON_SVG, recipe: { template: 'icon-portrait', canvas: { width: 2000, height: 3000 }, boxes: [{ id: 'q' }] }, images: {} });
const deps = (extra = {}) => ({ run: stubRun, log: quiet, fetchImpl, makePrints, loadScene, store: {}, origin: 'http://stub', ...extra });

const docs = [
  { ...draft, classicSceneId: 'studio-X' }, pub,
  { _id: 'drafts.NEW', _rev: 'n1', title: 'New Icon', slug: { current: 'new-icon' }, category: 'comic-book-icons', images: [img('listing', L)], classicSceneId: 'studio-NEW' },
  { _id: 'PUBONLY', _rev: 'q1', title: 'Old Cover', slug: { current: 'old-cover' }, category: 'comic-book-covers', images: [img('listing', P), img('mockup-poster', POSTER)] },
  { _id: 'NOKEY', _rev: 'k1', title: 'No Key', slug: { current: 'no-key' }, category: 'comic-book-icons', images: [img('img-1', P)], classicSceneId: 'studio-NOKEY' },
  { _id: 'GONE', _rev: 'g1', title: 'Gone Scene', slug: { current: 'gone' }, category: 'comic-book-covers', images: [img('listing', P)], classicSceneId: 'missing' },
  { _id: 'BADICON', _rev: 'b1', title: 'Bad Icon', slug: { current: 'bad-icon' }, category: 'comic-book-icons', images: [img('listing', P)], classicSceneId: 'bad-icon' },
];

console.log('\n3. preview');
{
  const s = stubSanity(docs);
  runs.length = 0; made.length = 0;
  const docsRoot = path.join(TMP, 'docs');
  const r = await main(['--id', 'X', '--id', 'NEW', '--id', 'PUBONLY'], { client: s, docsRoot, ...deps() });
  ok(s.tx.length === 0 && s.uploads.length === 0, 'preview uploads nothing and patches nothing');
  const sheets = ['Comic Book Covers', 'Comic Icons'].map((f) => fs.readdirSync(path.join(docsRoot, f, '_mockups'))
    .map((d) => path.join(docsRoot, f, '_mockups', d, 'contact-sheet.jpg'))[0]);
  ok(sheets.every((f) => fs.existsSync(f)), 'a contact sheet in each category\'s dated _mockups folder', sheets.map((f) => path.relative(docsRoot, f)).join(' | '));
  const posterRuns = runs.filter((x) => x[0].endsWith('render.py'));
  ok(posterRuns.find((x) => x.includes('x')).includes('--from-draft') && !posterRuns.find((x) => x.includes('old-cover')).includes('--from-draft'),
    'render.py reads the draft where the listing came from the draft, the published document otherwise');
  const canvasRuns = runs.filter((x) => x[0].endsWith('canvas.py')).map((x) => JSON.parse(fs.readFileSync(x[x.indexOf('--spec') + 1], 'utf8')));
  ok(canvasRuns.length === 6 && canvasRuns.filter((j) => j.scene.startsWith('room-')).length === 3 && canvasRuns.filter((j) => j.scene.startsWith('studio-')).length === 3,
    'room and studio for each product, through canvas.py');
  ok(canvasRuns.find((j) => j.out.includes('new-icon') && j.scene.startsWith('studio')).scene === 'studio-landscape'
    && canvasRuns.find((j) => j.out.includes(`${path.sep}x-room`)).scene === 'room-portrait', 'the scene follows the artwork\'s orientation');
  ok(made.join() === 'scene,scene,master:mirror:' + jpeg.length, 'prints: the studio scene where there is one; a product with none, fitFlatMaster (mirror) from its listing', made.join());
  ok(r.results.find((x) => x.base === 'PUBONLY').route === 'master (listing)', 'and that is reported');
  ok(r.exitCode === 0 && r.results.every((x) => SCENES.every((sc) => x.files[sc])), 'and the run is clean, three shots each');
}
{
  const s = stubSanity(docs);
  const r = await main(['--id', 'GONE', '--id', 'BADICON'], { client: s, docsRoot: path.join(TMP, 'docs-skip'), ...deps() });
  const gone = r.results.find((x) => x.base === 'GONE'), bad = r.results.find((x) => x.base === 'BADICON');
  ok(gone.files.poster && !gone.files.room && /not in the store/.test(gone.problems.join()), 'a scene that is missing: room and studio skipped and reported, no stand-in colour');
  ok(!bad.files.room && /caption box would show on a side/.test(bad.problems.join()), 'an icon whose caption box would reach a side is refused');
  ok(r.exitCode === 1, 'and the run says so');
}
{
  const s = stubSanity(docs);
  failScene = 'x-studio';
  const r = await main(['--id', 'X', '--apply'], { client: s, docsRoot: path.join(TMP, 'docs-fail'), ...deps() });
  failScene = null;
  const x = r.results[0];
  ok(!x.files.studio && x.files.room && /studio-portrait FAILED aa/.test(x.problems.join()), 'a render that fails a check is not kept', x.problems.join());
  ok(s.uploads.length === 0 && s.tx.length === 0 && r.exitCode === 1, 'and with --apply nothing of that product is uploaded or written');
}

console.log('\n4. apply');
{
  const s = stubSanity(docs);
  const r = await main(['--id', 'X', '--id', 'NEW', '--id', 'PUBONLY', '--id', 'NOKEY', '--apply'], { client: s, docsRoot: path.join(TMP, 'docs2'), ...deps() });
  ok(s.uploads.length === 9 && s.uploads.filter((f) => f === 'poster.jpg').length === 3, 'three uploads per written product (poster, room, studio)', s.uploads.join(' '));
  const byId = (id) => s.tx.find((ops) => ops.some((o) => o.patch && o.patch.id === `drafts.${id}`));
  const tx = byId('X').map((o) => o.patch.calls);
  ok(tx.every((c) => c[0][0] === 'ifRevisionId' && c[0][1] === 'r9'), 'an existing draft is patched guarded by its revision');
  ok(tx.some((c) => c[1][0] === 'set') && tx.some((c) => c.some((y) => y[0] === 'insert' && y[2] === 'images[_key=="mockup-room"]' && y[3] === 'mockup-studio')),
    'its poster and room REPLACED in place, the studio INSERTED after the room');
  const tn = byId('NEW').map((o) => o.patch.calls);
  ok(tn[0].some((c) => c[0] === 'insert' && c[2] === 'images[_key=="listing"]' && c[3] === 'mockup-poster')
    && tn[1].some((c) => c[0] === 'insert' && c[2] === 'images[_key=="mockup-poster"]' && c[3] === 'mockup-room')
    && tn[2].some((c) => c[0] === 'insert' && c[2] === 'images[_key=="mockup-room"]' && c[3] === 'mockup-studio'),
  'missing mockups are INSERTED in order: poster after the listing, room after the poster, studio after the room');
  const tp = byId('PUBONLY');
  ok(tp[0].createIfNotExists === 'drafts.PUBONLY' && tp.slice(1).every((o) => o.patch.id === 'drafts.PUBONLY'), 'a published-only product gets its draft created, in the same transaction');
  ok(s.tx.flat().every((o) => o.createIfNotExists || String(o.patch.id).startsWith('drafts.')), 'every write is to a draft');
  ok(!s.fetches.some((q) => /publish/i.test(q)) && r.results.find((x) => x.base === 'NOKEY').result === 'refused', 'nothing published; a product with no listing key is refused, not patched somewhere plausible');
  ok(Object.keys(r.results.find((x) => x.base === 'NEW').written).join() === 'poster,room,studio'
    && r.results.find((x) => x.base === 'NEW').written.studio.includes('cdn.sanity.io'), 'the new image URLs are reported');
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
  const r = await main(['--id', 'NEW', '--apply'], { client: s, docsRoot: path.join(TMP, 'docs3'), ...deps() });
  ok(r.results[0].result === 'refused' && s.uploads.length === 0 && s.tx.length === 0, 'a listing that changed after the render: nothing uploaded or written');
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
