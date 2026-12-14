export const prerender = false;

import type { APIRoute } from 'astro';
import { createClient } from '@sanity/client';
import imageUrlBuilder from '@sanity/image-url';
import { orderImages, mockupImages } from '../../lib/image-order';
import { SIZE_INCHES, SIZE_NAME, sizeWH, orientationFromAspect }
  from '../../../netlify/functions/_shared/sizes.mjs';

// Uncached, even though this runs per request rather than at build. A stale
// price in a shopping feed gets items disapproved by Google, which is a worse
// outcome than a slower response -- and the caller is a crawler, not a
// customer waiting on a page. Each request costs one live API read.
const sanityClient = createClient({
  projectId: 'lwbwahym',
  dataset: 'production',
  apiVersion: '2024-01-01',
  useCdn: false,
});

const builder = imageUrlBuilder(sanityClient);

/* The site's own price table, imported rather than copied. This used to be a
   second hand-maintained matrix, which is one place to forget when a price
   changes -- and a feed that disagrees with the page it links to is how items
   get disapproved. */
import { PRICES } from '../../data/products';

const FORMAT_LABELS: Record<string, string> = {
  poster: 'Poster Print',
  'canvas-standard': 'Canvas Standard Frame',
  'canvas-gallery': 'Canvas Gallery Frame',
};

/* Google's own spelling: no quote mark, "in" spelled out. The numbers still come
   from _shared/sizes.mjs. The offer id is built from a size CODE further down
   (small=s, medium=m, large=l), not from this text, so changing a dimension here
   updates the size attribute on existing offers rather than minting new ids. */
const SIZE_LABELS: Record<string, string> = {
  small: `${SIZE_NAME.small} ${SIZE_INCHES.small[0]}x${SIZE_INCHES.small[1]}in`,
  medium: `${SIZE_NAME.medium} ${SIZE_INCHES.medium[0]}x${SIZE_INCHES.medium[1]}in`,
  large: `${SIZE_NAME.large} ${SIZE_INCHES.large[0]}x${SIZE_INCHES.large[1]}in`,
};

/* g:size takes the dimensions and nothing else -- "Large 24x16in" is a
   description, and Google groups variants by the literal value. The orientation
   is applied per product below, because a strip is 18x12 and a cover 12x18 from
   the same entry, and the size shown on the landing page has to be the one in
   the feed. */
const sizeAttr = (key: string, orient: string) => {
  const wh = sizeWH(key, orient);
  return wh ? `${wh[0]}x${wh[1]}in` : '';
};

const CATEGORY_LABELS: Record<string, string> = {
  'comic-book-covers': 'Comic Book Covers',
  'comic-book-icons': 'Comic Book Icons',
  'comic-book-strips': 'Comic Book Strips',
  personalised: 'Personalised',
};

const FORMATS = ['poster', 'canvas-standard', 'canvas-gallery'];
const SIZES = ['small', 'medium', 'large'];

const SITE_URL = 'https://comicstripcanvas.co.uk';
const BRAND = 'Comic Strip Canvas';

