/**
 * The meta description a product page carries (seo.metaDescription), one
 * definition for the backfill (tools/fix-meta-descriptions.mjs) and for new
 * products (compose-lib's COVER/ICON/STRIP_TEMPLATES).
 *
 * WHAT IS TRUE, checked against what checkout sells (Dec 2026):
 *   formats  poster print, standard canvas, gallery canvas -- _shared/catalog.mjs
 *            PRICES, the table checkout prices from. There is no framed print;
 *            the old copy ("canvas print, framed print or poster") offered one.
 *   sizes    three (small, medium, large)
 *   from     the cheapest line in PRICES (a small poster, £9.99); personalised
 *            products add their own personalisationFee on top, as checkout does
 *   postage  free in the UK on orders of £50 and over (checkout.mjs
 *            FREE_SHIPPING_THRESHOLD_PENCE). The old copy said "Free P&P" flat.
 *
 * Under 160 characters: the first of the wordings below that fits, so a long title
 * gets a shorter tail rather than a cut-off sentence.
 */
import { PRICES } from '../../netlify/functions/_shared/catalog.mjs';

export const META_MAX = 159;            // "under 160"
export const FREE_POSTAGE_FROM = 50;    // pounds; checkout.mjs FREE_SHIPPING_THRESHOLD_PENCE / 100

export const lowestPrice = () => Math.min(...Object.values(PRICES).flatMap((sizes) => Object.values(sizes)));
export const sizeCount = () => new Set(Object.values(PRICES).flatMap((sizes) => Object.keys(sizes))).size;
const pounds = (n) => `£${Number(n).toFixed(2)}`;

/** The opening sentence per category: what the picture is. */
export const LEADS = Object.freeze({
  'comic-book-covers': (t) => `${t} reimagined as a dramatic comic book cover star.`,
  'comic-book-icons': (t) => `${t} immortalised in bold comic book icon art.`,
  'comic-book-strips': (t) => `${t} — bold multi-panel comic strip wall art.`,
});

/** Personalised products are not one subject: what is made, from what. */
const PERSONALISED_LEADS = Object.freeze({
  'personalised-book-covers': 'Your photo as a comic book cover. Build it online and see it instantly.',
  'personalised-icons': 'Your photo as a comic icon. Build it online and see it instantly.',
  'personalised-strips': 'Your photos as a comic strip. Build it online and see it instantly.',
});

/**
 * The meta description for one product.
 * @param fee  personalisationFee, for a personalised product (checkout adds it)
 * @returns {{text, variant}} variant 0 is the fullest wording that fitted
 */
export function metaDescriptionFor({ category, title, slug = '', fee = 0 }) {
  let lead;
  if (category === 'personalised') {
    lead = PERSONALISED_LEADS[slug] || 'Your own photo as comic book art. Build it online and see it instantly.';
  } else if (LEADS[category]) {
    lead = LEADS[category](String(title || '').trim());
  } else {
    throw new Error(`no meta description wording for category "${category}"`);
  }
  const from = pounds(lowestPrice() + (category === 'personalised' ? Number(fee) || 0 : 0));
  const n = sizeCount(), post = `Free UK P&P over £${FREE_POSTAGE_FROM}.`;
  /* "Made to order in the UK" was in the old copy and is still true, but with
     the formats spelt out it puts even a ten-letter title over 160. The
     formats, the price and the postage are what a searcher is choosing on. */
  const variants = [
    `${lead} Poster print, standard canvas or gallery canvas in ${n} sizes from ${from}. ${post}`,
    `${lead} Poster, standard or gallery canvas in ${n} sizes from ${from}. ${post}`,
    `${lead} Poster or canvas from ${from}. ${post}`,
  ];
  const variant = variants.findIndex((v) => v.length <= META_MAX);
  if (variant < 0) throw new Error(`no wording under 160 characters for "${title}" (${variants[variants.length - 1].length})`);
  return { text: variants[variant], variant };
}

/* ------------------------------------------------- what the old copy was */

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The template text every product was given before, per category, with its name as group 1. */
export const OLD_TEMPLATES = Object.freeze({
  'comic-book-covers': new RegExp(`^(.+) ${esc('reimagined as a dramatic comic book cover star. Canvas print, framed print or poster in 3 sizes from £9.99. Made to order in the UK. Free P&P.')}$`),
  'comic-book-icons': new RegExp(`^(.+) ${esc('immortalised in bold comic book icon art. Pop culture canvas print, framed print or poster in 3 sizes from £9.99. Made to order in the UK. Free P&P.')}$`),
  'comic-book-strips': new RegExp(`^(.+) ${esc('— bold multi-panel comic strip wall art. Canvas print, framed print or poster in 3 sizes from £9.99. Made to order in the UK. Free P&P.')}$`),
  personalised: new RegExp(`^(Personalised comic (?:book cover|icon|strip) made from your own photos?)\\. ${esc('Build your layout online and see it instantly. Comic-styled canvas, framed print or poster. From £9.99. Made to order. Free UK P&P.')}$`),
});

/**
 * What a document's current meta description is, as far as a backfill may
 * care: the old template with its own title ("template"), the old template
 * under a name that is not its current title ("template-other-name": the title
 * was changed after the copy was written), empty, or anything else ("custom",
 * which somebody wrote and nothing here touches).
 */
export function classifyMeta(doc) {
  const md = String(doc.md ?? '').trim();
  if (!md) return { kind: 'empty' };
  const re = OLD_TEMPLATES[doc.category];
  const m = re && re.exec(md);
  if (!m) return { kind: 'custom' };
  if (doc.category === 'personalised') return { kind: 'template' };
  return m[1] === String(doc.title || '').trim() ? { kind: 'template' } : { kind: 'template-other-name', name: m[1] };
}
