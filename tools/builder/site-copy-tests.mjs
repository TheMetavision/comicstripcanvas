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

console.log('\n6. covers are Classic only: no style choice, no full bleed, anywhere a customer looks');
{
  const pages = ['src/pages/store/[slug].astro', 'src/pages/store/[slug]/customise.astro', 'src/pages/store/comic-book-covers.astro',
    'src/pages/store/personalised.astro', 'src/pages/personalise.astro', 'src/pages/services.astro', 'src/pages/index.astro',
    'src/components/ProductBuilder.astro'];
  /* Customer-facing text only: comments are allowed to say what was removed. */
  const visible = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\/.*$/gm, '');
  const hits = pages.filter((f) => /two styles|full[ -]?bleed|both styles|for scenes/i.test(visible(read(f))));
  ok(!hits.length, 'no "two styles" / "Full bleed" wording on any page or in the builder', hits.join(', ') || 'none');
  const prod = read('src/pages/store/[slug].astro');
  ok(!/style-btn|hasStyleChoice|styleImages|fullBleed\b(?!` slot)/.test(visible(prod)) && !/artworkStyle:/.test(prod),
    'the product page has no Style selector, no full-bleed image, and sends no artworkStyle (Classic)');
  ok(/const canCustomise = !product\.isPersonalised && !!product\.classicSceneId;/.test(prod), 'and offers Customise only on a Classic design');
  const cust = read('src/pages/store/[slug]/customise.astro');
  ok(/defined\(classicSceneId\)\]/.test(cust) && !/fullBleed/.test(visible(cust)), 'the customise pages exist for Classic designs only');
  const pb = read('src/scripts/product-builder.js');
  ok(/cover: \['cover'\],/.test(pb) && /const CUSTOMISE_STYLE = 'classic';/.test(pb) && /const openStyle = 'classic';/.test(pb) && /const replaceStyle = 'classic';/.test(pb),
    'the builder offers one cover, customises, opens and replaces Classic only');
  ok(!/SWITCH_HINT = \{[^}]*'cover-fullbleed'/.test(pb) && !/id="(openStyle|replaceStyle|switchHint)"/.test(read('src/components/ProductBuilder.astro')),
    'no full-bleed tooltip, hint or studio Style row');
  ok(/const SHOPPER = \(MODE === 'customer' && !ADMIN\) \|\| CUSTOMISE;/.test(pb) && /vRow\.hidden = SHOPPER \|\|/.test(pb)
    && /on\('variantStyled', 'click', \(\) => \{ if \(!SHOPPER\) showVariant/.test(pb),
    'a customer (building or customising) has no Cutout / Full picture toggle; the studio and admin editor keep it');
  ok(/const useCutout = variant === 'cutout' && \(MODE === 'studio' \|\| !!s\.cutoutUrl\);/.test(pb),
    'and a cutout that never arrives still falls back to the full styled picture, by itself');
  ok(/TEMPLATES\['cover-fullbleed'\]/.test(pb), 'the full-bleed template is kept only to open and print a scene drawn on it before');
  ok(!/fullBleed \{/.test(read('src/lib/queries.ts')), 'the product query no longer reads the full-bleed slot');
}

console.log('\n7. covers, icons and strips A to Z by title, accents folded; nothing else reordered');
{
  const { sortCovers, sortByTitle, withCoversInTitleOrder, withCategoriesInTitleOrder, titleSortKey, TITLE_ORDERED } = await import('../../src/lib/catalogue-order.ts');
  const t = (xs) => xs.map((x) => x.title);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const sorted = t(sortCovers([{ title: 'Kylie' }, { title: 'Kylian Mbappé' }, { title: 'adele' }, { title: 'Zorro' }, { title: 'Édith Piaf' }, { title: 'Bob Marley' }]));
  ok(same(sorted, ['adele', 'Bob Marley', 'Édith Piaf', 'Kylian Mbappé', 'Kylie', 'Zorro']),
    'covers: case-insensitive, accents folded: Mbappé under K, Édith under E (unchanged)', sorted.join(' | '));
  ok(titleSortKey('Kylian Mbappé') === 'kylian mbappe', 'the key folds é to e');
  ok(same(TITLE_ORDERED, ['comic-book-covers', 'comic-book-icons', 'comic-book-strips']), 'covers, icons and strips are title-ordered; personalised is not');

  const icons = t(sortByTitle([{ title: 'The Rolling Stones' }, { title: 'Zinédine Zidane' }, { title: '6ix9ine' }, { title: 'Albert Einstein' },
    { title: 'Éric Cantona' }, { title: 'thierry henry' }, { title: 'Bruce Lee' }]));
  ok(same(icons, ['6ix9ine', 'Albert Einstein', 'Bruce Lee', 'Éric Cantona', 'The Rolling Stones', 'thierry henry', 'Zinédine Zidane']),
    'icons: a digit first (6ix9ine), Éric under E, "The ..." under T, case ignored', icons.join(' | '));
  const strips = t(sortByTitle([{ title: 'Taxi Driver' }, { title: 'The Godfather' }, { title: 'Amélie' }, { title: '2001: A Space Odyssey' }, { title: 'Ghostbusters' }]));
  ok(same(strips, ['2001: A Space Odyssey', 'Amélie', 'Ghostbusters', 'Taxi Driver', 'The Godfather']),
    'strips: the same rules', strips.join(' | '));
  const input = [{ title: 'B' }, { title: 'A' }];
  sortByTitle(input);
  ok(same(t(input), ['B', 'A']) && same(sortByTitle(null), []), 'a new array; the input is left as it was; null is empty');

  const C = 'comic-book-covers', I = 'comic-book-icons', S = 'comic-book-strips', P = 'personalised';
  const mixed = [
    { title: 'Zorro', category: C }, { title: 'The Who', category: I }, { title: 'Wedding Strip', category: P },
    { title: 'Taxi Driver', category: S }, { title: 'Adele', category: C }, { title: '6ix9ine', category: I },
    { title: 'Mystery Item' }, { title: 'Amélie', category: S }, { title: 'Éric Cantona', category: I },
    { title: 'Baby Cover', category: P }, { title: 'Mbappé', category: C },
  ];
  const out = withCategoriesInTitleOrder(mixed);
  ok(same(t(out), ['Adele', '6ix9ine', 'Wedding Strip', 'Amélie', 'Mbappé', 'Éric Cantona', 'Mystery Item', 'Taxi Driver', 'The Who', 'Baby Cover', 'Zorro']),
    'All Products: each category A to Z within its own slots', t(out).join(' | '));
  ok(out.every((r, i) => r.category === mixed[i].category), 'every slot keeps its category: nothing crosses into another category\'s place');
  ok(out[2] === mixed[2] && out[6] === mixed[6] && out[9] === mixed[9], 'personalised and uncategorised items stay exactly where sortOrder put them');
  ok(same(t(mixed).slice(0, 2), ['Zorro', 'The Who']), 'and the input list is not changed');
  ok(same(t(withCoversInTitleOrder(mixed)).slice(0, 6), ['Adele', 'The Who', 'Wedding Strip', 'Taxi Driver', 'Mbappé', '6ix9ine']),
    'withCoversInTitleOrder still moves only the covers');

  ok(/const products = sortCovers\(await sanityClient\.fetch\(productsByCategoryQuery, \{ category: 'comic-book-covers' \}\)/.test(read('src/pages/store/comic-book-covers.astro')),
    'the covers page lists them A to Z');
  ok(/const products = sortByTitle\(await sanityClient\.fetch\(productsByCategoryQuery, \{ category: 'comic-book-icons' \}\)/.test(read('src/pages/store/comic-book-icons.astro')),
    'the icons page lists them A to Z');
  ok(/const products = sortByTitle\(await sanityClient\.fetch\(productsByCategoryQuery, \{ category: 'comic-book-strips' \}\)/.test(read('src/pages/store/comic-book-strips.astro')),
    'the strips page lists them A to Z');
  ok(!/sortByTitle|catalogue-order/.test(read('src/pages/store/personalised.astro')), 'the personalised page keeps sortOrder');
  ok(/withCategoriesInTitleOrder\(await sanityClient\.fetch\(allProductsQuery\)/.test(read('src/pages/store/index.astro')), 'and so does All Products, per category');
  ok(/compareTitles\(a\.dataset\.title/.test(read('src/scripts/product-filter.js')), 'the All Products "Name: A-Z" option sorts by the same key');
  ok(/order\(sortOrder asc\)/.test(read('src/lib/queries.ts')) && /order\(sortOrder asc\)\[0\.\.5\]\.images\[0\]/.test(read('src/pages/index.astro')),
    'the queries still order by sortOrder: the values and the homepage strips are untouched');
}

console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