// Escape XML special characters in text content
function xmlEscape(str: string): string {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncate(str: string, max: number): string {
  if (!str) return '';
  return str.length > max ? str.substring(0, max - 3) + '...' : str;
}

export const GET: APIRoute = async () => {
  try {
    /* personalisationFee is the fee the customer actually pays on top, from the
       same field checkout.mjs prices from. classicSceneId says whether the
       design can be reopened through "Customise this design", which decides the
       returns label. (Only the Classic design is customised: covers are Classic
       only from December 2026.)

       NO BLOCK COMMENTS INSIDE THE QUERY. GROQ has no C-style comment syntax,
       so one in here parses as part of the projection and the whole feed
       answers 500 -- which is what it did until this was run once. Use GROQ's
       own line comments, or say it out here as this does. */
    const query = `*[_type == "product"] | order(sortOrder asc) {
      _id,
      title,
      "slug": slug.current,
      category,
      description,
      "images": images[]{_key, asset->{url, "aspectRatio": metadata.dimensions.aspectRatio}, alt},
      tags,
      isPersonalised,
      personalisationFee,
      classicSceneId,
      featured
    }`;

    const products = await sanityClient.fetch(query);

    const now = new Date().toISOString();
    const items: string[] = [];

    for (const product of products) {
      /* Listing first, then the mockups (poster, room, studio): src/lib/image-order.ts. */
      product.images = orderImages(product.images);
      const mainImage = product.images?.[0]?.asset?.url;
      if (!mainImage) continue; // Skip products without images

      // Generate optimised image URL (Google requires under 16MB, recommends 800x800+)
      const optimisedImage = `${mainImage}?w=1200&h=1200&fit=max&auto=format`;
      const additionalXml = mockupImages(product.images)
        .map((im: any) => im?.asset?.url).filter(Boolean)
        .map((u: string) => `
      <g:additional_image_link>${xmlEscape(`${u}?w=1200&h=1200&fit=max&auto=format`)}</g:additional_image_link>`).join('');

      const productUrl = `${SITE_URL}/store/${product.slug}/`;
      const category = CATEGORY_LABELS[product.category] || product.category;
      /* Which way up, from the artwork itself: there is no orientation field on
         a product and a third of the shop is landscape, so g:size would be
         wrong for a third of the feed if it were assumed. */
      const orientation = orientationFromAspect(product.images?.[0]?.asset?.aspectRatio);

      /* THE FEE. A personalised product's listed price is the print plus the
         personalisation, because that is the least the customer can pay: there
         is no way to buy one without it. Quoting the bare print price is an
         underquote, and Google checks the feed price against the landing page.
         In POUNDS on the document -- customiseFee is in pence, which is a trap
         worth knowing about; this one is not that one. */
      const fee = product.isPersonalised && typeof product.personalisationFee === 'number'
        && Number.isFinite(product.personalisationFee)
        ? product.personalisationFee
        : 0;
      if (product.isPersonalised && !fee) {
        /* Loud, and the item is left out rather than sent at the wrong price.
           An underpriced item that Google approves is worse than a missing one:
           somebody clicks it expecting the price they were shown. */
        console.error(`google-shopping: "${product.slug}" is personalised but has no `
          + `personalisationFee (got ${JSON.stringify(product.personalisationFee)}) — omitted from the feed`);
        continue;
      }

      /* WHAT THIS ITEM IS, not what the product could also be sold as.
         Nearly every product in the shop has a studio scene and so CAN be
         reopened through "Customise this design" -- but that is a separate
         purchase at a separate price, and it is not in this feed. Every item
         here is either a plain print or one of the three builder products.
         A plain print carries the full 14-day right to change your mind, so
         labelling one "personalised" because the design happens to also be
         customisable would tell Google the customer has no such right, which
         contradicts the refund policy and is untrue of the thing being sold.
         Labelling on `customisable` did exactly that to 2,250 of 2,799 items.
         If customise variants are ever listed as items of their own, they get
         the personalised label -- they are made to specification. */
      // Only personalised items carry a label (matches the 'personalised' exception policy in Merchant Center).
      // Standard items must carry NO label, or they match no policy and the UK standard return policy does not apply.
      const returnsLabel = product.isPersonalised ? 'personalised' : '';
      /* Merchant Center flagged ~1,850 Framed Wall Art items for thin
         descriptions (Oct 2026): a third of products have no description,
         and the fallback was one short line. The base text below is a real
         description, and each variant adds what is specific to it (format,
         size, material) in variantDescription. */
      const NOUN: Record<string, string> = {
        'comic-book-covers': 'Comic Book Cover',
        'comic-book-icons': 'Comic Book Icon',
        'comic-book-strips': 'Comic Book Strip',
      };
      const baseDescription = product.description
        ? String(product.description).trim()
        : `${product.title} reimagined in bold comic book style as a ${NOUN[product.category] || 'comic art print'} `
          + `from Comic Strip Canvas. Pop culture wall art with vivid colour and graphic impact, printed to order in the UK.`;
      const description = truncate(`${baseDescription} Available as a poster print, a canvas with a standard frame `
        + `or a canvas with a gallery frame, each in three sizes. Free UK P&P on orders of £50 and over.`, 4900);
      const variantDescription = (formatLabel?: string, sizeLabel?: string, format?: string) =>
        formatLabel && sizeLabel
          ? truncate(`${baseDescription} This listing is the ${formatLabel} in ${sizeLabel}: `
            + (format === 'poster'
              ? 'printed on 260gsm photo paper, ready to frame. '
              : `printed on canvas and stretched over a ${format === 'canvas-gallery' ? 'deep gallery' : 'standard'} frame, ready to hang. `)
            + 'Made to order in the UK and dispatched within 3–6 working days. Free UK P&P on orders of £50 and over.', 4900)
          : description;

      /* One <item>, in the feed's shape. The variant-only lines (item_group_id,
         size, and the format/size custom labels) are written only when given, so
         a personalised item can leave them out without a second copy of the
         rest. Each optional line carries its own leading newline and indent, so
         a stock item comes out byte for byte as it did when this was one
         template. */
      const itemXml = (f: {
        id: string; title: string; link: string; price: number;
        groupId?: string; size?: string; formatLabel?: string; sizeLabel?: string; format?: string;
      }) => `
    <item>
      <g:id>${xmlEscape(f.id)}</g:id>${f.groupId ? `
      <g:item_group_id>${xmlEscape(f.groupId)}</g:item_group_id>` : ''}
      <g:title>${xmlEscape(truncate(f.title, 150))}</g:title>
      <g:description>${xmlEscape(variantDescription(f.formatLabel, f.sizeLabel, f.format))}</g:description>
      <g:link>${f.link}</g:link>
      <g:image_link>${xmlEscape(optimisedImage)}</g:image_link>${additionalXml}
      <g:availability>in stock</g:availability>
      <g:price>${f.price.toFixed(2)} GBP</g:price>
      <g:brand>${xmlEscape(BRAND)}</g:brand>
      <g:condition>new</g:condition>
      <g:color>Multicolour</g:color>${f.format ? `
      <g:material>${f.format === 'poster' ? 'Photo paper' : 'Canvas'}</g:material>` : ''}
      <g:product_highlight>Bold comic book style pop culture art</g:product_highlight>
      <g:product_highlight>Printed to order in the UK</g:product_highlight>
      <g:product_highlight>Free UK P&amp;P on orders of £50 and over</g:product_highlight>${f.formatLabel ? `
      <g:product_detail>
        <g:section_name>Print</g:section_name>
        <g:attribute_name>Format</g:attribute_name>
        <g:attribute_value>${xmlEscape(f.formatLabel)}</g:attribute_value>
      </g:product_detail>` : ''}${f.sizeLabel ? `
      <g:product_detail>
        <g:section_name>Print</g:section_name>
        <g:attribute_name>Size</g:attribute_name>
        <g:attribute_value>${xmlEscape(f.sizeLabel)}</g:attribute_value>
      </g:product_detail>` : ''}
      <g:product_detail>
        <g:section_name>Print</g:section_name>
        <g:attribute_name>Style</g:attribute_name>
        <g:attribute_value>${xmlEscape(category)}</g:attribute_value>
      </g:product_detail>
      <g:identifier_exists>no</g:identifier_exists>${f.size ? `
      <g:size>${xmlEscape(f.size)}</g:size>` : ''}${returnsLabel ? `
      <g:return_policy_label>${returnsLabel}</g:return_policy_label>` : ''}
      <g:product_type>${xmlEscape(`Home & Garden > Decor > Artwork > Posters, Prints, & Visual Artwork > ${category}`)}</g:product_type>
      <g:google_product_category>500044</g:google_product_category>
      <g:custom_label_0>${xmlEscape(category)}</g:custom_label_0>${f.formatLabel ? `
      <g:custom_label_1>${xmlEscape(f.formatLabel)}</g:custom_label_1>` : ''}${f.sizeLabel ? `
      <g:custom_label_2>${xmlEscape(f.sizeLabel)}</g:custom_label_2>` : ''}
      <g:custom_label_3>${product.isPersonalised ? 'personalised' : 'standard'}</g:custom_label_3>
      <g:custom_label_4>${product.featured ? 'featured' : 'catalogue'}</g:custom_label_4>
      <g:shipping>
        <g:country>GB</g:country>
        <g:service>Standard</g:service>
        <g:price>4.95 GBP</g:price>
      </g:shipping>
      <g:free_shipping_threshold>
        <g:country>GB</g:country>
        <g:price_threshold>50.00 GBP</g:price_threshold>
      </g:free_shipping_threshold>
      <g:shipping_weight>0.5 kg</g:shipping_weight>
    </item>`;

      /* A PERSONALISED product is one item, not nine. Its page has no format or
         size buttons -- the builder owns both and does not read ?format=&size=
         -- so a variant link landed on "From GBP x" whatever variant it named,
         and eight of the nine prices disagreed with their landing page. One
         item at the page's own "From" price (poster/small plus the fee), linked
         to the bare product page, says what the page says. No item_group_id and
         no size: there is no group, and no size has been chosen.
         It keeps the id its poster/small variant always had, so Merchant Center
         carries that item's history over rather than starting a new one. */
      // Truncate slug if needed — 50 char limit minus "-XX-X" = ~44 chars max for slug
      const slugForId = product.slug.length > 44 ? product.slug.substring(0, 44) : product.slug;
      if (product.isPersonalised) {
        items.push(itemXml({
          id: `${slugForId}-p-s`,
          title: product.title,
          link: xmlEscape(productUrl),
          price: PRICES.poster.small + fee,
        }));
        continue;
      }

      // Generate 9 variants: 3 formats × 3 sizes
      for (const format of FORMATS) {
        for (const size of SIZES) {
          const price = PRICES[format][size] + fee;
          const formatLabel = FORMAT_LABELS[format];
          const sizeLabel = SIZE_LABELS[size];

          // Short codes for ID to stay under Google's 50-char limit
          // poster=p, canvas-standard=cs, canvas-gallery=cg | small=s, medium=m, large=l
          const formatCode = format === 'poster' ? 'p' : format === 'canvas-standard' ? 'cs' : 'cg';
          const sizeCode = size === 'small' ? 's' : size === 'medium' ? 'm' : 'l';

          const itemId = `${slugForId}-${formatCode}-${sizeCode}`;

          items.push(itemXml({
            id: itemId,
            groupId: product.slug,
            title: `${product.title} — ${formatLabel} (${sizeLabel})`,
            link: `${xmlEscape(productUrl)}?format=${format}&amp;size=${size}`,
            price,
            size: sizeAttr(size, orientation),
            formatLabel,
            sizeLabel,
            format,
          }));
        }
      }
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>Comic Strip Canvas — Google Shopping Feed</title>
    <link>${SITE_URL}</link>
    <description>Bold pop culture wall art. Poster prints, standard canvas and gallery canvas in comic book style.</description>
    <lastBuildDate>${now}</lastBuildDate>${items.join('')}
  </channel>
</rss>`;

    return new Response(xml, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, max-age=3600, s-maxage=3600',
      },
    });
  } catch (error: any) {
    console.error('Feed generation error:', error);
    return new Response(`<?xml version="1.0"?><error>${xmlEscape(error.message || 'Feed error')}</error>`, {
      status: 500,
      headers: { 'Content-Type': 'application/xml' },
    });
  }
};
