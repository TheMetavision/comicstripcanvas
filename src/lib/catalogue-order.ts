/**
 * The order the catalogue is listed in: comic book covers, icons and strips,
 * each by title, A to Z.
 *
 * Case-insensitive and accent-folded, so "Kylian Mbappé" sorts as "kylian
 * mbappe" (under K) and a new design falls into place by its title alone, with
 * no sortOrder to set. Titles sort exactly as written: "The Rolling Stones"
 * under T, "6ix9ine" before A (digits first). Personalised products, and any
 * other category, keep their Sanity sortOrder; the sortOrder values themselves
 * are never touched (the homepage strips and the Google feed still use them).
 */

/** A title as it sorts: accents folded, lower case, trimmed. */
export const titleSortKey = (title: unknown): string =>
  String(title ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** Compare two titles A to Z; ties keep their order (Array.prototype.sort is stable). */
export const compareTitles = (a: unknown, b: unknown): number =>
  titleSortKey(a).localeCompare(titleSortKey(b), 'en');

export const COVERS = 'comic-book-covers';
export const ICONS = 'comic-book-icons';
export const STRIPS = 'comic-book-strips';
/** The categories listed A to Z. */
export const TITLE_ORDERED: readonly string[] = [COVERS, ICONS, STRIPS];

/** A category's products, A to Z by title. A new array; the input is left as it was. */
export function sortByTitle<T extends { title?: string }>(rows: T[]): T[] {
  return [...(rows || [])].sort((a, b) => compareTitles(a?.title, b?.title));
}

/** Covers, A to Z by title (the name the covers page has always used). */
export const sortCovers = sortByTitle;

/**
 * A mixed list (All Products) with each title-ordered category put in title
 * order WITHIN the places that category already holds, so every product of
 * any other category stays exactly where its sortOrder put it, and a cover
 * only ever moves into a slot another cover held (likewise icons, strips).
 */
export function withCategoriesInTitleOrder<T extends { title?: string; category?: string }>(
  rows: T[], categories: readonly string[] = TITLE_ORDERED): T[] {
  const list = [...(rows || [])];
  for (const cat of categories) {
    const slots = list.map((r, i) => (r?.category === cat ? i : -1)).filter((i) => i >= 0);
    const sorted = sortByTitle(slots.map((i) => list[i]));
    slots.forEach((slot, k) => { list[slot] = sorted[k]; });
  }
  return list;
}

/** Covers only, in their own slots: the behaviour All Products had before icons and strips joined. */
export function withCoversInTitleOrder<T extends { title?: string; category?: string }>(rows: T[]): T[] {
  return withCategoriesInTitleOrder(rows, [COVERS]);
}
