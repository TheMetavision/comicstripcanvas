/**
 * The order comic book covers are listed in: by title, A to Z.
 *
 * Case-insensitive and accent-folded, so "Kylian Mbappé" sorts as "kylian
 * mbappe" (under K) and a new design falls into place by its title alone, with
 * no sortOrder to set. Only covers: the other categories keep their Sanity
 * sortOrder, and the sortOrder values themselves are not touched.
 */

/** A title as it sorts: accents folded, lower case, trimmed. */
export const titleSortKey = (title: unknown): string =>
  String(title ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** Compare two titles A to Z; ties keep their order (Array.prototype.sort is stable). */
export const compareTitles = (a: unknown, b: unknown): number =>
  titleSortKey(a).localeCompare(titleSortKey(b), 'en');

export const COVERS = 'comic-book-covers';

/** Covers, A to Z by title. A new array; the input is left as it was. */
export function sortCovers<T extends { title?: string }>(covers: T[]): T[] {
  return [...(covers || [])].sort((a, b) => compareTitles(a?.title, b?.title));
}

/**
 * A mixed list (All Products) with its covers put in title order WITHIN the
 * places covers already hold, so every other product stays exactly where its
 * sortOrder put it.
 */
export function withCoversInTitleOrder<T extends { title?: string; category?: string }>(rows: T[]): T[] {
  const list = [...(rows || [])];
  const slots = list.map((r, i) => (r?.category === COVERS ? i : -1)).filter((i) => i >= 0);
  const sorted = sortCovers(slots.map((i) => list[i]));
  slots.forEach((slot, k) => { list[slot] = sorted[k]; });
  return list;
}
