/**
 * cover-layout.js
 * ---------------------------------------------------------------------------
 * Where every fixed piece of the Classic cover goes, in canvas units on the
 * 4200 x 5800 cover canvas. One module, imported by the builder (studio and
 * customer), compose and the tests, so the layout is written down once.
 *
 * THE MASTHEAD
 * The masthead block of the old overlay (overlay-print.png, x 508..3710,
 * y 455..1600) is scaled up by MAST_K = 1.278 about its top-left corner and
 * moved to the top: raw (508, 455) lands on (42, 84). It is then split in two,
 * because the two halves follow different rules:
 *
 *   - the blue bar runs edge to edge. It is redrawn as vector from its
 *     measured edges (BAR_RAW, straight lines fitted to overlay-print.png to
 *     within 1.2 px) and carried well past both trims into the wrap, so the
 *     burst can never show between the bar and the trim on either side;
 *   - the fixed panels (the red 92 panel with the issue and date boxes, and
 *     the publisher stamp) stay SAFE_MARGIN inside the trim, so nothing folds
 *     round the edge of a canvas. They keep the masthead's scale and height
 *     and only slide sideways: the 92 panel's left border to SAFE.left, the
 *     stamp's right edge (its drop shadow included) to SAFE.right.
 *
 * THE TRIM IS NOT THE CANVAS EDGE. Every portrait size is 2:3 and the cover is
 * printed with fit 'fill', so the printed page is x 167..4033 of the 4200-wide
 * canvas at every size (TRIM, from print-geometry). The approved mock-up was
 * drawn with the canvas edge as the trim (92 panel at x 104, stamp right at
 * 4086, badge at x 28, barcode to 4095); taken literally those are 60-140
 * units outside the printed page. The mock-up's own rule -- about 100 units
 * inside the trim -- is applied against the real trim instead, which moves
 * the panels about 160 units in on each side and leaves their size and height
 * as drawn.
 *
 * THE TITLE sits directly under the bar, in Bangers, rotated 2 degrees rising
 * to the right, its cap tops at y 574 at size 728. Its box is the space between
 * the 92 panel and the stamp (both reach below the title's top), so a long
 * title shrinks rather than run into either.
 */
import { geom, faceBox, foldClipRect } from '../../netlify/functions/_shared/print-geometry.mjs';
import { builderSizes } from '../../netlify/functions/_shared/sizes.mjs';
import { CAPTION_KEY } from './cover-text.js';

export const COVER_CANVAS = Object.freeze({ width: 4200, height: 5800 });

/** The printed page on the cover canvas, the worst case over every portrait size. */
export const TRIM = Object.freeze((() => {
  let left = -Infinity, right = Infinity, top = -Infinity, bottom = Infinity;
  for (const z of builderSizes('portrait')) {
    const g = geom(COVER_CANVAS, { w: z.w, h: z.h }, 'fill', 0);
    const b = faceBox(COVER_CANVAS, g);
    left = Math.max(left, b.left); right = Math.min(right, b.right);
    top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom);
  }
  return { left: Math.round(left), right: Math.round(right), top: Math.round(top), bottom: Math.round(bottom) };
})());

/** Nothing that must not fold round the canvas edge comes closer than this to the trim. */
export const SAFE_MARGIN = 100;
export const SAFE = Object.freeze({
  left: TRIM.left + SAFE_MARGIN, right: TRIM.right - SAFE_MARGIN,
  top: TRIM.top + SAFE_MARGIN, bottom: TRIM.bottom - SAFE_MARGIN,
});

/* ---------------------------------------------------------------- masthead */

export const MAST_K = 1.278;
const MAST_RAW0 = Object.freeze({ x: 508, y: 455 });
const MAST_AT = Object.freeze({ x: 42, y: 84 });
/** A point of the old overlay, through the masthead's scale and move (before any sideways slide). */
export const mastX = (x) => MAST_AT.x + (x - MAST_RAW0.x) * MAST_K;
export const mastY = (y) => MAST_AT.y + (y - MAST_RAW0.y) * MAST_K;
const rawX = (x) => MAST_RAW0.x + (x - MAST_AT.x) / MAST_K;

/**
 * Where each part is cut from overlay-print.png (tools/builder/build-cover-parts.mjs).
 * `visible` is the part's own edge within the crop where that differs (the
 * stamp's shadow ends before its crop does).
 */
