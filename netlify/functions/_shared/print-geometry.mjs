/**
 * How a design is laid out on a face, and how to move a saved one onto another.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The builder decides where the artwork sits: how far it is scaled to meet the
 * chosen face, how much border that leaves, and how far the design has to carry
 * on past the face to wrap round a stretcher bar. That arithmetic lived inside
 * product-builder.js, which runs in a browser.
 *
 * Fulfilment needs the same arithmetic on the server, because an order is for
 * ONE size and finish and the stored print master is whatever size the design
 * was built at. tools/builder/README.md says the proof and the print are the
 * same SVG and not to recalculate layout server-side -- and that rule is the
 * reason this is a shared module rather than a second implementation. There is
 * one geom(); the builder calls it and so does the renderer.
 *
 * THE SHAPE OF IT
 *
 *   canvas          the design's own coordinate space, in pixels
 *   face            what the customer bought, in inches
 *   wrap            inches of design beyond the face, folded round the bars
 *   pad             what is left over on the axis that does not fit
 *
 * 'pad' fits the whole design inside the face and grows the border to fill the
 * rest; 'fill' scales until the design covers the face and loses a little off
 * the long axis. Which one a template uses is a property of the artwork, not of
 * the size, so FIT is per template and never per order.
 */

import { SIZE_INCHES } from './sizes.mjs';

/** Inches of design beyond the face, per finish. Poster has no wrap. */
export const WRAP = { poster: 0, standard: 1.5, gallery: 2.5 };

/**
 * How deep the stretcher bar is, in mm, per finish: the strip of the wrap that
 * shows on the side of the hung canvas, starting at the fold. The rest of the
 * wrap goes round the back. Standard is 18 mm and Premium Gallery 38 mm, as the
 * site sells them; the lifestyle mockups show exactly this much of the print
 * file on each side (tools/mockup/canvas.py).
 */
export const DEPTH_MM = { poster: 0, standard: 18, gallery: 38 };

/** The side's depth in pixels of a 300 dpi print file (fractional: it is a measurement). */
export const depthPxFor = (finish, dpi = 300) => (DEPTH_MM[finish] || 0) / 25.4 * dpi;

/**
 * Whether a template pads or crops when the face is not its own shape.
 *
 * A strip pads: its panels are the design and losing an edge of one is losing
 * part of the picture. A cover and an icon fill: their outer edge is decorative
 * burst, and a visible border of background on a comic cover looks like a
 * mistake rather than a margin.
 */
export const FIT = {
  strip: 'pad',
  cover: 'fill',
  'cover-fullbleed': 'fill',
  'icon-portrait': 'fill',
  'icon-landscape': 'fill',
};

export const DPI = 300;

/** Inches of wrap for a finish, 0 for anything unrecognised. */
export const wrapInchesFor = (finish) => WRAP[finish] || 0;

/**
 * Where the design sits on one face.
 *
 * @param {{width:number,height:number}} canvas  the design's coordinate space
 * @param {{w:number,h:number}} face             inches
 * @param {string} fit                           'pad' | 'fill'
 * @param {number} wrapIn                        inches of wrap
 *
 * Returns pixel measurements in CANVAS units: ppi is canvas pixels per face
 * inch, so padX/ppi is the border in inches. dx/dy may be negative, which means
 * the face crops the design; ex/ey are the same clamped at zero, which is what
 * an element's box uses, because a box cannot have negative overhang.
 */
export function geom(canvas, face, fit, wrapIn = 0) {
  const cw = Number(canvas?.width), ch = Number(canvas?.height);
  const fw = Number(face?.w), fh = Number(face?.h);
  if (!(cw > 0 && ch > 0 && fw > 0 && fh > 0)) {
    throw new Error(`geom: need a canvas and a face, got ${cw}x${ch} on ${fw}x${fh}`);
  }
  const byW = cw / fw, byH = ch / fh;
  const ppi = fit === 'pad' ? Math.max(byW, byH) : Math.min(byW, byH);
  const padX = (fw * ppi - cw) / 2;
  const padY = (fh * ppi - ch) / 2;
  const wrapPx = (Number(wrapIn) || 0) * ppi;
  const dx = padX + wrapPx, dy = padY + wrapPx;
  return {
    ppi, padX, padY, wrapPx, dx, dy,
    ex: Math.max(0, dx),
    ey: Math.max(0, dy),
    /* The whole printed sheet, face plus wrap on all four sides. */
    fileInches: [fw + 2 * (Number(wrapIn) || 0), fh + 2 * (Number(wrapIn) || 0)],
  };
}

