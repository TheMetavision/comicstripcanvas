/**
 * Which retained scene "Open existing design" loads, and how a product is
 * summarised for the studio's Replace panel. Pure: no clients, no store.
 *
 * THE LATEST SCENE. studio-save writes studio/<sceneId>/<style>/scene.json and
 * pushes an artworkHistory entry naming that sceneId onto the DRAFT; the
 * renderer then sets classicSceneId (or fullBleed.sceneId) on the same draft.
 * So the newest answer is read off the draft first -- the history entry, which
 * exists from the moment of the save, then the renderer's field -- and only
 * then off the published document. A product redrawn by compose --save and not
 * yet published therefore opens as the redraw, not as what the site shows.
 * For a replace, studio-save keys the scene on the product's own id, so the
 * id itself is the last resort.
 */
import { CLASSIC, FULL_BLEED, styleOr, sceneKey, legacySceneKey } from './artwork-styles.mjs';

export const isProductId = (s) => typeof s === 'string' && /^[A-Za-z0-9._-]{1,120}$/.test(s) && !s.includes('..');

/** The scene id the newest save or render of this style names. */
export function latestSceneId(doc, style, baseId) {
  const st = styleOr(style);
  const history = st === FULL_BLEED ? doc?.fullBleed?.artworkHistory : doc?.artworkHistory;
  const fromHistory = Array.isArray(history) && history[0] && history[0].sceneId;
  const fromRender = st === FULL_BLEED ? doc?.fullBleed?.sceneId : doc?.classicSceneId;
  for (const id of [fromHistory, fromRender, baseId]) if (isProductId(id)) return id;
  return null;
}

/** Where to look for it: the styled key, and for Classic the pre-style one. */
export const sceneKeysFor = (sceneId, style) =>
  (styleOr(style) === CLASSIC ? [sceneKey(sceneId, style), legacySceneKey(sceneId)] : [sceneKey(sceneId, style)]);

/** image-<id>-<w>x<h>-<ext> -> its CDN URL, as asset->url would give. */
export function imageUrl(ref, projectId = 'lwbwahym', dataset = 'production') {
  const m = /^image-([A-Za-z0-9]+)-(\d+x\d+)-([a-z0-9]+)$/.exec(String(ref || ''));
  return m ? `https://cdn.sanity.io/images/${projectId}/${dataset}/${m[1]}-${m[2]}.${m[3]}` : null;
}

/**
 * The same fields studio-save's GET ?q= search returns per product, from the
 * document itself, so the Replace panel can be pointed at it without a search.
 */
export function productSummary(doc, baseId, isDraft) {
  const images = Array.isArray(doc.images) ? doc.images : [];
  return {
    _id: baseId,
    title: doc.title || null,
    slug: doc.slug?.current || null,
    category: doc.category || null,
    draft: !!isDraft,
    image: imageUrl(images[0]?.asset?._ref),
    hasListing: images.some((i) => i && i._key === 'listing'),
    fullBleedImage: imageUrl(doc.fullBleed?.listingImage?.asset?._ref),
    hasFullBleed: !!doc.fullBleed?.printFile?.asset,
  };
}

export const NO_SCENE_MESSAGE = 'This product has no retained design for that style: it was made before the '
  + 'studio kept scenes. Rebuild it in the studio from its artwork, then use Replace artwork.';