export const PART_SOURCE = Object.freeze({
  panel: Object.freeze({ x: 556, y: 455, w: 517, h: 1140 }),
  stamp: Object.freeze({ x: 3285, y: 570, w: 395, h: 470, shadow: 14, visibleLeft: 3292, visibleRight: 3666 }),
  badge: Object.freeze({ x: 575, y: 2139, w: 811, h: 948 }),
  'barcode-label': Object.freeze({ x: 3203, y: 4290, w: 48, h: 585 }),
});

/** How far each fixed panel slides sideways from the masthead's own mapping. */
export const PANEL_DX = SAFE.left - mastX(PART_SOURCE.panel.x);
export const STAMP_DX = SAFE.right - mastX(PART_SOURCE.stamp.visibleRight);

const placed = (src, dx) => ({
  x: mastX(src.x) + dx, y: mastY(src.y), w: src.w * MAST_K, h: src.h * MAST_K,
});
export const PANEL_RECT = Object.freeze(placed(PART_SOURCE.panel, PANEL_DX));
export const STAMP_RECT = Object.freeze(placed(PART_SOURCE.stamp, STAMP_DX));
/** The stamp's own left edge (the crop starts a few pixels before it). */
export const STAMP_LEFT = mastX(PART_SOURCE.stamp.visibleLeft) + STAMP_DX;

/**
 * The 92 panel runs to the top of the page and on into the wrap, as the bar
 * does at the sides. The panel part starts at the old overlay's top edge
 * (raw y 455), cut flat there, so above it the panel is continued in vector:
 * its black left border, its red, its black right border (with the panel's
 * drop shadow), at exactly the columns the part's top row has them -- measured
 * off overlay-print.png: black from the crop's left edge to raw x 575.5, red to
 * 1033.5, black to 1069. It is drawn under the part and overlaps it by
 * PANEL_EXTENSION.overlap, so no seam can show where they meet.
 */
export const PANEL_EXTENSION_RAW = Object.freeze({ redFrom: 575.5, redTo: 1033.5, blackTo: 1069 });
export const PANEL_EXTENSION = Object.freeze((() => {
  const X = (raw) => mastX(raw) + PANEL_DX;
  return {
    x0: PANEL_RECT.x, redX0: X(PANEL_EXTENSION_RAW.redFrom), redX1: X(PANEL_EXTENSION_RAW.redTo), x1: X(PANEL_EXTENSION_RAW.blackTo),
    /* Past the deepest top wrap any size can have, like BAR_SPAN at the sides. */
    top: -1700, bottom: PANEL_RECT.y + 6, overlap: 6,
    red: '#ED2128', black: '#040707',
  };
})());
/** The extension as SVG markup: data-role="panel-extension", clipped to the face plus 3 mm (FOLD_CLIP_ID). */
export function panelExtensionMarkup() {
  const e = PANEL_EXTENSION, r = (v) => Math.round(v * 10) / 10, h = r(e.bottom - e.top);
  return `<g data-role="panel-extension" clip-path="url(#${FOLD_CLIP_ID})"><rect x="${r(e.x0)}" y="${e.top}" width="${r(e.x1 - e.x0)}" height="${h}" fill="${e.black}"/>`
    + `<rect x="${r(e.redX0)}" y="${e.top}" width="${r(e.redX1 - e.redX0)}" height="${h}" fill="${e.red}"/></g>`;
}

/**
 * The bar's edges in the old overlay's pixels, y = a + b * x, fitted to the
 * columns between the panel and the stamp. The blue is drawn from these.
 * Its two black key lines are not: the old artwork's top line was a wedge
 * that thinned to nothing two-thirds of the way across, and its bottom line
 * thinned from left to right (the two fitted edges are not parallel). Both
 * are now BAR_KEY_LINE thick, measured square to the blue's edge, the whole
 * length of the bar and into the wrap: the top line sits on the blue's top
 * edge, the bottom line hangs from its bottom edge.
 */
export const BAR_RAW = Object.freeze({
  blueTop: [570.48, -0.03144],
  blueBottom: [889.90, -0.06475],
  blue: '#127BBF', line: '#040707',
});
/** Each black key line's thickness, canvas units (about the old bottom line's average). */
export const BAR_KEY_LINE = 36;
const lineAt = ([a, b], x) => a + b * x;

/** How far the bar is drawn either side. It is drawn long and clipped to the
    front face plus 3 mm (foldClipMarkup), so what prints ends there. */
export const BAR_SPAN = Object.freeze({ from: -1700, to: 5900 });

/**
 * The clip the bar and the 92 panel's extension are drawn through: the front
 * face of the chosen size plus 3 mm past each edge (print-geometry.mjs
 * foldClipRect), recomputed for each printed size by reprojectScene. Neither
 * runs into the wrap -- the sides and top show the burst, or the picture.
 */