/* ─────────────────────────── the cutout's own clip ──────────────────────────
 *
 * On a Classic cover the cut-out subject is allowed off the page: standing a
 * person in a box with their limbs sliced off at the window's edge looks like a
 * mistake, where running them off the page reads as deliberate. So its clip is
 * the whole page rather than the art window.
 *
 * The whole page INCLUDES the wrap, and on a canvas that means the part of the
 * figure beyond the front face prints down the sides of the frame. cutoutClip
 * says, per edge, whether the cutout may use the wrap ("wrap") or stops at the
 * face ("face").
 *
 * Per EDGE rather than one switch because the edges are not alike: a figure
 * running off the bottom is the effect this exists for, while the same figure
 * sliced down the left-hand side of a frame is the fault being fixed.
 *
 * ABSENT IS NOT A DEFAULT. A scene with no cutoutClip is left exactly as it was
 * saved -- see reprojectScene. Every stored Classic scene was saved at poster,
 * where the page and the face coincide, so their prints are face-clipped today
 * by coincidence; defaulting them to "wrap" would start bleeding figures onto
 * canvases that do not bleed now, which is the opposite of leaving them alone.
 */

export const CLIP_EDGES = ['top', 'right', 'bottom', 'left'];
export const CLIP_TO_FACE = 'face';
export const CLIP_TO_WRAP = 'wrap';

/** All four edges the same. */
export const clipAll = (where) =>
  Object.fromEntries(CLIP_EDGES.map((e) => [e, where === CLIP_TO_WRAP ? CLIP_TO_WRAP : CLIP_TO_FACE]));

/**
 * Read a cutoutClip off a recipe or an element, or null when there is none.
 *
 * Null and "all wrap" are different answers and must stay different: null means
 * touch nothing, "all wrap" means recompute to the page on every edge. They
 * look the same on a scene saved at a canvas finish and very different on one
 * saved at poster.
 */
export function normaliseCutoutClip(value) {
  if (!value || typeof value !== 'object') return null;
  const out = {};
  let sawOne = false;
  for (const edge of CLIP_EDGES) {
    const v = value[edge];
    if (v === CLIP_TO_FACE || v === CLIP_TO_WRAP) { out[edge] = v; sawOne = true; }
    else out[edge] = CLIP_TO_FACE;      // an edge nobody set is the safe one
  }
  return sawOne ? out : null;
}

/** The face: the design plus its padding, with no wrap. */
export const faceBox = (canvas, g) => ({
  left: -g.padX, top: -g.padY,
  right: canvas.width + g.padX, bottom: canvas.height + g.padY,
});

/** The whole printed page: the face plus the wrap on all four sides. */
export const pageBox = (canvas, g) => ({
  left: -g.dx, top: -g.dy,
  right: canvas.width + g.dx, bottom: canvas.height + g.dy,
});

/**
 * The rect the cutout is clipped to, edge by edge.
 *
 * On a poster the two boxes are identical -- there is no wrap to reach -- so
 * the setting has no effect there and is not an error.
 */
