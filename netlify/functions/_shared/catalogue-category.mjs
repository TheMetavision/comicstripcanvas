/**
 * Which catalogue a builder template files a NEW product in.
 *
 * studio-save decides a new product's category from this table, server side.
 * tools/builder/compose.mjs reads the same table only to check for duplicates
 * before it asks studio-save to create anything; it never sends a category.
 */
export const CATEGORY_FOR_TEMPLATE = Object.freeze({
  'cover': 'comic-book-covers',
  'cover-fullbleed': 'comic-book-covers',
  'icon-portrait': 'comic-book-icons',
  'icon-landscape': 'comic-book-icons',
  'strip': 'comic-book-strips',
});