export const FOLD_CLIP_ID = 'fold-clip';
export function foldClipMarkup(canvas, g) {
  const c = foldClipRect(canvas, g), r = (v) => Math.round(v * 100) / 100;
  return `<clipPath id="${FOLD_CLIP_ID}"><rect data-role="fold-clip" x="${r(c.x)}" y="${r(c.y)}" width="${r(c.width)}" height="${r(c.height)}"/></clipPath>`;
}

/**
 * The bar as three polygons in canvas units: the blue, its black lower edge,
 * its black top line. Every edge is straight, so each is a quadrilateral.
 */
export function barPolygons(span = BAR_SPAN) {
  const at = (edge, x) => mastY(lineAt(BAR_RAW[edge], rawX(x)));
  const xs = [span.from, span.to];
  const pts = (top, bottom) => [
    ...xs.map((x) => [x, top(x)]), ...xs.slice().reverse().map((x) => [x, bottom(x)]),
  ];
  /* A line of thickness T square to an edge of slope b is T * sqrt(1 + b^2)
     tall (canvas and raw slopes agree: the masthead scales x and y alike). */
  const tall = (edge) => BAR_KEY_LINE * Math.hypot(1, BAR_RAW[edge][1]);
  const blueTop = (x) => at('blueTop', x), blueBottom = (x) => at('blueBottom', x);
  const lineTop = (x) => blueTop(x) - tall('blueTop'), lineBottom = (x) => blueBottom(x) + tall('blueBottom');
  return {
    blue: pts(blueTop, blueBottom),
    bottom: pts(blueBottom, lineBottom),
    top: pts(lineTop, blueTop),
    /** The bar's lowest edge at x, for keeping things out from under it. */
    bottomAt: (x) => lineBottom(x),
    /** The top line's upper edge at x. */
    topAt: (x) => lineTop(x),
    /** The blue's own edges at x. */
    blueTopAt: blueTop, blueBottomAt: blueBottom,
  };
}

/** The bar as SVG markup: data-role="masthead-bar" so exports and tests can find it; clipped to the face plus 3 mm. */
export function barMarkup() {
  const p = barPolygons();
  const d = (pts) => `M${pts.map(([x, y]) => `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`).join('L')}Z`;
  return `<g data-role="masthead-bar" clip-path="url(#${FOLD_CLIP_ID})"><path d="${d(p.blue)}" fill="${BAR_RAW.blue}"/>`
    + `<path d="${d(p.bottom)}" fill="${BAR_RAW.line}"/><path d="${d(p.top)}" fill="${BAR_RAW.line}"/></g>`;
}

/* ------------------------------------------------------------ stamp logo */

/** The stamp logo's shape: its box in the stamp's white window, 66:51. */
export const LOGO_ASPECT = 66 / 51;
/** The stamp's white window in the old overlay's pixels. */
const STAMP_WINDOW_RAW = Object.freeze({ x0: 3354, y0: 640, x1: 3591, y1: 822 });
export const LOGO_MARGIN = 20;
/** The logo's box: the white window after the scale-up and slide, less LOGO_MARGIN, at 66:51, centred. */
export const LOGO_RECT = Object.freeze((() => {
  const x0 = mastX(STAMP_WINDOW_RAW.x0) + STAMP_DX + LOGO_MARGIN, x1 = mastX(STAMP_WINDOW_RAW.x1) + STAMP_DX - LOGO_MARGIN;
  const y0 = mastY(STAMP_WINDOW_RAW.y0) + LOGO_MARGIN, y1 = mastY(STAMP_WINDOW_RAW.y1) - LOGO_MARGIN;
  let w = x1 - x0, h = y1 - y0;
  if (w / h > LOGO_ASPECT) w = h * LOGO_ASPECT; else h = w / LOGO_ASPECT;
  return { x: (x0 + x1 - w) / 2, y: (y0 + y1 - h) / 2, w, h };
})());

/* ----------------------------------------------------------------- fields */

/** Which piece each fixed masthead field rides with. */
const FIELD_PIECE = Object.freeze({
  'page-count': 'panel', 'issue-number': 'panel', 'issue-date': 'panel', publisher: 'stamp',
});

/**
 * The masthead words' box: on the bar, between the panel and the stamp.
 *
 * Across: the words' INK, white key line and slant included, keeps
 * MASTHEAD_GAP from the 92 panel's right edge and from the stamp's left edge,
 * and is centred between them; the size shrinks below the masthead's own
 * (`fit`, done by the builder with cover-text.js fitLineToSpan) rather than
 * overlap either.
 * Down: on the bar's centre line there, then MASTHEAD_DROP lower -- the words
 * measured high in the bar (Chewy's capitals sit above the em's centre).
 */
