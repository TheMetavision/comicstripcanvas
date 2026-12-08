/**
 * The meta description copy, and the backfill that writes it.
 *
 *   node tools/builder/meta-copy-tests.mjs
 *
 * No network: the backfill is driven with a stub Sanity client.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { metaDescriptionFor, classifyMeta, lowestPrice, sizeCount, META_MAX, FREE_POSTAGE_FROM } from './meta-copy.mjs';
import { PRICES } from '../../netlify/functions/_shared/catalog.mjs';
import { COVER_TEMPLATES, ICON_TEMPLATES, STRIP_TEMPLATES } from './compose-lib.mjs';
import { planMeta, mutationsFor, main } from '../fix-meta-descriptions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (c, l, e = '') => {
  if (c) { pass++; console.log(`  PASS  ${l}${e !== '' ? ' — ' + e : ''}`); }
  else { fail++; console.log(`  FAIL  ${l}${e !== '' ? ' — ' + e : ''}`); }
};

const OLD = {
  cover: (t) => `${t} reimagined as a dramatic comic book cover star. Canvas print, framed print or poster in 3 sizes from £9.99. Made to order in the UK. Free P&P.`,
  icon: (t) => `${t} immortalised in bold comic book icon art. Pop culture canvas print, framed print or poster in 3 sizes from £9.99. Made to order in the UK. Free P&P.`,
  strip: (t) => `${t} — bold multi-panel comic strip wall art. Canvas print, framed print or poster in 3 sizes from £9.99. Made to order in the UK. Free P&P.`,
  personal: 'Personalised comic book cover made from your own photo. Build your layout online and see it instantly. Comic-styled canvas, framed print or poster. From £9.99. Made to order. Free UK P&P.',
};

console.log('\n1. what is true');
ok(lowestPrice() === Math.min(...Object.values(PRICES).flatMap((s) => Object.values(s))) && lowestPrice() === 9.99, 'from = the cheapest line checkout prices', String(lowestPrice()));
ok(Object.keys(PRICES).sort().join() === 'canvas-gallery,canvas-standard,poster' && sizeCount() === 3, 'checkout sells poster, standard canvas, gallery canvas, in 3 sizes');
const checkout = fs.readFileSync(path.join(HERE, '../../netlify/functions/checkout.mjs'), 'utf8');
ok(Number((/FREE_SHIPPING_THRESHOLD_PENCE\s*=\s*(\d+)/.exec(checkout) || [])[1]) === FREE_POSTAGE_FROM * 100, 'free UK postage from £50, as checkout charges it');

console.log('\n2. the copy');
const titles = ['Bob Marley', 'Butch Cassidy & The Sundance Kid', 'Lock Stock and Two Smoking Barrels', 'England 1966 — Kissing the Trophy', 'ET'];
const all = [];
for (const category of ['comic-book-covers', 'comic-book-icons', 'comic-book-strips']) for (const title of titles) all.push(metaDescriptionFor({ category, title }));
for (const slug of ['personalised-book-covers', 'personalised-icons', 'personalised-strips']) all.push(metaDescriptionFor({ category: 'personalised', title: 'x', slug, fee: 10 }));
ok(all.every((r) => r.text.length <= META_MAX), 'every description is under 160 characters, the longest titles included', Math.max(...all.map((r) => r.text.length)));
ok(all.every((r) => !/framed/i.test(r.text)), 'none offers a framed print');
ok(all.every((r) => /Free UK P&P over £50\./.test(r.text) && !/Free P&P\./.test(r.text)), 'postage: free over £50, never free flat');
ok(all.filter((r) => r.variant === 0).every((r) => /Poster print, standard canvas or gallery canvas in 3 sizes from £/.test(r.text)), 'the full wording names all three formats');
const bob = metaDescriptionFor({ category: 'comic-book-covers', title: 'Bob Marley' }).text;
ok(bob === 'Bob Marley reimagined as a dramatic comic book cover star. Poster print, standard canvas or gallery canvas in 3 sizes from £9.99. Free UK P&P over £50.', 'a cover', bob);
ok(/^Lock Stock and Two Smoking Barrels immortalised .* Poster, standard or gallery canvas in 3 sizes from £9\.99\./.test(metaDescriptionFor({ category: 'comic-book-icons', title: 'Lock Stock and Two Smoking Barrels' }).text),
  'a long title takes the shorter wording rather than being cut off');
const pc = metaDescriptionFor({ category: 'personalised', title: 'Your Photo as a Book Cover', slug: 'personalised-book-covers', fee: 10 }).text;
ok(/from £19\.99/.test(pc) && /^Your photo as a comic book cover\./.test(pc), 'personalised: from £9.99 plus its fee', pc);
ok(COVER_TEMPLATES.metaDescription('Bob Marley') === bob && ICON_TEMPLATES.metaDescription('Ben Stokes') === metaDescriptionFor({ category: 'comic-book-icons', title: 'Ben Stokes' }).text
  && STRIP_TEMPLATES.metaDescription('Taxi Driver') === metaDescriptionFor({ category: 'comic-book-strips', title: 'Taxi Driver' }).text,
  'compose-lib\'s templates give new products exactly the same wording');
ok(!/framed/i.test(COVER_TEMPLATES.description('X') + ICON_TEMPLATES.description('X') + STRIP_TEMPLATES.description('X')), 'and their descriptions offer no framed print either');

console.log('\n3. what counts as the old template');
ok(classifyMeta({ category: 'comic-book-covers', title: 'Bob Marley', md: OLD.cover('Bob Marley') }).kind === 'template', 'the old cover copy');
ok(classifyMeta({ category: 'comic-book-icons', title: 'Che Guevara', md: OLD.icon('Che Guevera') }).name === 'Che Guevera', 'the old copy under an earlier name: noted, with that name');
ok(classifyMeta({ category: 'comic-book-strips', title: 'Grease', md: '' }).kind === 'empty', 'empty');
ok(classifyMeta({ category: 'personalised', title: 'Your Photo as a Book Cover', md: OLD.personal }).kind === 'template', 'the three personalised products\' shared copy');
ok(classifyMeta({ category: 'comic-book-covers', title: 'Bob Marley', md: 'Bob Marley, hand-written for the launch.' }).kind === 'custom', 'anything else is custom');
ok(classifyMeta({ category: 'comic-book-covers', title: 'Bob Marley', md: OLD.icon('Bob Marley') }).kind === 'custom', 'another category\'s template on a cover is not taken for its own');

console.log('\n4. the plan');
const docs = [
  { _id: 'P1', _rev: 'r1', title: 'Bob Marley', category: 'comic-book-covers', md: OLD.cover('Bob Marley') },
  { _id: 'drafts.P1', _rev: 'r2', title: 'Bob Marley', category: 'comic-book-covers', md: OLD.cover('Bob Marley') },
  { _id: 'P2', _rev: 'r3', title: 'Che Guevara', category: 'comic-book-icons', md: OLD.icon('Che Guevera') },
  { _id: 'P3', _rev: 'r4', title: 'Studio Made', category: 'comic-book-icons', md: null },
  { _id: 'P4', _rev: 'r5', title: 'Hand Done', category: 'comic-book-strips', md: 'Somebody wrote this one.' },
  { _id: 'P5', _rev: 'r6', title: 'Your Photo as a Book Cover', category: 'personalised', slug: 'personalised-book-covers', fee: 10, md: OLD.personal },
];
const plan = planMeta(docs);
ok(plan.filter((r) => r.change).map((r) => r.id).join() === 'P1,drafts.P1,P2,P3,P5', 'old template, its draft, an earlier name, empty and personalised change');
ok(!plan.find((r) => r.id === 'P4').change, 'the hand-written one does not');
ok(planMeta(docs, { skipRenamed: true }).filter((r) => r.change).every((r) => r.id !== 'P2'), '--skip-renamed leaves the earlier-name one');
const muts = mutationsFor(plan);
ok(muts.every((m) => Object.keys(m).join() === 'patch' && m.patch.ifRevisionID) && muts.some((m) => m.patch.id === 'P1') && muts.some((m) => m.patch.id === 'drafts.P1'),
  'one plain patch per document under its own id (published stays published, draft stays draft), each with ifRevisionID');
ok(muts.every((m) => Object.keys(m.patch.set).join() === 'seo.metaDescription'), 'and nothing but seo.metaDescription is set');

console.log('\n5. dry run and apply, stub Sanity');
const stub = () => {
  const s = { writes: [], tx: [], fetch: async () => docs.map((d) => ({ ...d })) };
  s.transaction = () => { const t = { ops: [], patch(id, fn) { const p = { id, calls: [] }; const api = { ifRevisionId: (r) => { p.calls.push(['ifRevisionId', r]); return api; }, setIfMissing: (o) => { p.calls.push(['setIfMissing', o]); return api; }, set: (o) => { p.calls.push(['set', o]); return api; } }; fn(api); t.ops.push(p); return t; }, commit: async () => { s.tx.push(t.ops); } }; return t; };
  s.patch = () => { throw new Error('single patches not expected'); };
  return s;
};
const lines = [];
const dryStub = stub();
ok(await main(['--dry-run'], { client: dryStub, log: (x) => lines.push(String(x)) }) === 0 && dryStub.tx.length === 0, 'a dry run writes nothing');
const out = lines.join('\n');
ok(/before: .*framed print/.test(out) && /after:  Bob Marley reimagined .*Free UK P&P over £50\./.test(out), 'it prints before and after');
ok(/comic-book-covers\s+2\s+2/.test(out) && /ALL\s+6\s+5/.test(out), 'and the count per category', (out.match(/ALL.*/) || [''])[0]);
const before = new Set(fs.readdirSync(path.join(HERE, '..')));
const applyStub = stub();
const code = await main(['--apply'], { client: applyStub, log: () => {}, now: new Date('2026-12-08T12:00:00Z') });
const backups = fs.readdirSync(path.join(HERE, '..')).filter((f) => !before.has(f) && /^meta-backup-/.test(f));
ok(code === 0 && applyStub.tx.length === 1 && applyStub.tx[0].length === 5, 'apply sends the five patches, in one transaction', `${applyStub.tx.length} tx`);
ok(applyStub.tx[0].every((p) => p.calls[0][0] === 'ifRevisionId'), 'each guarded by its revision');
ok(backups.length === 1 && JSON.parse(fs.readFileSync(path.join(HERE, '..', backups[0]), 'utf8')).length === 5, 'and writes the backup first');
for (const b of backups) fs.unlinkSync(path.join(HERE, '..', b));
ok((await main([], { client: stub(), log: () => {} })) === 2, 'neither --dry-run nor --apply: refused');

console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
