/**
 * The order a product's images are shown in: the listing image, then the three
 * lifestyle mockups (poster, room, studio), then anything else as it was.
 *
 * The mockups carry fixed _keys in images[] (tools/mockup/upload.mjs:
 * "listing", "mockup-poster", "mockup-room", "mockup-studio"). A product whose
 * images have no "listing" key (older products) keeps its first image first,
 * since that is what has always been shown as its main picture.
 *
 * Used by the product page and the Google Shopping feed, so both show the same
 * main image and the same extra images in the same order.
 */
export const LISTING_KEY = 'listing';
export const MOCKUP_KEYS = ['mockup-poster', 'mockup-room', 'mockup-studio'] as const;

type Keyed = { _key?: string | null };

/** A new array in display order; the input is left as it was. */
export function orderImages<T extends Keyed>(images: T[] | null | undefined): T[] {
  const list = (images || []).filter(Boolean);
  const at = (key: string) => list.find((im) => im._key === key);
  const first = at(LISTING_KEY) || list[0];
  if (!first) return [];
  const mockups = MOCKUP_KEYS.map(at).filter((im): im is T => !!im && im !== first);
  const placed = new Set<T>([first, ...mockups]);
  return [first, ...mockups, ...list.filter((im) => !placed.has(im))];
}

/** The mockups alone, in order (poster, room, studio): the feed's additional images. */
export function mockupImages<T extends Keyed>(images: T[] | null | undefined): T[] {
  const list = (images || []).filter(Boolean);
  return MOCKUP_KEYS.map((k) => list.find((im) => im._key === k)).filter((im): im is T => !!im);
}
