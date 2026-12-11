/**
 * What the site says it sells, against what checkout sells.
 *
 *   node tools/builder/site-copy-tests.mjs
 *
 * Checkout prices three formats -- poster print, canvas on a standard frame,
 * canvas on a gallery frame (_shared/catalog.mjs PRICES) -- and charges postage
 * below £50 (checkout.mjs FREE_SHIPPING_THRESHOLD_PENCE). The site had offered
 * "framed prints" in sixteen places and, on every product page, "Free UK P&P"
 * with no threshold. Reads the source; no build needed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRICES } from '../../netlify/functions/_shared/catalog.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let pass = 0, fail = 0;
const ok = (c, l, e = '') => {
  if (c) { pass++; console.log(`  PASS  ${l}${e !== '' ? ' — ' + e : ''}`); }
  else { fail++; console.log(`  FAIL  ${l}${e !== '' ? ' — ' + e : ''}`); }
};
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : /\.(astro|ts|tsx|js|mjs|md|json)$/.test(e.name) ? [p] : [];
});
const SRC = walk(path.join(REPO, 'src'));
const rel = (p) => path.relative(REPO, p).replace(/\\/g, '/');
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');

console.log('\n1. what checkout sells');
ok(Object.keys(PRICES).sort().join() === 'canvas-gallery,canvas-standard,poster', 'poster, standard canvas, gallery canvas -- and no framed print');
const threshold = Number((/FREE_SHIPPING_THRESHOLD_PENCE\s*=\s*(\d+)/.exec(read('netlify/functions/checkout.mjs')) || [])[1]);
ok(threshold === 5000, 'free postage from £50', String(threshold));

console.log('\n2. no framed prints');
const framed = SRC.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').map((l, i) => [f, i + 1, l]))
  .filter(([, , l]) => /framed print/i.test(l));
ok(framed.length === 0, 'nothing in src/ offers a "framed print"', framed.map(([f, n]) => `${rel(f)}:${n}`).join(', '));

console.log('\n3. free postage always says from £50');
/* The basket's two messages are computed against the threshold and only shown
   on the right side of it: "Add £X more for FREE UK P&P" and "You've unlocked
   FREE UK P&P". Every other claim must state the £50 itself. */
const COMPUTED = /Add £[\d.${}A-Za-z()]+ more for FREE UK P&(amp;)?P|unlocked FREE UK P&P/;
const free = SRC.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').map((l, i) => [f, i + 1, l]))
  .filter(([, , l]) => /free (uk )?p&(amp;)?p/i.test(l) && !/^\s*(\/\/|\*)/.test(l));
const bare = free.filter(([, , l]) => !/£\s?50/.test(l) && !COMPUTED.test(l));
ok(free.length > 10, 'the claims were found', `${free.length} lines`);
ok(bare.length === 0, 'every one states the £50 threshold (or is the basket\'s own computed message)',
  bare.map(([f, n, l]) => `${rel(f)}:${n} ${l.trim().slice(0, 60)}`).join(' | '));
ok(/text: 'Free UK P&P over £50'/.test(read('src/pages/store/[slug].astro')), 'the product page badge says over £50');

console.log('\n4. the pages that were changed');
const PAGES = ['src/pages/index.astro', 'src/pages/services.astro', 'src/pages/store/index.astro',
  'src/pages/store/comic-book-covers.astro', 'src/pages/store/comic-book-icons.astro', 'src/pages/store/comic-book-strips.astro'];