export const MASTHEAD_GAP = 30;
export const MASTHEAD_DROP = 27;
/** EXCLUSIVE COLLECTORS EDITION's white key line: 23% of the font size, the full stroke width. */
export const MASTHEAD_KEY = 0.23;
export function mastheadSpan() {
  const x0 = PANEL_RECT.x + PANEL_RECT.w + MASTHEAD_GAP;
  const x1 = STAMP_LEFT - MASTHEAD_GAP;
  return { x0, x1, w: x1 - x0, cx: (x0 + x1) / 2 };
}
/** The bar's centre line (between the blue's top and bottom edges) at x. */
export function barMidAt(x) {
  return (mastY(lineAt(BAR_RAW.blueTop, rawX(x))) + mastY(lineAt(BAR_RAW.blueBottom, rawX(x)))) / 2;
}
function mastheadWords(f) {
  const sp = mastheadSpan();
  return {
    ...f, cx: sp.cx, cy: barMidAt(sp.cx) + MASTHEAD_DROP, boxW: sp.w, boxH: f.boxH * MAST_K, fontSize: f.fontSize * MAST_K,
    strokeScale: MASTHEAD_KEY_SCALE, inkCentre: true, fit: { span: sp.w, key: MASTHEAD_KEY },
  };
}

/** Title: under the bar, Bangers, 2 degrees. */
export const TITLE = Object.freeze({
  font: 'Bangers', fontSize: 728, rot: 2, capTop: 574,
  /* Bangers, from the font file: baseline offset 0.351 em below centre
     (resvg's central, (hhea asc + desc) / 2) and cap height 0.721 em. */
  baselineEm: 0.351, capEm: 0.721,
  gap: 50,
});
/** Black key line and white outer outline, as fractions of the title's size. */
export const TITLE_OUTLINE = Object.freeze({ key: 0.13, outer: 0.12 });

export function titleField(f) {
  const x0 = PANEL_RECT.x + PANEL_RECT.w + TITLE.gap;
  const x1 = STAMP_LEFT - TITLE.gap;
  const outline = (TITLE_OUTLINE.key + TITLE_OUTLINE.outer) / 2 * TITLE.fontSize;
  /* layoutText fits a line to 92% of the box, so the box is the space less
     the outline, over 0.92. */
  const boxW = (x1 - x0 - 2 * outline) / 0.92;
  const cy = TITLE.capTop + (TITLE.capEm - TITLE.baselineEm) * TITLE.fontSize;
  return {
    ...f, cx: (x0 + x1) / 2, cy, boxW, boxH: TITLE.fontSize * 1.16 * 1.02,
    fontSize: TITLE.fontSize, rot: TITLE.rot,
  };
}

/** The same key line as a key-line scale (the builder's stroke is SR 0.065 x 2 x scale). */
export const MASTHEAD_KEY_SCALE = 0.23 / (0.065 * 2);

/* ------------------------------------------------------------ date boxes */

/**
 * The two white boxes under the 92 panel, in the old overlay's pixels,
 * measured off overlay-print.png: the first box's white area (left border
 * x 582.5, the divider's left edge running from 787.3 at its top to 746.9 at
 * its bottom), and the second's (the divider's right edge 811.5 -> 762.1, the
 * right border 1038.5 -> 1040). Both tops slope down to the left.
 */
export const DATE_BOX_RAW = Object.freeze({
  day: Object.freeze([[582.5, 1282.2], [787.3, 1275.2], [746.9, 1572.0], [582.5, 1573.0]]),
  monthYear: Object.freeze([[811.5, 1273.4], [1038.5, 1263.6], [1040.0, 1567.0], [762.1, 1570.5]]),
});
const onPanel = ([x, y]) => [mastX(x) + PANEL_DX, mastY(y)];
/** The date boxes' white areas on the canvas (they ride the 92 panel). */
export const DATE_BOXES = Object.freeze({
  day: Object.freeze(DATE_BOX_RAW.day.map(onPanel)),
  monthYear: Object.freeze(DATE_BOX_RAW.monthYear.map(onPanel)),
});
/** Which piece of the issue date each date field shows. */
export const DATE_ROLE = Object.freeze({ 'issue-number': 'day', 'issue-date': 'monthYear' });

/**
 * The Classic cover's text fields from cover_fields.json (old-overlay units):
 * masthead fields through their piece's mapping, the title from TITLE, and
 * the badge's and caption's fields left for their boxes to place.
 */
