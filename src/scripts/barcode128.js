/**
 * barcode128.js
 * ---------------------------------------------------------------------------
 * The cover's barcode: a real Code 128 (code set B), unique to each cover,
 * drawn as vector in the scene. Pure -- no DOM -- so the builder, compose and
 * the tests share one encoder, and the tests decode what it draws.
 *
 * Deliberately NOT EAN-13 or UPC: those numbers are registered to retail
 * products and a printed one could ring up as somebody's real product at a
 * till. Code 128 carries free text and is not a retail number system.
 *
 * The text: CSC-<first 10 letters of the slug, upper case, letters and digits
 * only>-<issue date as DDMMYY>, e.g. CSC-DELBOY-080981 (barcodeText). A sheet
 * or a customer may give their own; anything outside printable ASCII is
 * dropped, because set B cannot carry it.
 */

/* Bar/space widths for each symbol value 0..105, then STOP (with its final
   2-module bar). Each string is six digits: bar, space, bar, space, bar,
   space, in modules; every symbol is 11 modules, STOP is 13. */
export const PATTERNS = Object.freeze([
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
]);
export const START_B = 104;
export const STOP = 106;
export const QUIET = 10;     // modules of white each side, the standard minimum

/** Only what code set B can carry: ASCII 32..126. */
export const cleanB = (text) => String(text ?? '').replace(/[^\x20-\x7e]/g, '');

/** The symbol values, start and check included, stop last. */
export function symbolsB(text) {
  const t = cleanB(text);
  if (!t) throw new Error('A barcode needs at least one printable character');
  const values = [...t].map((c) => c.charCodeAt(0) - 32);
  let sum = START_B;
  values.forEach((v, i) => { sum += v * (i + 1); });
  return [START_B, ...values, sum % 103, STOP];
}

/**
 * The barcode as runs of modules, alternating bar and space, starting with a
 * bar. No quiet zone; the caller leaves QUIET modules of white each end.
 */
export function encodeB(text) {
  const runs = [];
  for (const s of symbolsB(text)) for (const d of PATTERNS[s]) runs.push(Number(d));
  return runs;
}

/** Total modules of the symbol, quiet zones included. */
export const modulesFor = (text) => encodeB(text).reduce((a, b) => a + b, 0) + 2 * QUIET;

/**
 * The default text for a cover: CSC-<first 10 letters/digits of the slug or
 * name, upper case>-<DDMMYY>. The date is read from an issue date such as
 * "8 SEP 1981", "08/09/1981", "SEP 1981" (day 1) or "1981-09-08"; with no
 * date at all the part is left out.
 */
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
export function ddmmyy(issueDate) {
  const s = String(issueDate ?? '').trim().toUpperCase();
  if (!s) return '';
  const two = (n) => String(n).padStart(2, '0').slice(-2);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return two(m[3]) + two(m[2]) + two(m[1]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) return two(m[1]) + two(m[2]) + two(m[3]);
  m = s.match(/^(?:(\d{1,2})\s*)?([A-Z]{3})[A-Z]*\.?,?\s*(\d{2,4})$/);
  if (m && MONTHS.includes(m[2])) return two(m[1] || 1) + two(MONTHS.indexOf(m[2]) + 1) + two(m[3]);
  return '';
}
/**
 * A customer's name line as the barcode's middle part: accents folded, then
 * letters and digits only, upper case, the first 10 -- so "– Olivia & Sam –"
 * gives OLIVIASAM. Empty when the line has none, and the caller falls back to
 * the title.
 */