for (const p of PAGES) {
  const s = read(p);
  ok(/poster print/i.test(s) && /gallery canvas/i.test(s) && /standard (& |and )?(gallery )?canvas/i.test(s), `${p.replace('src/pages/', '')} names the three formats`);
}
const metas = SRC.filter((f) => f.endsWith('.astro')).map((f) => [f, (/^\s*description="([^"]+)"/m.exec(fs.readFileSync(f, 'utf8')) || [])[1]]).filter(([, d]) => d);
const long = metas.filter(([, d]) => d.length >= 160);
ok(metas.length > 15 && long.length === 0, 'every page\'s meta description is under 160 characters',
  long.map(([f, d]) => `${rel(f)} ${d.length}`).join(', ') || `${metas.length} pages, longest ${Math.max(...metas.map(([, d]) => d.length))}`);
for (const p of ['src/pages/store/comic-book-covers.astro', 'src/pages/store/comic-book-icons.astro', 'src/pages/store/comic-book-strips.astro']) {
  const s = read(p);
  const meta = (/^\s*description="([^"]+)"/m.exec(s) || [])[1];
  const ld = (/"description":\s*"([^"]+)"/.exec(s) || [])[1];
  ok(meta && meta === ld, `${p.replace('src/pages/store/', '')}: structured data says what the meta says`);
}
ok(/<description>Bold pop culture wall art\. Poster prints, standard canvas and gallery canvas in comic book style\.<\/description>/.test(read('src/pages/feeds/google-shopping.xml.ts')),
  'the Google Shopping feed\'s channel description');

console.log('\n5. the personalised page\'s "from"');
{
  const { summariseFees, personalisedFrom, personalisedPageMeta } = await import('../../src/lib/personalisation-fee.ts');
  const page = read('src/pages/store/personalised.astro');
  ok(/description=\{personalisedPageMeta\(fees, PRICES\)\}/.test(page) && /import \{ PRICES \} from '[./]+netlify\/functions\/_shared\/catalog\.mjs'/.test(page),
    'the meta description is worked out from checkout\'s price table and the fees, not written in');
  ok(!/description="[^"]*£9\.99/.test(page), 'and no longer says a plain £9.99');
  const fees = (a, b, c) => summariseFees([
    { slug: 'personalised-book-covers', personalisationFee: a },
    { slug: 'personalised-icons', personalisationFee: b },
    { slug: 'personalised-strips', personalisationFee: c },
  ]);
  const base = Math.min(...Object.values(PRICES).flatMap((s) => Object.values(s)));
  const live = personalisedPageMeta(fees(10, 10, 10), PRICES);
  ok(/ from £19\.99\. /.test(live) && live.length < 160, 'with the £10 fee: from £19.99 (£9.99 + £10), under 160', `${live.length}: ${live}`);
  ok(Math.round(personalisedFrom(fees(12, 10, 15), PRICES) * 100) === Math.round((base + 10) * 100), 'fees that differ: the lowest of them');
  ok(personalisedFrom(fees(10, 10, 10), { poster: { small: 11.49 }, 'canvas-standard': { small: 20 } }) === 21.49, 'the base follows the price table');
  ok(personalisedPageMeta(fees(99.99, 99.99, 99.99), PRICES).length < 160, 'and stays under 160 whatever the fee');

  /* The three product cards' badges: each design's own fee on the base. */
  const { personalisedCardFrom } = await import('../../src/lib/personalisation-fee.ts');
  ok(/priceLabel=\{personalisedCardFrom\(fees, PRICES, product\.slug\)\}/.test(page), 'the card badge is worked out per design');
  ok(!/>From £[\d.]+</.test(page), 'and no card badge has a price written in');
  const today = fees(10, 10, 10);
  ok(['personalised-book-covers', 'personalised-icons', 'personalised-strips'].every((s) => personalisedCardFrom(today, PRICES, s) === 'From £19.99'),
    'with the £10 fee every card says From £19.99');
  const split = fees(10, 12, 15);
  ok(personalisedCardFrom(split, PRICES, 'personalised-book-covers') === 'From £19.99'
    && personalisedCardFrom(split, PRICES, 'personalised-icons') === 'From £21.99'
    && personalisedCardFrom(split, PRICES, 'personalised-strips') === 'From £24.99', 'fees that differ: each card its own design\'s fee');
  ok(personalisedCardFrom(split, PRICES, 'not-a-design') === 'From £19.99', 'a design the fees do not name: the lowest fee, never the bare base');
}

console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
