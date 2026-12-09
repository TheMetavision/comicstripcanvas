/**
 * cover-colours.js
 * ---------------------------------------------------------------------------
 * The comic palette and the title-colour choice, shared by compose (which
 * picks a Classic cover's title against its burst) and the builder (which
 * picks a full-bleed cover's title against the two colours that predominate
 * in its picture). Pure: no DOM, no Node.
 *
 * The palette: the first three are CSC's own; the other three fill the wheel
 * around them at full comic-print brightness: a pure red, an orange between
 * red and yellow, and a purple between cyan and pink. Green (#00b140) was in
 * the first cut and is out: warm skin pushed nearly every cover to green and
 * cyan. It is still there to be asked for by hex.
 */
export const COMIC_PALETTE = Object.freeze([
  { name: 'pink', hex: '#ec008c' },
  { name: 'yellow', hex: '#fff200' },
  { name: 'cyan', hex: '#00aeef' },
  { name: 'red', hex: '#ff0000' },
  { name: 'orange', hex: '#ff8000' },
  { name: 'purple', hex: '#8a2be2' },
]);

const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** WCAG relative luminance and contrast ratio. */
export function luminance(hex) {
  const [r, g, b] = rgbOf(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/* The title must stand at least this far off BOTH burst halves (WCAG
   contrast ratio). White and black join the palette as candidates; white
   is what is used when nothing reaches the floor. */
export const TITLE_MIN_CONTRAST = 3;
export const TITLE_WHITE = Object.freeze({ name: 'white', hex: '#ffffff' });
export const TITLE_BLACK = Object.freeze({ name: 'black', hex: '#000000' });
/** The key line each title colour is drawn with: white on black, black on everything else. */
export const keyLineFor = (hex) => (String(hex).toLowerCase() === '#000000' ? '#ffffff' : '#000000');

/**
 * The title colour against a burst pair. Candidates are the palette (less
 * the pair's own two) plus white and black. Only those with at least
 * TITLE_MIN_CONTRAST against each half count; of those, the one whose
 * weaker contrast is strongest wins, ties going to the earlier candidate
 * (palette order, then white, then black). If none reaches the floor,
 * white.
 */
export function chooseTitle(pair, palette = COMIC_PALETTE) {
  const candidates = [...palette.filter((p) => p.hex !== pair[0] && p.hex !== pair[1]), TITLE_WHITE, TITLE_BLACK];
  let best = null;
  for (const p of candidates) {
    const c = Math.min(contrastRatio(p.hex, pair[0]), contrastRatio(p.hex, pair[1]));
    if (c < TITLE_MIN_CONTRAST) continue;
    if (!best || Math.round(c * 1000) > Math.round(best.c * 1000)) best = { ...p, c };
  }
  const floor = !best;
  if (floor) best = { ...TITLE_WHITE, c: Math.min(contrastRatio(TITLE_WHITE.hex, pair[0]), contrastRatio(TITLE_WHITE.hex, pair[1])) };
  return { hex: best.hex, name: best.name, keyLine: keyLineFor(best.hex), contrast: Math.round(best.c * 100) / 100, floor };
}