export function cutoutClipRect(canvas, g, clip) {
  const face = faceBox(canvas, g);
  const page = pageBox(canvas, g);
  const pick = (edge) => ((clip && clip[edge]) === CLIP_TO_WRAP ? page[edge] : face[edge]);
  const left = pick('left'), top = pick('top');
  const right = pick('right'), bottom = pick('bottom');
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/* ─────────────────────────── the fold clip ──────────────────────────────
 *
 * The Classic cover's masthead bar and the 92 panel's run up to the top stop
 * at the front face, not in the wrap: the sides and top of a canvas show only
 * the burst (or the picture). They are drawn long and clipped to this rect --
 * the face plus FOLD_BLEED_MM past each edge, so a fold that lands a touch off
 * shows no burst on the front -- which gives a clean straight end with the key
 * lines running even right up to it.
 *
 * The bleed is physical, 3 mm at every size: worked out from the face's own
 * canvas units per inch (g.ppi), so it is about 57 units on an 8 in face and
 * 28 on a 16 in one. reprojectScene recomputes the rect for the face being
 * printed (data-role="fold-clip"); a scene without one is left as it was.
 */
/* ───────────────────── an icon's caption boxes stay on the face ─────────────
 *
 * A stock icon's canvas wrap is now one flat colour (print-file.mjs
 * solidWrapFor), so nothing of the scene prints on the sides; a customer-built
 * icon's picture still runs round them. Either way its two caption boxes (the
 * quote and the attribution) must not. They are kept ICON_SAFE_MM inside
 * the front face, always: a box that reaches the fold reads as a mistake, and
 * the stretch round a frame moves the fold by a millimetre or two either way.
 * 5 mm is clear of that and of the 3 mm the masthead bleeds past the fold
 * (FOLD_BLEED_MM, below), and every template default sits outside it at every size.
 *
 * An icon's canvas IS its face: every size is 2:3, the canvas's own shape, so
 * the face fills it (padX = padY = 0) and the wrap is all outside it. That
 * holds for standard (1.5") and gallery (2.5") wraps alike -- the wrap adds
 * paper outside the face and moves nothing on it.
 *
 * The margin is measured at the SMALLEST face. A stock icon is drawn once and
 * printed at every size by scaling the one scene, so a box 5 mm in at 16x24
 * would be 2.5 mm in at 8x12. Taken at 8x12, it is 5 mm there and more at the
 * larger sizes, whichever size the design was drawn at.
 */
export const ICON_SAFE_MM = 5;

/** The smallest face an icon is sold at, [w, h] in inches, for this canvas's way up. */
export function smallestFace(canvas) {
  const sides = Object.values(SIZE_INCHES);
  const long = Math.min(...sides.map((s) => s[0])), short = Math.min(...sides.map((s) => s[1]));
  return Number(canvas.height) >= Number(canvas.width) ? [short, long] : [long, short];
}

/** Where an icon's caption boxes may go: the face inset by ICON_SAFE_MM at the smallest size. */
export function iconSafeRect(canvas) {
  const W = Number(canvas.width), H = Number(canvas.height);
  const [fw, fh] = smallestFace(canvas), inch = ICON_SAFE_MM / 25.4;
  const mx = W * inch / fw, my = H * inch / fh;
  return { left: mx, top: my, right: W - mx, bottom: H - my, mx, my };
}

export const FOLD_BLEED_MM = 3;
export const foldBleedUnits = (g) => FOLD_BLEED_MM / 25.4 * g.ppi;
export function foldClipRect(canvas, g) {
  const f = faceBox(canvas, g), b = foldBleedUnits(g);
  return { x: f.left - b, y: f.top - b, width: f.right - f.left + 2 * b, height: f.bottom - f.top + 2 * b };
}

/** The viewBox the builder would emit for this geometry. */
export const viewBoxFor = (canvas, g) =>
  `${-g.dx} ${-g.dy} ${canvas.width + 2 * g.dx} ${canvas.height + 2 * g.dy}`;

/** Pixel size of the printed sheet at 300 dpi. */
export const printPixels = (g) => ({
  width: Math.round(g.fileInches[0] * DPI),
  height: Math.round(g.fileInches[1] * DPI),
});

/* ───────────────────────────── re-projection ─────────────────────────────
 *
 * A saved scene was laid out for ONE face and finish. Everything in it is in
 * canvas coordinates and does not move -- except the handful of boxes the
 * builder stretched to cover the padding and the wrap:
 *
 *   the viewBox                       always
 *   <rect data-role="bg-colour">      a colour background (a strip)
 *   <image data-role="background">    the composited burst (a cover)
 *   a panel that covers the canvas    and its clipPath rect
 *
 * build() draws each of those at (-ex, -ey) sized canvas + 2ex/2ey. So moving a
 * design to another face is: work out the old ex/ey and the new ones, and
 * rewrite every box that matches the old to the new. Nothing else is touched --
 * no text is re-measured, no panel is re-fitted, no colour is recomputed --
 * which is what keeps this a re-projection rather than a second layout engine.
 */

const near = (a, b, tol = 0.75) => Math.abs(Number(a) - Number(b)) <= tol;

/**
 * Move a saved scene onto a different face and finish.
 *
 * @param {string} svg      the tokenised scene as saved
 * @param {object} canvas   {width, height} from the recipe
 * @param {object} from     geom() for the face it was saved at
 * @param {object} to       geom() for the face being printed
 * @returns {{svg: string, changed: string[]}}
 */
export function reprojectScene(svg, canvas, from, to) {
  if (typeof svg !== 'string' || !svg) throw new Error('reprojectScene: no scene');
  const changed = [];
  let out = svg;

  /* The old and new stretched boxes, in canvas units. */
  const oldBox = {
    x: -from.ex, y: -from.ey,
    width: canvas.width + 2 * from.ex, height: canvas.height + 2 * from.ey,
  };
  const newBox = {
    x: -to.ex, y: -to.ey,
    width: canvas.width + 2 * to.ex, height: canvas.height + 2 * to.ey,
  };

  /* ---- the viewBox ---- */
  const wantVB = viewBoxFor(canvas, to);
  const vbHit = /viewBox\s*=\s*"([^"]*)"/.exec(out);
  if (!vbHit) throw new Error('reprojectScene: the scene has no viewBox');
  out = out.replace(vbHit[0], `viewBox="${wantVB}"`);
  changed.push('viewBox');

  /* The root width/height, which the builder writes as the rounded viewBox.
     resvg is told a width explicitly when it rasterises, so these do not decide
     the print -- but a document whose declared size disagrees with its viewBox
     is a trap for anything else that opens it, and leaving them behind was the
     one difference between this and the builder's own output. */
  const rootEnd = out.indexOf('>');
  if (rootEnd > 0) {
    const head = out.slice(0, rootEnd + 1);
    const body = out.slice(rootEnd + 1);
    const w = Math.round(canvas.width + 2 * to.dx);
    const h = Math.round(canvas.height + 2 * to.dy);
    const fixed = head
      .replace(/\bwidth\s*=\s*"[^"]*"/, `width="${w}"`)
      .replace(/\bheight\s*=\s*"[^"]*"/, `height="${h}"`);
    if (fixed !== head) changed.push('root size');
    out = fixed + body;
  }

  /* ---- every element whose box is the stretched one ----
     Matched on the numbers rather than on a role list, so a template that grows
     another element into the wrap is carried too. An element that merely
     happens to be canvas-sized and unstretched (from.ex and from.ey both zero,
     a poster) is rewritten to the same numbers when the target is also a poster,
     and correctly grown when it is not -- which is the intended behaviour, and
     the reason a poster-to-poster re-projection is a no-op rather than a skip. */
  const tagRe = /<(rect|image)\b[^>]*>/g;
  out = out.replace(tagRe, (tag) => {
    const get = (a) => {
      const m = new RegExp(`\\b${a}\\s*=\\s*"([^"]*)"`).exec(tag);
      return m ? m[1] : null;
    };
    /* A panel's photo is NOT one of these boxes, even when its numbers happen
       to match: it is placed to cover its clip rect at the customer's zoom and
       pan, and is re-fitted below. A square photo on a square canvas has
       exactly the stretched box, and moving it here and again down there moved
       it twice -- the picture grew by the wrap squared. */
    if (get('data-role') === 'panel') return tag;
    /* The cutout's clip is recomputed below from the target geometry and its
       own per-edge setting. Scaling it would carry the face boundary of the
       finish it was SAVED at onto the finish being printed, which is the
       dependence this field exists to remove. */
    if (get('data-role') === 'cutout-clip') return tag;
    /* Recomputed below for the face being printed, the same way. */
    if (get('data-role') === 'fold-clip') return tag;
    const x = get('x'), y = get('y'), w = get('width'), h = get('height');
    if (x === null || y === null || w === null || h === null) return tag;
    if (!(near(x, oldBox.x) && near(y, oldBox.y)
      && near(w, oldBox.width) && near(h, oldBox.height))) return tag;

    let next = tag;
    for (const [attr, val] of [['x', newBox.x], ['y', newBox.y],
      ['width', newBox.width], ['height', newBox.height]]) {
      next = next.replace(new RegExp(`\\b${attr}\\s*=\\s*"[^"]*"`), `${attr}="${val}"`);
    }
    const role = get('data-role') || (tag.startsWith('<rect') ? 'rect' : 'image');
    changed.push(role);
    return next;
  });

  /* ---- the photo inside a panel that was stretched ----
     A panel's image is placed to COVER its clip rect, centred, at whatever zoom
     and pan the customer left it at. When the clip rect grows into the wrap the
     image has to grow with it or the wrap shows empty.

     Expressed as cover size, zoom and pan rather than scaled proportionally:
     the image keeps its own aspect while the rect changes aspect, so scaling
     x and y independently would stretch the photograph. Verified against the
     builder's own output for all five templates -- see sizes-tests. */
  const stretchedPanels = [];
  const clipRe = /<clipPath\b[^>]*\bid\s*=\s*"clip-([^"]+)"[^>]*>([\s\S]*?)<\/clipPath>/g;
  for (const m of out.matchAll(clipRe)) {
    const rect = /<rect\b[^>]*>/.exec(m[2]);
    if (!rect) continue;                       // a path clip is not stretched
    const num = (a) => {
      const hit = new RegExp(`\\b${a}\\s*=\\s*"([^"]*)"`).exec(rect[0]);
      return hit ? Number(hit[1]) : NaN;
    };
    if (near(num('x'), newBox.x) && near(num('y'), newBox.y)
      && near(num('width'), newBox.width) && near(num('height'), newBox.height)) {
      stretchedPanels.push(m[1]);
    }
  }

  for (const panel of stretchedPanels) {
    const imgRe = new RegExp(`<image\\b[^>]*\\bdata-panel\\s*=\\s*"${panel}"[^>]*>`);
    const hit = imgRe.exec(out);
    if (!hit) continue;
    const tag = hit[0];
    const attr = (a) => {
      const g = new RegExp(`\\b${a}\\s*=\\s*"([^"]*)"`).exec(tag);
      return g ? Number(g[1]) : NaN;
    };
    const b0 = { x: attr('x'), y: attr('y'), w: attr('width'), h: attr('height') };
    if (![b0.x, b0.y, b0.w, b0.h].every(Number.isFinite) || b0.w <= 0 || b0.h <= 0) continue;

    const aspect = b0.w / b0.h;
    const coverW = (r) => Math.max(r.width, r.height * aspect);
    const c0w = coverW(oldBox), c0h = c0w / aspect;
    const c1w = coverW(newBox), c1h = c1w / aspect;
    const zoom = b0.w / c0w;
    const panX = ((b0.x + b0.w / 2) - (oldBox.x + oldBox.width / 2)) / c0w;
    const panY = ((b0.y + b0.h / 2) - (oldBox.y + oldBox.height / 2)) / c0h;

    const w1 = c1w * zoom, h1 = c1h * zoom;
    const cx = newBox.x + newBox.width / 2 + panX * c1w;
    const cy = newBox.y + newBox.height / 2 + panY * c1h;
    const b1 = { x: cx - w1 / 2, y: cy - h1 / 2, w: w1, h: h1 };

    let next = tag;
    for (const [a, v] of [['x', b1.x], ['y', b1.y], ['width', b1.w], ['height', b1.h]]) {
      next = next.replace(new RegExp(`\\b${a}\\s*=\\s*"[^"]*"`), `${a}="${round2(v)}"`);
    }
    out = out.replace(tag, next);
    changed.push(`panel:${panel}`);
  }

  /* ---- the cutout's clip, recomputed rather than moved ----
     Only when the scene carries the marker. A scene saved before this existed
     has a plain rect, takes none of this path, and comes out byte-identical to
     what it produced yesterday -- which is the whole promise of "absent". */
  out = out.replace(/<rect\b[^>]*\bdata-role="cutout-clip"[^>]*>/g, (tag) => {
    const get = (a) => {
      const m = new RegExp(`\\b${a}\\s*=\\s*"([^"]*)"`).exec(tag);
      return m ? m[1] : null;
    };
    const clip = normaliseCutoutClip({
      top: get('data-clip-top'), right: get('data-clip-right'),
      bottom: get('data-clip-bottom'), left: get('data-clip-left'),
    });
    const rect = cutoutClipRect(canvas, to, clip);
    let next = tag;
    for (const [attr, val] of [['x', rect.x], ['y', rect.y],
      ['width', rect.width], ['height', rect.height]]) {
      next = next.replace(new RegExp(`\\b${attr}\\s*=\\s*"[^"]*"`), `${attr}="${round2(val)}"`);
    }
    changed.push('cutout-clip');
    return next;
  });

  /* ---- the fold clip: the face plus 3 mm at the printed size ---- */
  out = out.replace(/<rect\b[^>]*\bdata-role="fold-clip"[^>]*>/g, (tag) => {
    const rect = foldClipRect(canvas, to);
    let next = tag;
    for (const [attr, val] of [['x', rect.x], ['y', rect.y], ['width', rect.width], ['height', rect.height]]) {
      next = next.replace(new RegExp(`\\b${attr}\\s*=\\s*"[^"]*"`), `${attr}="${round2(val)}"`);
    }
    changed.push('fold-clip');
    return next;
  });

  return { svg: out, changed };
}

/* The builder writes these at two decimals; matching it keeps a re-projected
   scene byte-comparable with one the builder made itself. */
const round2 = (n) => {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
};