export function classicFields(fields) {
  return fields.map((f) => {
    if (f.id === 'title') return titleField(f);
    if (f.id === 'masthead') return mastheadWords(f);
    if (DATE_ROLE[f.id]) {
      const b = DATE_BOXES[DATE_ROLE[f.id]], xs = b.map((p) => p[0]), ys = b.map((p) => p[1]);
      return {
        ...f, dateRole: DATE_ROLE[f.id], wrap: false,
        cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2,
        boxW: Math.max(...xs) - Math.min(...xs), boxH: Math.max(...ys) - Math.min(...ys), fontSize: 121,
      };
    }
    /* Both caption lines white with a black key line, fitted to their box's
       inner shape (cover-text.js fitCaption); the name line as "– Name –". */
    if (f.id === 'caption-1' || f.id === 'caption-2') {
      return {
        ...f, colours: ['#FFFFFF'], stroke: '#000000', strokeScale: CAPTION_KEY / (0.065 * 2),
        shapeFit: f.id === 'caption-1' ? 'top' : 'bottom', maxLines: f.id === 'caption-1' ? 2 : 1,
        ...(f.id === 'caption-2' ? { nameLine: true } : {}),
      };
    }
    const piece = FIELD_PIECE[f.id];
    if (piece) {
      const dx = piece === 'panel' ? PANEL_DX : STAMP_DX;
      return { ...f, cx: mastX(f.cx) + dx, cy: mastY(f.cy), boxW: f.boxW * MAST_K, boxH: f.boxH * MAST_K, fontSize: f.fontSize * MAST_K };
    }
    if (f.id === 'launch' || f.id === 'price') {
      return { ...f, badgeRef: true, rel: { x: f.cx - PART_SOURCE.badge.x, y: f.cy - PART_SOURCE.badge.y } };
    }
    return { ...f };
  });
}

/** What a customer's name line says until they type their own: wording that asks
    to be replaced. Left as it is, it counts as no name (the barcode then takes
    the title and a short random code instead). */
export const NAME_PLACEHOLDER = 'Your Name';

/* ------------------------------------------------- the three movable pieces */

/** The LAUNCH badge at scale 1, the scales automatic placement may give it to
    fit beside a head (minScale..maxScale), and the wider range a person may set
    by hand in the studio or the sheet's LaunchScale (handMin..handMax). */
export const BADGE = Object.freeze({
  w: PART_SOURCE.badge.w, h: PART_SOURCE.badge.h, minScale: 0.75, maxScale: 1, handMin: 0.6, handMax: 1.25,
});

/**
 * A badge set by hand, kept whole inside the safe margin: the scale into
 * handMin..handMax, then the corner moved in so all of it is inside. Whole
 * units and three places, as the recipe records them.
 */
export function clampBadge({ x, y, scale }, safe = SAFE) {
  const s = +Math.min(BADGE.handMax, Math.max(BADGE.handMin, Number.isFinite(scale) ? scale : 1)).toFixed(3);
  const w = BADGE.w * s, h = BADGE.h * s;
  const cx = Math.min(Math.max(x, safe.left), safe.right - w);
  const cy = Math.min(Math.max(y, safe.top), safe.bottom - h);
  return { x: Math.round(Math.max(cx, safe.left)), y: Math.round(Math.max(cy, safe.top)), scale: s };
}
/** The barcode's white box: the old one plus 56 units of white on the left. */
export const BARCODE = Object.freeze({ w: 441, h: 756 });
/** The caption box at the size cover_boxes.json draws it (the name box 60 taller than the old 464). */
export const CAPTION = Object.freeze({ w: 1843, h: 524 });

/**
 * Where the three go when there is nothing to place them against (the empty
 * template): the mock-up's positions, held inside the safe margin -- the
 * badge low on the left above the caption, the barcode on the right.
 */
export const FURNITURE_DEFAULT = Object.freeze({
  badge: Object.freeze({ x: SAFE.left, y: 4284, scale: 0.82 }),
  caption: Object.freeze({ x: SAFE.left, y: SAFE.bottom - CAPTION.h }),
  barcode: Object.freeze({ x: SAFE.right - BARCODE.w, y: 4900 }),
});

/** The masthead's furniture as rects nothing movable may overlap: the two panels and the bar's band. */
export function mastheadObstacles() {
  const p = barPolygons();
  const barLow = Math.max(p.bottomAt(SAFE.left), p.bottomAt(SAFE.right));
  return [
    { id: 'panel', ...PANEL_RECT },
    { id: 'stamp', ...STAMP_RECT },
    { id: 'bar', x: TRIM.left, y: 0, w: TRIM.right - TRIM.left, h: barLow },
  ];
}