export function barcodeName(line) {
  return String(line ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
}

export function barcodeText(slugOrName, issueDate, tag = '') {
  const core = String(slugOrName ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'COVER';
  const d = ddmmyy(issueDate);
  const t = isBarcodeTag(tag) ? `-${tag}` : '';
  return (d ? `CSC-${core}-${d}` : `CSC-${core}`) + t;
}

/**
 * A short code that tells one customer's cover from another's when there is no
 * name to do it: 4 characters from letters and digits with the easily confused
 * ones left out (no I, L, O, 0 or 1), so CSC-KAPOW-101226-7QX4. Made once per
 * design and saved in its recipe; plain Code 128 set B like the rest.
 */
export const TAG_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const isBarcodeTag = (t) => typeof t === 'string' && new RegExp(`^[${TAG_ALPHABET}]{4}$`).test(t);
export function barcodeTag(random = null) {
  const n = TAG_ALPHABET.length;
  let picks;
  if (random) picks = Array.from({ length: 4 }, () => Math.floor(random() * n) % n);
  else {
    const c = globalThis.crypto;
    const u = new Uint32Array(4);
    if (c && c.getRandomValues) c.getRandomValues(u); else for (let i = 0; i < 4; i++) u[i] = Math.floor(Math.random() * 2 ** 32);
    picks = [...u].map((v) => v % n);
  }
  return picks.map((i) => TAG_ALPHABET[i]).join('');
}

/**
 * The barcode's white box as SVG, in its own units (0,0 top left, w x h).
 * Read bottom to top, like the DIRECT EDITION wording beside it: the bars run
 * across the box and are stacked down its height, the first module at the
 * BOTTOM. The text sits between the wording and the bars, rotated the same way.
 *
 * @param {object} a
 * @param {string} a.text          what to encode (cleanB applies)
 * @param {number} a.w, a.h         the white box
 * @param {string} [a.labelHref]    the DIRECT EDITION picture
 * @param {object} [a.label]        its rect {x, y, w, h} in box units
 * @param {object} a.bars           the bars' rect {x, y, w, h}; quiet zones are inside it
 * @param {object} a.caption        {x, size, family} for the printed text
 * @returns {{markup, module, modules}}
 */
export function barcodeMarkup({ text, w, h, labelHref = null, label = null, bars, caption }) {
  const runs = encodeB(text);
  const modules = runs.reduce((a, b) => a + b, 0) + 2 * QUIET;
  const X = bars.h / modules;
  const r = (v) => Math.round(v * 1000) / 1000;
  let y = bars.y + bars.h - QUIET * X;          // the first module sits at the bottom
  const rects = [];
  runs.forEach((n, i) => {
    const len = n * X;
    if (i % 2 === 0) rects.push(`<rect x="${r(bars.x)}" y="${r(y - len)}" width="${r(bars.w)}" height="${r(len)}"/>`);
    y -= len;
  });
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const cy = bars.y + bars.h / 2;
  const parts = [
    `<rect width="${w}" height="${h}" fill="#FFFFFF"/>`,
    labelHref && label
      ? `<image data-role="part" data-part="barcode-label" href="${labelHref}" x="${label.x}" y="${label.y}" width="${label.w}" height="${label.h}" preserveAspectRatio="none"/>`
      : '',
    `<text data-role="barcode-text" x="${r(caption.x)}" y="${r(cy)}" transform="rotate(-90 ${r(caption.x)} ${r(cy)})" `
      + `text-anchor="middle" font-family="${caption.family}" font-size="${caption.size}" fill="#000000">${esc(cleanB(text))}</text>`,
    `<g data-role="barcode-bars" fill="#000000">${rects.join('')}</g>`,
  ];
  return { markup: parts.join(''), module: X, modules };
}

/* ------------------------------------------------------------- decoding */

/**
 * Decode a scanline of grey values (0 black .. 255 white) across a Code 128
 * set-B symbol. Edges are found at the half-way level with linear
 * interpolation, so a module of under two pixels still measures; each
 * symbol's six widths are normalised to its own 11 modules and matched to the
 * nearest pattern. Returns the text, or throws saying why not -- a bad check
 * digit included. For the tests: it is what proves the printed bars scan.
 */
export function decodeScanline(values) {
  const v = Array.from(values);
  const lo = Math.min(...v), hi = Math.max(...v), mid = (lo + hi) / 2;
  if (hi - lo < 60) throw new Error('no contrast on the scanline');
  const edges = [];
  for (let i = 1; i < v.length; i++) {
    const a = v[i - 1], b = v[i];
    if ((a - mid) * (b - mid) < 0 || (b === mid && a !== mid)) edges.push(i - 1 + (a - mid) / (a - b));
  }
  /* The first edge must be white -> black (the start symbol's first bar). */
  let k = 0;
  while (k < edges.length && !(v[Math.floor(edges[k])] > mid)) k++;
  const widths = [];
  for (let i = k + 1; i < edges.length; i++) widths.push(edges[i] - edges[i - 1]);
  const values6 = [];
  let at = 0;
  const table = PATTERNS.slice(0, 106).map((p) => [...p].map(Number));
  const nearest = (ws) => {
    const total = ws.reduce((a, b) => a + b, 0);
    const norm = ws.map((x) => (x / total) * 11);
    let best = -1, bestErr = Infinity;
    table.forEach((p, idx) => {
      const err = p.reduce((s, m, j) => s + (m - norm[j]) ** 2, 0);
      if (err < bestErr) { bestErr = err; best = idx; }
    });
    return { value: best, err: bestErr };
  };
  while (at + 6 <= widths.length) {
    const seven = widths.slice(at, at + 7);
    /* STOP is 2331112: the six of a symbol plus a final bar. */
    if (seven.length === 7) {
      const total = seven.reduce((a, b) => a + b, 0);
      const norm = seven.map((x) => (x / total) * 13);
      const err = [2, 3, 3, 1, 1, 1, 2].reduce((s, m, j) => s + (m - norm[j]) ** 2, 0);
      if (err < 1.2 && values6.length > 1) { values6.push(STOP); break; }
    }
    const n = nearest(widths.slice(at, at + 6));
    if (n.err > 1.5) throw new Error(`symbol ${values6.length} does not match any pattern (error ${n.err.toFixed(2)})`);
    values6.push(n.value);
    at += 6;
  }
  if (values6[0] !== START_B) throw new Error(`does not start with START B (got ${values6[0]})`);
  if (values6[values6.length - 1] !== STOP) throw new Error('no STOP symbol found');
  const data = values6.slice(1, -2), check = values6[values6.length - 2];
  let sum = START_B;
  data.forEach((x, i) => { sum += x * (i + 1); });
  if (sum % 103 !== check) throw new Error(`check digit ${check} is wrong (expected ${sum % 103})`);
  return data.map((x) => String.fromCharCode(x + 32)).join('');
}
