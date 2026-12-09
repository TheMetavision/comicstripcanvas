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

/* ---------------------------------------------------------- hues */

/** Hue in degrees, and chroma 0..1 -- how coloured, as opposed to grey, black or white. */
export function hueChroma(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn;
  if (!c) return { h: 0, c: 0 };
  let h;
  if (mx === r) h = ((g - b) / c) % 6;
  else if (mx === g) h = (b - r) / c + 2;
  else h = (r - g) / c + 4;
  return { h: (h * 60 + 360) % 360, c: c / 255 };
}

export const hueDistance = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

export const HUE_BINS = 36;

/** FNV-1a, 32 bit: a stable number for a slug, the same on every machine and run. */
export function slugHash(s) {
  let h = 0x811c9dc5;
  for (const ch of String(s)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/* What counts as a colour worth putting on a box. */
export const ART_NEAR_BLACK = 40;     // brightest channel below this: near-black
export const ART_NEAR_WHITE = 225;    // darkest channel above this: near-white
export const ART_MIN_CHROMA = 0.2;    // chroma below this: grey
export const ART_MIN_GAP = 40;        // degrees between the two colours

export const hexOf = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

/**
 * Two vivid colours that are in the artwork.
 *
 * Every pixel that is not near-black, near-white or grey votes for its hue
 * (36 bins of 10 degrees) with its chroma. The strongest hue -- a bin with its
 * two neighbours -- gives the first colour; the strongest whose colour is at
 * least 40 degrees from the first gives the second. Each colour is the
 * chroma-squared weighted mean of the pixels in its bin, which keeps it to
 * the vivid end of what is actually there rather than averaging it towards
 * grey. Same pixels, same answer.
 *
 * @returns {{first, second, hues, weights} | null}  null when the artwork has
 *          fewer than two hue families to give
 */
export function artworkColours(rgba, w, h, { alphaMin = 128 } = {}) {
  const wt = new Float64Array(HUE_BINS), acc = Array.from({ length: HUE_BINS }, () => [0, 0, 0, 0]);
  for (let i = 0; i < w * h * 4; i += 4) {
    if (rgba[i + 3] < alphaMin) continue;
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx < ART_NEAR_BLACK || mn > ART_NEAR_WHITE) continue;
    const { h: hue, c } = hueChroma(r, g, b);
    if (c < ART_MIN_CHROMA) continue;
    const k = Math.floor(hue / (360 / HUE_BINS)) % HUE_BINS, c2 = c * c;
    wt[k] += c;
    acc[k][0] += r * c2; acc[k][1] += g * c2; acc[k][2] += b * c2; acc[k][3] += c2;
  }
  const score = (k) => wt[(k + HUE_BINS - 1) % HUE_BINS] + wt[k] + wt[(k + 1) % HUE_BINS];
  const colourOf = (k) => (acc[k][3] ? hexOf(acc[k][0] / acc[k][3], acc[k][1] / acc[k][3], acc[k][2] / acc[k][3]) : null);
  const hueOfHex = (hex) => hueChroma(...rgbOf(hex)).h;
  /* Ranked by neighbourhood strength; only bins that hold pixels themselves. */
  const ranked = [...Array(HUE_BINS).keys()].filter((k) => wt[k] > 0)
    .sort((a, b) => score(b) - score(a) || a - b);
  if (!ranked.length) return null;
  const first = colourOf(ranked[0]);
  const h1 = hueOfHex(first);
  const k2 = ranked.slice(1).find((k) => hueDistance(hueOfHex(colourOf(k)), h1) >= ART_MIN_GAP);
  if (k2 === undefined) return null;
  const second = colourOf(k2);
  return {
    first, second, hues: [Math.round(h1), Math.round(hueOfHex(second))],
    weights: [Math.round(score(ranked[0]) * 10) / 10, Math.round(score(k2) * 10) / 10],
  };
}


/* White text on an artwork fill must reach at least this contrast. */
export const ICON_WHITE_MIN = 3;

/**
 * The fill darkened, hue kept, until white text on it reaches `min`:1.
 * All three channels are scaled by the same factor, which leaves the hue
 * exactly where it was (and the HSV saturation too); a 1% step at a time, so
 * it stops at the lightest fill that passes. A fill that already passes is
 * returned unchanged.
 */
export function darkenForWhite(hex, min = ICON_WHITE_MIN) {
  const before = contrastRatio('#ffffff', hex);
  if (before >= min) return { hex, changed: false, before: Math.round(before * 100) / 100, after: Math.round(before * 100) / 100 };
  const [r, g, b] = rgbOf(hex);
  let k = 1, out = hex;
  while (k > 0 && contrastRatio('#ffffff', out) < min) {
    k = Math.round((k - 0.01) * 100) / 100;
    out = hexOf(r * k, g * k, b * k);
  }
  return { hex: out, changed: true, factor: k, before: Math.round(before * 100) / 100, after: Math.round(contrastRatio('#ffffff', out) * 100) / 100 };
}

/**
 * A full-bleed cover's two caption-box colours: the picture's two vivid
 * colours (artworkColours: the strongest vivid hue, then the strongest at
 * least 40 degrees from it -- greys, near-whites and near-blacks never vote),
 * or, for a picture without two, a CSC palette pair chosen by slug as the
 * icons choose theirs (stable, never the same colour twice).
 *
 * @returns {{colours: [string, string], source: 'picture'|'palette', names?: string[]}}
 */
export function pictureCaptionColours(rgba, w, h, slug = '') {
  const art = artworkColours(rgba, w, h);
  if (art) {
    /* A pale picture colour is darkened, hue kept, just until white caption
       text on it reaches 3:1 -- as the icons' boxes are. A palette pair is
       never changed. */
    const d = [darkenForWhite(art.first), darkenForWhite(art.second)];
    return { colours: d.map((x) => x.hex), source: 'picture', hues: art.hues, picked: [art.first, art.second],
      darkened: d.map((x, i) => (x.changed ? { from: [art.first, art.second][i], to: x.hex, factor: x.factor, before: x.before, after: x.after } : null)) };
  }
  const n = COMIC_PALETTE.length;
  const i = slugHash(`${slug}:quote`) % n;
  let j = slugHash(`${slug}:attribution`) % n;
  if (j === i) j = (j + 1) % n;
  return { colours: [COMIC_PALETTE[i].hex, COMIC_PALETTE[j].hex], source: 'palette', names: [COMIC_PALETTE[i].name, COMIC_PALETTE[j].name] };
}

/**
 * The cover title's colour: always one of the two caption boxes' colours (on
 * the Classic cover they mirror the burst, on the full bleed they are the
 * picture's). Auto -- "auto", blank, or nothing asked -- is the bottom box's.
 * A hex is kept only when it is one of the two (case ignored); otherwise the
 * auto colour is used and `note` says so. The title's white outer outline
 * and black key line carry the contrast, so no contrast rule applies.
 *
 * @param {{mode: 'default'|'auto'|'hex', value?: string}} want  parseTitleColour()
 * @param {[string, string]} captions  [top box, bottom box]
 * @returns {{hex, box: 'top'|'bottom', keyLine: '#000000', requested: string|null, note: string|null}}
 */
export function titleFromCaptions(want, captions) {
  const [top, bottom] = captions.map((c) => String(c).toLowerCase());
  const auto = { hex: bottom, box: 'bottom', keyLine: '#000000', requested: null, note: null };
  if (!want || want.mode !== 'hex') return auto;
  const v = String(want.value).toLowerCase();
  if (v === bottom) return { ...auto, requested: v };
  if (v === top) return { hex: top, box: 'top', keyLine: '#000000', requested: v, note: null };
  return { ...auto, requested: v, note: `title colour ${v} isn't one of the caption colours; used ${bottom}` };
}
